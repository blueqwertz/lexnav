"""Isolated LexNav server for the Free/Pro acceptance run (LEX-58): Free/Pro cut on, passkey
invitations, canned upstream data and a fake payment server (``POST /_fake/payments``) that signs
webhooks for a purchase/renewal/cancellation and sends them to the real ``/billing/webhook``."""

import json
import socket
import sys
import time
from pathlib import Path

import httpx
import uvicorn
from starlette.responses import JSONResponse
from starlette.routing import Route

from browser_outage_server import WEB, upstream
from ris_core.licensing import sign
from ris_core.web import Config, create_app

SECRET = "fixture-secret-not-real"

if __name__ == "__main__":
    data = Path(sys.argv[1])
    if not (WEB / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=WEB, account_origin=origin, passkey_rp_id="localhost",
                                billing_secret=SECRET, pro_enforce=True),
                         inner_transport=upstream(data / "findok-down"))
        accounts = app.state.accounts
        accounts.open()
        try:
            for name in ("mobil", "desktop"):
                (data / f"{name}.invite").write_text(
                    accounts.passkeys.issue_link("invite", f"{name}@example.invalid", minutes=10))
        finally:
            accounts.db.close()
        counter = [0]

        async def fake_payments(request):
            order = await request.json()
            row = accounts.db.execute("SELECT id FROM accounts WHERE email = ?", (order["email"],)).fetchone()
            if row is None:
                return JSONResponse({"error": "unknown"}, 404)
            counter[0] += 1
            now = int(time.time())
            body = json.dumps(dict(event_id=f"fake_{counter[0]}", type=order["type"], account=row["id"],
                                   occurred_at=now, period_end=now + int(order["days"]) * 86400)).encode()
            async with httpx.AsyncClient() as client:
                r = await client.post(f"{origin}/billing/webhook", content=body, headers={
                    "LexNav-Signature": sign(SECRET, body, now), "content-type": "application/json"})
            return JSONResponse(r.json(), r.status_code)

        # registered before the static mount, after the app's own routes
        app.router.routes.insert(0, Route("/_fake/payments", fake_payments, methods=["POST"]))
        print(origin, flush=True)
        uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning")).run(sockets=[listener])
