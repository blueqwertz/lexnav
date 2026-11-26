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
    BETA = dict(tier="pro", beta=True, pro_until=None, canceled=False)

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
                canceled INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY, received INTEGER NOT NULL
            );
        """)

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
        if row and self.clock() < row["period_end"] + self.grace:
            return dict(tier="pro", beta=False, pro_until=row["period_end"],
                        canceled=bool(row["canceled"]))
        return dict(tier="free", beta=False, pro_until=row["period_end"] if row else None,
                    canceled=bool(row["canceled"]) if row else False)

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
            self.db.execute("""
                INSERT INTO entitlements (account, period_end, canceled, updated) VALUES (?, ?, ?, ?)
                ON CONFLICT (account) DO UPDATE SET period_end = excluded.period_end,
                    canceled = excluded.canceled, updated = excluded.updated
            """, (account, end, canceled, at))
        return "applied"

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
