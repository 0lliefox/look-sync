"""Calibrates Lightroom settings for each look against the camera itself.

For every look: a synthetic chart (built from one of your RAFs shot at the
look's DR, so exposure handling matches real photos) is developed on the
connected camera with the look's settings, then fit_chart.py finds the
Lightroom settings that make Camera Raw match it. Results are collected in
src/lib/calibrated-looks.json, which the app uses for matching recipes.

Usage: python3 -I calibrate_looks.py <workdir> [lookName ...]
Needs: the camera connected in USB RAW CONV. mode, Photoshop installed.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
PROJECT = HERE.parents[1]
HARNESS = PROJECT / 'out/XRFCHarness.app/Contents/MacOS/xrfc-harness'
# Folder of your own RAFs that holds the carriers below (its <year>/<date>/ layout).
FUJI = Path(os.environ.get('LOOK_SYNC_FUJI', 'carriers')).expanduser()
OUT = PROJECT / 'src/lib/calibrated-looks.json'

# One of your RAFs per DR setting carries each chart (a RAF converts at its own DR or lower).
CARRIERS = {
    100: (FUJI / '2026/2026-10-27/DSCF0143.RAF', -11, 0),
    200: (FUJI / '2026/2026-10-27/DSCF0059.RAF', -11, -1),
    400: (FUJI / '2026/2026-10-27/DSCF0125.RAF', -11, -2),
}
FILM_CODES = {'provia': 1, 'velvia': 2, 'astia': 3, 'proNegHi': 4, 'proNegStd': 5, 'classicChrome': 11,
              'acros': 12, 'eterna': 16, 'classicNeg': 17, 'bleachBypass': 18, 'nostalgicNeg': 19, 'realaAce': 20}
LEVEL = {'off': 1, 'weak': 2, 'strong': 3}

# Your looks: saved X RAW STUDIO recipes and the in-camera variants found in your library.
LOOKS = [
    ('PORTRA 800 (highlights -1)', dict(filmSim='classicChrome', dynamicRange=400, highlight=-1, shadow=-0.5, color=3, colorChrome='strong', colorChromeBlue='off')),
    ('PORTRA 800', dict(filmSim='classicChrome', dynamicRange=400, highlight=-2, shadow=-0.5, color=3, colorChrome='strong', colorChromeBlue='off')),
    ('PORTRA 800 (chrome weak, highlights -1.5, shadows +0.5)', dict(filmSim='classicChrome', dynamicRange=400, highlight=-1.5, shadow=0.5, color=3, colorChrome='weak', colorChromeBlue='off')),
    ('PORTRA 800 (DR100)', dict(filmSim='classicChrome', dynamicRange=100, highlight=-2, shadow=-0.5, color=3, colorChrome='strong', colorChromeBlue='off')),
    ('PRO NEG 160C', dict(filmSim='nostalgicNeg', dynamicRange=200, highlight=-1.5, shadow=-1.5, color=4, colorChrome='strong', colorChromeBlue='weak')),
    ('PRO NEG 160C (DR400)', dict(filmSim='nostalgicNeg', dynamicRange=400, highlight=-1.5, shadow=-1.5, color=4, colorChrome='strong', colorChromeBlue='weak')),
    ('PRO NEG 160C (DR100)', dict(filmSim='nostalgicNeg', dynamicRange=100, highlight=-1.5, shadow=-1.5, color=4, colorChrome='strong', colorChromeBlue='weak')),
    ('FUJI NEG', dict(filmSim='proNegHi', dynamicRange=100, highlight=0, shadow=-2, color=-2, colorChrome='strong', colorChromeBlue='off')),
    ('FUJI NEG (DR400)', dict(filmSim='proNegHi', dynamicRange=400, highlight=0, shadow=-2, color=-2, colorChrome='strong', colorChromeBlue='off')),
    ('REALA ACE', dict(filmSim='classicNeg', dynamicRange=400, highlight=-1.5, shadow=-2, color=2, colorChrome='strong', colorChromeBlue='strong')),
    ('REALA ACE (DR100)', dict(filmSim='classicNeg', dynamicRange=100, highlight=-1.5, shadow=-2, color=2, colorChrome='strong', colorChromeBlue='strong')),
    ('ETERNA SUMMER', dict(filmSim='eterna', dynamicRange=400, highlight=2.5, shadow=0, color=4, colorChrome='strong', colorChromeBlue='weak')),
    ('KODAK VISION3', dict(filmSim='eterna', dynamicRange=100, highlight=3, shadow=4, color=3, colorChrome='strong', colorChromeBlue='off')),
    ('Reala Ace (custom)', dict(filmSim='realaAce', dynamicRange=100, highlight=-1, shadow=0, color=0, colorChrome='weak', colorChromeBlue='weak')),
    ('KODAK T-MAX P3200', dict(filmSim='acros', dynamicRange=400, highlight=1, shadow=3, color=None, colorChrome='off', colorChromeBlue='off')),
    ('Reala Ace (custom, DR200)', dict(filmSim='realaAce', dynamicRange=200, highlight=-1, shadow=0, color=0, colorChrome='weak', colorChromeBlue='weak')),
]

TONE_FIELDS = ['filmSim', 'monoFilter', 'dynamicRange', 'highlight', 'shadow', 'color', 'colorChrome', 'colorChromeBlue']


def fmt(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def tone_key(r):
    """Same key format as the app (see recipeNames / calibration lookup)."""
    return ';'.join(f'{f}={fmt(r.get(f))}' for f in TONE_FIELDS)


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def camera_args(r):
    return ['FileType=7', f"DynamicRange={r['dynamicRange']}", 'Clarity=0', 'GrainEffect=1', 'Sharpness=0', 'SmoothSkinEffect=1',
            f"FilmSimulation={FILM_CODES[r['filmSim']]}", f"HighlightTone={int(r['highlight'] * 10)}",
            f"ShadowTone={int(r['shadow'] * 10)}"] + ([f"Color={int(r['color'] * 10)}"] if r['color'] is not None else []) + [
            f"ChromeEffect={LEVEL[r['colorChrome']]}", f"ColorChromeBlue={LEVEL[r['colorChromeBlue']]}"]


MIN_BATTERY = 25


def check_battery(env):
    """Stops before a camera session if the battery is low, rather than dying halfway."""
    out = run([str(HARNESS), 'battery'], env=env)
    line = next(l for l in out.splitlines() if l.startswith('BATTERY'))
    fields = dict(kv.split('=') for kv in line.split()[1:])
    percent = int(fields['body_percent'])
    print(f'camera battery {percent}%', flush=True)
    if percent < MIN_BATTERY:
        raise SystemExit(f'camera battery at {percent}%: charge it or connect USB power, then rerun')


def main():
    work = Path(sys.argv[1])
    work.mkdir(parents=True, exist_ok=True)
    only = set(sys.argv[2:])
    looks = [l for l in LOOKS if not only or l[0] in only]
    results = json.loads(OUT.read_text()) if OUT.exists() else {}
    env = {**os.environ, 'XRFC_WORK_DIR': str(work)}

    for dr, (carrier, lo, hi) in CARRIERS.items():
        group = [l for l in looks if l[1]['dynamicRange'] == dr]
        if not group:
            continue
        chart_raf, chart_json = work / f'chart_DR{dr}.RAF', work / f'chart_DR{dr}.json'
        if not chart_raf.exists():
            print(run(['python3', '-I', str(HERE / 'make_chart.py'), str(carrier), str(chart_raf), str(chart_json), str(dr), str(lo), str(hi)]).strip(), flush=True)
        # one camera session per chart: convert every look in turn
        cam_dir = work / f'camera_DR{dr}'
        cam_dir.mkdir(exist_ok=True)
        for f in cam_dir.iterdir():
            f.unlink()
        check_battery(env)
        args = []
        for i, (_, r) in enumerate(group):
            args += (['--'] if i else []) + camera_args(r)
        out = run([str(HARNESS), 'convert', str(chart_raf), str(cam_dir)] + args, env=env)
        files = [line[3:] for line in out.splitlines() if line.startswith('OK ')]
        if len(files) != len(group):
            raise RuntimeError(f'camera conversions failed for DR{dr}:\n{out}')
        for (name, r), cam_file in zip(group, files):
            slug = ''.join(c if c.isalnum() else '_' for c in name)
            cam_read = work / f'cam_{slug}.json'
            run(['python3', '-I', str(HERE / 'read_chart.py'), str(chart_json), cam_file, str(cam_read)])
            base = json.loads(run(['node', str(HERE / 'base_settings.js'), json.dumps(r)]))
            base_file = work / f'base_{slug}.json'
            base_file.write_text(json.dumps(base))
            probes = work / f"probes_{''.join(c if c.isalnum() else '_' for c in base['profileName'])}_DR{dr}.json"
            print(f'== {name}  ({base["profileName"]}, DR{dr})', flush=True)
            try:
                fit_out = run(['python3', '-I', str(HERE / 'fit_chart.py'), str(chart_json), str(chart_raf), str(cam_read),
                               str(base_file), str(work / f'fit_{slug}'), '--probes', str(probes), '--relinearize'])
            except subprocess.CalledProcessError as err:
                # keep the previous calibration for this look and carry on with the rest
                print(f'   FAILED, keeping the previous calibration: {(err.stderr or "").strip()[-300:]}', flush=True)
                continue
            print('   ' + fit_out.strip().splitlines()[-1], flush=True)
            fit = json.loads((work / f'fit_{slug}' / 'fit.json').read_text())
            neutral = {'Version', 'ProcessVersion', 'WhiteBalance', 'CameraProfile', 'ConvertToGrayscale', 'Clarity2012', 'GrainAmount', 'HasSettings'}
            results[tone_key({**r, 'monoFilter': None})] = {
                'label': name,
                'recipe': r,
                'profile': base['profileName'],
                'attrs': {k: v for k, v in fit['attrs'].items() if k not in neutral},
                'curves': fit['curves'],
                'report': fit['report'],
            }
            OUT.write_text(json.dumps(results, indent=1) + '\n')
    print(f'saved {len(results)} calibrated looks to {OUT}')


if __name__ == '__main__':
    main()
