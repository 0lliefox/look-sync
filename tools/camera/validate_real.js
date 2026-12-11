'use strict';
// Renders real RAFs through Camera Raw with the app's sidecars, to compare
// against the camera's own JPGs (real_compare.py). Only reads files already on
// disk: online-only (OneDrive placeholder) RAFs are skipped, never downloaded.
//
// Usage: node validate_real.js [--full] <outDir> <raf>...
// Variants: default (no sidecar), model (slider model), calibrated (app as shipped)
// --full: full-size renders for texture (real_texture.py), with variants
//         textureModel (MAPPING texture) and calibrated
// --variants '{"name": {crs overrides}}': extra calibrated variants with these settings changed

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const PROJECT = path.join(__dirname, '../..');
const { exiftool } = require(path.join(PROJECT, 'node_modules/exiftool-vendored'));
const { readRecipe } = require(path.join(PROJECT, 'src/lib/fujiMeta'));
const { resolveProfile, loadLookProfiles } = require(path.join(PROJECT, 'src/lib/profiles'));
const { toCrs, buildSidecarXmp } = require(path.join(PROJECT, 'src/lib/lightroom'));

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : args.splice(i, name === '--full' ? 1 : 2)[1] ?? true;
};
const full = Boolean(flag('--full'));
const extra = JSON.parse(flag('--variants') ?? '{}');
const [outDir, ...rafs] = args;
const VARIANTS = full ? { textureModel: { texture: null }, calibrated: {} } : { default: null, model: { calibration: null }, calibrated: {} };
for (const [name, overrides] of Object.entries(extra)) VARIANTS[name] = { overrides };

function dataless(file) {
  return execFileSync('/usr/bin/stat', ['-f', '%Sf', file], { encoding: 'utf8' }).includes('dataless');
}

(async () => {
  const looks = loadLookProfiles('Fujifilm X-T5');
  const manifest = [];
  const jobs = [];
  for (const raf of rafs) {
    const jpg = raf.replace(/\.RAF$/i, '.JPG');
    if (dataless(raf) || !fs.existsSync(jpg) || dataless(jpg)) {
      console.log('skip (not downloaded):', raf);
      continue;
    }
    const { recipe } = await readRecipe(jpg, exiftool);
    const ev = (await exiftool.readRaw(jpg, { readArgs: ['-n', '-ExposureCompensation'] })).ExposureCompensation ?? 0;
    const name = `${path.basename(path.dirname(raf))}_${path.parse(raf).name}`;
    const profile = resolveProfile(recipe, looks);
    let calibrated = false;
    for (const [variant, opts] of Object.entries(VARIANTS)) {
      const dir = path.join(outDir, variant);
      fs.mkdirSync(dir, { recursive: true });
      const dst = path.join(dir, `${name}.RAF`);
      if (!fs.existsSync(dst)) execFileSync('/bin/cp', ['-c', raf, dst]);
      const xmp = path.join(dir, `${name}.xmp`);
      if (opts === null) {
        fs.rmSync(xmp, { force: true });
      } else {
        const crs = toCrs(recipe, profile, opts);
        Object.assign(crs.attrs, opts.overrides ?? {});
        if (variant === 'calibrated') calibrated = crs.calibrated;
        fs.writeFileSync(xmp, buildSidecarXmp({ crs, recipeLabel: null }));
      }
      const out = path.join(outDir, 'renders', variant);
      fs.mkdirSync(out, { recursive: true });
      jobs.push({ src: dst, dst: path.join(out, `${name}.jpg`) });
    }
    manifest.push({ name, jpg, raf, profile: profile.profileName, calibrated, exposureCompensation: Number(ev) });
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await exiftool.end();

  const jsx = `
app.displayDialogs = DialogModes.NO;
app.preferences.rulerUnits = Units.PIXELS;
var jobs = ${JSON.stringify(jobs)};
var full = ${full};
var errors = [];
for (var i = 0; i < jobs.length; i++) {
  try {
    var doc = app.open(new File(jobs[i].src));
    if (doc.bitsPerChannel != BitsPerChannelType.EIGHT) doc.bitsPerChannel = BitsPerChannelType.EIGHT;
    doc.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false);
    if (!full) {
      var w = doc.width.as('px'), h = doc.height.as('px'), s = 1600 / Math.max(w, h);
      doc.resizeImage(UnitValue(Math.round(w * s), 'px'), UnitValue(Math.round(h * s), 'px'), null, ResampleMethod.BICUBIC);
    }
    var opts = new JPEGSaveOptions(); opts.quality = full ? 12 : 11; opts.embedColorProfile = true;
    doc.saveAs(new File(jobs[i].dst), opts, true);
    doc.close(SaveOptions.DONOTSAVECHANGES);
  } catch (e) { errors.push(jobs[i].src + ': ' + e); }
}
'rendered ' + (jobs.length - errors.length) + '/' + jobs.length + (errors.length ? '\\n' + errors.join('\\n') : '');
`;
  const jsxFile = path.join(outDir, 'render.jsx');
  fs.writeFileSync(jsxFile, jsx);
  console.log(execFileSync('osascript', ['-e', `with timeout of 3600 seconds\ntell application id "com.adobe.Photoshop" to do javascript file (POSIX file "${jsxFile}")\nend timeout`], { encoding: 'utf8' }).trim());
})();
