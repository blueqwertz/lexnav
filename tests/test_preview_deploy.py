import os
import shlex
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SERVICE = "lexnav-preview.service"
SHA = "a" * 40


@pytest.fixture
def deployment(tmp_path):
    # Use the real deployment script against an isolated systemd configuration.
    units = tmp_path / "systemd"
    dropins = units / f"{SERVICE}.d"
    dropins.mkdir(parents=True)
    script = tmp_path / "deploy-preview.sh"
    script.write_text(
        (REPO / "scripts/deploy-preview.sh").read_text().replace(
            "system_units=/etc/systemd/system", f"system_units={shlex.quote(str(units))}"
        ).replace(
            "legacy_patch=/etc/lexnav-preview/search-read",
            f"legacy_patch={shlex.quote(str(tmp_path / 'legacy-patch'))}",
        )
    )
    release = tmp_path / ".local/share/lexnav-preview/releases" / SHA
    (release / ".venv/bin").mkdir(parents=True)
    python = release / ".venv/bin/python"
    python.touch(mode=0o755)
    web = release / "apps/desktop/dist/web"
    web.mkdir(parents=True)
    (web / "index.html").write_text("<html></html>")
    (release / ".build-complete").touch()
    template = (REPO / "ops/preview" / SERVICE).read_text()
    (release / "ops/preview").mkdir(parents=True)
    (release / "ops/preview" / SERVICE).write_text(template)

    stubs = tmp_path / "stubs.sh"
    stubs.write_text(
        """
        git() {
            case "${*:3}" in
                'rev-parse --show-toplevel') echo "$TEST_REPO" ;;
                'rev-parse --verify --end-of-options '*) echo "$TEST_SHA" ;;
                *) return 1 ;;
            esac
        }
        id() { echo ubuntu; }
        getent() { echo "ubuntu:x:1000:1000::${TEST_HOME}:/bin/bash"; }
        sudo() { shift; "$@"; }
        systemctl() {
            case "$*" in
                'show lexnav-preview.service -p User --value') echo ubuntu ;;
                'show lexnav-preview.service -p WorkingDirectory --value') echo "$TEST_RELEASE" ;;
                'is-active --quiet lexnav-preview.service'|'daemon-reload') return 0 ;;
                'restart lexnav-preview.service') echo restarted >> "$TEST_HOME/restarts" ;;
                *) return 1 ;;
            esac
        }
        curl() {
            if [[ ${TEST_FAIL_HEALTH:-} == 1 ]] && ! cmp -s "$TEST_UNIT" "$TEST_HOME/legacy-unit"; then
                return 22
            fi
            echo '{"ok":true}'
        }
        sleep() { :; }
        """
    )
    unit = units / SERVICE
    env = {
        **os.environ,
        "BASH_ENV": str(stubs),
        "TEST_HOME": str(tmp_path),
        "TEST_REPO": str(REPO),
        "TEST_SHA": SHA,
        "TEST_RELEASE": str(release),
        "TEST_UNIT": str(unit),
    }

    def deploy(*, fail_health=False):
        return subprocess.run(
            ["bash", script, SHA],
            env={**env, "TEST_FAIL_HEALTH": str(int(fail_health))},
            capture_output=True,
            text=True,
            timeout=10,
        )

    return deploy, unit, dropins, release, template


def test_deploys_base_unit_when_only_it_changed(deployment, tmp_path):
    deploy, unit, dropins, release, template = deployment
    (release / "ops/preview" / SERVICE).unlink()
    first = deploy()
    assert first.returncode == 0, first.stderr
    assert unit.read_text() == template
    assert f'ExecStart="{release}/.venv/bin/python" -m ris_core.web\n' in (
        dropins / "release.conf"
    ).read_text()
    assert "Environment=PYTHONDONTWRITEBYTECODE=1\n" in (dropins / "preview.conf").read_text()

    # Only the installed base differs on the next deployment of this SHA.
    unit.write_text(template.replace("Type=simple\n", "Type=simple\nWorkingDirectory=/old-release\n"))
    candidate = template.replace("RestartSec=2s", "RestartSec=3s")
    (release / "ops/preview" / SERVICE).write_text(candidate)
    second = deploy()
    assert second.returncode == 0, second.stderr
    assert unit.read_text() == candidate
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted", "restarted"]

    repeat = deploy()
    assert repeat.returncode == 0, repeat.stderr
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted", "restarted"]


def test_failed_cutover_restores_legacy_unit_and_dropins(deployment, tmp_path):
    deploy, unit, dropins, _, template = deployment
    legacy = template.replace("Type=simple\n", "Type=simple\nExecStart=/old-release/python\n")
    unit.write_text(legacy)
    (tmp_path / "legacy-unit").write_text(legacy)
    previous = {
        "release.conf": "[Service]\nExecStart=\nExecStart=/previous-release/python\n",
        "egress.conf": "[Service]\nIPAddressDeny=any\n",
        "logging.conf": "[Service]\nEnvironment=LEXNAV_LOG=WARNING\n",
    }
    for name, content in previous.items():
        (dropins / name).write_text(content)

    failed = deploy(fail_health=True)
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert unit.read_text() == legacy
    assert {path.name: path.read_text() for path in dropins.iterdir()} == previous
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted", "restarted"]
