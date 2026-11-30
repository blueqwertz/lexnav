#!/usr/bin/env python3
"""Set the LexNav version everywhere: python scripts/set-version.py X.Y.Z  (no argument: show it).

The truth is packages/ris_core/src/ris_core/_version.py; the other files are mirrors that
tests/test_version.py compares.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "packages/ris_core/src/ris_core/_version.py"
TOMLS = [ROOT / "pyproject.toml", ROOT / "packages/ris_core/pyproject.toml"]
PACKAGE_JSONS = [ROOT / "apps/desktop/package.json", ROOT / "packages/core/package.json"]
LOCK = ROOT / "uv.lock"
SEMVER = re.compile(r"\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?")


def sub(path: Path, pattern: str, repl: str, flags: int = 0) -> None:
    text = path.read_text()
    new, n = re.subn(pattern, repl, text, count=1, flags=flags)
    if n != 1:
        sys.exit(f"{path}: Versionszeile nicht gefunden")
    path.write_text(new)


def main() -> int:
    if len(sys.argv) == 1:
        print(re.search(r'__version__ = "([^"]+)"', SOURCE.read_text()).group(1))
        return 0
    version = sys.argv[1]
    if not SEMVER.fullmatch(version):
        sys.exit("Version muss X.Y.Z sein (optional -rc.1)")
    sub(SOURCE, r'__version__ = "[^"]+"', f'__version__ = "{version}"')
    for toml in TOMLS:
        sub(toml, r'^version = "[^"]+"', f'version = "{version}"', re.M)
    for package_json in PACKAGE_JSONS:
        sub(package_json, r'"version": "[^"]+"', f'"version": "{version}"')
    for name in ("ris-core", "ris-navigator"):
        sub(LOCK, rf'(name = "{name}"\nversion = )"[^"]+"', rf'\1"{version}"')
    return 0


if __name__ == "__main__":
    sys.exit(main())
