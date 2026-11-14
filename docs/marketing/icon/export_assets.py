"""Exportiert Logo und App-Icon (v4) in alle benötigten Formate.

Aufruf (macOS, braucht Google Chrome, iconutil und Pillow):
    python3 docs/marketing/icon/export_assets.py

Schreibt nach docs/marketing/assets/ und ersetzt die Desktop-Icons in apps/desktop/build/
(icon.png, icon.icns, icon.ico – electron-builder nimmt sie von dort).
"""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

from paragraph_mark import SPEC, SPEC_SMALL, bbox, mark_svg

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
OUT = ROOT / "docs" / "marketing" / "assets"
DESKTOP_BUILD = ROOT / "apps" / "desktop" / "build"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

INK = "#1C1C1E"
PAPER = "#ECE9E3"
AMBER = "#F2A93B"
TILE_TOP = "#2A2A2D"

MARK_H = 2 * SPEC["spacing"] * SPEC["ry"] + 2 * SPEC["ry"] + SPEC["w"]


# --- SVG-Bausteine ---------------------------------------------------------------------------
def svg_doc(w, h, body, vb=None):
    vb = vb or f"0 0 {w} {h}"
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" '
            f'viewBox="{vb}">{body}</svg>\n')


def placed(cx, cy, height, ink, accent, spec=SPEC, uid="m"):
    s = height / MARK_H
    tf = f"translate({cx:.2f} {cy:.2f}) scale({s:.5f}) translate(-540 -540)"
    return mark_svg(ink, accent, tf, spec, uid)


def logo_svg(ink, accent):
    """Bildmarke allein, eng beschnitten, transparenter Hintergrund."""
    x0, y0, x1, y1 = bbox()
    pad = 8
    vb = f"{x0 - pad:.1f} {y0 - pad:.1f} {x1 - x0 + 2 * pad:.1f} {y1 - y0 + 2 * pad:.1f}"
    w, h = round(x1 - x0 + 2 * pad), round(y1 - y0 + 2 * pad)
    return svg_doc(w, h, mark_svg(ink, accent), vb)


def tile_svg(size=1024, inset=100, radius=185, mark_h=480, small=False, shadow=True,
             square=False):
    """App-Kachel: Graphit-Verlauf, Papier-§, Bernstein-Strich (bei small ohne)."""
    body = (f'<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
            f'<stop offset="0" stop-color="{TILE_TOP}"/><stop offset="1" stop-color="{INK}"/>'
            f'</linearGradient>'
            f'<filter id="s" x="-20%" y="-20%" width="140%" height="140%">'
            f'<feDropShadow dx="0" dy="10" stdDeviation="12" flood-opacity="0.28"/></filter>'
            f'</defs>')
    side = size - 2 * inset
    r = 0 if square else radius
    filt = ' filter="url(#s)"' if shadow else ""
    body += (f'<rect x="{inset}" y="{inset}" width="{side}" height="{side}" rx="{r}" '
             f'fill="url(#g)"{filt}/>')
    spec = SPEC_SMALL if small else SPEC
    body += placed(size / 2, size / 2, mark_h, PAPER, None if small else AMBER, spec)
    return svg_doc(size, size, body)


# --- Rendern ---------------------------------------------------------------------------------
TMP = Path(tempfile.mkdtemp(prefix="icon-export-"))


def render(svg: str, size: tuple[int, int], out: Path, scale: int = 1) -> Path:
    """SVG mit Chrome headless als PNG mit Alphakanal rendern (size = SVG-Größe in px)."""
    src = TMP / (out.stem + ".svg")
    src.write_text(svg)
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars",
                    "--default-background-color=00000000", f"--force-device-scale-factor={scale}",
                    f"--window-size={size[0]},{size[1]}", f"--screenshot={out}",
                    src.as_uri()], check=True, capture_output=True)
    im = Image.open(out).convert("RGBA")
    want = (size[0] * scale, size[1] * scale)
    if im.size != want:
        raise RuntimeError(f"{out.name}: Chrome lieferte {im.size}, erwartet {want}")
    im.save(out)
    return out


def resized(src: Path, px: int, out: Path) -> Path:
    Image.open(src).resize((px, px), Image.LANCZOS).save(out)
    return out


def write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


# --- Export ----------------------------------------------------------------------------------
def export_logo():
    d = OUT / "logo"
    variants = {
        "logo-mark": (INK, AMBER),            # auf hellem Grund
        "logo-mark-inverse": (PAPER, AMBER),  # auf dunklem Grund
        "logo-mark-black": (INK, None),       # einfarbig (Druck, Stempel, Fax)
        "logo-mark-white": ("#FFFFFF", None),
    }
    for name, (ink, acc) in variants.items():
        svg = logo_svg(ink, acc)
        write(d / f"{name}.svg", svg)
        x0, y0, x1, y1 = bbox()
        size = (round(x1 - x0 + 16), round(y1 - y0 + 16))
        render(svg, size, d / f"{name}@2x.png", scale=2)


def export_app_icon():
    d = OUT / "app-icon"
    # macOS (Apple-Raster: Kachel 824 in 1024, Schatten im Rand)
    big = tile_svg()
    small = tile_svg(small=True, mark_h=500)
    write(d / "icon-macos.svg", big)
    master = render(big, (1024, 1024), d / "icon-macos-1024.png")
    master_small = render(small, (1024, 1024), TMP / "macos-small.png")

    iconset = TMP / "icon.iconset"
    iconset.mkdir(exist_ok=True)
    for base in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            px = base * scale
            src = master_small if px <= 32 else master
            resized(src, px, iconset / f"icon_{base}x{base}{'@2x' if scale == 2 else ''}.png")
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(d / "icon.icns")],
                   check=True)

    # Windows (Kachel fast randlos, kleinerer Radius, ohne Schatten)
    win = tile_svg(inset=32, radius=150, mark_h=600, shadow=False)
    win_small = tile_svg(inset=16, radius=120, mark_h=680, shadow=False, small=True)
    write(d / "icon-windows.svg", win)
    wbig = render(win, (1024, 1024), TMP / "win.png")
    wsmall = render(win_small, (1024, 1024), TMP / "win-small.png")
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [Image.open(wsmall if s <= 32 else wbig).resize((s, s), Image.LANCZOS)
            for s in sizes]
    imgs[-1].save(d / "icon.ico", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    resized(wbig, 256, d / "icon-windows-256.png")
    return master, d / "icon.icns", d / "icon.ico"


def export_web():
    d = OUT / "web"
    # favicon.svg: randlose Kachel mit kleinem Radius, einfarbig (bleibt bei 16 px lesbar)
    fav = tile_svg(size=64, inset=0, radius=14, mark_h=46, small=True, shadow=False)
    write(d / "favicon.svg", fav)
    fav_master = render(tile_svg(inset=0, radius=224, mark_h=720, small=True, shadow=False),
                        (1024, 1024), TMP / "fav.png")
    for px in (16, 32, 48):
        resized(fav_master, px, d / f"favicon-{px}.png")
    Image.open(d / "favicon-48.png").save(
        d / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)],
        append_images=[Image.open(d / "favicon-16.png"), Image.open(d / "favicon-32.png")])
    (d / "favicon-48.png").unlink()

    # Apple Touch Icon: quadratisch, randlos (iOS rundet selbst ab)
    touch = render(tile_svg(inset=0, square=True, mark_h=560, shadow=False),
                   (1024, 1024), TMP / "touch.png")
    resized(touch, 180, d / "apple-touch-icon.png")
    # PWA/Android
    pwa = render(tile_svg(inset=0, radius=224, mark_h=600, shadow=False),
                 (1024, 1024), TMP / "pwa.png")
    resized(pwa, 192, d / "icon-192.png")
    resized(pwa, 512, d / "icon-512.png")
    # maskable: Motiv in der sicheren Zone (Kreis 80 %), Fläche randlos
    resized(touch_mask := render(tile_svg(inset=0, square=True, mark_h=440, shadow=False),
                                 (1024, 1024), TMP / "maskable.png"), 512,
            d / "icon-maskable-512.png")
    del touch_mask
    write(d / "site.webmanifest", """{
  "name": "RIS Navigator",
  "short_name": "RIS Navigator",
  "icons": [
    { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" },
    { "src": "/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ],
  "theme_color": "#1C1C1E",
  "background_color": "#ECE9E3",
  "display": "standalone"
}
""")
    # Social-Vorschau (Open Graph) 1200×630: Bildmarke auf Papier
    og = svg_doc(1200, 630, f'<rect width="1200" height="630" fill="{PAPER}"/>'
                 + placed(600, 315, 400, INK, AMBER))
    render(og, (1200, 630), d / "og-image.png")


def main():
    export_logo()
    master, icns, ico = export_app_icon()
    export_web()
    DESKTOP_BUILD.mkdir(parents=True, exist_ok=True)
    shutil.copy(master, DESKTOP_BUILD / "icon.png")
    shutil.copy(icns, DESKTOP_BUILD / "icon.icns")
    shutil.copy(ico, DESKTOP_BUILD / "icon.ico")
    shutil.rmtree(TMP, ignore_errors=True)
    for p in sorted(OUT.rglob("*")):
        if p.is_file():
            print(p.relative_to(ROOT))


if __name__ == "__main__":
    main()
