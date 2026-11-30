"""Landing page draft (plan 5.2): served under /landing/ and /bot, content matches PRICING.md."""

import re
import shutil
from pathlib import Path

from starlette.testclient import TestClient

from ris_core.web import Config, create_app

ROOT = Path(__file__).resolve().parents[1]
LANDING = ROOT / "apps" / "landing"


def client(tmp_path):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<h1>App</h1>")
    shutil.copytree(LANDING, web / "landing")
    return TestClient(create_app(Config(data_dir=tmp_path, web_dir=web)))


def test_pages_are_served(tmp_path):
    with client(tmp_path) as c:
        home = c.get("/landing/")
        assert home.status_code == 200 and "Im Browser öffnen" in home.text
        assert 'href="/"' in home.text
        assert "frame-ancestors 'none'" in home.headers["content-security-policy"]
        bot = c.get("/bot")
        assert bot.status_code == 200 and "LexNav/" in bot.text
        assert c.get("/").text == "<h1>App</h1>"


def test_content_follows_pricing_doc_and_has_no_trackers():
    html = (LANDING / "index.html").read_text()
    pricing = (ROOT / "docs" / "PRICING.md").read_text()
    for price in ("12 € / Monat", "120 € / Jahr"):
        assert price in pricing
    for text in ("12 €", "120 €", "0 €", "nach Absprache", "14 Tage"):
        assert text in html
    assert "noindex" not in html        # Lighthouse SEO; the preview is Tailnet-only
    assert "<script" not in html and "onsubmit" not in html   # CSP: no scripts needed
    assert "<title>" in html and 'name="description"' in html
    hosts = set(re.findall(r'<(?:a|img)\s[^>]*(?:href|src)="https?://([^/"]+)', html))
    assert hosts == {"www.ris.bka.gv.at", "www.parlament.gv.at", "eur-lex.europa.eu",
                     "findok.bmf.gv.at"}
    for needed in ("RIS", "Parlament", "Europäische Union", "Findok", "Keine Rechtsberatung"):
        assert needed in html


def test_download_and_legal_placeholders_and_no_external_assets():
    html = (LANDING / "index.html").read_text()
    legal = (LANDING / "rechtliches" / "index.html").read_text()
    assert 'id="download"' in html and "folgt" in html
    for name in ("IMPRESSUM", "DATENSCHUTZ", "EULA"):
        assert f"docs/legal/{name}" in legal
        assert (ROOT / "docs" / "legal" / f"{name}.md").exists()
    css = (LANDING / "landing.css").read_text()
    assert "url(" not in css and "@import" not in css   # no external fonts or assets
    for page in LANDING.rglob("*.html"):
        text = page.read_text()
        assert "<script" not in text and "set-cookie" not in text.lower()
        assert not re.search(r'<(?:link(?![^>]*canonical)|img|script)[^>]+(?:href|src)="https?://', text)
