"""Reads the camera's C1-C7 custom settings (read-only) and saves them as
recipes the app uses to name looks (src/lib/camera-recipes.json).

Usage: python3 -I read_slots.py <any local RAF> [workdir]
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
PROJECT = HERE.parents[1]
HARNESS = PROJECT / 'out/XRFCHarness.app/Contents/MacOS/xrfc-harness'
OUT = PROJECT / 'src/lib/camera-recipes.json'

FILM = {1: ('provia', None), 2: ('velvia', None), 3: ('astia', None), 4: ('proNegHi', None), 5: ('proNegStd', None),
        6: ('monochrome', None), 7: ('monochrome', 'Ye'), 8: ('monochrome', 'R'), 9: ('monochrome', 'G'), 10: ('sepia', None),
        11: ('classicChrome', None), 12: ('acros', None), 13: ('acros', 'Ye'), 14: ('acros', 'R'), 15: ('acros', 'G'),
        16: ('eterna', None), 17: ('classicNeg', None), 18: ('bleachBypass', None), 19: ('nostalgicNeg', None), 20: ('realaAce', None)}
LEVEL = {1: 'off', 2: 'weak', 3: 'strong'}
SIZE = {1: 'small', 2: 'large'}
NR = {20480: 4, 24576: 3, 0: 2, 4096: 1, 8192: 0, 12288: -1, 16384: -2, 28672: -3, 32768: -4}
MONO = {'acros', 'monochrome', 'sepia'}


def main():
    raf = sys.argv[1]
    work = sys.argv[2] if len(sys.argv) > 2 else str(PROJECT / 'out')
    out = subprocess.run([str(HARNESS), 'slots', raf], check=True, capture_output=True, text=True,
                         env={**os.environ, 'XRFC_WORK_DIR': work}).stdout
    recipes = []
    for line in out.splitlines():
        m = re.match(r'C(\d) name="([^"]*)" load=0 (.*)', line)
        if not m:
            continue
        v = {k: int(x) for k, x in re.findall(r'(\w+)=(-?\d+)', m.group(3))}
        film, mono_filter = FILM[v['FilmSimulation']]
        grain = LEVEL[v.get('GrainEffect', 1)]
        recipes.append({
            'slot': int(m.group(1)),
            'name': m.group(2).strip(),
            'recipe': {
                'filmSim': film, 'monoFilter': mono_filter,
                'grain': grain, 'grainSize': SIZE.get(v.get('GrainEffectSize')) if grain != 'off' else None,
                'colorChrome': LEVEL[v.get('ChromeEffect', 1)], 'colorChromeBlue': LEVEL[v.get('ColorChromeBlue', 1)],
                'dynamicRange': v.get('DynamicRange'),
                'highlight': v['HighlightTone'] / 10, 'shadow': v['ShadowTone'] / 10,
                'color': None if film in MONO else v.get('Color', 0) / 10,
                'sharpness': v.get('Sharpness', 0) / 10, 'noiseReduction': NR.get(v.get('NoiseReduction'), 0),
                'clarity': v.get('Clarity', 0) / 10,
                'monoWarmCool': None if film not in MONO else v.get('BlackImageTone', 0) / 10,
                'monoMagentaGreen': None if film not in MONO else 0,
            },
        })
    if not recipes:
        raise SystemExit(f'no custom settings read:\n{out}')
    exiftool = PROJECT / 'node_modules/exiftool-vendored.pl/bin/exiftool'
    model = subprocess.run([str(exiftool), '-s3', '-Model', raf], check=True, capture_output=True, text=True).stdout.strip()
    OUT.write_text(json.dumps({'model': model, 'slots': recipes}, indent=1) + '\n')
    for r in recipes:
        print(f"C{r['slot']} {r['name']}: {r['recipe']}")


if __name__ == '__main__':
    main()
