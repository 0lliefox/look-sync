"""Fits Lightroom settings so Camera Raw renders a chart RAF like the camera does.

Usage:
  python3 -I fit_chart.py <chart.json> <chart.RAF> <camera_read.json> <base.json> <workdir> [--probes <probes.json>]

  base.json: {"crs": {...starting crs attrs...}}  (profile, WB, process version...)
  Writes <workdir>/fit.json with the fitted attrs + point curve and a report.

Method:
  1. Tone: a crs:ToneCurvePV2012 point curve that maps Camera Raw's grey ramp
     onto the camera's, refined twice against real renders.
  2. Colour: each colour slider is nudged once (one render each) to measure
     how every patch's Lab colour moves; the slider values that best match
     the camera are solved by ridge-regularised least squares, then checked
     with a final render.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
from compare_charts import ciede2000, srgb_to_lab  # noqa: E402

HUES = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']
# Tone: offsets (in 0-255 output units) at these point-curve knots
KNOTS = [16, 40, 64, 96, 128, 160, 192, 224]
CHANNEL_KNOTS = [32, 96, 160, 224]  # per-channel curves: tone-dependent colour casts
PROBES = (
    [(f'knot{k}', 12) for k in KNOTS]
    + [(f'{ch}knot{k}', 8) for ch in ('Red', 'Green', 'Blue') for k in CHANNEL_KNOTS]
    + [(f'HueAdjustment{h}', 20) for h in HUES]
    + [(f'SaturationAdjustment{h}', 20) for h in HUES]
    + [(f'LuminanceAdjustment{h}', 20) for h in HUES]
    + [('Saturation', 15), ('Vibrance', 15)]
    + [('RedHue', 20), ('RedSaturation', 20), ('GreenHue', 20), ('GreenSaturation', 20),
       ('BlueHue', 20), ('BlueSaturation', 20)]
)
RANGE = 100
GREY_WEIGHT = 4.0


def settings(base, x):
    """crs attrs + point curve for a parameter vector x (same order as PROBES)."""
    attrs = dict(base)
    offsets = {'': {}, 'Red': {}, 'Green': {}, 'Blue': {}}
    for (name, _), v in zip(PROBES, x):
        if 'knot' in name:
            ch, k = name.split('knot')
            offsets[ch][int(k)] = v
        elif round(v):
            attrs[name] = int(np.clip(round(v), -RANGE, RANGE))

    def curve(knots, off):
        pts = [[0.0, 0.0]] + [[float(k), float(np.clip(k + off.get(k, 0.0), 0, 255))] for k in knots] + [[255.0, 255.0]]
        ys = np.maximum.accumulate([p[1] for p in pts])  # keep the curve monotone
        return [[p[0], float(y)] for p, y in zip(pts, ys)]

    # Camera Raw ignores the per-channel curves unless the curve is named
    # "Custom" and all three channel curves are present.
    attrs['ToneCurveName2012'] = 'Custom'
    curves = {'ToneCurvePV2012': curve(KNOTS, offsets[''])}
    for ch in ('Red', 'Green', 'Blue'):
        curves[f'ToneCurvePV2012{ch}'] = curve(CHANNEL_KNOTS, offsets[ch])
    return attrs, curves


def run(cmd, attempts=2):
    """Runs a step, retrying once: Photoshop occasionally fails a render."""
    for attempt in range(attempts):
        try:
            return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
        except subprocess.CalledProcessError as err:
            if attempt == attempts - 1:
                raise RenderFailed((err.stderr or err.stdout or '').strip()[-500:]) from err


class RenderFailed(Exception):
    pass


class Renderer:
    def __init__(self, chart_json, raf, workdir):
        self.chart_json, self.raf, self.dir = chart_json, raf, Path(workdir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.geometry = None
        self.look = None  # Adobe look profile (e.g. Camera CLASSIC Neg), passed through unchanged

    def render(self, jobs):
        """jobs: [(name, attrs, curves)] -> {name: patches}"""
        spec = [{'name': n, 'crs': a, 'curves': c, 'look': self.look} for n, a, c in jobs]
        jf = self.dir / 'jobs.json'
        jf.write_text(json.dumps(spec))
        run(['node', str(HERE / 'chart_acr.js'), self.raf, str(self.dir / 'renders'), str(jf)])
        out = {}
        for n, _, _ in jobs:
            img = self.dir / 'renders' / f'{n}.jpg'
            read = self.dir / f'read_{n}.json'
            if self.geometry is None:
                run(['python3', '-I', str(HERE / 'read_chart.py'), self.chart_json, str(img), str(read)])
                self.geometry = read
            else:
                run(['python3', '-I', str(HERE / 'read_chart.py'), self.chart_json, str(img), str(read), '--geometry', str(self.geometry)])
            out[n] = json.loads(read.read_text())['patches']
            (self.dir / 'renders' / f'{n}.jpg').unlink()  # full-size renders are large
        return out


def rgb(patches):
    return np.array([p['out_rgb'] for p in patches])


def grey_indices(patches):
    wb = np.array([p['wb_rgb'] for p in patches])
    return np.where((np.ptp(wb, axis=1) < 1e-9))[0]


def fit_curve(acr_grey, cam_grey, previous=None):
    """Point curve (0-255) taking current Camera Raw grey output to the camera's."""
    x, y = acr_grey.mean(axis=1) * 255, cam_grey.mean(axis=1) * 255
    order = np.argsort(x)
    x, y = x[order], y[order]
    good = (x > 0.5) & (x < 254.5) & (y < 254.5)
    x, y = x[good], np.maximum.accumulate(y[good])
    knots = np.unique(np.clip(np.round(np.interp(np.linspace(0, 1, 14), np.linspace(0, 1, len(x)), x)), 1, 254))
    ky = np.interp(knots, x, y)
    pts = [(0.0, 0.0)] + list(zip(knots, ky)) + [(255.0, 255.0)]
    if previous is not None:
        # compose with the curve already applied: new(x0) = correction(previous(x0))
        px, py = np.array(previous).T
        xs = np.linspace(0, 255, 18)
        mid = np.interp(xs, px, py)
        cx, cy = np.array(pts).T
        pts = list(zip(xs, np.interp(mid, cx, cy)))
    return [[float(a), float(b)] for a, b in pts]


def usable(cam, acr):
    # NaN samples (a window that fell outside the image) are never used
    ok = np.isfinite(cam).all(axis=1) & np.isfinite(acr).all(axis=1)
    return ok & (np.nan_to_num(cam).max(axis=1) < 0.985) & (np.nan_to_num(cam).max(axis=1) > 0.02) & (np.nan_to_num(acr).max(axis=1) < 0.995)


def score(cam, acr, sel):
    return float(ciede2000(srgb_to_lab(cam[sel]), srgb_to_lab(acr[sel])).mean())


def main():
    chart_json, raf, cam_read, base_file, workdir = sys.argv[1:6]
    cam_p = json.loads(Path(cam_read).read_text())['patches']
    cam = rgb(cam_p)
    base_spec = json.loads(Path(base_file).read_text())
    base = base_spec['crs']
    R = Renderer(chart_json, raf, workdir)
    R.look = base_spec.get('look')
    report = {}

    probes_file = sys.argv[sys.argv.index('--probes') + 1] if '--probes' in sys.argv else None
    target = srgb_to_lab(cam)
    greys = np.zeros(len(cam_p), bool)
    greys[grey_indices(cam_p)] = True

    # ---- Jacobian: one render per parameter around the starting point.
    # It can be reused for other targets with the same base (--probes).
    x = np.zeros(len(PROBES))
    if probes_file and Path(probes_file).exists():
        saved = json.loads(Path(probes_file).read_text())
        lab0, J_full = np.array(saved['lab0']), np.array(saved['J'])
        acr0 = np.array(saved['acr0'])
    else:
        jobs = [('base',) + settings(base, x)]
        for i, (name, d) in enumerate(PROBES):
            xi = np.zeros(len(PROBES))
            xi[i] = d
            jobs.append((f'p_{name}',) + settings(base, xi))
        out = R.render(jobs)
        acr0 = rgb(out['base'])
        lab0 = srgb_to_lab(acr0)
        J_full = np.stack([(srgb_to_lab(rgb(out[f'p_{n}'])) - lab0) / d for n, d in PROBES], axis=-1)  # (patches, 3, params)
        if probes_file:
            Path(probes_file).write_text(json.dumps({'lab0': lab0.tolist(), 'J': J_full.tolist(), 'acr0': acr0.tolist()}))
    report['base_dE'] = score(cam, acr0, usable(cam, acr0))

    # ---- Gauss-Newton: solve with the measured Jacobian, check each step with a
    # real render, and halve the step when Camera Raw responds less linearly than measured.
    sel = usable(cam, acr0) & np.isfinite(J_full).all(axis=(1, 2))
    w = np.where(greys, GREY_WEIGHT, 1.0)[sel]

    def descend(J_full, x, lab, best, tag, rounds=4):
        J = (J_full[sel] * np.sqrt(w)[:, None, None]).reshape(-1, len(PROBES))
        for it in range(rounds):
            resid = ((target - lab)[sel] * np.sqrt(w)[:, None]).ravel()
            lam = 0.02 * len(resid) / len(PROBES)
            dx = np.linalg.solve(J.T @ J + lam * np.eye(len(PROBES)), J.T @ resid)
            improved = False
            for step in (1.0, 0.5, 0.25):
                xt = x + step * dx
                name = f'{tag}{it}_{int(step * 100)}'
                try:
                    acr = rgb(R.render([(name,) + settings(base, xt)])[name])
                except RenderFailed as err:
                    print(f'{tag} {it} step {step}: render failed, treated as no improvement ({err})', flush=True)
                    continue
                d = score(cam, acr, usable(cam, acr))
                report[f'{name}_dE'] = d
                print(f'{tag} {it} step {step}: dE {d:.2f} (greys {score(cam, acr, usable(cam, acr) & greys):.2f})', flush=True)
                if d < best[0] - 0.005:
                    x, lab, best, improved = xt, srgb_to_lab(acr), (d, xt.copy()), True
                    break
            if not improved:
                break
        return x, lab, best

    x, lab, best = descend(J_full, x, lab0, (report['base_dE'], x.copy()), 'iter')

    # Still far off: re-measure the Jacobian around the improved settings and continue.
    if '--relinearize' in sys.argv and best[0] > 1.5:
        x = best[1]
        jobs = [('re_base',) + settings(base, x)]
        for i, (name, d) in enumerate(PROBES):
            xi = x.copy()
            xi[i] += d
            jobs.append((f're_{name}',) + settings(base, xi))
        out = R.render(jobs)
        lab_x = srgb_to_lab(rgb(out['re_base']))
        J2 = np.nan_to_num(np.stack([(srgb_to_lab(rgb(out[f're_{n}'])) - lab_x) / d for n, d in PROBES], axis=-1))
        x, lab, best = descend(J2, x, lab_x, best, 'relin')
    report['final_dE'] = best[0]
    attrs, curves = settings(base, best[1])
    Path(workdir, 'fit.json').write_text(json.dumps({'attrs': attrs, 'curves': curves, 'look': base_spec.get('look'),
                                                     'params': dict(zip([p for p, _ in PROBES], best[1].tolist())), 'report': report}, indent=1))
    print(f"base dE {report['base_dE']:.2f} -> fitted {report['final_dE']:.2f}", flush=True)


if __name__ == '__main__':
    main()
