"""Reads the developed colour of every patch of a synthetic chart.

The grid is found in the image rather than predicted: the chart's mid-grey
gaps form straight lines, so the grid angle, spacing and offset are measured
from them, and the orientation is fixed with the chart's corner markers (two
white patches top-left, black in the other corners). This works for camera
JPEGs/TIFFs (sensor orientation, sometimes slightly tilted) and Photoshop
renders (rotated upright) alike.

Usage: python3 -I read_chart.py <chart.json> <developed image> <out.json> [--geometry <earlier read.json>]
  --geometry reuses patch centres from an earlier read of an identically framed render.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

DOWN = 4  # grid detection works on a 4x downsampled image


def load_image(path):
    """Pixels exactly as stored (no orientation applied), float in [0,1]."""
    page = f'{path}[0]'  # the camera's TIFF also carries a thumbnail page
    dims = subprocess.run(['magick', 'identify', '-quiet', '-format', '%w %h', page], check=True, capture_output=True, text=True).stdout.split()
    w, h = int(dims[0]), int(dims[1])
    with tempfile.NamedTemporaryFile(suffix='.rgb') as tmp:
        subprocess.run(['magick', '-quiet', page, '-depth', '16', '-endian', 'LSB', f'rgb:{tmp.name}'], check=True)
        data = np.fromfile(tmp.name, dtype='<u2')
    if data.size != w * h * 3:
        raise ValueError(f'unexpected raw size {data.size} for {w}x{h}')
    return data.reshape(h, w, 3).astype(np.float64) / 65535


load_tiff16 = load_image  # older name


def downsample(img, k):
    h, w = (img.shape[0] // k) * k, (img.shape[1] // k) * k
    return img[:h, :w].reshape(h // k, k, w // k, k, 3).mean(axis=(1, 3))


def gap_mask(small):
    """Pixels matching the gap colour: the most common mid-tone in the image
    (dark patches are common too, so near-black is excluded)."""
    lum = small.mean(axis=2)
    hist, edges = np.histogram(lum[(lum > 0.06) & (lum < 0.94)], bins=256, range=(0, 1))
    mode = (edges[hist.argmax()] + edges[hist.argmax() + 1]) / 2
    near = np.abs(lum - mode) < 0.02
    gap_rgb = np.median(small[near], axis=0)
    return (np.abs(small - gap_rgb).max(axis=2) < 0.035), gap_rgb


def line_profile(mask, angle_deg, axis):
    """Count of gap pixels along lines at the given angle; axis 1 = columns, 0 = rows."""
    ys, xs = np.nonzero(mask)
    t = np.radians(angle_deg)
    coord = xs * np.cos(t) + ys * np.sin(t) if axis == 1 else ys * np.cos(t) - xs * np.sin(t)
    lo = coord.min()
    return np.bincount(np.round(coord - lo).astype(int)).astype(float), lo


def fit_axis(mask, axis, period_guess):
    """Best angle, period and offset of the gap lines along one axis."""
    best = None
    for angle in np.arange(-4.0, 4.01, 0.05):
        prof, lo = line_profile(mask, angle, axis)
        score = prof.var()
        if best is None or score > best[0]:
            best = (score, angle, prof, lo)
    _, angle, prof, lo = best
    # period: autocorrelation peak near the expected spacing
    p = prof - prof.mean()
    ac = np.correlate(p, p, mode='full')[len(p) - 1:]
    lo_p, hi_p = int(period_guess * 0.8), int(period_guess * 1.2)
    period = lo_p + int(np.argmax(ac[lo_p:hi_p]))
    # refine period to sub-pixel and find the phase that puts lines on peaks
    best = None
    for per in np.arange(period - 1.5, period + 1.51, 0.05):
        for phase in np.arange(0, per, 0.5):
            idx = np.round(np.arange(phase, len(prof) - 1, per)).astype(int)
            s = prof[idx].sum()
            if best is None or s > best[0]:
                best = (s, per, phase)
    _, period, phase = best
    lines = np.arange(phase, len(prof) - 1, period)
    # keep lines that are really gaps (strong peaks), i.e. inside the patch grid
    strength = prof[np.round(lines).astype(int)]
    return angle, period, lines + lo, strength


def resample(chart, img_path, geometry_path, out_path):
    """Samples patches at the centres found in an earlier read of an image with the same geometry."""
    geo = json.loads(Path(geometry_path).read_text())
    img = load_image(img_path)
    H, W = chart['image']
    if (img.shape[0] > img.shape[1]) != (H > W):
        img = np.rot90(img, 1)
    half = int(chart['patch'] * img.shape[1] / W * 0.2)
    out = []
    for p, g in zip(chart['patches'], geo['patches']):
        y, x = g['out_centre']
        win = img[int(y) - half:int(y) + half, int(x) - half:int(x) + half].reshape(-1, 3)
        out.append({**p, 'out_centre': [y, x], 'out_rgb': np.median(win, axis=0).tolist(), 'out_spread': win.std(axis=0).tolist()})
    Path(out_path).write_text(json.dumps({'tiff': img_path, 'patches': out}, indent=1))


def main():
    chart = json.loads(Path(sys.argv[1]).read_text())
    if len(sys.argv) > 4 and sys.argv[4] == '--geometry':
        return resample(chart, sys.argv[2], sys.argv[5], sys.argv[3])
    img = load_image(sys.argv[2])
    H, W = chart['image']
    rows, cols = chart['rows'], chart['cols']
    if (img.shape[0] > img.shape[1]) != (H > W):
        img = np.rot90(img, 1)
    small = downsample(img, DOWN)
    mask, gap_rgb = gap_mask(small)
    step_guess = (chart['patch'] + chart['gap']) * (img.shape[1] / (W - 2 * chart['crop_top_left'][1])) / DOWN

    ang_c, per_c, col_lines, col_s = fit_axis(mask, 1, step_guess)
    ang_r, per_r, row_lines, row_s = fit_axis(mask, 0, step_guess)
    # Patch centres lie halfway between gap lines. The outermost lines can be
    # cropped off, so the grid offset (which cell is column 0) is chosen as the
    # one whose predicted centres land on patches rather than on gap.
    tc, tr = np.radians(ang_c), np.radians(ang_r)
    A = np.array([[np.cos(tc), np.sin(tc)], [-np.sin(tr), np.cos(tr)]])

    def grid(k0c, k0r):
        cx = col_lines[0] + (k0c + np.arange(cols) + 0.5) * per_c
        cy = row_lines[0] + (k0r + np.arange(rows) + 0.5) * per_r

        def rough(r, c):
            x, y = np.linalg.solve(A, [cx[c], cy[r]])
            return y, x
        return rough

    # Which cell is column 0, and whether the image is upside down, are chosen
    # together: the candidate whose patch brightness ranks best against the
    # brightness written into the chart wins. This uses every patch, so it
    # does not depend on how a look renders the corner markers or the gaps.
    written = np.array([np.log2(max(np.mean(p['wb_rgb']), 1e-6)) for p in chart['patches']]).reshape(rows, cols)
    lum_small = small.mean(axis=2)

    def ranks(a):
        return np.argsort(np.argsort(a)).astype(float)

    best = None
    for k0c in range(-3, max(1, len(col_lines) - cols) + 3):
        for k0r in range(-3, max(1, len(row_lines) - rows) + 3):
            rough = grid(k0c, k0r)
            seen = np.full((rows, cols), np.nan)
            for r in range(rows):
                for c in range(cols):
                    y, x = rough(r, c)
                    if 0 <= y < mask.shape[0] and 0 <= x < mask.shape[1]:
                        seen[r, c] = lum_small[int(y), int(x)]
            ok = ~np.isnan(seen)
            if ok.sum() < 0.6 * rows * cols:
                continue
            for flip in (False, True):
                ref = written[::-1, ::-1] if flip else written
                corr = np.corrcoef(ranks(seen[ok]), ranks(ref[ok]))[0, 1]
                if best is None or corr > best[0]:
                    best = (corr, k0c, k0r, flip)
    grid_corr, flip = best[0], best[3]
    rough = grid(best[1], best[2])

    # Lens distortion bends the grid near the edges, so each patch is found
    # locally: the spot where a patch-sized box holds no gap pixels and is
    # ringed by gap. Then a smooth cubic map through all patches (with
    # outliers rejected) gives the final centres.
    ii = np.pad(mask.astype(float).cumsum(0).cumsum(1), ((1, 0), (1, 0)))

    def box(y, x, n):
        y, x = int(y), int(x)
        if y < 0 or x < 0 or y + n >= mask.shape[0] or x + n >= mask.shape[1]:
            return None
        return ii[y + n, x + n] - ii[y, x + n] - ii[y + n, x] + ii[y, x]

    n_small = int(round(chart['patch'] * (per_c / step_guess) * step_guess / ((chart['patch'] + chart['gap']) / 1.0) * 1.0))
    n_small = int(round(per_c * chart['patch'] / (chart['patch'] + chart['gap'])))
    ring = max(2, int(round(per_c * chart['gap'] / (chart['patch'] + chart['gap']) / 2)))
    found = []
    for r in range(rows):
        for c in range(cols):
            y0, x0 = rough(r, c)
            best = None
            for dy in range(-22, 23):
                for dx in range(-22, 23):
                    y, x = y0 + dy - n_small / 2, x0 + dx - n_small / 2
                    inner = box(y, x, n_small)
                    outer = box(y - ring, x - ring, n_small + 2 * ring)
                    if inner is None or outer is None:
                        continue
                    score = (outer - inner) / ((n_small + 2 * ring) ** 2 - n_small ** 2) - inner / n_small ** 2
                    if best is None or score > best[0]:
                        best = (score, y + n_small / 2, x + n_small / 2)
            if best and best[0] > 0.5:
                found.append((r, c, best[1], best[2]))
    found = np.array(found)

    def terms(r, c):
        u, v = (np.asarray(r, float) - rows / 2) / rows, (np.asarray(c, float) - cols / 2) / cols
        return np.stack([np.ones_like(u), u, v, u * u, v * v, u * v, u ** 3, v ** 3, u * u * v, u * v * v], axis=-1)

    keep = np.ones(len(found), bool)
    for _ in range(4):
        A = terms(found[keep, 0], found[keep, 1])
        ky, *_ = np.linalg.lstsq(A, found[keep, 2], rcond=None)
        kx, *_ = np.linalg.lstsq(A, found[keep, 3], rcond=None)
        At = terms(found[:, 0], found[:, 1])
        resid = np.hypot(At @ ky - found[:, 2], At @ kx - found[:, 3])
        keep = resid < max(1.5, 3 * np.median(resid))
    print(f'located {len(found)}/{rows * cols} patches locally; map residual median {np.median(resid[keep]) * DOWN:.1f}px '
          f'({(~keep).sum()} outliers rejected)')

    def centre(r, c):
        t = terms(r, c)
        return (float(t @ ky) + 0.5) * DOWN, (float(t @ kx) + 0.5) * DOWN

    def sample(r, c):
        y, x = centre(r, c)
        half = int(chart['patch'] * img.shape[1] / W * 0.2)
        win = img[int(y) - half:int(y) + half, int(x) - half:int(x) + half].reshape(-1, 3)
        return np.median(win, axis=0), win.std(axis=0), (y, x)

    out = []
    for p in chart['patches']:
        r, c = p['row'], p['col']
        if flip:
            r, c = rows - 1 - r, cols - 1 - c
        med, sd, (y, x) = sample(r, c)
        out.append({**p, 'out_centre': [y, x], 'out_rgb': med.tolist(), 'out_spread': sd.tolist()})
    Path(sys.argv[3]).write_text(json.dumps({'tiff': sys.argv[2], 'gap_rgb': gap_rgb.tolist(), 'flipped': bool(flip),
                                             'grid_rank_corr': float(grid_corr), 'angles': [ang_c, ang_r], 'patches': out}, indent=1))
    spread = np.array([o['out_spread'] for o in out]).max(axis=1)
    marker = np.mean(out[0]['out_rgb'])
    print(f'grid {rows}x{cols}: angle {ang_c:+.2f}/{ang_r:+.2f} deg, spacing {per_c * DOWN:.1f}/{per_r * DOWN:.1f}px, '
          f'flipped {flip}, brightness rank match {grid_corr:.3f}, marker {marker * 255:.0f}/255, '
          f'patch spread median {np.median(spread) * 255:.2f}/255')
    if grid_corr < 0.9:
        raise SystemExit(f'grid identification is unreliable (rank match {grid_corr:.3f}); refusing to write a misread chart')


if __name__ == '__main__':
    main()
