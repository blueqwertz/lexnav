#!/usr/bin/env python3
"""Load test for the web server (plan W.3): N simulated users against a real ris_core.web server
(uvicorn, WebSocket), sources replaced by a fake that records concurrency and request rate.

    uv run python scripts/loadtest_web.py [--users 50] [--ops 3] [--rate 5] [--parallel 4]

Passes (exit 0) if per source the peak of parallel requests stays <= the limit and no
1-second window has more requests than the rate limit.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path

import httpx
import uvicorn
import websockets

from ris_core.net import source_of

QUERIES = ["§ {n} ABGB", "findok umsatzsteuer {n}", "eur-lex datenschutz {n}", "rv {n} xxvii"]


class FakeSources(httpx.AsyncBaseTransport):
    def __init__(self, latency: float = 0.85):
        self.latency = latency
        self.in_flight: dict[str, int] = defaultdict(int)
        self.peak: dict[str, int] = defaultdict(int)
        self.stamps: dict[str, list[float]] = defaultdict(list)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        h = source_of(request.url.host)
        self.in_flight[h] += 1
        self.peak[h] = max(self.peak[h], self.in_flight[h])
        self.stamps[h].append(time.monotonic())
        try:
            await asyncio.sleep(self.latency)
        finally:
            self.in_flight[h] -= 1
        return httpx.Response(200, json={})

    def max_per_second(self, host: str) -> int:
        ts = self.stamps[host]
        return max((sum(1 for u in ts if t <= u < t + 1.0) for t in ts), default=0)


async def user(port: int, n: int, ops: int) -> int:
    ok = 0
    async with websockets.connect(f"ws://127.0.0.1:{port}/rpc", origin=f"http://127.0.0.1:{port}") as ws:
        for i in range(ops):
            q = QUERIES[(n + i) % len(QUERIES)].format(n=1 + (n * 7 + i) % 40)
            await ws.send(json.dumps(dict(id=i, op="search", data=dict(text=q, ai=False))))
            while True:
                m = json.loads(await ws.recv())
                if m.get("id") == i and ("result" in m or "error" in m):
                    ok += "result" in m
                    break
    return ok


async def run(users: int = 50, ops: int = 3, rate: float = 5.0, parallel: int = 4, log=print) -> dict:
    from ris_core import net, web
    net.reset()
    fake = FakeSources()
    tmp = tempfile.TemporaryDirectory(prefix="lexnav-load-")
    cfg = web.Config(data_dir=Path(tmp.name), host_rate=rate, host_parallel=parallel,
                     limit_anon_day=10_000, max_connections=users + 10, max_connections_per_ip=users + 10)
    app = web.create_app(cfg, inner_transport=fake)
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error", lifespan="on"))
    task = asyncio.create_task(srv.serve())
    while not srv.started:
        await asyncio.sleep(0.02)
    port = srv.servers[0].sockets[0].getsockname()[1]
    t0 = time.monotonic()
    done = await asyncio.gather(*(user(port, n, ops) for n in range(users)))
    secs = time.monotonic() - t0
    srv.should_exit = True
    await task
    tmp.cleanup()
    res = dict(users=users, ops=users * ops, answered=sum(done), seconds=round(secs, 1), sources={})
    for h in sorted(fake.stamps):
        res["sources"][h] = dict(requests=len(fake.stamps[h]), peak_parallel=fake.peak[h],
                               max_per_second=fake.max_per_second(h))
    res["ok"] = all(v["peak_parallel"] <= parallel and v["max_per_second"] <= rate
                    for v in res["sources"].values()) and set(res["sources"]) == {"RIS", "Findok", "EUR-Lex", "Parlament"}
    res["ok"] = res["ok"] and res["answered"] == res["ops"]
    log(json.dumps(res, indent=2))
    return res


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--users", type=int, default=50)
    ap.add_argument("--ops", type=int, default=3)
    ap.add_argument("--rate", type=float, default=5.0)
    ap.add_argument("--parallel", type=int, default=4)
    a = ap.parse_args()
    sys.exit(0 if asyncio.run(run(a.users, a.ops, a.rate, a.parallel))["ok"] else 1)
