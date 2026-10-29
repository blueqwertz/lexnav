"""Light / dark theme for the whole TUI.

Every colour the app uses lives in a Textual theme: the standard variables ($background,
$panel, $primary, …) plus our own ($hl-1 … $hl-4, $badge-*, $tab-0 … $tab-9, $rz, $note).
Widgets that render Rich text themselves (Reader, badges, Griffband) read the current values
via ``color()``; CSS uses the variables directly.

Mode: RIS_NAVIGATOR_THEME=dark|light|auto  >  stored choice (Strg+T / command palette)  >
auto-detection (COLORFGBG, then an OSC 11 background query)  >  dark.
"""

from __future__ import annotations

import os
import re
import select
import sys

from textual.theme import Theme

# ---------------------------------------------------------------------- palettes
_COMMON_BADGES = {
    # white text on these: contrast >= 4.5 in both modes (see tests/test_theme.py)
    "badge-law": "#1864ab", "badge-dec": "#26773a", "badge-rs": "#4f7a0a", "badge-bgbl": "#b34700",
    "badge-rv": "#862e9c", "badge-findok": "#0b7285", "badge-bfg": "#086070", "badge-eu": "#364fc7",
    "badge-eucase": "#4c5fd5", "badge-ga": "#5c6bc0", "badge-com": "#5f3dc4", "badge-text": "#495057",
    "badge-project": "#c2410c", "badge-fg": "#ffffff",
}

DARK_VARS = {
    "hl-1": "#ffd43b", "hl-2": "#69db7c", "hl-3": "#74c0fc", "hl-4": "#f783ac", "hl-fg": "#101010",
    "rz": "#ff922b", "note": "#ffd43b", "accent-text": "#4dabf7",
    **{f"tab-{i}": c for i, c in enumerate(["#ff6b6b", "#4dabf7", "#51cf66", "#fcc419", "#cc5de8",
                                            "#22b8cf", "#ff922b", "#94d82d", "#f06595", "#748ffc"])},
    **_COMMON_BADGES,
}
LIGHT_VARS = {
    "hl-1": "#ffe066", "hl-2": "#b2f2bb", "hl-3": "#a5d8ff", "hl-4": "#fcc2d7", "hl-fg": "#101010",
    "rz": "#c2410c", "note": "#8a5300", "accent-text": "#1864ab",
    **{f"tab-{i}": c for i, c in enumerate(["#c92a2a", "#1864ab", "#2b8a3e", "#8f6300", "#862e9c",
                                            "#0b7285", "#c2410c", "#4f7a0a", "#a61e4d", "#364fc7"])},
    **_COMMON_BADGES,
}

DARK = Theme(name="ris-dark", primary="#4dabf7", secondary="#1864ab", accent="#ffa94d",
             warning="#ffa94d", error="#ff6b6b", success="#51cf66", foreground="#e6e6e6",
             background="#16181c", surface="#1e2127", panel="#262a31", dark=True, variables=DARK_VARS)
LIGHT = Theme(name="ris-light", primary="#1864ab", secondary="#4dabf7", accent="#c2410c",
              warning="#a35a00", error="#c92a2a", success="#2b8a3e", foreground="#1b1d21",
              background="#fbfaf7", surface="#f1efe9", panel="#e6e3dc", dark=False,
              variables={**LIGHT_VARS, "footer-key-foreground": "#1864ab"})
THEMES = {"dark": DARK, "light": LIGHT}

_current: dict[str, str] = dict(DARK_VARS)


def set_palette(variables: dict[str, str], dark: bool) -> None:
    """Called by the app whenever the theme changes (also for foreign Textual themes)."""
    base = DARK_VARS if dark else LIGHT_VARS
    _current.clear()
    _current.update(base)
    _current.update({k: v for k, v in variables.items() if isinstance(v, str)})


def color(name: str) -> str:
    return _current.get(name) or DARK_VARS.get(name, "#888888")


# ---------------------------------------------------------------------- detection
def _luminance(hex_or_rgb: tuple[float, float, float]) -> float:
    def ch(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = hex_or_rgb
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def hex_rgb(h: str) -> tuple[float, float, float]:
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]


def contrast(a: str, b: str) -> float:
    la, lb = sorted((_luminance(hex_rgb(a)), _luminance(hex_rgb(b))), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def from_colorfgbg(value: str | None) -> str | None:
    """COLORFGBG='15;0' (rxvt, Konsole, …): last field is the background colour index."""
    if not value:
        return None
    last = value.split(";")[-1].strip()
    if not last.isdigit():
        return None
    n = int(last)
    return "light" if n in (7, 15) or (9 <= n <= 14 and n != 8) else "dark"


def from_osc11(reply: str) -> str | None:
    """'\\x1b]11;rgb:ffff/ffff/ffff\\x1b\\\\' -> light."""
    m = re.search(r"rgba?:([0-9a-f]+)/([0-9a-f]+)/([0-9a-f]+)", reply, re.I)
    if not m:
        return None
    rgb = tuple(int(x, 16) / (16 ** len(x) - 1) for x in m.groups())
    return "light" if _luminance(rgb) > 0.4 else "dark"   # type: ignore[arg-type]


def query_osc11(timeout: float = 0.15) -> str | None:
    """Ask the terminal for its background colour (before Textual takes over the tty)."""
    if os.name != "posix" or not sys.stdin.isatty() or not sys.stdout.isatty():
        return None
    try:
        import termios
        import tty
    except ImportError:
        return None
    fd = sys.stdin.fileno()
    try:
        old = termios.tcgetattr(fd)
    except termios.error:
        return None
    reply = ""
    try:
        tty.setcbreak(fd)
        sys.stdout.write("\x1b]11;?\x1b\\")
        sys.stdout.flush()
        while True:
            r, _, _ = select.select([fd], [], [], timeout)
            if not r:
                break
            ch = os.read(fd, 64).decode(errors="ignore")
            reply += ch
            if reply.endswith("\x1b\\") or reply.endswith("\x07") or len(reply) > 64:
                break
    except OSError:
        return None
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)
    return from_osc11(reply)


def resolve_mode(env: str | None, stored: str | None, detect=None) -> tuple[str, str]:
    """-> (mode 'dark'|'light', source). env/stored may be dark|light|auto|None."""
    for value, source in ((env, "RIS_NAVIGATOR_THEME"), (stored, "gespeichert")):
        v = (value or "").strip().lower()
        if v in ("dark", "light"):
            return v, source
    if m := from_colorfgbg(os.environ.get("COLORFGBG")):
        return m, "COLORFGBG"
    if detect is not None and (m := detect()):
        return m, "Terminal"
    return "dark", "Standard"
