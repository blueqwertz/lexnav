"""Draws build/icon.png (1024², macOS icon grid) – electron-builder derives .icns/.ico from it.
Red squircle (Austrian red) with a white serif §.  Run: python3 scripts/make-icon.py"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

S = 1024
OUT = Path(__file__).resolve().parent.parent / "build" / "icon.png"
FONT = "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf"


def squircle_mask(size: int, box: tuple[int, int, int, int], n: float = 5.0) -> Image.Image:
    """Superellipse |x|^n + |y|^n = 1 – the macOS app icon shape (supersampled)."""
    k = 4
    big = Image.new("L", (size * k, size * k), 0)
    x0, y0, x1, y1 = (v * k for v in box)
    cx, cy, a, b = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    pts = []
    import math
    for i in range(720):
        t = 2 * math.pi * i / 720
        c, s = math.cos(t), math.sin(t)
        pts.append((cx + a * math.copysign(abs(c) ** (2 / n), c), cy + b * math.copysign(abs(s) ** (2 / n), s)))
    ImageDraw.Draw(big).polygon(pts, fill=255)
    return big.resize((size, size), Image.LANCZOS)


def main() -> None:
    box = (100, 100, 924, 924)                       # 824² body, Apple grid
    mask = squircle_mask(S, box)
    # vertical gradient, Austrian red
    top, bot = (214, 32, 52), (166, 16, 34)
    grad = Image.new("RGB", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = min(1, max(0, (y - box[1]) / (box[3] - box[1])))
        gd.line([(0, y), (S, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bot)))
    icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # soft drop shadow
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sh.putalpha(mask.point(lambda v: v * 0.35))
    sh = sh.transform(sh.size, Image.AFFINE, (1, 0, 0, 0, 1, -12)).filter(ImageFilter.GaussianBlur(18))
    icon.alpha_composite(sh)
    body = grad.convert("RGBA")
    body.putalpha(mask)
    icon.alpha_composite(body)
    # white §, optically centred
    font = ImageFont.truetype(FONT, 640)
    layer = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(layer)
    l, t, r, b = d.textbbox((0, 0), "§", font=font)
    d.text(((S - (r - l)) / 2 - l, (S - (b - t)) / 2 - t), "§", font=font, fill=255)
    layer = ImageChops.multiply(layer, mask)
    white = Image.new("RGBA", (S, S), (255, 255, 255, 255))
    white.putalpha(layer)
    icon.alpha_composite(white)
    OUT.parent.mkdir(exist_ok=True)
    icon.save(OUT)
    print(OUT)


if __name__ == "__main__":
    main()
