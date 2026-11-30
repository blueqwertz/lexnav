"""Isolated LexNav server for the restore drill; optional invitations for synthetic accounts."""

import socket
import sys
from pathlib import Path

import uvicorn

from ris_core.web import Config, create_app

if __name__ == "__main__":
    data = Path(sys.argv[1])
    emails = sys.argv[2:]
    web = Path(__file__).resolve().parents[1] / "apps" / "desktop" / "dist" / "web"
    if not (web / "index.html").is_file():
        sys.exit("Web-Build fehlt. Zuerst pnpm build:web ausführen.")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://localhost:{listener.getsockname()[1]}"
        app = create_app(Config(data_dir=data, web_dir=web, account_origin=origin, passkey_rp_id="localhost"))
        if emails:
            accounts = app.state.accounts
            accounts.open()
            try:
                for index, email in enumerate(emails):
                    invite = accounts.passkeys.issue_link("invite", email, minutes=10)
                    (data / f"{index}.invite").write_text(invite)
            finally:
                accounts.db.close()
        print(origin, flush=True)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="warning"))
        server.run(sockets=[listener])
