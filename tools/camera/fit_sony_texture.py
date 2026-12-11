"""Fits Lightroom sharpening and noise reduction for Sony looks on real photos.

There is no camera chart for Sony, so this works on your own ARW+JPG pairs, as
real_texture.py compares them: full-size Camera Raw renders (with the app's
fitted look) against the camera's JPGs, L* detail split into spatial bands in a
grid of tiles, scored by the mean |log2(Lightroom / camera)|.

1. Sharpening (amount, radius, detail) by coordinate search on low-ISO photos,
   where noise reduction barely matters.
2. Luminance noise reduction per ISO band, with that sharpening, because the
   camera's "Normal" high-ISO NR gets stronger as ISO rises.
Each is checked on photos from other days and kept only if they improve on
Lightroom's defaults.

Usage: python3 -I fit_sony_texture.py <workdir> <pairs.json>
  pairs.json: [{day, raf, jpg, label, iso}] (local, downloaded files only)
Writes src/lib/calibrated-sony-texture.json.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
OUT = PROJECT / 'src/lib/calibrated-sony-texture.json'
sys.path.insert(0, str(HERE))
from real_texture import bands, tiles  # noqa: E402

DEFAULTS = {'Sharpness': 40, 'SharpenRadius': 1.0, 'SharpenDetail': 25, 'SharpenEdgeMasking': 0, 'LuminanceSmoothing': 0}
SHARPEN_GRID = {
    'Sharpness': [0, 20, 40, 60, 80, 100, 120],
    'SharpenRadius': [0.6, 0.8, 1.0, 1.3, 1.7, 2.2],
    'SharpenDetail': [0, 25, 50, 75],
}
NR_GRID = [0, 5, 10, 20, 30, 40, 55, 70]
ISO_BANDS = [200, 800, 3200, 102400]  # upper bounds; the camera's NR follows ISO
BATCH = 24


def radius(r):
    return f'{"+" if r >= 0 else ""}{r:.1f}'


class Renders:
    """Full-size renders of photos with setting overrides, reduced to band features and cached."""

    def __init__(self, work):
        self.work = work
        self.cache_file = work / 'features.json'
        self.cache = json.loads(self.cache_file.read_text()) if self.cache_file.exists() else {}
        self.camera = {}

    @staticmethod
    def key(photo, overrides):
        return photo['name'] + '|' + json.dumps(overrides, sort_keys=True)

    def camera_bands(self, photo):
        if photo['name'] not in self.camera:
            self.camera[photo['name']] = np.array([bands(t) for t in tiles(photo['jpg'])])
        return self.camera[photo['name']]

    def features(self, todo):
        """todo: [(photo, overrides)] -> {key: band array}, rendering what isn't cached."""
        need = [(p, o) for p, o in todo if self.key(p, o) not in self.cache]
        rdir = self.work / 'renders'
        rdir.mkdir(parents=True, exist_ok=True)
        for start in range(0, len(need), BATCH):
            batch = need[start:start + BATCH]
            jobs = []
            for i, (p, o) in enumerate(batch):
                attrs = dict(o)
                if 'SharpenRadius' in attrs:
                    attrs['SharpenRadius'] = radius(attrs['SharpenRadius'])
                jobs.append({'name': f'{p["name"]}_{start + i}', 'raf': p['raf'], 'jpg': p['jpg'], 'overrides': attrs})
            jf = self.work / 'jobs.json'
            jf.write_text(json.dumps(jobs))
            for attempt in range(2):  # Photoshop occasionally fails a render
                try:
                    subprocess.run(['node', str(HERE / 'render_real.js'), str(rdir), str(jf), '0'], check=True, capture_output=True, text=True)
                    break
                except subprocess.CalledProcessError as err:
                    if attempt:
                        raise RuntimeError(err.stdout + err.stderr) from err
            for job, (p, o) in zip(jobs, batch):
                img = rdir / f'{job["name"]}.jpg'
                self.cache[self.key(p, o)] = np.array([bands(t) for t in tiles(img)]).tolist()
                img.unlink()
            self.cache_file.write_text(json.dumps(self.cache))
        return {self.key(p, o): np.array(self.cache[self.key(p, o)]) for p, o in todo}

    def score(self, photos, overrides):
        """Mean |log2 ratio| per photo, averaged; and the per-band median ratio."""
        feats = self.features([(p, overrides) for p in photos])
        per, ratios = [], []
        for p in photos:
            cam, lr = self.camera_bands(p), feats[self.key(p, overrides)]
            ok = (cam > 0.05) & (lr > 0.05)  # flat or clipped tiles carry no information
            r = np.where(ok, np.log2(np.maximum(lr, 1e-6) / np.maximum(cam, 1e-6)), np.nan)
            per.append(float(np.nanmean(np.abs(r))))
            ratios.append(np.nanmedian(r, axis=0))
        return float(np.mean(per)), per, 2 ** np.nanmean(ratios, axis=0)


def spread(items, n):
    items = sorted(items, key=lambda p: p['raf'])
    return items if len(items) <= n else [items[int(i)] for i in np.linspace(0, len(items) - 1, n)]


def split(photos, n):
    """Train on alternate days, test on the others."""
    days = sorted({p['day'] for p in photos})
    train_days, test_days = set(days[::2]), set(days[1::2])
    return spread([p for p in photos if p['day'] in train_days], n), spread([p for p in photos if p['day'] in test_days], n)


def coordinate_search(R, photos, start, grid, fixed=None):
    best = dict(start)
    best_score = R.score(photos, {**best, **(fixed or {})})[0]
    for sweep in range(2):
        changed = False
        for name, values in grid.items():
            scores = {v: R.score(photos, {**best, name: v, **(fixed or {})})[0] for v in values}
            v = min(scores, key=scores.get)
            print(f'    {name}: ' + '  '.join(f'{k}:{s:.3f}' for k, s in scores.items()), flush=True)
            if scores[v] < best_score - 1e-4 and v != best[name]:
                best[name], best_score, changed = v, scores[v], True
        if not changed:
            break
    return best, best_score


def main():
    work, pairs_file = Path(sys.argv[1]), sys.argv[2]
    work.mkdir(parents=True, exist_ok=True)
    pairs = [p for p in json.loads(Path(pairs_file).read_text()) if not p.get('effect')]
    for p in pairs:
        p['name'] = f"{p['day']}_{Path(p['raf']).stem}"
    R = Renders(work)
    report = {}

    # 1. sharpening, on low-ISO photos
    low = [p for p in pairs if p['iso'] <= ISO_BANDS[0]]
    train, test = split(low, 8)
    print(f'sharpening: {len(train)} training, {len(test)} test photos (ISO <= {ISO_BANDS[0]})', flush=True)
    sharpen, s = coordinate_search(R, train, {k: DEFAULTS[k] for k in SHARPEN_GRID}, SHARPEN_GRID)
    before, b_per, b_bands = R.score(test, DEFAULTS)
    after, a_per, a_bands = R.score(test, {**DEFAULTS, **sharpen})
    better = sum(a < b for a, b in zip(a_per, b_per))
    print(f'  {sharpen}: training {s:.3f}; held-out {before:.3f} -> {after:.3f} ({better}/{len(test)} better)', flush=True)
    print('  band ratios (1-2, 2-6, 6-16, 16-40 px) defaults ' + ' '.join(f'{x:.2f}' for x in b_bands) +
          ' / fitted ' + ' '.join(f'{x:.2f}' for x in a_bands), flush=True)
    keep_sharpen = after < before - 0.01
    report['sharpening'] = {'train': len(train), 'test': len(test), 'test_score': [before, after], 'testImproved': f'{better}/{len(test)}',
                            'bandRatios': [list(map(float, b_bands)), list(map(float, a_bands))], 'kept': keep_sharpen}
    sharpening = sharpen if keep_sharpen else {k: DEFAULTS[k] for k in SHARPEN_GRID}

    # 2. luminance NR per ISO band, with that sharpening
    noise = []
    lo = 0
    for hi in ISO_BANDS:
        group = [p for p in pairs if lo < p['iso'] <= hi]
        train, test = split(group, 6)
        print(f'noise reduction ISO {lo + 1}-{hi}: {len(train)} training, {len(test)} test photos', flush=True)
        if len(train) < 3 or len(test) < 3:
            print('  too few photos; Lightroom default kept', flush=True)
            noise.append({'maxIso': hi, 'LuminanceSmoothing': DEFAULTS['LuminanceSmoothing'], 'kept': False})
            lo = hi
            continue
        scores = {v: R.score(train, {**DEFAULTS, **sharpening, 'LuminanceSmoothing': v})[0] for v in NR_GRID}
        print('    LuminanceSmoothing: ' + '  '.join(f'{k}:{s:.3f}' for k, s in scores.items()), flush=True)
        v = min(scores, key=scores.get)
        before, b_per, _ = R.score(test, {**DEFAULTS, **sharpening})
        after, a_per, a_bands = R.score(test, {**DEFAULTS, **sharpening, 'LuminanceSmoothing': v})
        better = sum(a < b for a, b in zip(a_per, b_per))
        kept = v != DEFAULTS['LuminanceSmoothing'] and after < before - 0.01
        print(f'  LuminanceSmoothing {v}: held-out {before:.3f} -> {after:.3f} ({better}/{len(test)} better){"" if kept else "; not kept"}', flush=True)
        noise.append({'maxIso': hi, 'LuminanceSmoothing': v if kept else DEFAULTS['LuminanceSmoothing'], 'kept': kept,
                      'test_score': [before, after], 'testImproved': f'{better}/{len(test)}', 'bandRatios': list(map(float, a_bands))})
        lo = hi

    table = {
        'note': 'Fitted on real ARW+JPG pairs by tools/camera/fit_sony_texture.py; noise reduction by ISO band.',
        'sharpening': {**sharpening, 'SharpenRadius': sharpening['SharpenRadius'], 'SharpenEdgeMasking': 0},
        'noiseReduction': [{'maxIso': n['maxIso'], 'LuminanceSmoothing': n['LuminanceSmoothing']} for n in noise],
        'report': {**report, 'noiseReduction': noise},
    }
    OUT.write_text(json.dumps(table, indent=1) + '\n')
    print(f'wrote {OUT.name}', flush=True)


if __name__ == '__main__':
    main()
