"""Pro status per account on the server (launch plan 3.2, docs/PRICING.md).

The Free/Pro cut is declared once for the UI in ``apps/desktop/src/shared/features.ts``; this
module enforces the same cut on the server (``PRO_OPS``, ``PRO_KINDS``, kept in step by
tests/test_licensing.py). Pro status comes only from signed billing webhooks (purchase, renewal,
cancellation) – never from the browser.

Webhook (``POST /billing/webhook``, JSON): ``{"event_id", "type", "account", "occurred_at",
"period_end"}`` with ``type`` ∈ ``purchase | renewal | cancellation`` and header
``LexNav-Signature: t=<unix>,h1=<hex HMAC-SHA256 of "<t>.<body>" with the shared secret>``.
The secret comes from ``LEXNAV_BILLING_SECRET``. The schema is provider-neutral; a thin adapter
maps the real provider's events onto it (not part of this step: no provider account yet).

Pro until ``period_end`` plus a grace period (``LEXNAV_PRO_GRACE_DAYS``, default 3); a
cancellation keeps Pro until then. Without ``LEXNAV_PRO_ENFORCE=1`` the cut is off and every
visitor keeps all functions (beta, docs/PRICING.md "Web").

Internal setter (no public route): ``Licenses.grant`` / ``revoke`` and the admin command
``python -m ris_core.licensing {grant-pro|grant-trial|revoke|show} <account> [--days N]
[--data-dir DIR]`` (default data dir: ``LEXNAV_DATA_DIR``). A trial is Pro for 14 days without
grace, once per account; a later purchase replaces it. Same table the webhook writes to.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import sqlite3
import time
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.routing import Route

EVENTS = ("purchase", "renewal", "cancellation")
SIGNATURE = "lexnav-signature"
TOLERANCE = 300           # seconds a signed timestamp stays valid (replay window)
MAX_BODY = 4096
ACCOUNT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
EVENT_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")

# Server-side Pro cut (same as features.ts). Reading and removing stay free: nothing is lost
# when a plan ends, only extending/editing needs Pro.
PRO_OPS = frozenset({
    "norm_version", "norm_diff", "law_at", "judikatur", "watch_add", "watch_toggle",
    "watch_check", "watch_seen", "marks_add", "project_add_current", "item_copy", "item_move",
})
PRO_PROJECT_OPS = frozenset({"new"})
PRO_KINDS = frozenset({"findok", "eu"})

MSG_PRO = "Das ist eine Pro-Funktion. Im Free-Modus bleiben Suchen, Lesen und deine Markierungen sichtbar."


class ProRequired(Exception):
    pass


def sign(secret: str, body: bytes, at: int) -> str:
    mac = hmac.new(secret.encode(), f"{at}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={at},h1={mac}"


class Licenses:
    BETA = dict(tier="pro", beta=True, pro_until=None, canceled=False, trial=False)
    TRIAL_DAYS = 14

    def __init__(self, path: Path, *, secret: str = "", enforce: bool = False,
                 grace_days: int = 3, clock=time.time):
        self.path, self.secret, self.enforce = path, secret, enforce
        self.grace, self.clock = grace_days * 86400, clock
        self.db: sqlite3.Connection | None = None

    def open(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS entitlements (
                account TEXT PRIMARY KEY, period_end INTEGER NOT NULL,
                canceled INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
                trial INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY, received INTEGER NOT NULL
            );
        """)
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(entitlements)")}
        if "trial" not in cols:     # migration of databases from before trials
            self.db.execute("ALTER TABLE entitlements ADD COLUMN trial INTEGER NOT NULL DEFAULT 0")
            self.db.commit()

    def close(self) -> None:
        if self.db is not None:
            self.db.close()
            self.db = None

    # ---------------------------------------------------------------- status
    def plan(self, account: str | None) -> dict:
        """{tier: free|pro, beta, pro_until, canceled} for an account (None: guest)."""
        if not self.enforce:
            return dict(self.BETA)
        row = (self.db.execute("SELECT * FROM entitlements WHERE account = ?", (account,)).fetchone()
               if account and self.db else None)
        trial = bool(row and row["trial"])
        grace = 0 if trial else self.grace          # a trial just ends, no grace
        if row and self.clock() < row["period_end"] + grace:
            return dict(tier="pro", beta=False, pro_until=row["period_end"],
                        canceled=bool(row["canceled"]), trial=trial)
        return dict(tier="free", beta=False, pro_until=row["period_end"] if row else None,
                    canceled=bool(row["canceled"]) if row else False, trial=False)

    def is_pro(self, account: str | None) -> bool:
        return self.plan(account)["tier"] == "pro"

    def check(self, account: str | None, op: str, data: dict) -> None:
        """Raise ProRequired when a Free visitor asks for a Pro operation."""
        if self.is_pro(account):
            return
        if op in PRO_OPS or (op == "projects" and data.get("op") in PRO_PROJECT_OPS):
            raise ProRequired(MSG_PRO)

    # ---------------------------------------------------------------- webhook
    def verify(self, header: str, body: bytes) -> bool:
        if not self.secret:
            return False
        parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
        try:
            at = int(parts.get("t", ""))
        except ValueError:
            return False
        if abs(self.clock() - at) > TOLERANCE:
            return False
        expected = sign(self.secret, body, at).split("h1=")[1]
        return hmac.compare_digest(expected, parts.get("h1", ""))

    def apply(self, event: dict) -> str:
        """Apply one verified event. Returns "applied" or "duplicate"; raises ValueError."""
        eid, kind, account = event.get("event_id"), event.get("type"), event.get("account")
        at, end = event.get("occurred_at"), event.get("period_end")
        if (not isinstance(eid, str) or not EVENT_ID.match(eid) or kind not in EVENTS
                or not isinstance(account, str) or not ACCOUNT_ID.match(account)
                or type(at) is not int or type(end) is not int or end < 0):
            raise ValueError("ungültiges Ereignis")
        with self.db:
            if self.db.execute("SELECT 1 FROM events WHERE id = ?", (eid,)).fetchone():
                return "duplicate"
            self.db.execute("INSERT INTO events VALUES (?, ?)", (eid, int(self.clock())))
            row = self.db.execute("SELECT * FROM entitlements WHERE account = ?", (account,)).fetchone()
            if row and at < row["updated"]:
                return "applied"    # older than what we already know: remember the id only
            if kind == "cancellation":
                # Pro stays until the paid period ends; the period never shrinks.
                end = max(end, row["period_end"]) if row else end
            canceled = 1 if kind == "cancellation" else 0
            if kind == "cancellation" and row and row["trial"]:
                return "applied"    # a trial has no subscription to cancel
            self.db.execute("""
                INSERT INTO entitlements (account, period_end, canceled, updated, trial)
                VALUES (?, ?, ?, ?, 0)
                ON CONFLICT (account) DO UPDATE SET period_end = excluded.period_end,
                    canceled = excluded.canceled, updated = excluded.updated, trial = 0
            """, (account, end, canceled, at))
        return "applied"

    # ------------------------------------------------------- internal setter
    def grant(self, account: str, *, trial: bool = False, days: int | None = None) -> dict:
        """Give an account Pro (``days`` from now; default 30, trial 14). Not reachable from
        the network. A trial is refused if the account ever had a plan (once per account)."""
        if not ACCOUNT_ID.match(account):
            raise ValueError("ungültige Konto-Kennung")
        now = int(self.clock())
        days = days if days is not None else (self.TRIAL_DAYS if trial else 30)
        if days <= 0:
            raise ValueError("Tage müssen positiv sein")
        with self.db:
            row = self.db.execute("SELECT 1 FROM entitlements WHERE account = ?", (account,)).fetchone()
            if trial and row:
                raise ValueError("Testphase schon genutzt oder Konto hat bereits einen Plan")
            self.db.execute("""
                INSERT INTO entitlements (account, period_end, canceled, updated, trial)
                VALUES (?, ?, 0, ?, ?)
                ON CONFLICT (account) DO UPDATE SET period_end = excluded.period_end,
                    canceled = 0, updated = excluded.updated, trial = excluded.trial
            """, (account, now + days * 86400, now, int(trial)))
        return self.plan(account) if self.enforce else self._row_plan(account)

    def revoke(self, account: str) -> None:
        """Back to Free right away (no grace). Data stays; the row keeps the trial as used."""
        now = int(self.clock())
        with self.db:
            self.db.execute("UPDATE entitlements SET period_end = ?, canceled = 1, trial = 1, "
                            "updated = ? WHERE account = ?", (now - self.grace, now, account))

    def _row_plan(self, account: str) -> dict:
        enforce, self.enforce = self.enforce, True
        try:
            return self.plan(account)
        finally:
            self.enforce = enforce

    async def webhook(self, request):
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_BODY:
                return JSONResponse({"error": "too_large"}, 413)
        if not self.verify(request.headers.get(SIGNATURE, ""), bytes(body)):
            return JSONResponse({"error": "bad_signature"}, 401)
        try:
            event = json.loads(body)
            if not isinstance(event, dict):
                raise ValueError
            result = self.apply(event)
        except ValueError:
            return JSONResponse({"error": "invalid_event"}, 400)
        return JSONResponse({"status": result})

    def routes(self):
        return [Route("/billing/webhook", self.webhook, methods=["POST"])] if self.secret else []


def main(argv: list[str] | None = None) -> int:
    import argparse
    import os
    ap = argparse.ArgumentParser(prog="python -m ris_core.licensing",
                                 description="Pro-Status je Konto setzen (intern, ohne Zahlungsanbieter).")
    ap.add_argument("command", choices=("grant-pro", "grant-trial", "revoke", "show"))
    ap.add_argument("account")
    ap.add_argument("--days", type=int)
    ap.add_argument("--data-dir", default=os.environ.get("LEXNAV_DATA_DIR", ""))
    args = ap.parse_args(argv)
    if not args.data_dir:
        ap.error("--data-dir oder LEXNAV_DATA_DIR fehlt")
    lic = Licenses(Path(args.data_dir) / "billing.db", enforce=True,
                   grace_days=int(os.environ.get("LEXNAV_PRO_GRACE_DAYS", "3")))
    lic.open()
    try:
        if args.command == "revoke":
            lic.revoke(args.account)
        elif args.command != "show":
            lic.grant(args.account, trial=args.command == "grant-trial", days=args.days)
        print(json.dumps(lic.plan(args.account)))
    except ValueError as e:
        print(f"Fehler: {e}")
        return 1
    finally:
        lic.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
