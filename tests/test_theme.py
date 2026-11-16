"""Light/dark theme: detection rules, contrast of highlights + badges, toggling in the app."""

import pytest

from ris_core import Block, Document, Kind, Store
from ris_tui import theme as th
from ris_tui.app import RisApp
from ris_tui.reader import HL_STYLES, Part


@pytest.mark.parametrize("variables,bg", [(th.DARK_VARS, th.DARK.background),
                                          (th.LIGHT_VARS, th.LIGHT.background)])
def test_contrast(variables, bg):
    for n in (1, 2, 3, 4):     # highlighted text stays readable
        assert th.contrast(variables["hl-fg"], variables[f"hl-{n}"]) >= 7, n
    for k, v in variables.items():
        if k.startswith("badge-") and k != "badge-fg":
            assert th.contrast(variables["badge-fg"], v) >= 4.5, k
        if k.startswith("tab-"):   # Griffband labels on the panel background
            assert th.contrast(v, bg) >= 3, k
    assert th.contrast(variables["rz"], bg) >= 3 and th.contrast(variables["note"], bg) >= 4.5


def test_detection(monkeypatch):
    monkeypatch.delenv("COLORFGBG", raising=False)
    assert th.resolve_mode("light", "dark") == ("light", "RIS_NAVIGATOR_THEME")
    assert th.resolve_mode("auto", "light") == ("light", "gespeichert")
    assert th.resolve_mode(None, None) == ("dark", "Standard")
    assert th.resolve_mode(None, "auto", lambda: "light") == ("light", "Terminal")
    monkeypatch.setenv("COLORFGBG", "0;15")
    assert th.resolve_mode(None, None) == ("light", "COLORFGBG")
    monkeypatch.setenv("COLORFGBG", "15;default;0")
    assert th.resolve_mode(None, None)[0] == "dark"
    assert th.from_osc11("\x1b]11;rgb:ffff/ffff/ffff\x1b\\") == "light"
    assert th.from_osc11("\x1b]11;rgb:1c1c/1c1c/1c1c\x07") == "dark"
    assert th.from_osc11("garbage") is None


async def test_toggle_and_persist(monkeypatch):
    monkeypatch.delenv("RIS_NAVIGATOR_THEME", raising=False)
    monkeypatch.delenv("COLORFGBG", raising=False)
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store)
    async with app.run_test(size=(80, 24)) as pilot:
        assert app.theme == "ris-dark"
        app.reader.set_parts([Part(Document("d", Kind.NORM, "x", [Block("abs", "Text")]))])
        dark_hl = HL_STYLES[1].bgcolor
        await pilot.press("ctrl+t")
        await pilot.pause()
        assert app.theme == "ris-light" and store.setting("theme") == "light"
        assert HL_STYLES[1].bgcolor != dark_hl
        assert str(HL_STYLES[1].bgcolor.name).lower() == th.LIGHT_VARS["hl-1"]
    # remembered on next start
    app2 = RisApp(store)
    async with app2.run_test(size=(80, 24)):
        assert app2.theme == "ris-light"
    # env wins
    monkeypatch.setenv("RIS_NAVIGATOR_THEME", "dark")
    app3 = RisApp(store)
    async with app3.run_test(size=(80, 24)):
        assert app3.theme == "ris-dark"


async def test_command_palette_on_f2(monkeypatch):
    monkeypatch.delenv("RIS_NAVIGATOR_THEME", raising=False)
    store = Store(":memory:")
    store.set_setting("start_search", "0")
    app = RisApp(store)
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.press("f2")
        await pilot.pause()
        assert app.screen.__class__.__name__ == "CommandPalette"
        await pilot.press(*"hell")
        await pilot.pause(0.5)
        await pilot.press("enter")
        await pilot.pause(0.3)
        assert app.theme == "ris-light"
