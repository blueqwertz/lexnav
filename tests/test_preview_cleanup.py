import importlib.util
import json
import os
import stat
import time
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preview-cleanup.py"
spec = importlib.util.spec_from_file_location("preview_cleanup", SCRIPT)
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)

SHAS = [f"{i:040x}" for i in range(1, 6)]


def age(path, hours):
    t = time.time() - hours * 3600
    os.utime(path, (t, t), follow_symlinks=False)


def build(tmp_path):
    tmp, preview = tmp_path / "tmp", tmp_path / "preview"
    releases = preview / "releases"
    tmp.mkdir(), releases.mkdir(parents=True)
    # LexNav leftovers
    (tmp / "lexnav-restore-abc").mkdir()
    (tmp / "lexnav-restore-abc" / "data.bin").write_bytes(b"x" * 2048)
    (tmp / "lexnav-old.log").write_text("log")
    (tmp / "lexnav-fresh").mkdir()
    for p in (tmp / "lexnav-restore-abc", tmp / "lexnav-old.log"):
        age(p, 48)
    # foreign files, including look-alikes
    (tmp / "inflow-build").mkdir()
    (tmp / "notlexnav-x").mkdir()
    (tmp / "claude-1001").mkdir()
    for p in (tmp / "inflow-build", tmp / "notlexnav-x", tmp / "claude-1001"):
        age(p, 500)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep")
    (tmp / "lexnav-link").symlink_to(outside)
    age(tmp / "lexnav-link", 500)
    # releases: newest first = SHAS[4] .. SHAS[0]
    for n, sha in enumerate(SHAS):
        (releases / sha).mkdir()
        (releases / sha / "f").write_text(sha)
        age(releases / sha, 100 - n)
    (releases / "notes").mkdir()
    age(releases / "notes", 900)
    (preview / "backup-release").symlink_to(releases / SHAS[0])  # oldest but pinned
    (preview / ".deploy.old").mkdir()
    age(preview / ".deploy.old", 48)
    return tmp, preview, outside


def test_only_lexnav_leftovers_are_removed(tmp_path, capsys):
    tmp, preview, outside = build(tmp_path)
    code = cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                         "--no-docker", "--limit", "100"])
    out = capsys.readouterr().out
    assert code == 0 and "before=" in out and "after=" in out and "removed=" in out
    left = sorted(p.name for p in tmp.iterdir())
    assert left == ["claude-1001", "inflow-build", "lexnav-fresh", "notlexnav-x"]
    assert (outside / "keep.txt").read_text() == "keep"  # symlink target untouched
    kept = sorted(p.name for p in (preview / "releases").iterdir())
    assert kept == sorted([SHAS[0], SHAS[2], SHAS[3], SHAS[4], "notes"])  # newest 3 + pinned + non-sha
    assert not (preview / ".deploy.old").exists()
    assert "lexnav-restore-abc" in out and "inflow" not in out


def test_dry_run_changes_nothing(tmp_path, capsys):
    tmp, preview, _ = build(tmp_path)
    before = sorted(p.name for p in tmp.iterdir())
    cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                  "--no-docker", "--dry-run"])
    assert sorted(p.name for p in tmp.iterdir()) == before
    assert len(list((preview / "releases").iterdir())) == 6
    assert "dry-run" in capsys.readouterr().out


def test_warns_and_fails_when_still_above_limit(tmp_path, capsys):
    tmp, preview, _ = build(tmp_path)
    code = cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                         "--no-docker", "--limit", "0", "--json"])
    out = json.loads(capsys.readouterr().out)
    assert code == 1 and out["over_limit"] is True
    cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                  "--no-docker", "--limit", "0"])
    assert "<4>storage-cleanup WARNING" in capsys.readouterr().out


def test_docker_only_lexnav_exited_containers_and_unused_images(tmp_path, capsys):
    tmp, preview, _ = build(tmp_path)
    log = tmp_path / "docker.log"
    fake = tmp_path / "docker"
    fake.write_text(f"""#!/bin/sh
echo "$@" >> {log}
case "$1" in
  ps) case "$*" in
        *status=exited*) printf 'c1 lexnav-old\\nc2 lexnav-x\\n' ;;
        *) printf 'lexnav:inuse\\nlpis-planner:local\\n' ;;
      esac ;;
  images) printf 'i1 lexnav:old\\ni2 lexnav:inuse\\ni3 postgres:16\\ni4 lpis-planner:local\\n' ;;
esac
""")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                  "--docker", str(fake), "--limit", "100"])
    calls = log.read_text()
    assert "rm c1" in calls and "rm c2" in calls
    assert "rmi i1" in calls
    for foreign in ("rmi i2", "rmi i3", "rmi i4"):
        assert foreign not in calls
    assert "image lexnav:old" in capsys.readouterr().out


def test_missing_docker_is_skipped_not_fatal(tmp_path, capsys):
    tmp, preview, _ = build(tmp_path)
    code = cleanup.main(["--tmp", str(tmp), "--preview", str(preview), "--measure", str(tmp_path),
                         "--docker", str(tmp_path / "nodocker"), "--limit", "100"])
    assert code == 0 and "docker=skipped" in capsys.readouterr().out
