import json
import os
import shutil
import subprocess
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import pytest

PROBE = Path(__file__).resolve().parents[1] / "ops" / "probe.sh"


@contextmanager
def serve(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


@pytest.mark.skipif(
    any(shutil.which(command) is None for command in ("bash", "curl", "flock", "jq")),
    reason="ops/probe.sh requires bash, curl, flock and jq",
)
def test_probe_delivers_outage_and_recovery_once(tmp_path):
    healthy = True
    receiver_status = 204
    received = []

    class Health(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if healthy else 503)
            self.end_headers()
            self.wfile.write(b'{"ok":true}' if healthy else b'{"ok":false}')

    class Webhook(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if receiver_status == 204:
                received.append(payload)
            self.send_response(receiver_status)
            if receiver_status == 302:
                self.send_header("Location", "/other")
            self.end_headers()

    state = tmp_path / "status"
    with serve(Health) as health_url, serve(Webhook) as webhook_url:
        env = {
            **os.environ,
            "NO_PROXY": "127.0.0.1",
            "no_proxy": "127.0.0.1",
            "LEXNAV_HEALTH_URL": f"{health_url}/health",
            "LEXNAV_ALERT_URL": f"{webhook_url}/alerts",
            "LEXNAV_ALERT_STATE": str(state),
        }

        def probe():
            return subprocess.run(
                ["bash", PROBE], env=env, capture_output=True, text=True, timeout=20
            )

        assert probe().returncode == 0
        assert not received

        healthy = False
        receiver_status = 302
        rejected = probe()
        assert rejected.returncode != 0
        assert "HTTP 302" in rejected.stderr
        assert not state.exists()

        receiver_status = 204
        assert probe().returncode == 1
        assert state.read_text() == "down\n"
        assert probe().returncode == 1
        assert received == [{"status": "down"}]

        healthy = True
        assert probe().returncode == 0
        assert state.read_text() == "up\n"
        assert probe().returncode == 0
        assert received == [{"status": "down"}, {"status": "up"}]
