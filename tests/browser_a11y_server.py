"""Isolated LexNav server with passkey invitations and canned upstream data for the a11y/performance run."""

import socket
import sys
from pathlib import Path

import uvicorn

from browser_outage_server import WEB, upstream
from ris_core.web import Config, create_app

if __name__ == "__main__":
    data = Path(sys.argv[1])
    if not (WEB / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=WEB, account_origin=origin, passkey_rp_id="localhost"),
                         inner_transport=upstream(data / "findok-down"))
        accounts = app.state.accounts
        accounts.open()
        try:
            for profile in ("mobil", "desktop"):
                for scheme in ("light", "dark"):
                    name = f"{profile}-{scheme}"
                    invite = accounts.passkeys.issue_link("invite", f"{name}@example.invalid", minutes=10)
                    (data / f"{name}.invite").write_text(invite)
        finally:
            accounts.db.close()
        print(origin, flush=True)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning"))
        server.run(sockets=[listener])
