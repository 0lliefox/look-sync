"""Refines a camera-calibrated look on real photos, against the camera's own JPGs.

The chart calibration (calibrate_looks.py) fits Camera Raw to the camera on
synthetic patches. Real scenes add things the chart can't show, so this fits a
small correction on top of it, using real RAF+JPG pairs: the same 52 controls
as fit_chart.py (tone and channel curve offsets, HSL, saturation, vibrance,
calibration), applied on top of the chart fit, solved by ridge-regularised
Gauss-Newton on 8x8 block colours (CIEDE2000 metric as real_compare.py). It is
checked on held-out photos from other days and only kept if they improve on
both the chart fit and any refinement the look already has.

Usage: python3 -I refine_real.py <workdir> <pairs.json> "<look label>" <trainDays> <testDay>... [--train N] [--test N]
       python3 -I refine_real.py <workdir> <pairs.json> "<look label>" auto [--train N] [--test N]
       python3 -I refine_real.py <workdir> <pairs.json> "<look label>" --transfer-from "<refined look label>"
  pairs.json: [{day, raf, jpg, label}] (local, downloaded files only)
  trainDays: one day or a comma-separated list; auto alternates the look's days between training and test.
  --transfer-from tries another look's correction (e.g. the same recipe at another DR) on all of this look's photos.
  --looks <file> fits looks from another file, e.g. src/lib/calibrated-sony-looks.json, whose looks start
    from Adobe's profile alone (attrs {} and no curves) as there is no chart fit for them.
  --rounds N re-measures the Jacobian at the fitted point N-1 more times, for looks far from where they start.
Updates src/lib/calibrated-looks.json; the chart fit is kept as chartAttrs/chartCurves.
Re-run it after calibrate_looks.py, which rewrites looks from the chart alone.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
LOOKS = PROJECT / 'src/lib/calibrated-looks.json'
sys.path.insert(0, str(HERE))
from compare_charts import ciede2000, srgb_to_lab  # noqa: E402
from fit_chart import CHANNEL_KNOTS, KNOTS, PROBES, RANGE  # noqa: E402
from real_compare import block_mean, load  # noqa: E402

LAM = (0.3, 0.1, 0.03)  # ridge strengths tried at each step (relative)
BATCH = 60


def corrected(entry, x):
    """The look's calibration with correction x applied on top of the chart fit."""
    attrs = dict(entry.get('chartAttrs', entry['attrs']))
    base_curves = entry.get('chartCurves', entry['curves']) or {}
    offsets = {'': {}, 'Red': {}, 'Green': {}, 'Blue': {}}
    for (name, _), v in zip(PROBES, x):
        if 'knot' in name:
            ch, k = name.split('knot')
            offsets[ch][int(k)] = v
        elif round(v):
            attrs[name] = int(np.clip(round(attrs.get(name, 0) + v), -RANGE, RANGE))
    curves = {}
    for ch, knots in (('', KNOTS), ('Red', CHANNEL_KNOTS), ('Green', CHANNEL_KNOTS), ('Blue', CHANNEL_KNOTS)):
        old = np.array(base_curves.get(f'ToneCurvePV2012{ch}', [[0, 0], [255, 255]]), float)
        xs = np.unique(np.concatenate([old[:, 0], np.linspace(0, 255, 18)]))
        y = np.interp(xs, old[:, 0], old[:, 1])
        off = np.interp(y, [0] + knots + [255], [0] + [offsets[ch].get(k, 0.0) for k in knots] + [0])
        y = np.maximum.accumulate(np.clip(y + off, 0, 255))
        curves[f'ToneCurvePV2012{ch}'] = [[float(a), round(float(b), 2)] for a, b in zip(xs, y)]
    return {'attrs': attrs, 'curves': curves}


def find_alignment(ref, img):
    """Scale and offset placing img on ref's central region (lens corrections differ slightly)."""
    g = ref.mean(axis=2)
    h, w = g.shape
    m = int(min(h, w) * 0.08)
    core = (g[m:h - m, m:w - m] - g[m:h - m, m:w - m].mean()) / (g[m:h - m, m:w - m].std() + 1e-9)
    pil = Image.fromarray((img * 255).astype(np.uint8))
    best = (-2, None)
    for scale in np.arange(0.96, 1.0401, 0.01):
        cand = np.asarray(pil.resize((round(w * scale), round(h * scale)), Image.BILINEAR), dtype=np.float64).mean(axis=2) / 255
        ch, cw = cand.shape
        gy, gx = (ch - h) // 2, (cw - w) // 2
        for dy in range(-6, 7, 2):
            for dx in range(-6, 7, 2):
                y0, x0 = gy + m + dy, gx + m + dx
                if y0 < 0 or x0 < 0 or y0 + core.shape[0] > ch or x0 + core.shape[1] > cw:
                    continue
                p = cand[y0:y0 + core.shape[0], x0:x0 + core.shape[1]]
                score = (((p - p.mean()) / (p.std() + 1e-9)) * core).mean()
                if score > best[0]:
                    best = (score, (float(scale), y0, x0, m))
    return best


def apply_alignment(img, geo, shape):
    scale, y0, x0, m = geo
    h, w = shape
    pil = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8))
    cand = np.asarray(pil.resize((round(w * scale), round(h * scale)), Image.BILINEAR), dtype=np.float64) / 255
    return cand[y0:y0 + h - 2 * m, x0:x0 + w - 2 * m]


class Photos:
    """Camera targets and Camera Raw renders for a set of real photos, as 8x8 block colours."""

    def __init__(self, work, pairs, tag):
        self.work, self.pairs, self.tag = work, pairs, tag
        self.geo, self.target, self.target_rgb, self.n = {}, {}, {}, 0

    def render(self, calibrations):
        """calibrations: list of calibration dicts -> list of {photo name: (lab blocks, rgb blocks)}."""
        jobs = []
        for i, cal in enumerate(calibrations):
            for p in self.pairs:
                jobs.append({'name': f'{self.tag}{self.n}_{i}_{p["name"]}', 'raf': p['raf'], 'jpg': p['jpg'], 'calibration': cal, 'i': i, 'photo': p['name']})
        self.n += 1
        out = [dict() for _ in calibrations]
        rdir = self.work / 'renders'
        rdir.mkdir(parents=True, exist_ok=True)
        for start in range(0, len(jobs), BATCH):
            batch = jobs[start:start + BATCH]
            jf = self.work / 'jobs.json'
            jf.write_text(json.dumps(batch))
            for attempt in range(2):  # Photoshop occasionally fails a render
                try:
                    subprocess.run(['node', str(HERE / 'render_real.js'), str(rdir), str(jf)], check=True, capture_output=True, text=True)
                    break
                except subprocess.CalledProcessError as err:
                    if attempt:
                        raise RuntimeError(err.stdout + err.stderr) from err
            for j in batch:
                img_file = rdir / f'{j["name"]}.jpg'
                out[j['i']][j['photo']] = self.blocks(j['photo'], load(img_file))
                img_file.unlink()
        return out

    def blocks(self, photo, img):
        p = next(p for p in self.pairs if p['name'] == photo)
        if photo not in self.geo:
            ref = load(p['jpg'])
            score, geo = find_alignment(ref, img)
            self.geo[photo] = (geo, ref.shape[:2], score)
            scale, y0, x0, m = geo
            rgb = block_mean(ref[m:ref.shape[0] - m, m:ref.shape[1] - m])
            self.target_rgb[photo], self.target[photo] = rgb, srgb_to_lab(rgb)
        geo, shape, _ = self.geo[photo]
        rgb = block_mean(apply_alignment(img, geo, shape))
        return srgb_to_lab(rgb), rgb


def usable(cam_rgb, acr_rgb):
    return (cam_rgb.max(axis=-1) < 0.985) & (cam_rgb.max(axis=-1) > 0.02) & (acr_rgb.max(axis=-1) < 0.995)


def score(photos, rendered):
    """Mean CIEDE2000 per photo (usable blocks), averaged over photos."""
    per = []
    for name, (lab, rgb) in rendered.items():
        sel = usable(photos.target_rgb[name], rgb)
        per.append(float(ciede2000(photos.target[name][sel], lab[sel]).mean()))
    return float(np.mean(per)), per


def spread(items, n):
    """Up to n items, taken in turn from each day and evenly through each day."""
    days = {}
    for p in sorted(items, key=lambda p: p['raf']):
        days.setdefault(p['day'], []).append(p)
    count = {d: 0 for d in days}
    while sum(count.values()) < min(n, len(items)):
        for d in sorted(days, key=lambda d: (count[d] / len(days[d]), d)):
            if count[d] < len(days[d]):
                count[d] += 1
                break
    return [ps[int(i)] for d, ps in days.items() for i in np.linspace(0, len(ps) - 1, count[d]) if count[d]]


def split_days(pairs):
    """Alternate days (in date order) between training and test."""
    days = sorted({p['day'] for p in pairs})
    return days[::2] if len(days) > 1 else days, days[1::2]


def keep(entry, x, report):
    """Store correction x on the look, keeping the chart fit alongside."""
    cal = corrected(entry, x)
    entry.setdefault('chartAttrs', entry['attrs'])
    entry.setdefault('chartCurves', entry['curves'])
    entry['attrs'], entry['curves'], entry['realPhoto'] = cal['attrs'], cal['curves'], report
    entry.pop('realPhotoRejected', None)


def transfer(work, pairs, label, source):
    """Try a refined look's correction on another look's photos; keep it if they improve."""
    looks = json.loads(LOOKS.read_text())
    key = next(k for k, v in looks.items() if v['label'] == label)
    done = next(v for v in looks.values() if v['label'] == source)['realPhoto']
    x = np.array(done['x']) if 'x' in done else np.array([done['params'].get(p, 0.0) for p, _ in PROBES])
    V = Photos(work, pairs, 'tf')
    print(f'{label}: {len(pairs)} photos, correction from {source}', flush=True)
    before, after = V.render([corrected(looks[key], np.zeros(len(PROBES))), corrected(looks[key], x)])
    ok = [n for n, (_, _, s) in V.geo.items() if s >= 0.8]
    b_dE, b_per = score(V, {n: before[n] for n in ok})
    a_dE, a_per = score(V, {n: after[n] for n in ok})
    better = sum(a < b for a, b in zip(a_per, b_per))
    print(f'  photos: dE {b_dE:.3f} -> {a_dE:.3f} ({better}/{len(ok)} photos better)', flush=True)
    report = {'transferFrom': source, 'test': len(ok), 'test_dE': [b_dE, a_dE], 'testImproved': f'{better}/{len(ok)}', 'x': [round(float(v), 3) for v in x]}
    looks = json.loads(LOOKS.read_text())
    if a_dE < b_dE - 0.03:
        keep(looks[key], x, report)
        print(f'  kept: {LOOKS.name} updated', flush=True)
    else:
        looks[key]['realPhotoRejected'] = report
        print('  not kept', flush=True)
    LOOKS.write_text(json.dumps(looks, indent=1) + '\n')


def main():
    global LOOKS
    args = sys.argv[1:]

    def opt(name, default):
        if name in args:
            i = args.index(name)
            value = args[i + 1]
            del args[i:i + 2]
            return int(value)
        return default

    def opt_str(name):
        if name in args:
            i = args.index(name)
            value = args[i + 1]
            del args[i:i + 2]
            return value
        return None

    source = opt_str('--transfer-from')
    LOOKS = Path(opt_str('--looks') or LOOKS).resolve()
    n_train, n_test, rounds = opt('--train', 12), opt('--test', 24), opt('--rounds', 1)
    work, pairs_file, label, *days = args
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    pairs = [p for p in json.loads(Path(pairs_file).read_text()) if p['label'] == label]
    for p in pairs:
        p['name'] = f"{p['day']}_{Path(p['raf']).stem}"
    if source:
        return transfer(work, spread(pairs, n_test), label, source)
    if days == ['auto']:
        train_days, test_days = split_days(pairs)
    else:
        train_days, test_days = days[0].split(','), days[1:]
    train = spread([p for p in pairs if p['day'] in train_days], n_train)
    test = spread([p for p in pairs if p['day'] in test_days], n_test)
    looks = json.loads(LOOKS.read_text())
    key = next(k for k, v in looks.items() if v['label'] == label)
    entry = looks[key]
    current = {'attrs': entry['attrs'], 'curves': entry['curves']} if 'realPhoto' in entry else None
    print(f'{label}: {len(train)} training photos ({len(train_days)} days), {len(test)} test photos ({len(test_days)} days)', flush=True)

    T = Photos(work, train, 'tr')
    x = np.zeros(len(PROBES))
    jac_file = work / 'jacobian.npz'
    base = T.render([corrected(entry, x)])[0]
    poor = [n for n, (_, _, s) in T.geo.items() if s < 0.8]
    if poor:
        print(f'  alignment poor for {poor}; ignored', flush=True)
    names = [p['name'] for p in train if p['name'] not in poor]
    base_dE, _ = score(T, {n: base[n] for n in names})
    print(f'  training photos now: dE {base_dE:.3f}', flush=True)

    sel = {n: usable(T.target_rgb[n], base[n][1]) for n in names}
    target = np.concatenate([T.target[n][sel[n]] for n in names])
    weights = np.concatenate([np.full(sel[n].sum(), 1 / sel[n].sum()) for n in names])  # each photo counts equally
    sw = np.sqrt(weights * len(names))[:, None]

    best = (base_dE, x.copy(), base)
    for rnd in range(rounds):
        lab = np.concatenate([best[2][n][0][sel[n]] for n in names])
        if rnd:
            jac_file = work / f'jacobian{rnd}.npz'
            print(f'  round {rnd}: re-measuring the Jacobian at the fitted point', flush=True)
        if jac_file.exists():
            J = np.load(jac_file)['J']
        else:
            probes = []
            for i, (_, d) in enumerate(PROBES):
                xi = best[1].copy()
                xi[i] += d
                probes.append(corrected(entry, xi))
            rendered = T.render(probes)
            J = np.stack([(np.concatenate([r[n][0][sel[n]] for n in names]) - lab) / d for r, (_, d) in zip(rendered, PROBES)], axis=-1)
            np.savez(jac_file, J=J)
        J = np.nan_to_num(J)
        Jw = (J * sw[:, :, None]).reshape(-1, len(PROBES))

        improved = False
        for it in range(3):
            resid = ((target - lab) * sw).ravel()
            scale = np.trace(Jw.T @ Jw) / len(PROBES)
            cands = [best[1] + np.linalg.solve(Jw.T @ Jw + lam * scale * np.eye(len(PROBES)), Jw.T @ resid) for lam in LAM]
            rendered = T.render([corrected(entry, c) for c in cands])
            scores = [score(T, {n: r[n] for n in names})[0] for r in rendered]
            print(f'  step {it}: ' + '  '.join(f'lam {lam}: dE {s:.3f}' for lam, s in zip(LAM, scores)), flush=True)
            i = int(np.argmin(scores))
            if scores[i] >= best[0] - 0.01:
                break
            best, improved = (scores[i], cands[i], rendered[i]), True
            lab = np.concatenate([best[2][n][0][sel[n]] for n in names])
        if not improved:
            break

    print(f'  training photos: dE {base_dE:.3f} -> {best[0]:.3f}', flush=True)
    V = Photos(work, test, 'te')
    rendered = V.render([corrected(entry, np.zeros(len(PROBES))), corrected(entry, best[1])] + ([current] if current else []))
    ok = [n for n, (_, _, s) in V.geo.items() if s >= 0.8]
    b_dE, b_per = score(V, {n: rendered[0][n] for n in ok})
    a_dE, a_per = score(V, {n: rendered[1][n] for n in ok})
    better = sum(a < b for a, b in zip(a_per, b_per))
    print(f'  held-out photos: dE {b_dE:.3f} -> {a_dE:.3f} ({better}/{len(ok)} photos better)', flush=True)
    c_dE = score(V, {n: rendered[2][n] for n in ok})[0] if current else None
    if current:
        print(f'  current refinement on the same photos: dE {c_dE:.3f}', flush=True)

    report = {'trainDays': train_days, 'testDays': test_days, 'train': len(names), 'test': len(ok),
              'train_dE': [base_dE, best[0]], 'test_dE': [b_dE, a_dE], 'testImproved': f'{better}/{len(ok)}',
              'params': {p: round(float(v), 2) for (p, _), v in zip(PROBES, best[1]) if abs(v) >= 0.5},
              'x': [round(float(v), 3) for v in best[1]]}
    looks = json.loads(LOOKS.read_text())  # re-read: other looks may have been refined meanwhile
    entry = looks[key]
    if a_dE < b_dE - 0.03 and (c_dE is None or a_dE <= c_dE):
        keep(entry, best[1], report)
        print(f'  kept: {LOOKS.name} updated', flush=True)
    else:
        entry['realPhotoRejected'] = report
        print('  not kept: held-out photos did not improve enough', flush=True)
    LOOKS.write_text(json.dumps(looks, indent=1) + '\n')


if __name__ == '__main__':
    main()
