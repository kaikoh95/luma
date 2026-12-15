"""Build the shared launcher and website artwork after ios/Tools/AppIcons.py.
Run with uv run --with pillow scripts/icons.py. Requires the checked-in icon master.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
root = Path(__file__).resolve().parents[1]
site = root / 'site/public'
app = Image.open(root / 'ios/Luma/Assets.xcassets/AppIcon.appiconset/Luma.png').convert('RGBA')
scale = Image.Resampling.LANCZOS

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
        alpha.paste(mask.resize((inner,inner),scale), (inset, inset+22))
        shade.putalpha(alpha.filter(ImageFilter.GaussianBlur(26)).point(lambda a: a//3))
        out.alpha_composite(shade)
    out.alpha_composite(art.resize((inner,inner),scale),(inset,inset))
    return out

tile(1024,100,True).save(root / 'web/luma.icns')
tile(1024).save(root / 'windows/Luma.ico',sizes=[(n,n) for n in (16,24,32,48,64,128,256)])
tile(512).save(site/'favicon.ico',sizes=[(n,n) for n in (16,24,32,48,64)])
for n in (96,192,512):
    tile(n).save(site/f'icon-{n}.png', optimize=True)
tile(96).save(root/'web/favicon.png',optimize=True)
app.resize((180,180),scale).convert('RGB').save(site/'apple-touch-icon.png',optimize=True)
