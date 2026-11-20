"""The one User-Agent of every request the core sends (launch plan 1.4).

Honest and identifiable instead of a browser string: product, version, and a page that explains
what the app does and how to reach the maker (https://lexnav.at/bot, built in phase 5).
"""

from __future__ import annotations

from importlib.metadata import PackageNotFoundError, version

PRODUCT = "LexNav"
BOT_URL = "https://lexnav.at/bot"


def _version() -> str:
    try:
        return version("ris-core")
    except PackageNotFoundError:  # bundled without metadata
        return "0"


VERSION = _version()
USER_AGENT = f"{PRODUCT}/{VERSION} (+{BOT_URL})"
