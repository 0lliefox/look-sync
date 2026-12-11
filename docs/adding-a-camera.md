# Adding a camera

There are three cases, from least to most work. All of them need RAW+JPG pairs shot on the camera: the JPGs are the ground truth that the looks are measured against.

## Calibrations today

Calibrations are keyed by look, not by camera model: `toneKey` in `calibration.js` and `signature` in `sony.js`. That's fine while there is one body per make (an X-T5 and an RX100M7A). Before adding a second body of a make that already has calibrations, add the model to those keys. Otherwise the new body silently inherits the first body's fits, which is wrong for a different sensor.

The calibration tools still carry assumptions from the original setup. Generalise these when you touch them:

- `calibrate_looks.py` and `fit_texture.py` read their carrier RAFs from `$LOOK_SYNC_FUJI`, under the author's own file names. Swap in carriers from your camera, one per DR setting.
- `render_real.js`, `validate_real.js` and `base_settings.js` load look profiles for `'Fujifilm X-T5'`.

## 1. Another Fujifilm body

Recent X-series bodies record the same recipe tags, and Adobe ships camera profiles per body.

1. Read a few of its JPGs with `readRecipe` (`fujiMeta.js`) and compare the decoded recipe with the camera's menus. Fix any tag that decodes differently, with a fixture in `test/fixtures/tags.js`.
2. Check that `profiles.js` finds the body's Adobe profiles. Look profiles are read from Lightroom's installed profile XMPs.
3. Add the model to the calibration key (see above), then calibrate:
   - **With the camera on USB:** the chart pipeline in [calibration.md](calibration.md) (`calibrate_looks.py`). It goes through X RAW STUDIO's library, so it should work with other bodies X RAW STUDIO supports, but it has only been run on the X-T5. The carrier RAFs must come from the new body.
   - **Without it:** start from the slider model and fit on RAW+JPG pairs with `refine_real.py`, as for Sony.

## 2. Another Sony body

1. Dump a few ARWs with exiftool (`READ_ARGS` in `sony.js`) and check `decodeTags` gets the style or picture profile right. Maker-note tags differ between generations. Add a fixture to `test/fixtures/sonyTags.js`.
2. Check Adobe has camera profiles for it in `/Library/Application Support/Adobe/CameraRaw/CameraProfiles/Camera/Sony <model>/`.
3. Add the model to the Sony signature, then fit each look with `refine_real.py --looks src/lib/calibrated-sony-looks.json`, and texture with `fit_sony_texture.py`.

## 3. A new make (Canon, Nikon, Panasonic…)

`sony.js` is the template: one module per make with the same functions.

| Function | Job |
|---|---|
| `readLook(file, exiftool)` | `{ model, recipe }`: the decoded look |
| `signature(look)` | Stable string that groups photos with the same look; also the calibration key |
| `label(look)`, `describe(look)` | Row name and the settings shown when a row is expanded |
| `resolveProfile(look)` | Adobe camera profile to start from |
| `calibrationFor(look)`, `textureFor(look)` | Fitted settings, or `null` |
| `toCrs(look, profile, options)` | Develop settings for the sidecar |

Then:

1. In `sync.js`, recognise the raw extension (e.g. `.cr3`, `.nef`) and set `make`. Dispatch is currently `isSony(item)` branches. With a third make, turn them into a lookup from `make` to module rather than adding more branches.
2. Add `calibrated-<make>-looks.json` and `calibrated-<make>-texture.json`, starting empty. Every look starts on Adobe's profile alone.
3. Fit looks on RAW+JPG pairs as for Sony. Keep a fit only if it improves photos from other days, and record the result in [calibration.md](calibration.md).
4. Add tests with tag fixtures, like `test/sony.test.js`.

## Measuring

Use the same yardstick everywhere: mean CIEDE2000 on 8×8 block averages against the camera's JPG ("colour difference", lower is better), on photos from days the fit didn't see. Report how many of those photos improved.
