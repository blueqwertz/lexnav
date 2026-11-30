import configparser
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CONF = ROOT / "ops" / "preview" / "journald-lexnav.conf"
DEPLOY = ROOT / "scripts" / "deploy-preview.sh"
RETENTION_DAYS = 30


def test_journald_dropin_sets_retention_limit():
    cp = configparser.ConfigParser(interpolation=None)
    cp.optionxform = str
    cp.read(CONF)
    assert cp["Journal"]["MaxRetentionSec"] == f"{RETENTION_DAYS}day"
    # journald deletes whole archived files only; weekly rotation bounds the
    # real retention to 30 days + 1 week.
    assert cp["Journal"]["MaxFileSec"] == "1week"
    assert set(cp["Journal"]) == {"MaxRetentionSec", "MaxFileSec"}


def test_deploy_installs_and_verifies_dropin_after_syslog_defaults():
    text = DEPLOY.read_text()
    assert "ops/preview/journald-lexnav.conf" in text
    # "zz-" sorts after /usr/lib/systemd/journald.conf.d/*.conf
    assert "journald.conf.d/zz-lexnav-retention.conf" in text
    assert re.search(r"^configure_journal_retention$", text, re.M)
    assert "MaxRetentionSec=30day" in text
    subprocess.run(["bash", "-n", str(DEPLOY)], check=True)


@pytest.mark.skipif(shutil.which("systemd-analyze") is None, reason="needs systemd-analyze")
def test_effective_config_resolves_to_30_days(tmp_path):
    root = tmp_path / "etc" / "systemd" / "journald.conf.d"
    root.mkdir(parents=True)
    (root / "zz-lexnav-retention.conf").write_text(CONF.read_text())
    out = subprocess.run(
        ["systemd-analyze", "--root", str(tmp_path), "cat-config", "systemd/journald.conf"],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        pytest.skip("systemd-analyze --root cat-config unsupported")
    assert "MaxRetentionSec=30day" in out.stdout
    assert "MaxFileSec=1week" in out.stdout
