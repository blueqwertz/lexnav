"""Marketing material (Launch-Plan 5.1/5.3): positioning file and demo screenshots."""

from pathlib import Path

MARKETING = Path(__file__).resolve().parents[1] / "docs" / "marketing"
SCREENS = MARKETING / "assets" / "screens"


def test_screens_complete_and_small():
    expected = {f"lexnav-{view}-{name}-{scheme}-{size}.webp"
                for view in ("suche", "reader", "fassungsvergleich", "markierung", "hilfe")
                for scheme in ("light", "dark")
                for name, size in (("mobil", "390x844"), ("desktop", "1440x900"))}
    files = {p.name for p in SCREENS.glob("*.webp")}
    assert files == expected
    for p in SCREENS.glob("*.webp"):
        data = p.read_bytes()
        assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        assert len(data) < 300 * 1024, p.name


def test_positioning_has_required_sections_and_disclaimers():
    text = (MARKETING / "POSITIONING.md").read_text()
    for heading in ("## Nutzenversprechen", "## Zielgruppen und Kernnutzen", "## Abgrenzung", "## Einwände und Antworten"):
        assert heading in text
    assert "inoffiziell" in text.lower() and "keine rechtsberatung" in text.lower()
    assert text.count("1. **") >= 3 and "RDB" in text and "gratis" in text
