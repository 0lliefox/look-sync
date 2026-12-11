# How it works

Look Sync turns the look a camera recorded in a photo into Lightroom Classic develop settings, and writes them as an `.xmp` sidecar next to the raw file. Lightroom reads the sidecar on import, or on **Metadata → Read Metadata from Files**.

## Pipeline

For each raw file in a folder (`src/lib/sync.js`, `scanFolder` then `writeSidecars`):

1. **Skip online-only files.** OneDrive and iCloud placeholders are flagged `dataless`, and reading one downloads it, so they are skipped before anything is read.
2. **Read the look.** exiftool reads the maker notes, from the JPG twin when there is one (smaller) or else the raw file.
   - Fujifilm: `fujiMeta.js` decodes the full recipe (film simulation, tone, colour, grain, colour chrome, clarity, white balance shift…).
   - Sony: `sony.js` decodes the creative style, iAuto scene or picture profile, plus saturation, contrast, sharpness, DRO and picture effect.
3. **Group by look.** A look's *signature* is its decoded settings, so photos shot with the same look share one row. Fujifilm looks are named from recipes saved in X RAW STUDIO (`fp1.js`, `recipeNames.js`); the user can rename any look.
4. **Pick a Lightroom profile.** Adobe's matching camera profile, e.g. Camera CLASSIC CHROME or Sony Camera Neutral (`profiles.js`, `sony.resolveProfile`).
5. **Build develop settings** (`lightroom.js` `toCrs`, `sony.toCrs`):
   - **Calibrated looks** get a fitted point curve, per-channel curves and colour sliders from `calibrated-looks.json` or `calibrated-sony-looks.json`.
   - **Uncalibrated looks** get a slider model of the recipe (`MAPPING` in `lightroom.js`), or Adobe's profile alone for Sony.
   - **Texture** (grain, clarity, sharpening, noise reduction) comes from `calibrated-texture.json` or `calibrated-sony-texture.json`.
   - **White balance** stays As Shot, which already includes the camera's WB shift.
6. **Check the catalog.** `catalog.js` opens the Lightroom catalog read-only and flags photos with an edit since Lightroom last read their metadata. Those, and photos with another app's sidecar, are only overwritten when the user says so; that sidecar is kept as `.xmp.bak`. The app's own sidecars are replaced without asking, but only for photos the catalog knows, so a folder that isn't imported (or that moved on disk) still asks.
7. **Write the sidecar.** It also carries the photo's rating, colour label, caption and keywords from the catalog, so Read Metadata doesn't lose them, plus a `Recipe: <name>` keyword.

## Where the calibrations come from

Lightroom can't run the camera's own processing, so each look is an imitation measured against the camera. Fujifilm looks are fitted to synthetic charts the X-T5 itself develops, then corrected on real RAW+JPG pairs. Sony looks are fitted on RAW+JPG pairs alone. A correction is kept only if photos from days it wasn't fitted on get closer to the camera. Details and results: [calibration.md](calibration.md).

## Code map

| Path | Role |
|---|---|
| `src/lib/sync.js` | Scan a folder, group looks, write sidecars, export presets. Dispatches per camera make. |
| `src/lib/fujiMeta.js` | Decode a Fujifilm recipe from maker notes |
| `src/lib/sony.js` | Everything Sony: decode, label, profile, calibration, texture, `toCrs` |
| `src/lib/fp1.js`, `recipeNames.js` | X RAW STUDIO recipes, look signatures and names |
| `src/lib/profiles.js` | Film simulation → Lightroom camera or look profile |
| `src/lib/lightroom.js` | Develop settings → sidecar and preset XMP |
| `src/lib/calibration.js`, `texture.js` | Look up Fujifilm calibrations |
| `src/lib/catalog.js` | Read-only Lightroom catalog lookup (`/usr/bin/sqlite3` on a snapshot) |
| `src/main.js`, `preload.js`, `renderer/` | Electron app |
| `tools/camera/` | Calibration: camera harness, charts, fitters, real-photo refinement |
| `build/` | Packaging into `/Applications/Look Sync.app`, and the icon |

`src/lib/` has no Electron dependency, so everything can be run and tested from Node.
