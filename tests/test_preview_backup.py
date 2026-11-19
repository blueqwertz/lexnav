import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "preview-backup.py"


def run_backup(*args, **kwargs):
    return subprocess.run([sys.executable, SCRIPT, *args], **kwargs)


def test_snapshot_includes_live_wal_and_restores_to_empty_directory(tmp_path):
    data = tmp_path / "live"
    (data / "users").mkdir(parents=True)
    databases = {
        "accounts.db": "synthetic account",
        "users/synthetic.db": "synthetic project",
        "cache.db": "synthetic cache",
    }
    archive = tmp_path / "backup.tar.gz"
    restored = tmp_path / "restored"
    with closing(sqlite3.connect(data / "users/synthetic.db")) as live:
        live.execute("PRAGMA journal_mode=WAL")
        live.execute("CREATE TABLE sample (content TEXT)")
        live.execute("INSERT INTO sample VALUES (?)", (databases["users/synthetic.db"],))
        live.commit()
        for name in ("accounts.db", "cache.db"):
            with closing(sqlite3.connect(data / name)) as db, db:
                db.execute("CREATE TABLE sample (content TEXT)")
                db.execute("INSERT INTO sample VALUES (?)", (databases[name],))
        assert (data / "users/synthetic.db-wal").stat().st_size > 0
        with archive.open("wb") as output:
            run_backup("backup", data, stdout=output, check=True)

    result = run_backup("restore", archive, restored, capture_output=True, text=True, check=True)
    assert "OK (3 databases)" in result.stdout
    assert not list(restored.rglob("*-wal"))
    for name, expected in databases.items():
        with closing(sqlite3.connect(restored / name)) as db:
            assert db.execute("SELECT content FROM sample").fetchone() == (expected,)

    duplicate = run_backup("restore", archive, restored, capture_output=True, text=True)
    assert duplicate.returncode != 0
    assert "requires an empty directory" in duplicate.stderr


def test_invalid_database_produces_no_archive(tmp_path):
    (tmp_path / "accounts.db").write_bytes(b"this is not SQLite")
    result = run_backup("backup", tmp_path, capture_output=True)
    assert result.returncode != 0
    assert result.stdout == b""
