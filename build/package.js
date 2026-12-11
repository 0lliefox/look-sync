'use strict';
// Builds "Look Sync.app" into dist/ and, with --install, copies it to
// /Applications so it can be opened from Launchpad, Spotlight or the Dock.
//
// Usage: npm run package          (build only)
//        npm run install-app      (build, then install to /Applications)

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PROJECT = path.join(__dirname, '..');
const NAME = 'Look Sync';
const INSTALL_DIR = '/Applications';

(async () => {
  const { packager } = await import('@electron/packager');
  const [appDir] = await packager({
    dir: PROJECT,
    name: NAME,
    platform: 'darwin',
    arch: process.arch,
    icon: path.join(__dirname, 'icon.icns'),
    appBundleId: 'local.look-sync',
    appCategoryType: 'public.app-category.photography',
    out: path.join(PROJECT, 'dist'),
    overwrite: true,
    // exiftool is a Perl script that has to run from a real folder, not the asar.
    asar: { unpackDir: 'node_modules/exiftool-vendored.pl' },
    // Ship only the app: everything at the top level except these is left out.
    ignore: (file) => file !== '' && !/^\/(src|node_modules|package\.json)(\/|$)/.test(file),
  });
  const app = path.join(appDir, `${NAME}.app`);
  // Re-sign ad hoc so Apple Silicon runs the renamed, re-iconed bundle.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(`Built ${app}`);

  if (process.argv.includes('--install')) {
    const dest = path.join(INSTALL_DIR, `${NAME}.app`);
    fs.rmSync(dest, { recursive: true, force: true });
    execFileSync('/usr/bin/ditto', [app, dest]);
    console.log(`Installed ${dest}`);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
