"""Isolated LexNav server with passkey invitation, synthetic upstreams and controlled failures.

Logs go to stderr at INFO level (including the net logger) so the browser test can
inspect everything the service would write to the journal.
"""

import logging
import socket
import sys
from pathlib import Path

import httpx
import uvicorn
from starlette.routing import Route

from browser_outage_server import WEB, upstream
from ris_core import bridge, net
from ris_core.web import Config, create_app

RPC_MARKER = "lex37-rpc-fehler"


async def synthetic_error(request):
    raise RuntimeError(request.query_params["private"])


if __name__ == "__main__":
    data = Path(sys.argv[1])
    if not (WEB / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    logging.basicConfig(level="INFO", format="%(asctime)s %(name)s %(levelname)s %(message)s",
                        stream=sys.stderr)
    logging.getLogger("ris_core.net").setLevel(logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    findok_down = data / "findok-down"
    base = upstream(findok_down)

    def reply(request: httpx.Request) -> httpx.Response:
        if request.url.host == "data.bka.gv.at":
            raise httpx.ConnectError("Quellenfehler lex37 " + str(request.url), request=request)
        try:
            return base.handler(request)
        except AssertionError:      # source the shared fixture does not simulate
            return httpx.Response(404)

    original = bridge.Bridge.dispatch

    async def dispatch(self, op, data_, emit):
        if isinstance(data_, dict) and data_.get("text") == RPC_MARKER:
            raise RuntimeError("Ausnahme mit Suchbegriff " + RPC_MARKER)
        return await original(self, op, data_, emit)

    bridge.Bridge.dispatch = dispatch
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=WEB, account_origin=origin,
                                passkey_rp_id="localhost"),
                         inner_transport=httpx.MockTransport(reply))
        app.router.routes.insert(0, Route("/synthetic-error", synthetic_error))
        accounts = app.state.accounts
        accounts.open()
        try:
            invite = accounts.passkeys.issue_link("invite", "lexnav-logs-lex37@example.invalid", minutes=10)
            (data / "konto.invite").write_text(invite)
        finally:
            accounts.db.close()
        print(origin, flush=True)
        uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning")).run(sockets=[listener])
