# Look Sync

Lightroom Classic ignores the look you shot with and opens every raw file in Adobe Color. Look Sync gives each Fujifilm RAF its film simulation recipe and each Sony ARW its creative style or picture profile, so photos open in Lightroom looking like the camera's JPGs and stay fully editable.

It reads the look from each photo and writes a small `.xmp` sidecar next to the raw file. Your photos are only read.

## Install

```bash
npm install
npm run install-app
```

This puts **Look Sync** in `/Applications`.

## Use

1. Import the folder into Lightroom Classic as usual.
2. Drop the folder on Look Sync and click **Apply**.
3. In Lightroom, select those photos and choose **Metadata → Read Metadata from Files**.

Photos you've already edited in Lightroom are never overwritten without asking. Files that are only in OneDrive or iCloud are skipped, never downloaded.

## More

- [How it works](docs/how-it-works.md)
- [Adding a camera](docs/adding-a-camera.md)
- [Calibration](docs/calibration.md): how each look is matched to the camera, with results
- [Fujifilm notes](docs/fujifilm-notes.md): how looks are named, and reverse engineering X RAW STUDIO
- [Contributing](CONTRIBUTING.md), and [prompts for coding agents](docs/agent-prompts.md)

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE).
