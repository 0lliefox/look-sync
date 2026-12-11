"""Read and rewrite the sensor data of an uncompressed X-T5 RAF.

The layout values (offset, size, CFA pattern, black level) come from the
RAF's own metadata via exiftool; nothing here is specific to one file.
"""
import json
import subprocess
from pathlib import Path

import numpy as np

EXIFTOOL = Path(__file__).resolve().parents[2] / 'node_modules/exiftool-vendored.pl/bin/exiftool'


def layout(raf):
    out = subprocess.run([str(EXIFTOOL), '-j', '-n', '-G1', '-RAF:all', '-FujiIFD:all', str(raf)],
                         check=True, capture_output=True, text=True)
    t = json.loads(out.stdout)[0]
    if t.get('RAF:RAFCompression', 0) != 0:
        raise ValueError('compressed RAF: only uncompressed RAW is supported')
    w, h = t['FujiIFD:RawImageFullWidth'], t['FujiIFD:RawImageFullHeight']
    cfa = np.array(str(t['RAF:XTransLayout']).split(), dtype=int).reshape(6, 6)
    black = np.array(str(t['FujiIFD:BlackLevel']).split(), dtype=float).mean()
    grb = [float(v) for v in str(t['FujiIFD:WB_GRBLevels']).split()[:3]]
    return {
        'offset': int(t['FujiIFD:StripOffsets']),
        'bytes': int(t['FujiIFD:StripByteCounts']),
        'width': int(w),
        'height': int(h),
        'cfa': cfa,
        'black': black,
        'bits': int(t['FujiIFD:BitsPerSample']),
        'wb': {'r': grb[1] / grb[0], 'g': 1.0, 'b': grb[2] / grb[0]},  # multipliers relative to green
        'crop_top_left': [int(v) for v in str(t['RAF:RawImageCropTopLeft']).split()],
    }


def read_sensor(raf, lay, byteorder='<'):
    with open(raf, 'rb') as f:
        f.seek(lay['offset'])
        data = np.frombuffer(f.read(lay['bytes']), dtype=f'{byteorder}u2')
    return data.reshape(lay['height'], lay['width'])


def channel_map(lay, oy, ox):
    """Colour index (0 R, 1 G, 2 B) of every photosite for a given CFA phase."""
    yy = (np.arange(lay['height'])[:, None] + oy) % 6
    xx = (np.arange(lay['width'])[None, :] + ox) % 6
    return lay['cfa'][yy, xx]


def find_phase(sensor, lay):
    """The CFA phase where same-colour photosites agree best (lowest within-colour spread)."""
    h, w = sensor.shape
    # 36 class means over a central region
    s = sensor[h // 4:h // 4 + 1200, w // 4:w // 4 + 1800].astype(float)
    cls = np.array([[s[i::6, j::6].mean() for j in range(6)] for i in range(6)])
    best = None
    for oy in range(6):
        for ox in range(6):
            # class (i,j) of the sub-region starts at absolute row h//4+i
            assign = np.array([[lay['cfa'][(h // 4 + i + oy) % 6, (w // 4 + j + ox) % 6] for j in range(6)] for i in range(6)])
            spread = sum(cls[assign == c].std() for c in range(3) if (assign == c).any())
            if best is None or spread < best[0]:
                best = (spread, oy, ox, {c: float(cls[assign == c].mean()) for c in range(3)})
    return best


LENS_TAGS = {
    # tag: (number of leading values kept: scale + radii, neutral value for the rest)
    0xF00B: (10, 0.0),    # GeometricDistortionParams: distortion % per radius
    0xF00F: (10, 0.0),    # ChromaticAberrationParams: R/B shifts per radius (last value kept)
    0xF010: (10, 100.0),  # VignettingParams: brightness % per radius
}


def neutralise_lens(raf):
    """Rewrites the embedded lens-correction tables so neither the camera nor
    Camera Raw warps or re-shades the chart: no distortion, flat vignetting,
    no chromatic aberration. Offsets come from exiftool's verbose dump."""
    dump = subprocess.run([str(EXIFTOOL), '-v3', str(raf)], check=True, capture_output=True, text=True).stdout.splitlines()
    data = bytearray(Path(raf).read_bytes())
    done = []
    for i, line in enumerate(dump):
        for tag, (keep, neutral) in LENS_TAGS.items():
            marker = f'Tag 0x{tag:04x} ('
            if marker in line and 'rational64s[' in line:
                count = int(line.split('rational64s[')[1].split(']')[0])
                offset = int(dump[i + 1].split(':')[0].replace('|', '').strip(), 16)
                end = count - 1 if tag == 0xF00F else count
                for k in range(keep, end):
                    struct_off = offset + 8 * k
                    data[struct_off:struct_off + 8] = int(round(neutral * 1000)).to_bytes(4, 'little', signed=True) + (1000).to_bytes(4, 'little', signed=True)
                done.append(f'0x{tag:04x}')
    Path(raf).write_bytes(bytes(data))
    return done


def write_sensor(src_raf, dst_raf, lay, sensor, byteorder='<'):
    data = bytearray(Path(src_raf).read_bytes())
    payload = np.ascontiguousarray(sensor.astype(f'{byteorder}u2')).tobytes()
    assert len(payload) == lay['bytes']
    data[lay['offset']:lay['offset'] + lay['bytes']] = payload
    Path(dst_raf).write_bytes(bytes(data))


if __name__ == '__main__':
    import sys
    raf = sys.argv[1]
    lay = layout(raf)
    print({k: v for k, v in lay.items() if k != 'cfa'})
    for bo in '<>':
        s = read_sensor(raf, lay, bo)
        print(f'byteorder {bo}: min {s.min()} p1 {np.percentile(s, 1):.0f} median {np.median(s):.0f} p99 {np.percentile(s, 99):.0f} max {s.max()}')
    s = read_sensor(raf, lay, '<')
    spread, oy, ox, means = find_phase(s, lay)
    print(f'CFA phase oy={oy} ox={ox} spread {spread:.1f} channel means R {means[0]:.0f} G {means[1]:.0f} B {means[2]:.0f}')
