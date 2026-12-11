"""Patch-by-patch colour difference between two read charts (read_chart.py output).

Usage: python3 -I compare_charts.py <reference.json> <candidate.json> [label]
Reports CIEDE2000 over patches that are unclipped in the reference, overall and
by lightness band, plus mean lightness/chroma/hue offsets.
"""
import json
import sys

import numpy as np


def srgb_to_lab(rgb):
    rgb = np.clip(np.asarray(rgb, float), 0, 1)
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = lin @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def ciede2000(lab1, lab2):
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p, h2p = np.degrees(np.arctan2(b1, a1p)) % 360, np.degrees(np.arctan2(b2, a2p)) % 360
    dLp, dCp = L2 - L1, C2p - C1p
    dh = h2p - h1p
    dh = np.where(C1p * C2p == 0, 0, np.where(dh > 180, dh - 360, np.where(dh < -180, dh + 360, dh)))
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dh / 2))
    Lpm, Cpm = (L1 + L2) / 2, (C1p + C2p) / 2
    hs = h1p + h2p
    hpm = np.where(C1p * C2p == 0, hs, np.where(np.abs(h1p - h2p) <= 180, hs / 2, np.where(hs < 360, (hs + 360) / 2, (hs - 360) / 2)))
    T = 1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm)) + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63))
    RC = 2 * np.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7))
    SL = 1 + 0.015 * (Lpm - 50) ** 2 / np.sqrt(20 + (Lpm - 50) ** 2)
    SC, SH = 1 + 0.045 * Cpm, 1 + 0.015 * Cpm * T
    RT = -np.sin(np.radians(60 * np.exp(-(((hpm - 275) / 25) ** 2)))) * RC
    return np.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH))


def load(path):
    d = json.loads(open(path).read())['patches']
    return np.array([p['out_rgb'] for p in d]), np.array([p['wb_rgb'] for p in d])


def compare(ref_path, cand_path):
    ref, wb = load(ref_path)
    cand, _ = load(cand_path)
    ok = (ref.max(axis=1) < 0.985) & (ref.max(axis=1) > 0.01) & (cand.max(axis=1) < 0.999)
    lr, lc = srgb_to_lab(ref[ok]), srgb_to_lab(cand[ok])
    de = ciede2000(lr, lc)
    out = {'n': int(ok.sum()), 'dE': float(de.mean()), 'dE90': float(np.percentile(de, 90))}
    for name, lo, hi in (('shadows', 0, 35), ('mids', 35, 70), ('highlights', 70, 101)):
        sel = (lr[:, 0] >= lo) & (lr[:, 0] < hi)
        out[name] = float(de[sel].mean()) if sel.any() else float('nan')
    out['dL'] = float((lc[:, 0] - lr[:, 0]).mean())
    cr, cc = np.hypot(lr[:, 1], lr[:, 2]), np.hypot(lc[:, 1], lc[:, 2])
    out['chroma'] = float(cc[cr > 10].mean() / cr[cr > 10].mean())
    return out


if __name__ == '__main__':
    r = compare(sys.argv[1], sys.argv[2])
    label = sys.argv[3] if len(sys.argv) > 3 else sys.argv[2]
    print(f"{label:42} dE {r['dE']:5.2f} (90th pct {r['dE90']:5.2f})  shadows {r['shadows']:5.2f}  mids {r['mids']:5.2f}  highlights {r['highlights']:5.2f}  "
          f"dL {r['dL']:+5.1f}  chroma x{r['chroma']:.2f}  [{r['n']} patches]")
