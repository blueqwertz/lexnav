import os
import shlex
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SERVICE = "lexnav-preview.service"
SHA = "a" * 40
OLD_SHA = "b" * 40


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
    old_release = release.with_name(OLD_SHA)
    old_release.mkdir()
    for entry in (".venv", "apps", ".build-complete", "ops"):
        (old_release / entry).symlink_to(release / entry)
    (tmp_path / "active").write_text(str(release) + "\n")

    stubs = tmp_path / "stubs.sh"
    stubs.write_text(
        """
        git() {
            case "${*:3}" in
                'rev-parse --show-toplevel') echo "$TEST_REPO" ;;
                'fetch origin main') : ;;
                "rev-parse --verify --end-of-options origin/main^{commit}"|\
                "rev-parse --verify --end-of-options ${TEST_SHA}^{commit}") echo "$TEST_SHA" ;;
                "rev-parse --verify --end-of-options ${TEST_OLD_SHA}^{commit}") echo "$TEST_OLD_SHA" ;;
                "merge-base --is-ancestor $TEST_OLD_SHA $TEST_SHA") : ;;
                "merge-base --is-ancestor $TEST_SHA $TEST_OLD_SHA") return 1 ;;
                'ls-remote --exit-code origin refs/heads/main')
                    head=$TEST_SHA
                    if [[ $TEST_MOVE_MAIN == immediately ||
                          ( $TEST_MOVE_MAIN == after-check && -e "$TEST_HOME/main-checked" ) ]]; then
                        head=$TEST_OLD_SHA
                    fi
                    touch "$TEST_HOME/main-checked"
                    printf '%s\trefs/heads/main\n' "$head" ;;
                *) return 1 ;;
            esac
        }
        gh() {
            [[ $* == "run list --workflow ci.yml --branch main --event push --commit $TEST_SHA --limit 1 --json headSha,status,conclusion" ]] || return 1
            echo checked >> "$TEST_HOME/ci-checks"
            case "$TEST_CI" in
                error) return 1 ;;
                missing) echo '[]' ;;
                queued|in_progress) printf '[{"headSha":"%s","status":"%s","conclusion":""}]\n' "$TEST_SHA" "$TEST_CI" ;;
                stale) printf '[{"headSha":"%s","status":"completed","conclusion":"success"}]\n' "$TEST_OLD_SHA" ;;
                *) printf '[{"headSha":"%s","status":"completed","conclusion":"%s"}]\n' "$TEST_SHA" "$TEST_CI" ;;
            esac
        }
        id() { echo ubuntu; }
        getent() { echo "ubuntu:x:1000:1000::${TEST_HOME}:/bin/bash"; }
        sudo() { shift; "$@"; }
        flock() {
            if [[ $TEST_SIGNAL_LOCK == 1 ]]; then
                touch "$TEST_HOME/locking"
            fi
            command flock "$@"
        }
        systemctl() {
            case "$*" in
                'show lexnav-preview.service -p User --value') echo ubuntu ;;
                'show lexnav-preview.service -p WorkingDirectory --value') cat "$TEST_HOME/active" ;;
                'is-active --quiet lexnav-preview.service') return 0 ;;
                'daemon-reload')
                    active=$(sed -n 's/^WorkingDirectory=//p' "$TEST_UNIT.d/release.conf")
                    printf '%s\n' "${active:-$TEST_RELEASE}" > "$TEST_HOME/active" ;;
                'restart lexnav-preview.service')
                    echo restarted >> "$TEST_HOME/restarts"
                    if [[ $TEST_BLOCK_RESTART == 1 ]]; then
                        touch "$TEST_HOME/restarting"
                        while [[ ! -e "$TEST_HOME/allow-restart" ]]; do
                            command sleep .02
                        done
                    fi ;;
                *) return 1 ;;
            esac
        }
        curl() {
            case "$TEST_FAIL_HEALTH" in
                legacy) cmp -s "$TEST_UNIT" "$TEST_HOME/legacy-unit" || return 22 ;;
                candidate) [[ $(cat "$TEST_HOME/active") != "$TEST_RELEASE" ]] || return 22 ;;
                both) return 22 ;;
            esac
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
        "TEST_OLD_SHA": OLD_SHA,
        "TEST_RELEASE": str(release),
        "TEST_UNIT": str(unit),
    }

    def deploy(target=SHA, *, fail_health="", ci="success", move_main="", block_restart=False, signal_lock=False):
        return subprocess.run(
            ["bash", script, target],
            env={
                **env,
                "TEST_FAIL_HEALTH": fail_health,
                "TEST_CI": ci,
                "TEST_MOVE_MAIN": move_main,
                "TEST_BLOCK_RESTART": str(int(block_restart)),
                "TEST_SIGNAL_LOCK": str(int(signal_lock)),
            },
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

    failed = deploy(fail_health="legacy")
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert unit.read_text() == legacy
    assert {path.name: path.read_text() for path in dropins.iterdir()} == previous
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted", "restarted"]


@pytest.fixture
def older_preview(deployment, tmp_path):
    deploy, _, _, release, _ = deployment
    result = deploy(OLD_SHA)
    assert result.returncode == 0, result.stderr
    (tmp_path / "restarts").unlink()
    pause = release.parents[1] / "auto-deploy.paused"
    pause.unlink()
    return deploy, release, pause


@pytest.mark.parametrize("ci", ["missing", "queued", "in_progress", "failure", "cancelled", "stale", "error"])
def test_automatic_deploy_waits_for_green_main(older_preview, tmp_path, ci):
    deploy, release, _ = older_preview
    result = deploy("--auto", ci=ci)
    assert result.returncode == int(ci == "error"), result.stderr
    assert not (tmp_path / "restarts").exists()
    assert (tmp_path / "active").read_text().strip() == str(release.with_name(OLD_SHA))


@pytest.mark.parametrize("move_main", ["immediately", "after-check"])
def test_automatic_deploy_skips_commit_when_main_moves(older_preview, tmp_path, move_main):
    deploy, release, _ = older_preview
    result = deploy("--auto", move_main=move_main)
    assert result.returncode == 0, result.stderr
    assert "because main moved" in result.stdout
    assert not (tmp_path / "restarts").exists()
    assert (tmp_path / "active").read_text().strip() == str(release.with_name(OLD_SHA))


def test_automatic_deploy_rolls_back_retries_and_skips_active_release(older_preview, tmp_path):
    deploy, release, pause = older_preview
    active = tmp_path / "active"
    restarts = tmp_path / "restarts"
    failed = deploy("--auto", fail_health="candidate")
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert active.read_text().strip() == str(release.with_name(OLD_SHA))
    assert not pause.exists()
    assert restarts.read_text().splitlines() == ["restarted", "restarted"]

    assert deploy("--auto").returncode == 0
    assert active.read_text().strip() == str(release)
    assert restarts.read_text().splitlines() == ["restarted"] * 3
    assert deploy("--auto", ci="error").returncode == 0
    assert restarts.read_text().splitlines() == ["restarted"] * 3


def test_automatic_deploy_pauses_when_rollback_health_fails(older_preview, tmp_path):
    deploy, _, pause = older_preview
    failed = deploy("--auto", fail_health="both")
    assert failed.returncode != 0
    assert "Rollback failed" in failed.stderr
    assert "rollback health check failed" in pause.read_text()
    assert deploy("--auto", ci="error").returncode == 0
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted"] * 2


def test_manual_rollback_pauses_automatic_deploy_until_resumed(older_preview, tmp_path):
    deploy, release, pause = older_preview
    active = tmp_path / "active"
    assert deploy("--auto").returncode == 0
    assert deploy(OLD_SHA).returncode == 0
    assert active.read_text().strip() == str(release.with_name(OLD_SHA))
    assert f"manual rollback from {SHA} to {OLD_SHA}" in pause.read_text()

    assert deploy("--auto", ci="error").returncode == 0
    assert active.read_text().strip() == str(release.with_name(OLD_SHA))
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted"] * 2

    assert deploy("--resume-auto").returncode == 0
    assert not pause.exists()
    assert deploy("--pause-auto").returncode == 0
    assert "paused by operator" in pause.read_text()
    assert deploy("--resume-auto").returncode == 0
    assert deploy("--auto").returncode == 0
    assert active.read_text().strip() == str(release)


def test_automatic_deploy_waits_for_manual_deploy_lock(older_preview, tmp_path):
    deploy, release, _ = older_preview

    def wait_for(path):
        deadline = time.monotonic() + 3
        while not path.exists() and time.monotonic() < deadline:
            time.sleep(.02)
        assert path.exists()

    with ThreadPoolExecutor(max_workers=2) as pool:
        manual = pool.submit(deploy, SHA, block_restart=True)
        try:
            wait_for(tmp_path / "restarting")
            automatic = pool.submit(deploy, "--auto", signal_lock=True)
            wait_for(tmp_path / "locking")
            assert not automatic.done()
            assert not (tmp_path / "ci-checks").exists()
        finally:
            (tmp_path / "allow-restart").touch()
        assert manual.result().returncode == 0
        assert "Preview already active" in automatic.result().stdout

    assert (tmp_path / "active").read_text().strip() == str(release)
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted"]
