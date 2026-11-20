"""Baut logo-v4.svg: drei Canvases (Logo, Mobile Web, App-Icon) in einer Datei.

Aufruf: python3 build_logo.py   (schreibt logo-v4.svg daneben)
Die Form steckt in paragraph_mark.py (§ aus drei Ellipsen, kursiv, Schrägstrich).
"""
from pathlib import Path
from paragraph_mark import make, group

INK = "#1C1C1E"; PAPER = "#ECE9E3"; AMBER = "#F2A93B"; MUTED = "#6B6862"
FONT = "Inter, -apple-system, 'Helvetica Neue', Arial, sans-serif"
SPEC = dict(rx=180, ry=108, w=88, skew=18, spacing=1.9, gap_ang=60, gap_w=50)
MARK_H = 2 * 1.9 * 108 + 2 * 108 + 88  # Höhe der Bildmarke im Ursprungsraster


def mark(cx, cy, height, ink, cut, accent=AMBER):
    s = height / MARK_H
    tf = f"translate({cx:.1f} {cy:.1f}) scale({s:.4f}) translate(-540 -540)"
    return group(make(**SPEC), ink, cut, accent, tf)


def label(x, y, text):
    return (f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="28" '
            f'font-weight="600" fill="#8A8A8A">{text}</text>')


# Canvas 1: Logo 1080×1080 -------------------------------------------------
logo = (f'<g id="canvas-logo">'
        f'<rect width="1080" height="1080" fill="{PAPER}"/>'
        f'{mark(540, 540, 620, INK, PAPER)}</g>')

# Canvas 2: Mobile Web 390×844 ---------------------------------------------
MX = 1200
mw = [f'<g id="canvas-mobile-web" transform="translate({MX} 0)">',
      f'<rect width="390" height="844" rx="0" fill="{PAPER}"/>',
      # Kopfzeile
      f'<rect y="0" width="390" height="104" fill="{PAPER}"/>',
      mark(38, 76, 34, INK, PAPER),
      f'<text x="64" y="84" font-family="{FONT}" font-size="21" font-weight="800" '
      f'letter-spacing="-0.4" fill="{INK}">RIS Navigator</text>',
      f'<g stroke="{INK}" stroke-width="2.5" stroke-linecap="round">'
      f'<line x1="342" y1="69" x2="364" y2="69"/><line x1="342" y1="77" x2="364" y2="77"/>'
      f'<line x1="342" y1="85" x2="364" y2="85"/></g>',
      f'<line x1="0" y1="112" x2="390" y2="112" stroke="#D9D5CD" stroke-width="1"/>',
      # Hero
      mark(195, 250, 150, INK, PAPER),
      f'<text x="195" y="390" text-anchor="middle" font-family="{FONT}" font-size="32" '
      f'font-weight="800" letter-spacing="-0.8" fill="{INK}">Österreichisches Recht.</text>',
      f'<text x="195" y="428" text-anchor="middle" font-family="{FONT}" font-size="32" '
      f'font-weight="800" letter-spacing="-0.8" fill="{INK}">In Sekunden.</text>',
      f'<text x="195" y="468" text-anchor="middle" font-family="{FONT}" font-size="16" '
      f'fill="{MUTED}">Gesetze, Judikatur, Fassungen – per Tastatur.</text>',
      # Suchfeld
      f'<rect x="24" y="506" width="342" height="56" rx="14" fill="#FFFFFF" stroke="#D9D5CD"/>',
      f'<text x="46" y="540" font-family="{FONT}" font-size="17" fill="#9A968E">533 abgb</text>',
      f'<rect x="320" y="520" width="30" height="28" rx="7" fill="{INK}"/>',
      f'<text x="335" y="540" text-anchor="middle" font-family="{FONT}" font-size="17" '
      f'font-weight="800" fill="{AMBER}">/</text>',
      # CTA
      f'<rect x="24" y="582" width="342" height="54" rx="14" fill="{INK}"/>',
      f'<text x="195" y="615" text-anchor="middle" font-family="{FONT}" font-size="17" '
      f'font-weight="700" fill="{PAPER}">Kostenlos laden</text>',
      # Kleine Größen: Favicon/Touch-Icon
      f'<line x1="24" y1="684" x2="366" y2="684" stroke="#D9D5CD" stroke-width="1"/>',
      f'<text x="24" y="708" font-family="{FONT}" font-size="12" fill="{MUTED}">Favicon 16 · 32 · Touch-Icon 60</text>',
      f'<rect x="24" y="746" width="16" height="16" rx="3" fill="{INK}"/>',
      mark(32, 754, 12, PAPER, INK, None),
      f'<rect x="56" y="738" width="32" height="32" rx="7" fill="{INK}"/>',
      mark(72, 754, 24, PAPER, INK, None),
      f'<rect x="104" y="724" width="60" height="60" rx="13" fill="{INK}"/>',
      mark(134, 754, 44, PAPER, INK),
      '</g>']

# Canvas 3: App-Icon 1024×1024 (macOS-Raster: Kachel 824, Radius 185) -------
AX = 1710
icon = (f'<g id="canvas-app-icon" transform="translate({AX} 0)">'
        f'<defs><linearGradient id="kachel" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="#2A2A2D"/><stop offset="1" stop-color="{INK}"/>'
        f'</linearGradient></defs>'
        f'<rect width="1024" height="1024" fill="none"/>'
        f'<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#kachel)"/>'
        f'{mark(512, 512, 480, PAPER, "#232326")}</g>')

W, H = AX + 1024, 1080
svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H + 80}" '
       f'viewBox="0 -80 {W} {H + 80}">'
       f'<rect x="0" y="-80" width="{W}" height="{H + 80}" fill="#3A3A3D"/>'
       f'{label(0, -30, "Logo · 1080×1080")}{label(MX, -30, "Mobile Web · 390×844")}'
       f'{label(AX, -30, "App-Icon · 1024×1024")}'
       f'{logo}{"".join(mw)}{icon}</svg>\n')
Path(__file__).with_name("logo-v4.svg").write_text(svg)
print("logo-v4.svg geschrieben")
