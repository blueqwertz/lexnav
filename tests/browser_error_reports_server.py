"""Isolated LexNav server with private passkey invitations and a controlled HTTP failure."""

import socket
import sys
from pathlib import Path

import uvicorn
from starlette.routing import Route

from ris_core.web import Config, create_app


async def synthetic_error(request):
    raise RuntimeError(request.query_params["private"])


if __name__ == "__main__":
    data = Path(sys.argv[1])
    web = Path(__file__).resolve().parents[1] / "apps" / "desktop" / "dist" / "web"
    if not (web / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=web, account_origin=origin,
                                passkey_rp_id="localhost", error_reports=True))
        app.router.routes.insert(0, Route("/synthetic-error", synthetic_error))
        accounts = app.state.accounts
        accounts.open()
        try:
            for profile in ("mobil", "desktop"):
                invite = accounts.passkeys.issue_link("invite", f"{profile}@example.invalid", minutes=10)
                (data / f"{profile}.invite").write_text(invite)
        finally:
            accounts.db.close()
        print(origin, flush=True)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning"))
        server.run(sockets=[listener])
