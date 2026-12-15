# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""Build desktop and website icons from the shared orb with uv run scripts/icons.py."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

root = Path(__file__).resolve().parents[1]
site = root / "site/public"
RESAMPLE = Image.Resampling.LANCZOS


def background(size):
    v = (np.arange(size) + .5) / size - .5
    x, y = np.meshgrid(v, v)
    t = np.clip(.54 + .33 * x + .89 * y, 0, 1)[:, :, None]
    rgb = (1 - t) * [216, 251, 246] + t * [131, 212, 205]

    def light(cx, cy, rx, ry, color, amount):
        weight = (amount * np.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2)))[:, :, None]
        rgb[:] = rgb * (1 - weight) + weight * color

    light(.38, -.42, .53, .47, [255, 247, 214], .9)
    light(-.33, -.27, .56, .53, [252, 255, 253], .94)
    light(.39, .38, .42, .4, [197, 247, 221], .97)
    light(-.31, .38, .47, .31, [149, 210, 226], .74)
    # Subtle dithering keeps the gradient smooth at launcher sizes.
    rgb += np.random.default_rng(301).normal(0, .65, (size, size, 1))
    return Image.fromarray(np.clip(rgb, 0, 255).astype('uint8')).convert("RGBA")


def character():
    source = Image.open(root / "web/orb.png").convert("RGBA")
    scale = 16
    canvas = source.resize((100 * scale,) * 2, RESAMPLE)
    face = Image.new("RGBA", canvas.size)
    draw = ImageDraw.Draw(face)

    def oval(cx, cy, rx, ry, color):
        draw.ellipse(tuple(round(p * scale) for p in (cx - rx, cy - ry, cx + rx, cy + ry)), fill=color)

    for side in [-1, 1]:
        oval(50 + side * 22, 56.6, 6.15, 3.3, (255, 175, 137, 199))
    canvas.alpha_composite(face.filter(ImageFilter.GaussianBlur(scale * 2.18)))
    face = Image.new("RGBA", canvas.size)
    draw = ImageDraw.Draw(face)
    for side in [-1, 1]:
        x = 50 + side * 14.8
        oval(x, 45.5, 4.6, 6.85, "#073639")
        oval(x, 44.8, 4.56, 6.06, "#042c31")
        oval(x - 1.22, 42.95, 1.65, 1.65, "#fafffd")
        oval(x + 1.27, 48.9, .78, .69, "#7cbdb3")
    t = np.linspace(-1, 1, 80)
    points = [(round((50 + u * 7.2) * scale), round((60 - u * u * 4.2) * scale)) for u in t]
    draw.line(points, fill="#052d32", width=round(scale * 3.2), joint="curve")
    for side in [-1, 1]:
        oval(50 + side * 7.2, 55.8, 1.6, 1.6, "#052d32")
    canvas.alpha_composite(face)
    return canvas


def master(size=1024):
    layer = Image.new("RGBA", (size, size))
    width = round(.86 * size)
    x, y = (size - width) // 2, round((size - width) / 2 - size * .012)
    for offset, blur, opacity in [(.050, .052, 99), (.024, .019, 69)]:
        shadow = Image.new("RGBA", layer.size)
        cx, cy = x + width / 2, y + width / 2 + round(size * offset)
        r = width * .453
        ImageDraw.Draw(shadow).ellipse((cx - r, cy - r, cx + r, cy + r), fill=(0, 74, 85, opacity))
        layer.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(size * blur)))
    layer.alpha_composite(character().resize((width, width), RESAMPLE), (x, y))
    return Image.alpha_composite(background(size), layer)


app = master()


def tile(size, inset=0, shadow=False):
    art = app.copy()
    mask = Image.new('L', art.size)
    ImageDraw.Draw(mask).rounded_rectangle((0,0,1023,1023), 231, fill=255)
    art.putalpha(mask)
    out = Image.new('RGBA', (size, size))
    inner = size - 2*inset
    if shadow:
        shade = Image.new('RGBA', out.size, (10,49,53,0))
        alpha = Image.new('L', out.size)
        alpha.paste(mask.resize((inner,inner),RESAMPLE), (inset, inset+22))
        shade.putalpha(alpha.filter(ImageFilter.GaussianBlur(26)).point(lambda a: a//3))
        out.alpha_composite(shade)
    out.alpha_composite(art.resize((inner,inner),RESAMPLE),(inset,inset))
    return out

tile(1024,100,True).save(root / 'web/luma.icns')
tile(1024).save(root / 'windows/Luma.ico',sizes=[(n,n) for n in (16,24,32,48,64,128,256)])
tile(512).save(site/'favicon.ico',sizes=[(n,n) for n in (16,24,32,48,64)])
for n in (96,192,512):
    tile(n).save(site/f'icon-{n}.png', optimize=True)
tile(96).save(root/'web/favicon.png',optimize=True)
app.resize((180,180),RESAMPLE).convert('RGB').save(site/'apple-touch-icon.png',optimize=True)
