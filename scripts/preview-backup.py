"""Stream a LexNav SQLite backup or restore it into an empty directory."""

import argparse
import sqlite3
import sys
import tarfile
import tempfile
from contextlib import closing
from pathlib import Path


def databases(data):
    accounts = data / "accounts.db"
    if not accounts.is_file() or not accounts.stat().st_size:
        raise ValueError("accounts.db is missing or empty")
    return [accounts, *sorted(data.glob("users/*.db")), *data.glob("cache.db")]


def check_integrity(db, path):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError(f"{path.name}: SQLite integrity check failed")


def read_database(path):
    return closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True))


def backup(data, stream):
    with tempfile.TemporaryDirectory(prefix="lexnav-backup-") as tmp:
        snapshots = Path(tmp)
        (snapshots / "users").mkdir()
        for path in databases(data):
            relative = path.relative_to(data)
            with read_database(path) as source, closing(sqlite3.connect(snapshots / relative)) as target:
                source.backup(target)
                target.execute("PRAGMA journal_mode=DELETE")
                check_integrity(target, path)
        with tarfile.open(fileobj=stream, mode="w|gz") as archive:
            archive.add(snapshots, arcname=".")


def restore(stream, data):
    data.mkdir(exist_ok=True)
    if any(data.iterdir()):
        raise ValueError("restore requires an empty directory")
    with tarfile.open(fileobj=stream, mode="r|gz") as source:
        source.extractall(data, filter="data")
    paths = databases(data)
    for path in paths:
        with read_database(path) as db:
            check_integrity(db, path)
    return len(paths)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("backup").add_argument("data", type=Path)
    restore_parser = commands.add_parser("restore")
    restore_parser.add_argument("archive", type=argparse.FileType("rb"))
    restore_parser.add_argument("data", type=Path)
    args = parser.parse_args()
    if args.command == "backup":
        backup(args.data, sys.stdout.buffer)
    else:
        with args.archive as stream:
            count = restore(stream, args.data)
        print(f"SQLite integrity_check: OK ({count} databases)")
