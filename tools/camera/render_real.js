'use strict';
// Renders real raw files (Fujifilm RAF, Sony ARW) through Camera Raw (Photoshop)
// with the app's sidecar for each photo's look, optionally with a calibration swapped in. Used by
// refine_real.py. Only reads files already on disk; online-only (OneDrive
// placeholder) files are refused, never downloaded.
//
// Usage: node render_real.js <outDir> <jobs.json> [longEdge]
//   jobs.json: [{ "name", "raf", "jpg", "calibration": {attrs, curves} | undefined, "overrides": {crs attrs} | undefined }]
//   longEdge 0 keeps the full size (for texture).

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const PROJECT = path.join(__dirname, '../..');
const { exiftool } = require(path.join(PROJECT, 'node_modules/exiftool-vendored'));
const { readRecipe } = require(path.join(PROJECT, 'src/lib/fujiMeta'));
const { resolveProfile, loadLookProfiles } = require(path.join(PROJECT, 'src/lib/profiles'));
const { toCrs, buildSidecarXmp } = require(path.join(PROJECT, 'src/lib/lightroom'));
const sony = require(path.join(PROJECT, 'src/lib/sony'));

const [outDir, jobsFile, longEdge = '1000'] = process.argv.slice(2);
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));

function dataless(file) {
  return execFileSync('/usr/bin/stat', ['-f', '%Sf', file], { encoding: 'utf8' }).includes('dataless');
}

(async () => {
  const looks = loadLookProfiles('Fujifilm X-T5');
  const recipes = new Map();
  const psJobs = [];
  for (const job of jobs) {
    if (dataless(job.raf) || dataless(job.jpg)) throw new Error(`not downloaded, refusing to read: ${job.raf}`);
    const isSony = /\.arw$/i.test(job.raf);
    if (!recipes.has(job.jpg)) recipes.set(job.jpg, (await (isSony ? sony.readLook : readRecipe)(job.jpg, exiftool)).recipe);
    const recipe = recipes.get(job.jpg);
    const dir = path.join(outDir, 'src', job.name);
    fs.mkdirSync(dir, { recursive: true });
    const base = path.parse(job.raf).name;
    const dst = path.join(dir, path.basename(job.raf));
    if (!fs.existsSync(dst)) execFileSync('/bin/cp', ['-c', job.raf, dst]);
    const opts = job.calibration ? { calibration: job.calibration } : {};
    const crs = isSony ? sony.toCrs(recipe, sony.resolveProfile(recipe), opts) : toCrs(recipe, resolveProfile(recipe, looks), opts);
    Object.assign(crs.attrs, job.overrides ?? {});
    fs.writeFileSync(path.join(dir, `${base}.xmp`), buildSidecarXmp({ crs, recipeLabel: null }));
    psJobs.push({ src: dst, dst: path.join(outDir, `${job.name}.jpg`) });
  }
  await exiftool.end();

  const jsx = `
app.displayDialogs = DialogModes.NO;
app.preferences.rulerUnits = Units.PIXELS;
var jobs = ${JSON.stringify(psJobs)};
var errors = [];
for (var i = 0; i < jobs.length; i++) {
  try {
    var doc = app.open(new File(jobs[i].src));
    if (doc.bitsPerChannel != BitsPerChannelType.EIGHT) doc.bitsPerChannel = BitsPerChannelType.EIGHT;
    doc.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false);
    var w = doc.width.as('px'), h = doc.height.as('px'), s = ${Number(longEdge)} / Math.max(w, h);
    if (s > 0) doc.resizeImage(UnitValue(Math.round(w * s), 'px'), UnitValue(Math.round(h * s), 'px'), null, ResampleMethod.BICUBIC);
    var opts = new JPEGSaveOptions(); opts.quality = ${Number(longEdge) ? 11 : 12}; opts.embedColorProfile = true;
    doc.saveAs(new File(jobs[i].dst), opts, true);
    doc.close(SaveOptions.DONOTSAVECHANGES);
  } catch (e) { errors.push(jobs[i].src + ': ' + e); }
}
'rendered ' + (jobs.length - errors.length) + '/' + jobs.length + (errors.length ? '\\n' + errors.join('\\n') : '');
`;
  const jsxFile = path.join(outDir, 'render.jsx');
  fs.writeFileSync(jsxFile, jsx);
  const out = execFileSync('osascript', ['-e', `with timeout of 3600 seconds\ntell application id "com.adobe.Photoshop" to do javascript file (POSIX file "${jsxFile}")\nend timeout`], { encoding: 'utf8' }).trim();
  for (const job of jobs) fs.rmSync(path.join(outDir, 'src', job.name), { recursive: true, force: true });
  console.log(out);
  if (!out.startsWith(`rendered ${jobs.length}/`)) process.exit(1);
})();
