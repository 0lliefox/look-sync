"""Measures texture in a developed texture chart (make_texture_chart.py).

For each tile kind it records what the processing did to fine detail:
  flat   grain: high-pass standard deviation and its spectrum (fine/medium/coarse share)
  sine   detail gain: output modulation of L* at the grating period (vertical & horizontal)
  edge   sharpening: overshoot above/below the step and 10-90% rise width
  noise  noise reduction: high-pass standard deviation of the noisy tile

Usage: python3 -I read_texture.py <tiles.json> <developed image> <out.json> [--geometry <earlier out.json>]
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from compare_charts import srgb_to_lab  # noqa: E402
from read_chart import DOWN, downsample, fit_axis, load_image  # noqa: E402


def box_blur(a, r):
    """Mean filter of radius r (separable, via cumulative sums)."""
    k = 2 * r + 1
    p = np.pad(a, r, mode='edge')
    c = np.cumsum(np.cumsum(p, 0), 1)
    c = np.pad(c, ((1, 0), (1, 0)))
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)


def lightness(img):
    return srgb_to_lab(img)[..., 0]


def locate(chart, img):
    """Tile centres in the image: green gaps found by chroma, grid fitted, orientation by tile kind."""
    rows, cols = chart['rows'], chart['cols']
    H, W = chart['image']
    small = downsample(img, DOWN)
    chroma = small[..., 1] - (small[..., 0] + small[..., 2]) / 2
    mask = chroma > 0.08
    step_guess = (chart['tile'] + chart['gap']) * (img.shape[1] / (W - 2 * chart['crop_top_left'][1])) / DOWN
    ang_c, per_c, col_lines, _ = fit_axis(mask, 1, step_guess)
    ang_r, per_r, row_lines, _ = fit_axis(mask, 0, step_guess)
    tc, tr = np.radians(ang_c), np.radians(ang_r)
    A = np.array([[np.cos(tc), np.sin(tc)], [-np.sin(tr), np.cos(tr)]])
    lum = small.mean(axis=2)
    # Expected contrast of each tile at this downsampled scale, from the chart's own
    # pattern (fine gratings blur to nearly flat here, coarse ones stay high).
    from make_texture_chart import tile_scene
    rng = np.random.default_rng(0)
    n = chart['tile']
    expected = {}
    for t in chart['tiles']:
        key = (t['kind'], json.dumps(t['params'], sort_keys=True))
        if key not in expected:
            scene = np.log2(tile_scene(t['kind'], t['params'], n, rng))
            k = DOWN
            m = (n // k) * k
            sm = scene[:m, :m].reshape(m // k, k, m // k, k).mean(axis=(1, 3))
            c = sm.shape[0] // 2
            h = int(sm.shape[0] * 0.3)
            expected[key] = sm[c - h:c + h, c - h:c + h].std()
    expect = np.array([expected[(t['kind'], json.dumps(t['params'], sort_keys=True))] for t in chart['tiles']]).reshape(rows, cols)

    def centres(k0c, k0r):
        cx = col_lines[0] + (k0c + np.arange(cols) + 0.5) * per_c
        cy = row_lines[0] + (k0r + np.arange(rows) + 0.5) * per_r
        out = np.zeros((rows, cols, 2))
        for r in range(rows):
            for c in range(cols):
                x, y = np.linalg.solve(A, [cx[c], cy[r]])
                out[r, c] = (y, x)
        return out

    best = None
    half = int(per_c * 0.3)
    for k0c in range(-2, max(1, len(col_lines) - cols) + 2):
        for k0r in range(-2, max(1, len(row_lines) - rows) + 2):
            cen = centres(k0c, k0r)
            seen = np.full((rows, cols), np.nan)
            for r in range(rows):
                for c in range(cols):
                    y, x = cen[r, c].astype(int)
                    if half <= y < lum.shape[0] - half and half <= x < lum.shape[1] - half:
                        seen[r, c] = lum[y - half:y + half, x - half:x + half].std()
            ok = ~np.isnan(seen)
            if ok.sum() < 0.7 * rows * cols:
                continue
            for flip in (False, True):
                ref = expect[::-1, ::-1] if flip else expect
                corr = np.corrcoef(np.argsort(np.argsort(seen[ok])), np.argsort(np.argsort(ref[ok])))[0, 1]
                if best is None or corr > best[0]:
                    best = (corr, cen, flip)
    corr, cen, flip = best
    if flip:
        cen = cen[::-1, ::-1]
    return cen * DOWN + DOWN / 2, corr, per_c * DOWN, flip


def tile_features(t, crop):
    L = lightness(crop)
    feat = {'mean_L': float(L.mean())}
    hp = L - box_blur(L, 8)
    if t['kind'] in ('flat', 'noise'):
        feat['hp_std'] = float(hp.std())
        f = np.abs(np.fft.rfft2(L - L.mean())) ** 2
        fy = np.fft.fftfreq(L.shape[0])[:, None]
        fx = np.fft.rfftfreq(L.shape[1])[None, :]
        fr = np.hypot(fy, fx)
        bands = {'fine': (0.25, 0.71), 'medium': (0.1, 0.25), 'coarse': (0.03, 0.1)}  # cycles/pixel
        total = f[(fr > 0.03)].sum() + 1e-12
        for name, (lo, hi) in bands.items():
            feat[f'grain_{name}'] = float(f[(fr > lo) & (fr <= hi)].sum() / total)
    elif t['kind'] == 'sine':
        n = L.shape[0]
        for name, sl, axis in (('v', (slice(None), slice(0, n // 2 - 8)), 1), ('h', (slice(None), slice(n // 2 + 8, None)), 0)):
            part = L[sl]
            prof = part.mean(axis=0 if axis == 1 else 1)
            prof = prof - prof.mean()
            # amplitude at the strongest frequency near the nominal period (the camera rescales slightly)
            spec = np.abs(np.fft.rfft(prof * np.hanning(len(prof))))
            freqs = np.fft.rfftfreq(len(prof))
            f0 = 1 / t['params']['period']
            win = (freqs > f0 * 0.85) & (freqs < f0 * 1.15)
            amp = 2 * spec[win].max() / np.hanning(len(prof)).sum() if win.any() else 0.0
            feat[f'mod_{name}'] = float(amp)
    elif t['kind'] == 'edge':
        feat.update(edge_features(L, t['params']['angle']))
    return feat


def esf_along(L, angle, offset, step, reach):
    """Edge spread function: mean L binned by signed distance from the edge line."""
    a = np.radians(angle)
    y, x = np.mgrid[0:L.shape[0], 0:L.shape[1]]
    d = (x - L.shape[1] / 2) * np.cos(a) + (y - L.shape[0] / 2) * np.sin(a) - offset
    bins = np.round(d / step) * step
    keep = np.abs(bins) <= reach
    ub, inv = np.unique(bins[keep], return_inverse=True)
    return ub, np.bincount(inv, L[keep]) / np.bincount(inv)


def edge_features(L, angle):
    """Sharpening halo of a slanted step. The edge is found in the crop first: the tile
    centre is only approximate, and a 180° rotation of the output mirrors the slant."""
    reach = min(L.shape) * 0.45
    best = None
    for a in (angle, -angle):
        ub, esf = esf_along(L, a, 0, 1, reach)
        g = np.abs(np.convolve(np.diff(esf), np.ones(3) / 3, mode='same'))
        if best is None or g.max() > best[0]:
            best = (g.max(), a, (ub[g.argmax()] + ub[g.argmax() + 1]) / 2)
    _, a, centre = best
    ub, esf = esf_along(L, a, centre, 0.25, 24)  # quarter-pixel ESF around the edge
    if esf[ub > 0].mean() < esf[ub < 0].mean():
        ub, esf = -ub[::-1], esf[::-1]  # the bright side came out on the left
    lo, hi = np.median(esf[(ub < -12)]), np.median(esf[(ub > 12)])
    span = hi - lo
    if span < 5:  # L* units; anything less is not a readable edge
        return {'overshoot': None, 'undershoot': None, 'rise_10_90': None, 'edge_contrast': float(span)}
    near = np.abs(ub) <= 12
    rel = (esf - lo) / span
    p10, p90 = ub[np.argmax(rel > 0.1)], ub[np.argmax(rel > 0.9)]
    return {'overshoot': float((esf[near].max() - hi) / span), 'undershoot': float((lo - esf[near].min()) / span),
            'rise_10_90': float(p90 - p10), 'edge_contrast': float(span)}


def main():
    chart = json.loads(Path(sys.argv[1]).read_text())
    img = load_image(sys.argv[2])
    H, W = chart['image']
    if (img.shape[0] > img.shape[1]) != (H > W):
        img = np.rot90(img, 1)
    if '--geometry' in sys.argv:
        geo = json.loads(Path(sys.argv[sys.argv.index('--geometry') + 1]).read_text())
        cen, corr, pitch, flip = np.array(geo['centres']), geo['match'], geo['pitch'], geo['flip']
    else:
        cen, corr, pitch, flip = locate(chart, img)
    half = int(chart['tile'] / (chart['tile'] + chart['gap']) * pitch * 0.38)
    out = []
    for t in chart['tiles']:
        y, x = cen[t['row'], t['col']].astype(int)
        crop = img[y - half:y + half, x - half:x + half]
        if flip:
            crop = crop[::-1, ::-1]  # the image came out rotated 180°: turn each tile upright
        out.append({**t, 'centre': [int(y), int(x)], **tile_features(t, crop)})
    Path(sys.argv[3]).write_text(json.dumps({'image': sys.argv[2], 'match': float(corr), 'pitch': float(pitch), 'flip': bool(flip),
                                             'centres': cen.tolist(), 'tiles': out}, indent=1))
    print(f'located {len(out)} tiles (kind match {corr:.2f}, pitch {pitch:.0f}px)')
    if corr < 0.8:
        raise SystemExit('tile identification unreliable; refusing to write a misread chart')


if __name__ == '__main__':
    main()
