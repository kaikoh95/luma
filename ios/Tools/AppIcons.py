"""Render Luma's launcher artwork with Pillow and NumPy. Run from any directory."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

IOS = Path(__file__).resolve().parents[1]
ANDROID = IOS.parent / "android"
ICON_SET = IOS / "Luma/Assets.xcassets/AppIcon.appiconset"
RESAMPLE = Image.Resampling.LANCZOS


def background(size, dark=False, scale=1):
    # Android displays the central 72dp of each 108dp layer.
    v = ((np.arange(size) + .5) / size - .5) * scale
    x, y = np.meshgrid(v, v)
    start, end = (([8, 91, 94], [4, 31, 45]) if dark else ([216, 251, 246], [131, 212, 205]))
    t = np.clip(.54 + .33 * x + .89 * y, 0, 1)[:, :, None]
    rgb = (1 - t) * start + t * end

    def light(cx, cy, rx, ry, color, amount):
        weight = (amount * np.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2)))[:, :, None]
        rgb[:] = rgb * (1 - weight) + weight * color

    if dark:
        light(-.36, -.37, .52, .5, [26, 165, 159], .64)
        light(.24, .25, .41, .28, [69, 213, 188], .4)
        light(-.27, .3, .4, .29, [16, 86, 111], .75)
    else:
        light(.38, -.42, .53, .47, [255, 247, 214], .9)
        light(-.33, -.27, .56, .53, [252, 255, 253], .94)
        light(.39, .38, .42, .4, [197, 247, 221], .97)
        light(-.31, .38, .47, .31, [149, 210, 226], .74)
    # Subtle dithering keeps the gradient smooth at launcher sizes.
    rgb += np.random.default_rng(301).normal(0, .65, (size, size, 1))
    return Image.fromarray(np.clip(rgb, 0, 255).astype('uint8')).convert("RGBA")


def character():
    source = Image.open(IOS / "Shared/orb.png").convert("RGBA")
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


def foreground(size, mark, scale=1):
    # The source orb has a small transparent margin. The visible disk spans about
    # 58dp on Android, safely inside the 66dp circle for adaptive launcher masks.
    layer = Image.new("RGBA", (size, size))
    width = round(.86 * size / scale)
    x, y = (size - width) // 2, round((size - width) / 2 - size * .012 / scale)
    for dx, dy, blur, opacity in [(0, .050, .052, 99), (0, .024, .019, 69)]:
        shadow = Image.new("RGBA", layer.size)
        px = round(size * dx / scale)
        py = round(size * dy / scale)
        r = width * .453
        cx, cy = x + width / 2 + px, y + width / 2 + py
        ImageDraw.Draw(shadow).ellipse((cx - r, cy - r, cx + r, cy + r), fill=(0, 74, 85, opacity))
        layer.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(size * blur / scale)))
    layer.alpha_composite(mark.resize((width, width), RESAMPLE), (x, y))
    return layer


def save(image, destination):
    destination.parent.mkdir(exist_ok=True, parents=True)
    image.save(destination, optimize=True)


if __name__ == "__main__":
    mark = character()
    layer = foreground(1024, mark)
    icon = Image.alpha_composite(background(1024), layer)
    dark = Image.alpha_composite(background(1024, dark=True), layer)
    save(icon.convert("RGB"), ICON_SET / "Luma.png")
    save(dark.convert("RGB"), ICON_SET / "LumaDark.png")
    if (ANDROID / "AndroidManifest.xml").exists():
        drawables = ANDROID / "res/drawable-nodpi"
        save(background(432, scale=1.5).convert("RGB"), drawables / "launcher_glow.png")
        save(foreground(432, mark, scale=1.5), drawables / "launcher_orb.png")
        save(icon.resize((512, 512), RESAMPLE), ANDROID / "store/Luma.png")
