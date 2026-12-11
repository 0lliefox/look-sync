"""Writes a synthetic texture test-chart RAF for calibrating grain, clarity,
sharpening and noise reduction against the camera.

The chart is a grid of neutral tiles separated by coloured gaps (easy to find
even after the camera's distortion correction):
  flat      plain grey at three levels       -> grain strength / size / roughness
  sine P    sine gratings with period P px   -> detail gain per scale (sharpening, clarity)
  edge      slanted step edges               -> sharpening halos (edge profile)
  noise S   flat grey + Gaussian noise S     -> noise reduction

Usage: python3 -I make_texture_chart.py <source.RAF> <out.RAF> <tiles.json> [midEV]
  midEV: grey level of the tiles in EV below sensor white (default -5.5, a mid-tone)
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import raf_raw as R  # noqa: E402

TILE = 516   # photosites per tile side (multiple of 6)
GAP = 60
CFA_PHASE = (1, 1)
GAP_RGB = (0.35, 1.0, 0.35)  # relative to the mid level: a clear green, far from any neutral tile

LAYOUT = (
    [('flat', {'ev': d}) for d in (-1.5, 0.0, 1.0)]
    + [('sine', {'period': p, 'contrast': 0.5}) for p in (3, 4, 6, 9, 14, 22, 35, 56, 90, 144)]
    + [('sine', {'period': p, 'contrast': 0.15}) for p in (4, 9, 22, 56)]
    + [('edge', {'ratio': r, 'angle': 5}) for r in (2, 4)]
    + [('noise', {'sigma': s}) for s in (0.03, 0.08)]
)


def tile_scene(kind, params, n, rng):
    """Scene-linear luminance multiplier around 1.0 (mid level) for one tile."""
    y, x = np.mgrid[0:n, 0:n].astype(float)
    if kind == 'flat':
        return np.full((n, n), 2.0 ** params['ev'])
    if kind == 'sine':
        # vertical bars in the left half, horizontal in the right; modulation in log space
        v = np.where(x < n / 2, np.sin(2 * np.pi * x / params['period']), np.sin(2 * np.pi * y / params['period']))
        return 2.0 ** (params['contrast'] * 2 * v)
    if kind == 'edge':
        t = np.radians(params['angle'])
        side = (x - n / 2) * np.cos(t) + (y - n / 2) * np.sin(t) > 0
        r = params['ratio']
        return np.where(side, np.sqrt(r), 1 / np.sqrt(r))
    if kind == 'noise':
        return np.clip(1 + rng.normal(0, params['sigma'], (n, n)), 0.05, None)
    raise ValueError(kind)


def main():
    src, dst, table = sys.argv[1], sys.argv[2], sys.argv[3]
    mid_ev = float(sys.argv[4]) if len(sys.argv) > 4 else -5.5
    lay = R.layout(src)
    sensor = R.read_sensor(src, lay).copy()
    h, w = sensor.shape
    white = 2 ** lay['bits'] - 1
    chan = R.channel_map(lay, *CFA_PHASE)
    mult = np.array([lay['wb']['r'], lay['wb']['g'], lay['wb']['b']])
    mid = 2.0 ** mid_ev
    rng = np.random.default_rng(7)

    # coloured background/gaps
    gap = np.array(GAP_RGB) * mid / mult
    out = lay['black'] + gap[chan] * (white - lay['black'])

    top, left = lay['crop_top_left']
    step = TILE + GAP
    rows = (h - 2 * top - GAP) // step
    cols = (w - 2 * left - GAP) // step
    y0 = top + (h - 2 * top - rows * step + GAP) // 2
    x0 = left + (w - 2 * left - cols * step + GAP) // 2
    tiles = []
    k = 0
    for r in range(rows):
        for c in range(cols):
            kind, params = LAYOUT[k % len(LAYOUT)]
            ys, xs = y0 + r * step, x0 + c * step
            scene = mid * tile_scene(kind, params, TILE, rng)
            raw = scene[..., None] / mult  # neutral: equal white-balanced RGB
            block = chan[ys:ys + TILE, xs:xs + TILE]
            out[ys:ys + TILE, xs:xs + TILE] = lay['black'] + np.take_along_axis(raw, block[..., None], axis=2)[..., 0] * (white - lay['black'])
            tiles.append({'row': r, 'col': c, 'y': ys, 'x': xs, 'size': TILE, 'kind': kind, 'params': params})
            k += 1
    sensor[:, :] = np.clip(np.round(out), 0, white).astype(np.uint16)
    R.write_sensor(src, dst, lay, sensor)
    print('neutralised lens corrections:', R.neutralise_lens(dst))
    Path(table).write_text(json.dumps({'source': src, 'rows': rows, 'cols': cols, 'tile': TILE, 'gap': GAP, 'mid_ev': mid_ev,
                                       'gap_rgb': GAP_RGB, 'image': [h, w], 'crop_top_left': lay['crop_top_left'],
                                       'tiles': tiles}, indent=1))
    print(f'{rows}x{cols} = {rows * cols} tiles ({len(LAYOUT)} kinds, repeated) written to {dst}')


if __name__ == '__main__':
    main()
