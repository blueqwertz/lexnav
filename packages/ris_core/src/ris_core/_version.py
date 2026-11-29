"""Single source of truth for the LexNav version.

Change it only through `python scripts/set-version.py X.Y.Z`: that also updates the mirrors
(pyproject.toml, packages/ris_core/pyproject.toml, apps/desktop/package.json, uv.lock).
tests/test_version.py fails when a mirror drifts.
"""

__version__ = "0.3.1"
