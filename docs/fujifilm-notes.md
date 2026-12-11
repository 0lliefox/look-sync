# Fujifilm notes

## How looks are named

Recipes saved in FUJIFILM X RAW STUDIO (`~/Library/Application Support/com.fujifilm.denji/X RAW STUDIO/<model>/*/*.FP1`) are used to name looks:

- **Exact match:** the recipe's name, e.g. `PRO NEG 160C`.
- **Close variant:** the nearest recipe plus what differs, e.g. `≈ PORTRA 800 (highlights −1, clarity 0)`.
- **Anything else:** `Custom <film sim>`. Click any label to rename that look; the name is remembered.

Labels only affect the keyword. The develop settings always come from the photo's own recorded recipe.

## Reverse engineering

- **X RAW STUDIO renders on the camera.** It sends each RAF over USB to the camera's own processor (`XRFC.dylib`: `XSDK_ConvertRAWImage`, "USB RAW CONV." mode) and gets back a JPG, HEIF or TIFF. That's why it needs the camera plugged in, and why its output can't be edited as raw.
- **`.FP1` recipes are plain XML.** Their enum values (`Classic`, `NEGAhi`, `NostalgicNEGA`, `Auto_Ambience`, …) come from strings in `XRFC.dylib`.
- **Maker-note values are decoded with ExifTool's FujiFilm tables** (read numerically). Newer bodies store the WB fine-tune multiplied by 20.
- **As Shot WB includes the WB shift.** For DSCF6967 (Auto WB, shift R+1 B−3), the auto WB levels are 588/525 and the as-shot levels are 603/478.
- **Profile names are spelled exactly as in Lightroom's Camera Raw engine**, e.g. `Camera Pro Neg Hi` and `Camera ACROS+R Filter`. Classic Neg, Nostalgic Neg, Bleach Bypass and Sepia are *look* profiles built on `Camera PROVIA/Standard`; their UUID and colour-table digest are read from Lightroom's installed profile XMPs.
- **Verified in Lightroom Classic 14.2.** Importing RAFs with these sidecars produced `Camera NOSTALGIC Neg` (look resolved by UUID), `Camera CLASSIC CHROME` and `Camera Pro Neg Hi` (profile digests filled in), plus the recipe sliders.
