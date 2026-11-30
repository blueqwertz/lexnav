"""Golden cases of the bridge protocol (launch plan K.1, docs/TS-CORE.md).

A case is a short conversation with the bridge: requests (and raw lines, cancels) in order,
each with the messages the bridge sent back. The upstream HTTP traffic of the case is stored
with it, so the conversation replays without network – against the Python bridge here
(tests/test_golden.py) and against the TypeScript core (packages/core, `pnpm golden`).

File format (tests/fixtures/golden/<name>.json)::

    {"name", "description", "ops": [...],
     "clock": "2026-11-27T12:00:00Z",        # frozen wall clock of the run
     "env": {...},                            # environment of the bridge
     "normalize": [{"path", "op"? | "raw"?, "prefix"?, "reason"}],
     "steps": [{"send": [...], "expect": [...], "unordered"?: "reason"}],
     "http": [{"method", "url", "body"?, "prefix"?, "status", "headers", "text" | "base64" | "gzip"}]}

``send`` holds the lines of one step as JSON values (a string is sent as a raw line).
``expect`` holds every message the bridge sent for them, in order. ``normalize`` lists fields
whose value depends on the machine (path of the database, version) and is replaced before
comparing. ``unordered`` marks steps whose events come from parallel requests.

``http`` is matched by method, URL and body in canonical form (``request_key``): path and
query parameters decoded, parameters sorted, JSON bodies with sorted keys. Redirects are separate entries.
Bodies from 2 KiB on are gzip (base64). Synthetic entries (``synthetic``: why) simulate
outages; with ``prefix`` they answer every request whose canonical form starts with theirs.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import datetime as dt
import gzip
import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator
from unittest import mock
from urllib.parse import parse_qsl, unquote, urlsplit

import httpx

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / "tests" / "fixtures" / "golden"
CLOCK = "2026-11-27T12:00:00Z"
ENV = {"RIS_NAVIGATOR_AI": "off", "RIS_NAVIGATOR_SHRINKWRAP": "", "TYPESAFE_API_KEY": ""}
NORMALIZE = [
    {"op": "hello", "path": "result.version", "reason": "Version des Kerns (_version.py), ändert sich mit jedem Release"},
    {"op": "hello", "path": "result.db", "reason": "Pfad der Datenbank hängt vom Rechner ab"},
    {"op": "data_export", "path": "result.app", "reason": "Version des Kerns (_version.py)"},
    {"raw": True, "path": "error", "prefix": "ungültiges JSON: ",
     "reason": "die Meldung des JSON-Parsers nach dem Präfix hängt von der Sprache ab"},
]
DRAIN = 0.01       # s to wait after the last final reply of a step (stray messages)
STEP_TIMEOUT = 30.0
PLACEHOLDER = "<normalisiert>"


# ---------------------------------------------------------------------- case definitions
@dataclass
class Case:
    name: str
    description: str
    steps: list[list[Any]]                       # lines per step (dict = JSON, str = raw)
    unordered: dict[int, str] = field(default_factory=dict)   # step index → reason
    normalize: list[dict] = field(default_factory=list)
    http: list[dict] = field(default_factory=list)            # synthetic upstream answers (outages)


@dataclass(frozen=True)
class Ref:
    """A value from an earlier reply of the same case, e.g. ``Ref("3", "result.open_hit")``.
    Resolved while recording; the golden file stores the concrete value."""
    id: str
    path: str = "result"


def resolve(value: Any, out: list[dict]) -> Any:
    if isinstance(value, Ref):
        msg = next((m for m in reversed(out) if m.get("id") == value.id and is_final(m)), None)
        if msg is None:
            raise KeyError(f"keine Antwort für {value.id}")
        cur: Any = msg
        try:
            for part in value.path.split("."):
                cur = cur[int(part)] if isinstance(cur, list) else cur[part]
        except (KeyError, IndexError, TypeError) as e:
            raise KeyError(f"{value}: {json.dumps(msg, ensure_ascii=False)[:300]}") from e
        return cur
    if isinstance(value, dict):
        return {k: resolve(v, out) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve(v, out) for v in value]
    return value


def ops_of(steps: list[list[Any]]) -> list[str]:
    out: list[str] = []
    for step in steps:
        for line in step:
            if isinstance(line, dict) and "op" in line and line["op"] not in out:
                out.append(line["op"])
    return out


# ---------------------------------------------------------------------- frozen clock
def clock_epoch(clock: str = CLOCK) -> float:
    return dt.datetime.fromisoformat(clock.replace("Z", "+00:00")).timestamp()


@contextlib.contextmanager
def frozen_clock(clock: str = CLOCK) -> Iterator[None]:
    """Wall clock and today's date fixed for ris_core (timestamps in the store, 'today' in
    RIS queries, the export date). Monotonic time keeps running: asyncio needs it."""
    from ris_core import api, eurlex, findok, userdata

    epoch = clock_epoch(clock)
    real_strftime = time.strftime
    now_utc = dt.datetime.fromtimestamp(epoch, dt.timezone.utc)

    class FrozenDate(dt.date):
        @classmethod
        def today(cls):
            return cls(now_utc.year, now_utc.month, now_utc.day)

    class FrozenDateTime(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(epoch, tz)

    def strftime(fmt, t=None):
        return real_strftime(fmt, time.gmtime(epoch) if t is None else t)

    shim = type(dt)("datetime")
    shim.__dict__.update(vars(dt))
    shim.date, shim.datetime = FrozenDate, FrozenDateTime
    with contextlib.ExitStack() as stack:
        stack.enter_context(mock.patch("time.time", lambda: epoch))
        stack.enter_context(mock.patch("time.strftime", strftime))
        for mod in (api, eurlex, findok, userdata):
            stack.enter_context(mock.patch.object(mod, "dt", shim))
        yield


@contextlib.contextmanager
def golden_env(env: dict[str, str] | None = None) -> Iterator[None]:
    env = ENV if env is None else env
    from ris_core import shrinkwrap

    with mock.patch.dict(os.environ, env), \
            mock.patch.object(shrinkwrap, "ENABLED", env.get("RIS_NAVIGATOR_SHRINKWRAP", "").strip() == "1"):
        yield


# ---------------------------------------------------------------------- HTTP cassette
def request_key(method: str, url: str, body: bytes | str | None = None) -> str:
    """Canonical form of a request: path and query parameters decoded, parameters sorted,
    JSON/form bodies sorted. The TypeScript checker uses the same rules (packages/core/test/golden)."""
    u = urlsplit(url)
    params = sorted(parse_qsl(u.query, keep_blank_values=True))
    key = f"{method.upper()} {u.scheme}://{u.netloc.lower()}{unquote(u.path) or '/'}"
    if params:
        key += "?" + "&".join(f"{k}={v}" for k, v in params)
    if body:
        text = body.decode("utf-8", errors="replace") if isinstance(body, bytes) else body
        try:
            text = json.dumps(json.loads(text), sort_keys=True, ensure_ascii=False)
        except ValueError:
            if "=" in text and " " not in text:
                text = "&".join(f"{k}={v}" for k, v in sorted(parse_qsl(text, keep_blank_values=True)))
        key += " " + text
    return key


KEEP_HEADERS = ("content-type", "location", "retry-after")


GZIP_FROM = 2048    # bytes; larger bodies are stored gzip-compressed (base64)


def encode_response(status: int, headers: httpx.Headers, content: bytes) -> dict:
    out: dict[str, Any] = {"status": status,
                           "headers": {k: headers[k] for k in KEEP_HEADERS if k in headers}}
    if len(content) >= GZIP_FROM:
        out["gzip"] = base64.b64encode(gzip.compress(content, mtime=0)).decode()
        return out
    try:
        out["text"] = content.decode("utf-8")
    except UnicodeDecodeError:
        out["base64"] = base64.b64encode(content).decode()
    return out


def decode_body(entry: dict) -> bytes:
    if "gzip" in entry:
        return gzip.decompress(base64.b64decode(entry["gzip"]))
    if "base64" in entry:
        return base64.b64decode(entry["base64"])
    return entry.get("text", "").encode("utf-8")


class Cassette(httpx.AsyncBaseTransport):
    """Replays recorded upstream responses; with ``live`` the network answers what is missing
    and the exchange is recorded. An unknown request without ``live`` fails the case."""

    def __init__(self, entries: list[dict] | None = None, live: httpx.AsyncBaseTransport | None = None):
        self.entries: list[dict] = list(entries or [])
        self.prefixes = [(request_key(e["method"], e["url"]), e) for e in self.entries if e.get("prefix")]
        self.index = {request_key(e["method"], e["url"], e.get("body")): e for e in self.entries
                      if not e.get("prefix")}
        self.live = live
        self.used: set[int] = set()       # id() of the entries that answered
        self.unknown: list[str] = []

    def lookup(self, key: str) -> dict | None:
        """Exact match; synthetic entries with ``prefix`` answer every request starting so."""
        for prefix, e in self.prefixes:
            if key.startswith(prefix):
                return e
        return self.index.get(key)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        body = request.content if request.method != "GET" else b""
        key = request_key(request.method, str(request.url), body)
        entry = self.lookup(key)
        if entry is None and self.live is not None:
            r = await self.live.handle_async_request(request)
            content = await r.aread()
            entry = {"method": request.method, "url": str(request.url)}
            if body:
                entry["body"] = body.decode("utf-8", errors="replace")
            entry.update(encode_response(r.status_code, r.headers, content))
            self.entries.append(entry)
            self.index[key] = entry
        if entry is None:
            self.unknown.append(key)
            raise httpx.ConnectError(f"golden: keine Aufnahme für {key}", request=request)
        self.used.add(id(entry))
        return httpx.Response(entry["status"], headers=entry["headers"], content=decode_body(entry),
                              request=request)

    async def aclose(self) -> None:
        if self.live is not None:
            await self.live.aclose()


# ---------------------------------------------------------------------- running a case
class Wire:
    """Feeds lines to serve() and collects what comes back."""

    def __init__(self) -> None:
        self.q: asyncio.Queue[str] = asyncio.Queue()
        self.out: list[dict] = []
        self.got = asyncio.Event()

    async def read(self) -> str:
        return await self.q.get()

    def write(self, line: str) -> None:
        self.out.append(json.loads(line))
        self.got.set()


def expected_finals(step: list[Any]) -> dict[Any, int]:
    """id → number of final replies the step waits for (cancelled requests: none)."""
    want: dict[Any, int] = {}
    cancelled = {line["cancel"] for line in step if isinstance(line, dict) and "cancel" in line}
    for line in step:
        if isinstance(line, str):
            try:
                json.loads(line)
            except ValueError:
                want[None] = want.get(None, 0) + 1
            continue
        if "cancel" in line:
            continue
        rid = line.get("id")
        if rid in cancelled:
            continue
        want[rid] = want.get(rid, 0) + 1
    return want


def is_final(msg: dict) -> bool:
    return "result" in msg or "error" in msg


async def run_steps(steps: list[list[Any]], cassette: Cassette) -> tuple[list[list[Any]], list[list[dict]]]:
    """Run the steps of a case against a fresh in-memory bridge: (sent lines, messages) per step."""
    from ris_core import net
    from ris_core.bridge import Bridge, serve
    from ris_core.service import Navigator
    from ris_core.store import Store
    from ris_core.useragent import USER_AGENT

    net.reset()
    nav = Navigator(Store(":memory:"), http=net.make_client(USER_AGENT, inner=cassette))
    bridge = Bridge(nav)
    wire = Wire()
    task = asyncio.create_task(serve(wire.read, wire.write, bridge))
    sent: list[list[Any]] = []
    results: list[list[dict]] = []
    try:
        for step in steps:
            step = resolve(step, wire.out)
            sent.append(step)
            start = len(wire.out)
            want = expected_finals(step)
            for line in step:
                wire.q.put_nowait(line if isinstance(line, str) else json.dumps(line, ensure_ascii=False))

            async def done() -> None:
                while True:
                    got: dict[Any, int] = {}
                    for m in wire.out[start:]:
                        if is_final(m):
                            got[m.get("id")] = got.get(m.get("id"), 0) + 1
                    if all(got.get(k, 0) >= n for k, n in want.items()):
                        return
                    wire.got.clear()
                    await wire.got.wait()

            await asyncio.wait_for(done(), STEP_TIMEOUT)
            await asyncio.sleep(DRAIN)
            results.append(wire.out[start:])
    finally:
        wire.q.put_nowait("")
        await asyncio.wait_for(task, 10)
    return sent, results


def record(case: Case, http: list[dict] | None, live: bool) -> dict:
    """Run a case and return the golden file content. ``live``: fresh recording, the network
    answers everything except the case's synthetic entries; else ``http`` is replayed."""
    entries = case.http + [e for e in (http or []) if not live and not e.get("synthetic")]
    cassette = Cassette(entries, live=httpx.AsyncHTTPTransport() if live else None)
    with golden_env(), frozen_clock():
        sent, messages = asyncio.run(run_steps(case.steps, cassette))
        asyncio.run(cassette.aclose())
    if cassette.unknown:
        raise RuntimeError(f"{case.name}: Anfragen ohne Aufnahme: {cassette.unknown[:3]}")
    used = [e for e in cassette.entries if id(e) in cassette.used]
    used.sort(key=lambda e: (not e.get("prefix"), request_key(e["method"], e["url"], e.get("body"))))
    return {
        "name": case.name,
        "description": case.description,
        "ops": ops_of(sent),
        "clock": CLOCK,
        "env": ENV,
        "normalize": NORMALIZE + case.normalize,
        "steps": [dict({"send": s, "expect": [json.loads(x) for x in canonical(m, True)] if i in case.unordered else m},
                       **({"unordered": case.unordered[i]} if i in case.unordered else {}))
                  for i, (s, m) in enumerate(zip(sent, messages))],
        "http": used,
    }


def load(name: str) -> dict:
    return json.loads((GOLDEN / f"{name}.json").read_text())


def save(data: dict) -> Path:
    GOLDEN.mkdir(parents=True, exist_ok=True)
    path = GOLDEN / f"{data['name']}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    return path


def replay(data: dict) -> list[list[dict]]:
    """Messages of the Python bridge for a stored case (no network)."""
    cassette = Cassette(data["http"])
    with golden_env(data["env"]), frozen_clock(data["clock"]):
        _, out = asyncio.run(run_steps([s["send"] for s in data["steps"]], cassette))
    if cassette.unknown:
        raise AssertionError(f"Anfragen ohne Aufnahme: {cassette.unknown[:3]}")
    return out


# ---------------------------------------------------------------------- comparing
def _ops_by_id(step: dict) -> dict[Any, str]:
    return {line.get("id"): line.get("op") for line in step["send"] if isinstance(line, dict) and "op" in line}


def _blank(value: Any, parts: list[str], prefix: str | None = None) -> Any:
    if not parts:
        if prefix is not None:
            return prefix + PLACEHOLDER if isinstance(value, str) and value.startswith(prefix) else value
        return PLACEHOLDER
    head, rest = parts[0], parts[1:]
    if head == "*":
        if isinstance(value, list):
            return [_blank(v, rest, prefix) for v in value]
        if isinstance(value, dict):
            return {k: _blank(v, rest, prefix) for k, v in value.items()}
        return value
    if isinstance(value, dict) and head in value:
        return dict(value, **{head: _blank(value[head], rest, prefix)})
    if isinstance(value, list) and head.isdigit() and int(head) < len(value):
        out = list(value)
        out[int(head)] = _blank(value[int(head)], rest, prefix)
        return out
    return value


def normalized(data: dict, step: dict, messages: list[dict]) -> list[dict]:
    """Messages with the machine-dependent fields of ``normalize`` replaced. A rule applies to
    the replies of one op (``op``) or to replies without an id (``raw``: an unreadable line);
    with ``prefix`` only the rest after the prefix is replaced."""
    ops = _ops_by_id(step)
    out = []
    for m in messages:
        for rule in data["normalize"]:
            if rule.get("op") and ops.get(m.get("id")) != rule["op"]:
                continue
            if rule.get("raw") and m.get("id") is not None:
                continue
            m = _blank(m, rule["path"].split("."), rule.get("prefix"))
        out.append(m)
    return out


def canonical(messages: list[dict], unordered: bool) -> list[str]:
    """Messages as comparable strings; an unordered step compares its events as a multiset
    (the final reply stays last)."""
    out = [json.dumps(m, sort_keys=True, ensure_ascii=False) for m in messages]
    if unordered:
        finals = [x for x, m in zip(out, messages) if is_final(m)]
        out = sorted(x for x, m in zip(out, messages) if not is_final(m)) + finals
    return out
