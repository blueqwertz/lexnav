"""The version lives in ris_core/_version.py; every mirror must match (scripts/set-version.py)."""
import json
import re
import tomllib
from pathlib import Path

from ris_core import _version, bridge

ROOT = Path(__file__).resolve().parents[1]
V = _version.__version__


def test_mirrors_match_source():
    assert tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"] == V
    assert tomllib.loads((ROOT / "packages/ris_core/pyproject.toml").read_text())["project"]["version"] == V
    assert json.loads((ROOT / "apps/desktop/package.json").read_text())["version"] == V
    assert json.loads((ROOT / "packages/core/package.json").read_text())["version"] == V
    lock = (ROOT / "uv.lock").read_text()
    for name in ("ris-core", "ris-navigator"):
        assert re.search(rf'name = "{name}"\nversion = "{re.escape(V)}"', lock), name


def test_core_and_bridge_read_the_source():
    assert bridge.VERSION == V


def test_changelog_has_current_version():
    assert re.search(rf"^## \[{re.escape(V)}\]", (ROOT / "CHANGELOG.md").read_text(), re.M)


def test_release_tag_matches_version():
    wf = (ROOT / ".github/workflows/release.yml").read_text()
    assert "set-version.py" in wf and "GITHUB_REF_NAME" in wf
