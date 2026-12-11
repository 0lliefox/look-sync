# Contributing

Look Sync runs on macOS with Lightroom Classic. You'll need Node 22.12 or newer, and Lightroom Classic for Adobe's camera profiles. Photoshop is only needed for calibration renders.

```bash
npm install
npm test
npm start -- <folder>     # run from source
```

## What helps most

- **A new camera.** Follow [docs/adding-a-camera.md](docs/adding-a-camera.md). Include tag fixtures and tests for the decoding.
- **Calibrations.** A fit for a look that has none, or a better one. Add its row to [docs/calibration.md](docs/calibration.md): photos tuned on, photos checked on (other days), colour difference before → after, and photos improved. Fits that don't improve held-out photos aren't kept.
- **Decoding fixes.** A photo whose look is misread, with its exiftool dump as a fixture.

## Rules

- Never commit photos. Tag dumps go in `test/fixtures/`.
- Keep the app's promise: photos are only read, online-only files are never downloaded, and edited photos are never overwritten without asking. [AGENTS.md](AGENTS.md) has the details.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).

If you use a coding agent, it will pick up [AGENTS.md](AGENTS.md). [docs/agent-prompts.md](docs/agent-prompts.md) has prompts for the common tasks.
