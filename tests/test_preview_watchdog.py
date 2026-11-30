import os
import shutil
import subprocess
from pathlib import Path

import pytest

from test_preview_probe import serve
from http.server import BaseHTTPRequestHandler

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preview-watchdog.sh"

pytestmark = pytest.mark.skipif(
    any(shutil.which(c) is None for c in ("bash", "curl", "flock", "jq")),
    reason="watchdog requires bash, curl, flock and jq",
)


def run(env, *args):
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        env={**os.environ, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1", **env},
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_watchdog_restarts_stopped_service_and_reports(tmp_path):
    up = False
    restarts = tmp_path / "restarts"

    class Health(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if up else 503)
            self.end_headers()
            self.wfile.write(b'{"ok":true}' if up else b'{"ok":false}')

        def log_message(self, *args):
            pass

    with serve(Health) as base:
        env = {
            "LEXNAV_WATCHDOG_URL": f"{base}/health",
            "LEXNAV_WATCHDOG_CHECKS": "2",
            "LEXNAV_WATCHDOG_CHECK_DELAY": "0",
            "LEXNAV_WATCHDOG_RECOVERY_WAIT": "2",
            "LEXNAV_WATCHDOG_RESTART_CMD": f"echo x >> {restarts}",
        }
        # Service stopped and the restart command does not help: failed, exit 1.
        failed = run({**env, "LEXNAV_WATCHDOG_RESTARTS": "1"})
        assert failed.returncode == 1
        assert "event=outage result=failed attempts=1" in failed.stdout
        assert restarts.read_text().count("x") == 1

        # Healthy: quiet, no restart.
        up = True
        healthy = run(env)
        assert healthy.returncode == 0 and healthy.stdout == ""
        assert restarts.read_text().count("x") == 1

        # Deploy lock held: no restart even though unhealthy.
        up = False
        lock = tmp_path / "deploy.lock"
        lock.write_text("")
        holder = subprocess.Popen(["flock", str(lock), "sleep", "5"])
        try:
            import time

            time.sleep(0.5)
            skipped = run({**env, "LEXNAV_WATCHDOG_LOCK": str(lock)})
            assert skipped.returncode == 0
            assert "event=skipped reason=deploy" in skipped.stdout
        finally:
            holder.kill()
            holder.wait()
        assert restarts.read_text().count("x") == 1


def test_watchdog_recovers_after_restart(tmp_path):
    flag = tmp_path / "up"

    class Health(BaseHTTPRequestHandler):
        def do_GET(self):
            ok = flag.exists()
            self.send_response(200 if ok else 503)
            self.end_headers()
            self.wfile.write(b'{"ok":true}' if ok else b'{"ok":false}')

        def log_message(self, *args):
            pass

    with serve(Health) as base:
        result = run(
            {
                "LEXNAV_WATCHDOG_URL": f"{base}/health",
                "LEXNAV_WATCHDOG_CHECKS": "2",
                "LEXNAV_WATCHDOG_CHECK_DELAY": "0",
                "LEXNAV_WATCHDOG_RESTART_CMD": f"touch {flag}",
            }
        )
    assert result.returncode == 0
    assert result.stdout.strip() == "lexnav-watchdog event=outage result=recovered attempts=1"


def test_watchdog_report_filters_outages(tmp_path):
    fake = tmp_path / "journalctl"
    fake.write_text(
        "#!/bin/sh\n"
        "echo '2026-11-27T10:00:00+0000 h x[1]: lexnav-watchdog event=outage result=recovered attempts=1'\n"
        "echo '2026-11-27T11:00:00+0000 h x[1]: lexnav-watchdog event=outage result=failed attempts=2'\n"
        "echo '2026-11-27T11:01:00+0000 h x[1]: lexnav-watchdog event=skipped reason=deploy'\n"
    )
    fake.chmod(0o755)
    out = run({"LEXNAV_WATCHDOG_JOURNALCTL": str(fake)}, "report")
    assert out.returncode == 0
    assert "Ausfaelle: 2, davon nicht behoben: 1" in out.stdout
    assert "skipped" not in out.stdout
    empty = tmp_path / "empty"
    empty.write_text("#!/bin/sh\n")
    empty.chmod(0o755)
    assert "Keine Ausfaelle" in run({"LEXNAV_WATCHDOG_JOURNALCTL": str(empty)}, "report").stdout
