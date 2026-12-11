# Look Sync

Electron app that writes Lightroom Classic `.xmp` sidecars so each raw file opens with its in-camera look: Fujifilm recipes (RAF) and Sony looks (ARW). Start with [docs/how-it-works.md](docs/how-it-works.md) for the pipeline and code map.

## Photo libraries

Photo libraries are irreplaceable and often live in cloud storage. Treat them as read-only, apart from sidecars.

- **Read only downloaded files.** Reading an online-only OneDrive or iCloud file downloads it. Check first with `stat -f %Sf <file>`: `dataless` means online-only, so skip it. When a task needs files that aren't downloaded, say how many and ask before going further.
- **Sidecars are the only writes.** Raw files and JPGs stay untouched.
- **Ask before overwriting a photo edited in Lightroom.** `catalog.js` counts a photo as edited when its develop history has a step after the last "From Metadata", other than Import or Export. Avoid `hasDevelopAdjustmentsEx`: it turns true as soon as Lightroom reads the app's own sidecar. Step names are matched in English.
- **Replace only the app's own sidecars without asking** (`x:xmptk="look-sync"`), and only for photos the catalog knows. `needsDecision` in `sync.js` is the rule; keep it erring towards asking.
- **Open the Lightroom catalog read-only**, through a snapshot copy (`src/lib/catalog.js`). Lightroom often leaves it in WAL mode while running.
- **Never write to a camera.** The calibration harness only sends RAFs to a USB-connected camera for conversion, the way X RAW STUDIO does.

## Working on the app

- `npm test` runs the unit tests. `npm start -- <folder>` runs from source, straight into a folder.
- After changing app code, run `npm run install-app` so `/Applications/Look Sync.app` matches the source.
- `exiftool-vendored.pl` must stay unpacked from the asar (`build/package.js`). exiftool is a Perl script and can't run from inside it.
- Settings and saved look names live in `~/Library/Application Support/look-sync/`. That path comes from the package name, so changing the name strands them.
- The interface is deliberately minimal: one flow (drop a folder, check the looks, Apply, two Lightroom steps), plain wording, no badges or extra panels.

## Cameras and calibration

- **Adding a camera body or make:** follow [docs/adding-a-camera.md](docs/adding-a-camera.md). Calibrations are keyed by look, not model, so a second body of the same make needs the model added to the key first.
- **Changing `tools/camera/` or a `calibrated-*.json` file:** read [docs/calibration.md](docs/calibration.md) first. A fit is kept only if photos from days it wasn't fitted on get closer to the camera.
- Report fits as mean CIEDE2000 on those held-out photos ("colour difference", lower is better), with how many photos improved.
- Renders go through Photoshop (`tools/camera/render_real.js`, via `osascript`). Quit Photoshop once a run has finished.
- [docs/fujifilm-notes.md](docs/fujifilm-notes.md) covers how looks are named and what was learned reverse engineering X RAW STUDIO.

## Commits

Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`), with no co-author trailer.
