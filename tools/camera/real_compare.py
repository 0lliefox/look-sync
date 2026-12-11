"""Compares Camera Raw renders of real RAFs with the camera's own JPGs.

Usage: python3 -I real_compare.py <outDir from validate_real.js>

Colour/tone is judged on 8x8 block averages of an aligned 480px image, so
sharpening, grain, noise and sub-pixel misalignment don't count: the same
measure as the earlier benchmark (Lightroom default 3.27, slider model 2.19
on the 15 October shots).
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).parent))
from compare_charts import ciede2000, srgb_to_lab  # noqa: E402

SIZE = 480


def load(path):
    img = ImageOps.exif_transpose(Image.open(path)).convert('RGB')
    w, h = img.size
    s = SIZE / max(w, h)
    return np.asarray(img.resize((round(w * s), round(h * s)), Image.LANCZOS), dtype=np.float64) / 255.0


def align(ref, img):
    """Best scale/shift of img onto ref's central region (lens corrections differ slightly)."""
    g = ref.mean(axis=2)
    h, w = g.shape
    m = int(min(h, w) * 0.08)
    core = g[m:h - m, m:w - m]
    core = (core - core.mean()) / (core.std() + 1e-9)
    pil = Image.fromarray((img * 255).astype(np.uint8))
    best = (-2, None)
    for scale in np.arange(0.96, 1.0401, 0.01):
        cand = np.asarray(pil.resize((round(w * scale), round(h * scale)), Image.BILINEAR), dtype=np.float64) / 255
        ch, cw = cand.shape[:2]
        gy, gx = (ch - h) // 2, (cw - w) // 2
        cg = cand.mean(axis=2)
        for dy in range(-6, 7, 2):
            for dx in range(-6, 7, 2):
                y0, x0 = gy + m + dy, gx + m + dx
                if y0 < 0 or x0 < 0 or y0 + core.shape[0] > ch or x0 + core.shape[1] > cw:
                    continue
                patch = cg[y0:y0 + core.shape[0], x0:x0 + core.shape[1]]
                patch = (patch - patch.mean()) / (patch.std() + 1e-9)
                score = (patch * core).mean()
                if score > best[0]:
                    best = (score, cand[y0:y0 + core.shape[0], x0:x0 + core.shape[1]])
    return ref[m:h - m, m:w - m], best[1]


def block_mean(img, k=8):
    h, w = (img.shape[0] // k) * k, (img.shape[1] // k) * k
    return img[:h, :w].reshape(h // k, k, w // k, k, 3).mean(axis=(1, 3))


def metrics(jpg, render):
    ref, out = align(load(jpg), load(render))
    a, b = srgb_to_lab(block_mean(ref)), srgb_to_lab(block_mean(out))
    return float(ciede2000(a, b).mean()), float((b[..., 0] - a[..., 0]).mean())


def main():
    root = Path(sys.argv[1])
    manifest = json.loads((root / 'manifest.json').read_text())
    variants = ['default', 'model', 'calibrated']
    rows = []
    print(f"{'shot':22} {'profile':24} " + '  '.join(f'{v:>12}' for v in variants))
    for m in manifest:
        vals = [metrics(m['jpg'], root / 'renders' / v / f"{m['name']}.jpg") for v in variants]
        rows.append((m, vals))
        flag = '' if m['calibrated'] else '  (not calibrated: uses model)'
        print(f"{m['name']:22} {m['profile'][:24]:24} " + '  '.join(f'{d:6.2f} {dl:+4.1f}' for d, dl in vals) + flag)
    print()
    for i, v in enumerate(variants):
        print(f'{v:>12}: mean dE {np.mean([r[1][i][0] for r in rows]):.2f}')
    print('\nBy exposure compensation (calibrated variant): does Lightroom drift brighter/darker?')
    evs = sorted({m.get('exposureCompensation', 0) for m, _ in rows})
    for ev in evs:
        sel = [vals[2] for m, vals in rows if m.get('exposureCompensation', 0) == ev]
        print(f'  {ev:+5.2f} EV  x{len(sel):2d}   dE {np.mean([v[0] for v in sel]):.2f}   lightness offset {np.mean([v[1] for v in sel]):+.2f} L*')
    by = {}
    for m, vals in rows:
        by.setdefault(m['profile'], []).append(vals)
    print()
    for prof, vs in sorted(by.items()):
        print(f'  {prof:26} x{len(vs)}  ' + '  '.join(f'{v} {np.mean([x[i][0] for x in vs]):.2f}' for i, v in enumerate(variants)))


if __name__ == '__main__':
    main()
