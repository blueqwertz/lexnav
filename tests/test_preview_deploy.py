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
NEW_SHA = "c" * 40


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
            "backup_dir=/var/backups/lexnav-preview", f"backup_dir={shlex.quote(str(tmp_path / 'backups'))}"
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
    for sha in (OLD_SHA, NEW_SHA):
        other_release = release.with_name(sha)
        other_release.mkdir()
        for entry in (".venv", "apps", ".build-complete", "ops"):
            (other_release / entry).symlink_to(release / entry)
    (tmp_path / "active").write_text(str(release) + "\n")

    stubs = tmp_path / "stubs.sh"
    stubs.write_text(
        """
        git() {
            case "${*:3}" in
                'rev-parse --show-toplevel') echo "$TEST_REPO" ;;
                'fetch origin main') : ;;
                "merge --ff-only --quiet ${TEST_SHA}") echo "$TEST_SHA" >> "$TEST_HOME/checkout-updates" ;;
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
                'enable --now '*.timer) touch "$TEST_HOME/enabled-${3}" ;;
                'disable --now '*.timer) rm -f "$TEST_HOME/enabled-${3}" ;;
                'is-enabled --quiet '*.timer)
                    [[ $TEST_FAIL_ENABLE != "${3}" && -e "$TEST_HOME/enabled-${3}" ]] ;;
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
                candidate) [[ $(cat "$TEST_HOME/active") != "${TEST_RELEASE%/*}/$TEST_SHA" ]] || return 22 ;;
                both) return 22 ;;
            esac
            echo '{"ok":true}'
        }
        systemd-analyze() {
            [[ $1 == verify ]] && ! grep -q BROKEN "${@:2}"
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
        "TEST_OLD_SHA": OLD_SHA,
        "TEST_RELEASE": str(release),
        "TEST_UNIT": str(unit),
    }

    def deploy(target=SHA, *args, main=SHA, fail_health="", ci="success", move_main="",
               block_restart=False, signal_lock=False, fail_enable=""):
        return subprocess.run(
            ["bash", script, target, *args],
            env={
                **env,
                "TEST_SHA": main,
                "TEST_FAIL_HEALTH": fail_health,
                "TEST_FAIL_ENABLE": fail_enable,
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


def test_automatic_deploy_blocks_rolled_back_commit_and_deploys_new_main(older_preview, tmp_path):
    deploy, release, pause = older_preview
    active = tmp_path / "active"
    restarts = tmp_path / "restarts"
    failed = deploy("--auto", fail_health="candidate")
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert f"Automatic preview deployment blocked for {SHA}" in failed.stderr
    assert active.read_text().strip() == str(release.with_name(OLD_SHA))
    assert not pause.exists()
    assert restarts.read_text().splitlines() == ["restarted"] * 2

    for _ in range(2):
        skipped = deploy("--auto", ci="error")
        assert skipped.returncode == 0, skipped.stderr
        assert f"Skipping blocked preview commit {SHA}" in skipped.stdout
        assert active.read_text().strip() == str(release.with_name(OLD_SHA))
        assert restarts.read_text().splitlines() == ["restarted"] * 2

    newer = deploy("--auto", main=NEW_SHA)
    assert newer.returncode == 0, newer.stderr
    assert active.read_text().strip() == str(release.with_name(NEW_SHA))
    assert restarts.read_text().splitlines() == ["restarted"] * 3
    assert deploy("--auto", main=NEW_SHA, ci="error").returncode == 0
    assert f"Skipping blocked preview commit {SHA}" in deploy("--auto").stdout
    assert restarts.read_text().splitlines() == ["restarted"] * 3


def test_operator_can_release_a_specific_commit_for_automatic_retry(older_preview, tmp_path):
    deploy, release, _ = older_preview
    assert deploy("--auto", fail_health="candidate").returncode != 0
    assert deploy("--auto", main=NEW_SHA, fail_health="candidate").returncode != 0

    assert deploy("--resume-auto").returncode == 0
    assert f"Skipping blocked preview commit {SHA}" in deploy("--auto").stdout

    resumed = deploy("--resume-auto", SHA)
    assert resumed.returncode == 0, resumed.stderr
    assert f"unblocked for {SHA}" in resumed.stdout
    assert f"Skipping blocked preview commit {NEW_SHA}" in deploy("--auto", main=NEW_SHA).stdout

    waiting = deploy("--auto", ci="queued")
    assert waiting.returncode == 0, waiting.stderr
    assert f"Waiting for successful main CI for {SHA}" in waiting.stdout
    restarts = tmp_path / "restarts"
    assert restarts.read_text().splitlines() == ["restarted"] * 4

    retried = deploy("--auto")
    assert retried.returncode == 0, retried.stderr
    assert (tmp_path / "active").read_text().strip() == str(release)
    assert restarts.read_text().splitlines() == ["restarted"] * 5


def test_automatic_deploy_pauses_when_rollback_health_fails(older_preview, tmp_path):
    deploy, _, pause = older_preview
    failed = deploy("--auto", fail_health="both")
    assert failed.returncode != 0
    assert "Rollback failed" in failed.stderr
    assert "rollback health check failed" in pause.read_text()
    assert deploy("--auto", ci="error").returncode == 0
    assert (tmp_path / "restarts").read_text().splitlines() == ["restarted"] * 2


def test_automatic_deploy_pauses_when_commit_block_cannot_be_saved(older_preview, tmp_path):
    deploy, release, pause = older_preview
    pause.with_name("auto-deploy.blocked").touch()

    failed = deploy("--auto", fail_health="candidate")
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert f"could not block preview commit {SHA}" in pause.read_text()
    assert (tmp_path / "active").read_text().strip() == str(release.with_name(OLD_SHA))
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


NEW_UNIT = "lexnav-preview-demo"


def add_new_unit(release, broken=False):
    ops = release / "ops/preview"
    (ops / f"{NEW_UNIT}.service.in").write_text(
        "[Service]\nType=oneshot\nExecStart=/bin/true @SCRIPT@\n" + ("BROKEN\n" if broken else "")
    )
    (ops / f"{NEW_UNIT}.timer").write_text("[Timer]\nOnCalendar=daily\n[Install]\nWantedBy=timers.target\n")


def test_automatic_deploy_installs_new_unit_and_updates_checkout(older_preview, tmp_path):
    deploy, release, pause = older_preview
    add_new_unit(release)
    units = tmp_path / "systemd"
    assert not (units / f"{NEW_UNIT}.timer").exists()

    result = deploy("--auto")
    assert result.returncode == 0, result.stderr
    link = tmp_path / ".local/share/lexnav-preview/backup-release"
    assert f"Installed preview unit {NEW_UNIT}.timer." in result.stdout
    assert (units / f"{NEW_UNIT}.service").read_text().endswith(f"/bin/true {link}/scripts/preview-demo\n")
    assert (units / f"{NEW_UNIT}.timer").read_text().startswith("[Timer]")
    assert (tmp_path / f"enabled-{NEW_UNIT}.timer").exists()
    assert link.resolve() == release.resolve()
    assert (tmp_path / "checkout-updates").read_text().split() == [SHA]
    assert not pause.exists()

    # A second run is idempotent: nothing is reinstalled.
    again = deploy("--auto")
    assert again.returncode == 0, again.stderr
    assert "Installed preview unit" not in again.stdout


@pytest.mark.parametrize("failure", ["verify", "enable"])
def test_failed_unit_install_rolls_back_and_blocks_commit(older_preview, tmp_path, failure):
    deploy, release, pause = older_preview
    add_new_unit(release, broken=failure == "verify")
    units = tmp_path / "systemd"
    link = tmp_path / ".local/share/lexnav-preview/backup-release"
    assert not link.is_symlink()

    failed = deploy("--auto", fail_enable=f"{NEW_UNIT}.timer" if failure == "enable" else "")
    assert failed.returncode != 0
    assert "Previous preview passed both health checks." in failed.stderr
    assert f"Automatic preview deployment blocked for {SHA}" in failed.stderr
    assert not (units / f"{NEW_UNIT}.service").exists()
    assert not (units / f"{NEW_UNIT}.timer").exists()
    assert not (tmp_path / f"enabled-{NEW_UNIT}.timer").exists()
    assert (tmp_path / "active").read_text().strip() == str(release.with_name(OLD_SHA))
    assert not link.is_symlink()
    assert not (tmp_path / "checkout-updates").exists()
    assert not pause.exists()
