'use strict';
// Renders a chart RAF through Photoshop's Camera Raw with given sidecars,
// full size (no resize) so patches can be read with read_chart.py.
// Usage: node chart_acr.js <chart.RAF> <outDir> <jobs.json>
//   jobs.json: [{ "name": "profile", "crs": {...attrs} | null, "look": lookObj|null }]

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const PROJECT = path.join(__dirname, '../..');
const { buildSidecarXmp } = require(path.join(PROJECT, 'src/lib/lightroom'));

const [raf, outDir, jobsFile] = process.argv.slice(2);
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });
const psJobs = [];
for (const job of jobs) {
  const dir = path.join(outDir, `src_${job.name}`);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.parse(raf).name;
  const dst = path.join(dir, `${base}.RAF`);
  if (!fs.existsSync(dst)) execFileSync('/bin/cp', ['-c', raf, dst]);
  const xmp = path.join(dir, `${base}.xmp`);
  if (job.crs) fs.writeFileSync(xmp, buildSidecarXmp({ crs: { attrs: job.crs, look: job.look ?? null, curves: job.curves ?? null }, recipeLabel: null }));
  else fs.rmSync(xmp, { force: true });
  psJobs.push({ src: dst, dst: path.join(outDir, `${job.name}.jpg`) });
}
const jsx = `
app.displayDialogs = DialogModes.NO;
var jobs = ${JSON.stringify(psJobs)};
var errors = [];
for (var i = 0; i < jobs.length; i++) {
  try {
    var doc = app.open(new File(jobs[i].src));
    if (doc.bitsPerChannel != BitsPerChannelType.EIGHT) doc.bitsPerChannel = BitsPerChannelType.EIGHT;
    doc.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, false);
    var opts = new JPEGSaveOptions(); opts.quality = 12; opts.embedColorProfile = true;
    doc.saveAs(new File(jobs[i].dst), opts, true);
    doc.close(SaveOptions.DONOTSAVECHANGES);
  } catch (e) { errors.push(jobs[i].src + ': ' + e); }
}
'rendered ' + (jobs.length - errors.length) + '/' + jobs.length + (errors.length ? '\\n' + errors.join('\\n') : '');
`;
const jsxFile = path.join(outDir, 'render.jsx');
fs.writeFileSync(jsxFile, jsx);
const out = execFileSync('osascript', ['-e', `with timeout of 1800 seconds\ntell application id "com.adobe.Photoshop" to do javascript file (POSIX file "${jsxFile}")\nend timeout`], { encoding: 'utf8', timeout: 1900 * 1000 });
console.log(out.trim());
