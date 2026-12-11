# Agent prompts

Copy-paste prompts for coding agents (Claude Code, Codex, Cursor, Copilot, Gemini…). Each agent reads [AGENTS.md](../AGENTS.md) for the project rules; these prompts add the task. Replace anything in `<angle brackets>`.

## Set up and apply looks

```text
Set up Look Sync from this repo: npm install, npm test, then npm run install-app.
Then do a read-only scan of <folder> with scanFolder from src/lib/sync.js and report,
per look, how many photos it has and whether it is calibrated. Write nothing to
<folder>, and skip any online-only file (stat -f %Sf shows "dataless").
```

## Support another body of a supported make

```text
Add support for the <Fujifilm X-H2 / Sony A7 IV>, following docs/adding-a-camera.md.
RAW+JPG pairs from it are in <folder>; read only files that are downloaded.
1. Check decoding: compare readRecipe / sony.readLook on 5 of the JPGs with the
   settings I list here: <settings>. Add a tag fixture and a test for anything you fix.
2. Add the camera model to the calibration key, keeping every existing calibration
   working for the body it was fitted on.
3. Stop and report before fitting anything.
```

## Add a new make

```text
Add <Canon / Nikon / Panasonic> support, following docs/adding-a-camera.md, with
src/lib/sony.js as the template. Sample RAW+JPG pairs are in <folder>.
First propose how the camera records its look (which maker-note tags), the Adobe
profile each look should start from, and the change that turns sync.js's isSony
branches into a lookup by make. Wait for my go-ahead before writing code.
Done means: tests with tag fixtures pass, and a scan of <folder> shows every photo
grouped under a sensible look name.
```

## Calibrate a look on real photos

```text
Fit the look "<look name>" on my RAW+JPG pairs with tools/camera/refine_real.py,
as described in docs/calibration.md. Use only downloaded files, keep the
train/test split by day, and keep the fit only if the held-out photos improve.
Report: colour difference (mean CIEDE2000) on held-out photos before and after,
how many improved, and which days were used for each side. Quit Photoshop when done.
```

## Review a calibration change

```text
Review the diff to src/lib/calibrated-*.json and tools/camera/. For each changed look,
check docs/calibration.md has a results row, the test photos come from days the fit
didn't see, and the held-out colour difference went down. List any look that fails.
```
