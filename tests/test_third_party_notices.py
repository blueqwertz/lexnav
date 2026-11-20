"""Launch plan 1.5: the licence check of scripts/third_party_notices.py."""

import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "third_party_notices", Path(__file__).resolve().parents[1] / "scripts" / "third_party_notices.py")
tpn = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tpn)


def test_allow_list():
    for ok in ("MIT", "ISC", "Apache-2.0", "BSD-3-Clause", "MPL-2.0", "(MIT OR GPL-3.0)",
               "BSD License", "Apache Software License", "MIT AND ISC"):
        assert tpn.allowed(ok), ok
    for bad in ("GPL-3.0", "AGPL-3.0", "LGPL-2.1", "SSPL-1.0", "UNLICENSED", "", "MIT AND GPL-2.0"):
        assert not tpn.allowed(bad), bad


def test_python_runtime_packages():
    names = {name.lower() for name, *_ in tpn.py_packages()}
    assert {"httpx", "httpcore", "certifi", "idna", "h11", "anyio"} <= names
    assert "pytest" not in names and "typesafe-sdk" not in names   # dev tools / extras not shipped
