"""Writes a synthetic test-chart RAF: the sensor data of a real X-T5 RAF is
replaced by flat patches of known (white-balanced) camera RGB, so the camera's
own processor can be measured patch by patch.

Usage: python3 -I make_chart.py <source.RAF> <out.RAF> <patches.json> [seed] [loEV] [hiEV]
  loEV/hiEV: patch level range in EV relative to sensor white (default -9 0)
"""
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import raf_raw as R  # noqa: E402

PATCH = 168  # photosites per patch side (multiple of 6)
GAP = 36     # black gap between patches, makes them easy to find in the output
CFA_PHASE = (1, 1)
GREY_STEPS = 40


def patch_values(n, seed, lo_ev, hi_ev):
    """Grey ramps plus colours spread over hue, saturation and brightness,
    with levels between 2**lo_ev and 2**hi_ev of sensor white."""
    rng = np.random.default_rng(seed)
    grey = np.geomspace(2.0 ** (lo_ev - 1), 2.0 ** hi_ev, GREY_STEPS)
    vals = [(g, g, g) for g in grey]
    vals += [(g, g, g) for g in grey[::-1]]  # second ramp, reversed position
    while len(vals) < n:
        top = 2 ** rng.uniform(lo_ev, hi_ev)  # brightest channel, log-uniform
        rgb = top * rng.uniform(0, 1, 3)
        rgb[rng.integers(3)] = top
        vals.append(tuple(rgb))
    return np.array(vals[:n])


def main():
    src, dst, table = sys.argv[1], sys.argv[2], sys.argv[3]
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 0
    lo_ev = float(sys.argv[5]) if len(sys.argv) > 5 else -9.0
    hi_ev = float(sys.argv[6]) if len(sys.argv) > 6 else 0.0
    lay = R.layout(src)
    sensor = R.read_sensor(src, lay).copy()
    h, w = sensor.shape
    white = 2 ** lay['bits'] - 1
    chan = R.channel_map(lay, *CFA_PHASE)
    mult = np.array([lay['wb']['r'], lay['wb']['g'], lay['wb']['b']])

    # active (cropped) image area; the patches avoid the masked border
    top, left = lay['crop_top_left']
    step = PATCH + GAP
    rows = (h - 2 * top - GAP) // step
    cols = (w - 2 * left - GAP) // step
    y0 = top + (h - 2 * top - rows * step + GAP) // 2
    x0 = left + (w - 2 * left - cols * step + GAP) // 2
    values = patch_values(rows * cols, seed, lo_ev, hi_ev)
    # orientation markers: the two top-left patches bright white, the other corners black
    bright, dark = 2.0 ** hi_ev, 2.0 ** (lo_ev - 1)
    for idx in (0, 1):
        values[idx] = (bright, bright, bright)
    for r, c in ((0, cols - 1), (rows - 1, 0), (rows - 1, cols - 1)):
        values[r * cols + c] = (dark, dark, dark)

    # mid-grey gaps and border: every patch edge stays visible, even around dark patches
    gap_level = 2.0 ** ((lo_ev + hi_ev) / 2)
    gap_raw = gap_level / mult
    out = lay['black'] + gap_raw[chan] * (white - lay['black'])
    patches = []
    k = 0
    for r in range(rows):
        for c in range(cols):
            ys, xs = y0 + r * step, x0 + c * step
            wb_rgb = values[k]
            raw_rgb = wb_rgb / mult  # undo the as-shot WB the camera will apply
            block = chan[ys:ys + PATCH, xs:xs + PATCH]
            out[ys:ys + PATCH, xs:xs + PATCH] = lay['black'] + raw_rgb[block] * (white - lay['black'])
            patches.append({'row': r, 'col': c, 'y': ys, 'x': xs, 'size': PATCH, 'wb_rgb': [float(v) for v in wb_rgb]})
            k += 1
    sensor[:, :] = np.clip(np.round(out), 0, white).astype(np.uint16)
    R.write_sensor(src, dst, lay, sensor)
    print('neutralised lens corrections:', R.neutralise_lens(dst))
    Path(table).write_text(json.dumps({'source': src, 'rows': rows, 'cols': cols, 'patch': PATCH, 'gap': GAP, 'gap_level': gap_level,
                                       'image': [h, w], 'crop_top_left': lay['crop_top_left'], 'wb': lay['wb'],
                                       'patches': patches}, indent=1))
    print(f'{rows}x{cols} = {rows * cols} patches written to {dst}')


if __name__ == '__main__':
    main()
