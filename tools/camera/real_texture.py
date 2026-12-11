"""Compares texture (detail, grain, noise) of full-size Camera Raw renders of real
RAFs with the camera's own JPGs.

Usage: python3 -I real_texture.py <outDir from validate_real.js --full>

Each image is cut into the same grid of tiles; in each tile the L* detail is
split into spatial bands (difference of box blurs) and its standard deviation
compared with the camera's. A ratio of 1.00 means the same amount of texture
at that scale; the score is the mean |log2 ratio| over bands and tiles.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).parent))
from compare_charts import srgb_to_lab  # noqa: E402
from read_texture import box_blur  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
TILE = 384
GRID = (4, 6)  # rows, cols over the central 70% of the frame
BANDS = [('1-2px', 0, 1), ('2-6px', 1, 3), ('6-16px', 3, 8), ('16-40px', 8, 20)]


def tiles(path):
    img = ImageOps.exif_transpose(Image.open(path)).convert('RGB')
    w, h = img.size
    out = []
    for r in range(GRID[0]):
        for c in range(GRID[1]):
            cx = w * (0.15 + 0.7 * (c + 0.5) / GRID[1])
            cy = h * (0.15 + 0.7 * (r + 0.5) / GRID[0])
            box = (round(cx - TILE / 2), round(cy - TILE / 2), round(cx + TILE / 2), round(cy + TILE / 2))
            out.append(srgb_to_lab(np.asarray(img.crop(box), dtype=np.float64) / 255.0)[..., 0])
    return out


def bands(L):
    blur = {0: L, **{r: box_blur(L, r) for r in (1, 3, 8, 20)}}
    m = 24  # skip the border, where the blurs see padding
    return np.array([(blur[a] - blur[b])[m:-m, m:-m].std() for _, a, b in BANDS])


def main():
    out = Path(sys.argv[1])
    manifest = json.loads((out / 'manifest.json').read_text())
    variants = sorted(p.name for p in (out / 'renders').iterdir() if p.is_dir())
    scores = {v: [] for v in variants}
    per_band = {v: [] for v in variants}
    for item in manifest:
        cam = np.array([bands(t) for t in tiles(item['jpg'])])
        line = [f"{item['name']:24} {item['profile'][:22]:22}"]
        for v in variants:
            lr = np.array([bands(t) for t in tiles(out / 'renders' / v / f"{item['name']}.jpg")])
            ok = (cam > 0.05) & (lr > 0.05)  # flat sky/clipped tiles carry no information
            ratio = np.where(ok, np.log2(np.maximum(lr, 1e-6) / np.maximum(cam, 1e-6)), np.nan)
            band_ratio = 2 ** np.nanmedian(ratio, axis=0)
            score = float(np.nanmean(np.abs(ratio)))
            scores[v].append(score)
            per_band[v].append(band_ratio)
            line.append(f"{v}: {score:.2f} [" + ' '.join(f'{b:.2f}' for b in band_ratio) + ']')
        print('  '.join(line), flush=True)
    print('\nbands: ' + ', '.join(b[0] for b in BANDS) + ' (Lightroom / camera texture, 1.00 = same)')
    for v in variants:
        print(f"{v:14} mean |log2 ratio| {np.mean(scores[v]):.3f}   band ratios " +
              ' '.join(f'{b:.2f}' for b in 2 ** np.mean(np.log2(per_band[v]), axis=0)))


if __name__ == '__main__':
    main()
