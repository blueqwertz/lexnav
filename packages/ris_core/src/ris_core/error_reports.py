"""Content-free error counts and the private preview's operations view."""

from __future__ import annotations

import base64
import logging
import os
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import date
from html import escape
from tempfile import NamedTemporaryFile

from starlette.responses import Response

from .accounts import page
from .bridge import VERSION

log = logging.getLogger(__name__)
DAY = 86400
EPOCH = date(1970, 1, 1).toordinal()
RETENTION_DAYS = 14
BROWSER_EVENTS = {
    "browser_exception": "Browser",
    "browser_rejection": "Browser",
}
EVENTS = {
    **BROWSER_EVENTS,
    "server_http_error": "HTTP",
    "server_rpc_error": "WebSocket-RPC",
}


class ErrorReports:
    def __init__(self, data_dir, clock=time.time):
        self.path = data_dir / "error-reports.db"
        self.password_path = data_dir / "error-reports-password"
        self.clock = clock

    def password(self):
        try:
            return self.password_path.read_bytes().strip()
        except FileNotFoundError:
            pass
        # Publish a complete owner-only credential, even when two processes start together.
        with NamedTemporaryFile(dir=self.password_path.parent, delete=False) as temporary:
            temporary.write(secrets.token_urlsafe(32).encode("ascii") + b"\n")
        try:
            os.link(temporary.name, self.password_path)
        except FileExistsError:
            pass
        finally:
            os.unlink(temporary.name)
        return self.password_path.read_bytes().strip()

    def connect(self):
        self.path.touch(mode=0o600, exist_ok=True)
        return closing(sqlite3.connect(self.path, timeout=0.1))

    def cutoff(self):
        return int(self.clock() // DAY) - RETENTION_DAYS + 1

    def prune(self):
        try:
            with self.connect() as db, db:
                db.execute("PRAGMA secure_delete = ON")
                db.execute("""
                    CREATE TABLE IF NOT EXISTS reports (
                        day INTEGER NOT NULL, event TEXT NOT NULL, component TEXT NOT NULL,
                        version TEXT NOT NULL, count INTEGER NOT NULL,
                        PRIMARY KEY (day, event, version)
                    )
                """)
                db.execute("DELETE FROM reports WHERE day < ?", (self.cutoff(),))
        except (OSError, sqlite3.Error):
            log.warning("Fehlerberichte konnten nicht bereinigt werden")

    def record(self, event):
        try:
            with self.connect() as db, db:
                db.execute("""
                    INSERT INTO reports (day, event, component, version, count)
                    VALUES (?, ?, ?, ?, 1)
                    ON CONFLICT (day, event, version) DO UPDATE SET count = count + 1
                """, (int(self.clock() // DAY), event, EVENTS[event], VERSION))
        except (OSError, sqlite3.Error):
            # Failed reports are dropped. The application path does not depend on the store.
            return

    async def dashboard(self, request):
        try:
            password = self.password()
        except OSError:
            return page("Fehlerberichte vorübergehend nicht verfügbar", "", 503)
        expected = b"Basic " + base64.b64encode(b"lexnav:" + password)
        supplied = request.headers.get("authorization", "").encode("latin-1")
        if not password or not secrets.compare_digest(supplied, expected):
            return Response(status_code=401, headers={
                "WWW-Authenticate": 'Basic realm="LexNav Betrieb"',
                "Cache-Control": "no-store",
            })
        try:
            uri = self.path.absolute().as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=0.1)) as db:
                rows = db.execute("""
                    SELECT day, event, component, version, count
                    FROM reports WHERE day >= ? ORDER BY day DESC, event, version
                """, (self.cutoff(),)).fetchall()
        except (OSError, sqlite3.Error):
            return page("Fehlerberichte vorübergehend nicht verfügbar", "", 503)
        if not rows:
            content = "<p>Im Aufbewahrungszeitraum liegen keine Berichte vor.</p>"
        else:
            entries = "".join(
                f"<tr><td>{date.fromordinal(day + EPOCH)}</td>"
                f"<td>{escape(event)}</td><td>{escape(component)}</td>"
                f"<td>{escape(version)}</td><td>{count}</td></tr>"
                for day, event, component, version, count in rows
            )
            content = (
                "<table><caption>Fehlerberichte pro Tag</caption><thead><tr>"
                "<th>Tag (UTC)</th><th>Ereignis</th><th>Komponente</th>"
                "<th>Serverversion</th><th>Anzahl</th></tr></thead><tbody>"
                f"{entries}</tbody></table>"
            )
        return page("Fehlerberichte · Betrieb", content)
