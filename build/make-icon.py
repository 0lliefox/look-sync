# Draws the app icon (build/icon.icns): two white sync arrows on a flat orange tile.
# Run: python3 build/make-icon.py
import math, os, subprocess, tempfile
from PIL import Image, ImageDraw

S = 1024
HERE = os.path.dirname(os.path.abspath(__file__))


def icon():
    # Drawn at 4x and scaled down for smooth edges.
    k = 4
    img = Image.new('RGBA', (S * k, S * k), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((100 * k, 100 * k, (S - 100) * k, (S - 100) * k), radius=185 * k, fill=(240, 138, 60, 255))
    white = (255, 255, 255, 255)
    r, w, h, c = 220 * k, 62 * k, 150 * k, S * k / 2
    # Two arcs running clockwise (PIL angles go clockwise from 3 o'clock),
    # each ending in an arrowhead that points along the arc.
    for start, end in ((200, 330), (20, 150)):
        d.arc((c - r, c - r, c + r, c + r), start, end, fill=white, width=w)
        t = math.radians(end)
        mid = r - w / 2
        px, py = c + mid * math.cos(t), c + mid * math.sin(t)
        fx, fy = -math.sin(t), math.cos(t)  # clockwise direction
        nx, ny = math.cos(t), math.sin(t)   # outward
        d.polygon([
            (px + fx * h * 0.55, py + fy * h * 0.55),
            (px - fx * h * 0.05 + nx * h * 0.6, py - fy * h * 0.05 + ny * h * 0.6),
            (px - fx * h * 0.05 - nx * h * 0.6, py - fy * h * 0.05 - ny * h * 0.6),
        ], fill=white)
    return img.resize((S, S), Image.LANCZOS)


def main():
    base = icon()
    with tempfile.TemporaryDirectory() as tmp:
        iconset = os.path.join(tmp, 'icon.iconset')
        os.mkdir(iconset)
        for size in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                name = f'icon_{size}x{size}' + ('@2x' if scale == 2 else '') + '.png'
                base.resize((size * scale,) * 2, Image.LANCZOS).save(os.path.join(iconset, name))
        subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(HERE, 'icon.icns')], check=True)
    base.save(os.path.join(HERE, 'icon.png'))


if __name__ == '__main__':
    main()
