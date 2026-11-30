"""Golden cases (launch plan K.1): the Python bridge still answers exactly as recorded.

The same files are the target of the TypeScript core (packages/core, `pnpm golden`). After an
intended change of the bridge: `uv run --locked --extra web python scripts/golden.py`.
"""

import json

import pytest

from golden_cases import CASES
from golden_harness import GOLDEN, canonical, load, normalized, replay, request_key
from ris_core.bridge import Bridge

NAMES = sorted(p.stem for p in GOLDEN.glob("*.json"))


def test_every_case_is_recorded_and_every_op_covered():
    assert NAMES == sorted(c.name for c in CASES)
    covered = {op for name in NAMES for op in load(name)["ops"]}
    assert [op for op in Bridge.OPS if op not in covered] == []


@pytest.mark.parametrize("name", NAMES)
def test_python_bridge_matches_golden_case(name):
    data = load(name)
    got = replay(data)
    assert len(got) == len(data["steps"])
    for i, (step, messages) in enumerate(zip(data["steps"], got)):
        unordered = "unordered" in step
        want = canonical(normalized(data, step, step["expect"]), unordered)
        have = canonical(normalized(data, step, json.loads(json.dumps(messages))), unordered)
        assert have == want, f"{name}: Schritt {i} ({json.dumps(step['send'], ensure_ascii=False)[:120]})"


@pytest.mark.parametrize("name", NAMES)
def test_case_definition_matches_file(name):
    """The file was recorded from the current definition in tests/golden_cases.py."""
    case = next(c for c in CASES if c.name == name)
    data = load(name)
    assert len(case.steps) == len(data["steps"])
    assert {i for i, s in enumerate(data["steps"]) if "unordered" in s} == set(case.unordered)
    synthetic = [e for e in data["http"] if e.get("synthetic")]
    assert all(e in case.http for e in synthetic)


def test_request_key_is_canonical():
    a = request_key("get", "https://Data.bka.gv.at/x?b=2&a=%C3%A4+1")
    assert a == request_key("GET", "https://data.bka.gv.at/x?a=ä 1&b=2")
    assert request_key("POST", "https://h/x", b'{"b": 1, "a": 2}') == request_key("POST", "https://h/x", '{"a":2,"b":1}')
