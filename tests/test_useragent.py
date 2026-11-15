"""Launch plan 1.4: one honest User-Agent for every source (no browser string)."""

import re

from ris_core import Navigator, Store, eurlex, findok, parlament
from ris_core.useragent import USER_AGENT


def test_format():
    assert re.fullmatch(r"LexNav/\S+ \(\+https://lexnav\.at/bot\)", USER_AGENT)
    assert "Mozilla" not in USER_AGENT


async def test_all_clients_use_it():
    for mod in (eurlex, findok, parlament):
        assert mod.HEADERS["User-Agent"] == USER_AGENT
    nav = Navigator(Store(":memory:"))
    assert nav.http.headers["User-Agent"] == USER_AGENT
    await nav.aclose()
