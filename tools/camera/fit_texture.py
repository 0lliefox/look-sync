"""Calibrates Lightroom's texture controls (grain, clarity, sharpening, noise
reduction) against the camera, using the texture chart (make_texture_chart.py).

  1. The camera develops the chart at neutral texture (grain off, clarity 0,
     sharpness 0, NR 0) and at every other value of each texture setting.
  2. Neutral: a batched pattern search finds the Lightroom sharpening, noise
     reduction and texture that measure (read_texture.py) like the camera's
     neutral development.
  3. Each setting: Lightroom's response to its control(s) is rendered once on a
     grid around the neutral settings; every camera value is then matched by
     interpolating that grid. Sharpening, clarity and NR are matched relative
     to neutral on both sides (so lens-correction softening in the camera's
     corners cancels out); grain is matched absolutely.

Usage: python3 -I fit_texture.py <workdir>       (camera connected, Photoshop installed)
Writes src/lib/calibrated-texture.json. Re-running reuses camera developments and
Camera Raw measurements already in <workdir>.
"""
import itertools
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
PROJECT = HERE.parents[1]
HARNESS = PROJECT / 'out/XRFCHarness.app/Contents/MacOS/xrfc-harness'
OUT = PROJECT / 'src/lib/calibrated-texture.json'
CARRIER = Path(os.environ.get('LOOK_SYNC_FUJI', 'carriers')).expanduser() / '2026/2026-10-27/DSCF0125.RAF'
LEVEL = {'off': 1, 'weak': 2, 'strong': 3}
SIZE = {'small': 1, 'large': 2}
# The camera's NoiseReduction codes, listed by the camera (caps) in +4 .. -4 order;
# -4 (32768) is what RAFs shot at NR -4 report as current.
NR_CODES = {4: 20480, 3: 24576, 2: 0, 1: 4096, 0: 8192, -1: 12288, -2: 16384, -3: 28672, -4: 32768}

NEUTRAL_CAM = {'GrainEffect': 1, 'GrainEffectSize': 1, 'Clarity': 0, 'Sharpness': 0, 'NoiseReduction': NR_CODES[0]}
CASES = (
    [('grain', f'{s}/{z}', {'GrainEffect': LEVEL[s], 'GrainEffectSize': SIZE[z]}) for s in ('weak', 'strong') for z in ('small', 'large')]
    + [('clarity', v, {'Clarity': v * 10}) for v in (-5, -4, -3, -2, -1, 1, 2, 3, 4, 5)]
    + [('sharpness', v, {'Sharpness': v * 10}) for v in (-4, -3, -2, -1, 1, 2, 3, 4)]
    + [('noiseReduction', v, {'NoiseReduction': NR_CODES[v]}) for v in (-4, -3, -2, -1, 1, 2, 3, 4)]
)
CAM_COMMON = ['FileType=9', 'FilmSimulation=1', 'DynamicRange=400', 'HighlightTone=0', 'ShadowTone=0', 'Color=0',
              'ChromeEffect=1', 'ColorChromeBlue=1', 'SmoothSkinEffect=1']

LR_BASE = {'Version': '17.2', 'ProcessVersion': '15.4', 'WhiteBalance': 'As Shot', 'CameraProfile': 'Camera PROVIA/Standard',
           'ConvertToGrayscale': 'False', 'HasSettings': 'True', 'GrainAmount': 0, 'Clarity2012': 0,
           'SharpenEdgeMasking': 0, 'ColorNoiseReduction': 25}
# Neutral search: (control, low, high, start, first step)
NEUTRAL_CONTROLS = [('Sharpness', 0, 150, 40, 20), ('SharpenRadius', 0.5, 3.0, 1.0, 0.4), ('SharpenDetail', 0, 100, 25, 20),
                    ('LuminanceSmoothing', 0, 100, 30, 20), ('Texture', -100, 100, 0, 20)]
NEUTRAL_KEYS = ['mod_3', 'mod_4', 'mod_6', 'mod_9', 'mod_14', 'overshoot', 'rise', 'noise_std']
# Per-setting grids: the control(s) varied, and the features that judge them
GRIDS = {
    'sharpness': ({'Sharpness': [0, 15, 30, 45, 60, 80, 100, 125, 150], 'SharpenRadius': [0.5, 0.7, 1.0, 1.4, 2.0, 3.0]},
                  ['mod_3', 'mod_4', 'mod_6', 'mod_9', 'mod_14', 'overshoot', 'rise']),
    'clarity': ({'Clarity2012': list(range(-100, 101, 10))}, ['mod_14', 'mod_22', 'mod_35', 'mod_56', 'mod_90']),
    'noiseReduction': ({'LuminanceSmoothing': list(range(0, 101, 5))}, ['noise_std']),
    'grain': ({'GrainAmount': [10, 25, 40, 60, 80, 100], 'GrainSize': [10, 25, 40, 60, 80], 'GrainFrequency': [20, 40, 60, 80]},
              ['grain_std', 'grain_fine', 'grain_medium', 'grain_coarse']),
}
INTEGER_CONTROLS = {'Sharpness', 'SharpenDetail', 'LuminanceSmoothing', 'Texture', 'Clarity2012', 'GrainAmount', 'GrainSize', 'GrainFrequency'}


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def features(read):
    """Texture feature vector from a read_texture.py result."""
    tiles = read['tiles']
    f = {}
    flat = [t for t in tiles if t['kind'] == 'flat']
    f['grain_std'] = float(np.mean([t['hp_std'] for t in flat]))
    for b in ('fine', 'medium', 'coarse'):
        f[f'grain_{b}'] = float(np.mean([t[f'grain_{b}'] for t in flat]))
    for p in (3, 4, 6, 9, 14, 22, 35, 56, 90):
        sel = [t for t in tiles if t['kind'] == 'sine' and t['params']['period'] == p and t['params']['contrast'] == 0.5]
        f[f'mod_{p}'] = float(np.mean([(t['mod_v'] + t['mod_h']) / 2 for t in sel]))
    # median: the camera's lens correction softens edges near the chart's corners
    edges = [t for t in tiles if t['kind'] == 'edge' and t['overshoot'] is not None]
    f['overshoot'] = float(np.median([max(t['overshoot'], 0.005) for t in edges]))
    f['rise'] = float(np.median([max(t['rise_10_90'], 0.25) for t in edges]))
    f['noise_std'] = float(np.mean([t['hp_std'] for t in tiles if t['kind'] == 'noise']))
    return f


def log_loss(f, target, keys):
    return float(np.mean([(np.log(max(f[k], 1e-6)) - np.log(max(target[k], 1e-6))) ** 2 for k in keys]))


def lr_attrs(x):
    crs = dict(LR_BASE)
    for k, v in x.items():
        crs[k] = f'{v:+.1f}' if k == 'SharpenRadius' else int(round(v)) if k in INTEGER_CONTROLS else v
    return crs


class Lightroom:
    """Renders the chart through Camera Raw (Photoshop) and measures it; results are cached on disk."""

    def __init__(self, work, raf, chart):
        self.work, self.raf, self.chart = work, raf, chart
        self.cache_file = work / 'lr_cache.json'
        self.cache = json.loads(self.cache_file.read_text()) if self.cache_file.exists() else {}
        self.geometry, self.n = None, 0

    def key(self, x):
        return json.dumps(lr_attrs(x), sort_keys=True)

    def read(self, img, out):
        args = ['python3', '-I', str(HERE / 'read_texture.py'), str(self.chart), str(img), str(out)]
        run(args + (['--geometry', str(self.geometry)] if self.geometry else []))
        img.unlink()
        return features(json.loads(out.read_text()))

    def measure(self, xs):
        """Features for each settings dict in xs, rendering only the ones not measured before."""
        todo = list({self.key(x): x for x in xs if self.key(x) not in self.cache}.values())
        for start in range(0, len(todo), 40):
            batch = todo[start:start + 40]
            names = [f'lr{self.n + i}' for i in range(len(batch))]
            self.n += len(batch)
            jobs = self.work / 'jobs.json'
            jobs.write_text(json.dumps([{'name': n, 'crs': lr_attrs(x)} for n, x in zip(names, batch)]))
            for attempt in range(2):  # Photoshop occasionally fails a render
                try:
                    run(['node', str(HERE / 'chart_acr.js'), str(self.raf), str(self.work / 'lr'), str(jobs)])
                    break
                except subprocess.CalledProcessError:
                    if attempt:
                        raise
            imgs = [self.work / 'lr' / f'{n}.jpg' for n in names]
            if self.geometry is None:  # locate the tiles once, then reuse the geometry
                self.cache[self.key(batch[0])] = self.read(imgs[0], self.work / 'lr_geometry.json')
                self.geometry = self.work / 'lr_geometry.json'
                batch, names, imgs = batch[1:], names[1:], imgs[1:]
            with ThreadPoolExecutor(4) as pool:
                feats = list(pool.map(lambda a: self.read(a[0], self.work / f'lr_{a[1]}.json'), zip(imgs, names)))
            for x, f in zip(batch, feats):
                self.cache[self.key(x)] = f
            self.cache_file.write_text(json.dumps(self.cache))
            for n in names:
                (self.work / f'lr_{n}.json').unlink(missing_ok=True)
        return [self.cache[self.key(x)] for x in xs]


def fit_neutral(lr, cam):
    """Batched pattern search: every round renders one step up and down for each control."""
    x = {name: start for name, _, _, start, _ in NEUTRAL_CONTROLS}
    steps = {name: step for name, _, _, _, step in NEUTRAL_CONTROLS}
    best = log_loss(lr.measure([x])[0], cam, NEUTRAL_KEYS)
    for _ in range(25):
        trials = []
        for name, lo, hi, _, _ in NEUTRAL_CONTROLS:
            for d in (1, -1):
                t = dict(x)
                t[name] = float(np.clip(x[name] + d * steps[name], lo, hi))
                if t[name] != x[name]:
                    trials.append(t)
        losses = [log_loss(f, cam, NEUTRAL_KEYS) for f in lr.measure(trials)]
        i = int(np.argmin(losses))
        if losses[i] < best - 1e-4:
            x, best = trials[i], losses[i]
        else:
            if all(steps[n] <= (hi - lo) / 80 for n, lo, hi, _, _ in NEUTRAL_CONTROLS):
                break
            steps = {n: s / 2 for n, s in steps.items()}
        print(f'neutral: loss {best:.4f}  {x}', flush=True)
    return x, best


def interpolate(axes, values, points):
    """Multilinear interpolation of values (grid shape + features) at points (n, dims)."""
    idx, wts = [], []
    for d, ax in enumerate(axes):
        ax = np.asarray(ax, float)
        i = np.clip(np.searchsorted(ax, points[:, d]) - 1, 0, len(ax) - 2)
        idx.append(i)
        wts.append(np.clip((points[:, d] - ax[i]) / (ax[i + 1] - ax[i]), 0, 1))
    out = 0
    for corner in itertools.product((0, 1), repeat=len(axes)):
        w = np.prod([wt if c else 1 - wt for wt, c in zip(wts, corner)], axis=0)
        out = out + w[:, None] * values[tuple(i + c for i, c in zip(idx, corner))]
    return out


def fit_cases(kind, lr, neutral_x, lr_neutral, cam_neutral, cam_cases):
    axes_spec, keys = GRIDS[kind]
    names = list(axes_spec)
    axes = [axes_spec[n] for n in names]
    grid_x = [{**neutral_x, **dict(zip(names, combo))} for combo in itertools.product(*axes)]
    feats = lr.measure(grid_x)
    values = np.array([[f[k] for k in keys] for f in feats]).reshape([len(a) for a in axes] + [len(keys)])
    fine = np.array(list(itertools.product(*[np.linspace(a[0], a[-1], 201 if len(axes) == 1 else 61 if len(axes) == 2 else 31) for a in axes])))
    pred = interpolate(axes, values, fine)
    n0 = np.array([lr_neutral[k] for k in keys])
    c0 = np.array([cam_neutral[k] for k in keys])
    out = {}
    for label, cam_f in cam_cases:
        c = np.array([cam_f[k] for k in keys])
        if kind == 'grain':
            # grain adds to whatever texture there already is: compare the grain's own std
            g_cam = np.sqrt(max(c[0] ** 2 - c0[0] ** 2, 1e-6))
            g_lr = np.sqrt(np.maximum(pred[:, 0] ** 2 - n0[0] ** 2, 1e-6))
            err = (np.log(g_lr / g_cam) / 0.1) ** 2 + (((pred[:, 1:] - c[1:]) / 0.1) ** 2).sum(axis=1)
        else:
            err = ((np.log(np.maximum(pred, 1e-6) / n0) - np.log(np.maximum(c, 1e-6) / c0)) ** 2).mean(axis=1)
        i = int(np.argmin(err))
        x = {n: float(v) for n, v in zip(names, fine[i])}
        out[str(label)] = {'lightroom': {n: (round(v, 1) if n == 'SharpenRadius' else int(round(v))) for n, v in x.items()},
                           'loss': float(err[i]), 'camera': {k: cam_f[k] for k in keys}}
        print(f'{kind:15} {str(label):12} -> {out[str(label)]["lightroom"]}  (loss {err[i]:.4f})', flush=True)
    return out


def develop_on_camera(work, raf, chart):
    """Camera developments (cached): neutral first, then every case. Returns features per case."""
    manifest = work / 'camera.json'
    if manifest.exists():
        return json.loads(manifest.read_text())
    env = {**os.environ, 'XRFC_WORK_DIR': str(work)}
    battery = next(l for l in run([str(HARNESS), 'battery'], env=env).splitlines() if l.startswith('BATTERY'))
    if int(dict(kv.split('=') for kv in battery.split()[1:])['body_percent']) < 25:
        raise SystemExit(f'camera battery low ({battery}); charge it or connect USB power, then rerun')
    cam_dir = work / 'camera'
    cam_dir.mkdir(exist_ok=True)
    for f in cam_dir.iterdir():
        f.unlink()

    def args(over):
        return CAM_COMMON + [f'{k}={v}' for k, v in {**NEUTRAL_CAM, **over}.items()]

    cmd = [str(HARNESS), 'convert', str(raf), str(cam_dir)] + args({})
    for _, _, over in CASES:
        cmd += ['--'] + args(over)
    out = run(cmd, env=env)
    if 'WARN' in out:
        print(out, flush=True)
    files = [l[3:] for l in out.splitlines() if l.startswith('OK ')]
    if len(files) != len(CASES) + 1:
        raise SystemExit(f'camera conversions failed:\n{out}')
    geometry = work / 'cam_geometry.json'
    run(['python3', '-I', str(HERE / 'read_texture.py'), str(chart), files[0], str(geometry)])

    def read(i):
        res = work / f'cam_{i}.json'
        run(['python3', '-I', str(HERE / 'read_texture.py'), str(chart), files[i], str(res), '--geometry', str(geometry)])
        return features(json.loads(res.read_text()))

    with ThreadPoolExecutor(4) as pool:
        feats = [features(json.loads(geometry.read_text()))] + list(pool.map(read, range(1, len(files))))
    result = {'neutral': feats[0], 'cases': [[kind, label, f] for (kind, label, _), f in zip(CASES, feats[1:])]}
    manifest.write_text(json.dumps(result, indent=1))
    for f in files:  # 120 MB TIFFs; the measurements are kept
        Path(f).unlink()
    return result


def main():
    work = Path(sys.argv[1])
    work.mkdir(parents=True, exist_ok=True)
    raf, chart = work / 'TEX_DR400.RAF', work / 'TEX_DR400.json'
    if not raf.exists():
        print(run(['python3', '-I', str(HERE / 'make_texture_chart.py'), str(CARRIER), str(raf), str(chart), '-5.5']).strip())

    cam = develop_on_camera(work, raf, chart)
    print('camera neutral:', {k: round(v, 3) for k, v in cam['neutral'].items()}, flush=True)
    lr = Lightroom(work, raf, chart)
    neutral_x, neutral_loss = fit_neutral(lr, cam['neutral'])
    lr_neutral = lr.measure([neutral_x])[0]
    # keep the hand-measured real-photo correction (real_texture.py) across re-runs
    previous = json.loads(OUT.read_text()) if OUT.exists() else {}
    results = {**({'realPhoto': previous['realPhoto']} if 'realPhoto' in previous else {}), 'neutral': {'lightroom': {k: (round(v, 1) if k == 'SharpenRadius' else int(round(v))) for k, v in neutral_x.items()},
                           'loss': neutral_loss, 'camera': cam['neutral'], 'lightroom_measured': lr_neutral}}
    for kind in GRIDS:
        cases = [(label, f) for k, label, f in cam['cases'] if k == kind]
        results[kind] = fit_cases(kind, lr, neutral_x, lr_neutral, cam['neutral'], cases)
        OUT.write_text(json.dumps(results, indent=1) + '\n')
    print(f'saved texture calibration to {OUT} ({lr.n} Camera Raw renders)')


if __name__ == '__main__':
    main()
