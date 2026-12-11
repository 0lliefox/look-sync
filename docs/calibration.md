# Calibration

Lightroom can't run Fujifilm's processing, so the app imitates it, and the imitation is measured against the camera itself. [tools/camera/](../tools/camera/) drives the RAW conversion of a USB-connected X-T5 through the `XRFC.dylib` library inside the installed X RAW STUDIO (loaded from the app, never copied):

1. **Synthetic chart RAFs.** `make_chart.py` replaces the sensor data of one of your RAFs (shot at the look's DR setting) with ~950 flat patches of known colour, and neutralises the embedded lens-correction tables. The camera develops these like any RAF.
2. **The camera develops each look** (`xrfc-harness convert`, settings set exactly like X RAW STUDIO does).
3. **Camera Raw renders the same chart** (Photoshop, the same engine as Lightroom) and `fit_chart.py` fits a point curve, per-channel curves and colour sliders so Camera Raw matches the camera patch by patch.
4. **Results** go to `src/lib/calibrated-looks.json`; `calibrate_looks.py` runs the whole thing for every look.

Measured on 24 real October 2026 photos against the camera's JPGs (mean CIEDE2000 on 8×8 block averages): Lightroom default **3.19**, slider model **2.08**, camera-calibrated **1.98**. Exposure compensation from −3 to +2⅓ EV makes no difference, as it is baked into the raw data on both sides.

## Real-photo refinement

The chart can't show everything real scenes do (mixed and artificial light, scene content), so `refine_real.py` fits a small correction on top of a chart-calibrated look. It uses your own RAF+JPG pairs, only files already downloaded (2,664 local pairs across `100_FUJI`), and the same 52 controls as the chart fit. The look's days alternate between tuning and checking, so every correction is judged on photos from days it never saw. A correction is kept only if those photos improve on the chart fit, and on any refinement the look already has. Looks with too few photos of their own (mostly the DR100/DR400 variants) try the correction of the closest refined look instead (`--transfer-from`), checked on all their photos. The chart fit is kept in the look as `chartAttrs`/`chartCurves`. Re-run it after `calibrate_looks.py`, which rewrites looks from the chart alone. `render_real.js` renders the photos.

| Look | Tuned on | Checked on | Colour difference chart → refined | Photos improved |
|---|---|---|---|---|
| PRO NEG 160C | 13 photos, 17 days | 23 photos, 17 other days | 3.30 → 2.44 | 22/23 |
| PORTRA 800 (highlights −1) | 14 photos, 10 days | 24 photos, 9 other days | 2.60 → 2.34 | 18/24 |
| PORTRA 800 | 14 photos, 6 days | 23 photos, 6 other days | 3.21 → 3.00 | 19/23 |
| FUJI NEG | 14 photos, 5 days | 24 photos, 5 other days | 6.41 → 3.69 | 23/24 |
| REALA ACE | 14 photos, 5 days | 24 photos, 4 other days | 4.78 → 3.92 | 23/24 |
| ETERNA SUMMER | 14 photos, 4 days | 14 photos, 4 other days | 2.93 → 2.35 | 13/14 |
| PRO NEG 160C (DR400) | PRO NEG 160C's correction | 23 photos | 3.82 → 2.95 | 19/23 |
| PRO NEG 160C (DR100) | PRO NEG 160C's correction | 8 photos | 2.26 → 2.02 | 7/8 |
| FUJI NEG (DR400) | FUJI NEG's correction | 15 photos | 4.34 → 4.05 | 10/15 |
| REALA ACE (DR100) | REALA ACE's correction | 4 photos | 2.34 → 2.06 | 4/4 |
| KODAK VISION3 | ETERNA SUMMER's correction | 8 photos | 4.15 → 3.68 | 8/8 |

Not kept, so these stay on the chart fit: PORTRA 800 (chrome weak, highlights −1.5, shadows +0.5) (2.90 → 2.88 tuned on its own photos; worse with PORTRA 800 (highlights −1)'s correction), PORTRA 800 (DR100) (worse with either PORTRA correction) and Reala Ace (custom) (already 1.07 on the chart fit; tuning made the other day worse). Reala Ace (custom, DR200) and KODAK T-MAX P3200 have nothing to borrow from or too few photos. Re-running PORTRA 800 (highlights −1) and FUJI NEG on many days replaced their earlier single-day corrections, which scored 2.47 and 4.25 on the same test photos.

Colour difference is the mean CIEDE2000 of 8×8 block colours against the camera JPGs; lower is better. Most FUJI NEG and REALA ACE photos are night shots under artificial light, where the chart calibration is furthest off.

## Sony looks

Sony raw files (ARW) are supported too, so far calibrated for the DSC-RX100M7A. Sony has no recipe format, so a look is what `src/lib/sony.js` reads from the maker notes:

- the processing the camera applied: a creative style (Standard, Neutral, Vivid…), the scene iAuto picked (e.g. Portrait), or a picture profile's gamma (Movie, Cine1…);
- its saturation, contrast, sharpness, DRO and picture effect.

The picture profile's other settings (colour mode, black level, knee) aren't recorded, so each profile is treated as a fixed look and learned from photos.

Each look starts from Adobe's matching camera profile (Camera Standard, Camera Neutral, Camera Portrait…). Picture profiles start from Camera Standard. `refine_real.py --looks src/lib/calibrated-sony-looks.json` then fits the same 52 controls on your own ARW+JPG pairs, checks the fit on other days, and keeps it only if those improve. With `--rounds 2` the fit is re-linearised, for looks that start far off. White balance stays As Shot, because the ARW carries the camera's Kelvin setting and shift. Picture effects (Soft Focus, HDR Painting…) are labelled, not reproduced.

| Look | Tuned on | Checked on | Colour difference Adobe profile → fitted | Photos improved |
|---|---|---|---|---|
| Cine1 profile, saturation +17 | 14 photos, 2 days | 24 photos, another day | 5.24 → 1.85 | 24/24 |
| Movie profile, saturation +32 | 14 photos, 5 days | 24 photos, 5 other days | 4.74 → 2.54 | 24/24 |
| Neutral, DRO auto | 14 photos, 1 day | 10 photos, 2 other days | 2.71 → 1.93 | 10/10 |
| Still profile, saturation +25 | 14 photos, earlier on 2026-09-29 | 24 photos, later that day | 3.02 → 2.27 | 20/24 |
| Portrait, DRO auto | 14 photos, 1 day | 9 photos, 4 other days | 2.26 → 1.42 | 9/9 |
| Cine1 profile | Cine1 +17's correction | 22 photos | 6.49 → 4.58 | 22/22 |
| Movie profile, saturation +11 | Movie +32's correction | 9 photos | 5.94 → 5.81 | 5/9 |

Standard (DRO auto) stays on Camera Standard. That profile is already 2.07 from the camera, and a fitted correction made other days slightly worse (2.20), as DRO auto adapts to each scene. The Still profile was only shot on one day, so its check is on later shots from that same day.

**Sharpening and noise reduction** come from `fit_sony_texture.py` (`calibrated-sony-texture.json`). It renders ARWs at full size and compares their detail and noise with the camera's JPGs, scored the same way as `real_texture.py`. Sharpening is fitted on photos at ISO 200 or below. Luminance noise reduction is fitted per ISO band, because the camera's high-ISO noise reduction gets stronger as ISO rises. Each setting is checked on photos from other days and kept only if they improve on Lightroom's defaults.

| Setting | Fitted | Texture difference on held-out photos, defaults → fitted | Photos improved |
|---|---|---|---|
| Sharpening (ISO ≤ 200) | amount 40, radius 2.2, detail 25 | 0.364 → 0.326 | 8/8 |
| Noise reduction, ISO ≤ 200 | 5 | 0.363 → 0.339 | 4/6 |
| Noise reduction, ISO 201–800 | 30 | 0.533 → 0.266 | 6/6 |
| Noise reduction, ISO 801–3200 | 55 | 0.656 → 0.213 | 6/6 |
| Noise reduction, ISO 3200+ | 55 | 0.856 → 0.264 | 6/6 |

Texture difference is the mean |log2(Lightroom / camera)| of L* detail in four spatial bands over a grid of tiles; 0 is identical. With fitted sharpening, the finest detail (1–2 px) is within 1% of the camera's; at the defaults it was 13% stronger. Radius 2.2 was the largest value tried. Lightroom's default of no luminance noise reduction leaves photos above ISO 800 far noisier than the camera's JPGs.

## Texture

`fit_texture.py` does the same for grain, clarity, sharpening and noise reduction, using a texture chart (`make_texture_chart.py`): flat tiles for grain, sine gratings from 3 to 144 px for detail, slanted edges for sharpening halos and noisy tiles for noise reduction. `read_texture.py` measures each tile.

1. The camera develops the chart at neutral texture and at every value of each setting (39 developments). Each setting changes only its own measurements, as expected.
2. A pattern search matches Lightroom's sharpening and noise reduction to the camera's neutral development.
3. Lightroom's response to each control is rendered once on a grid (364 renders in all). Every camera value is matched from that grid, relative to neutral on both sides, so the camera's lens-correction softening in the corners cancels out. Grain is matched absolutely.
4. A real-photo correction (`realPhoto` in `src/lib/calibrated-texture.json`): the chart's synthetic noise makes the camera's noise reduction look stronger than it is on real sensor noise. So Lightroom's noise reduction is shifted down to match real photos, and fine sharpening detail is raised.

Checked with `validate_real.js --full` and `real_texture.py` on six photos that weren't used for tuning (ISO 500–2500). Score is the mean |log2| of Lightroom/camera texture per band and tile:

| Texture settings | Score |
|---|---|
| Old fixed model | 0.49 |
| Chart calibration only | 0.34 |
| Chart + real-photo correction (shipped) | 0.26 |

With the shipped settings, detail at 2–40 px matches within about 1% on average. The finest 1–2 px detail is still about 20% short, most of it on strong/large-grain shots.

Setup notes:
- `tools/camera/build.sh` builds `out/XRFCHarness.app`; it needs Xcode's command-line tools.
- The camera must be in **Connection mode → USB RAW CONV./BACKUP RESTORE**, and the harness must run outside a sandbox (USB access). `xrfc-harness battery` reads the charge; calibration stops below 25%.
- A RAF converts only at the DR it was shot at or lower, so each DR needs its own carrier RAF.
- The camera's NoiseReduction codes (`xrfc-harness caps`) run 20480, 24576, 0, 4096, 8192, 12288, 16384, 28672, 32768 for +4 … −4.
- Camera Raw ignores per-channel curves unless `ToneCurveName2012="Custom"` and all three channel curves are present.

The slider model for uncalibrated recipes lives in `MAPPING` in [src/lib/lightroom.js](../src/lib/lightroom.js).
