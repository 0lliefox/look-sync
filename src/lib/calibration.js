'use strict';

// Looks calibrated against the camera itself (tools/camera/calibrate_looks.py):
// for each recipe, the Lightroom point curve and colour settings that make
// Camera Raw render a synthetic test chart the way the camera's processor does.

const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, 'calibrated-looks.json');
const TONE_FIELDS = ['filmSim', 'monoFilter', 'dynamicRange', 'highlight', 'shadow', 'color', 'colorChrome', 'colorChromeBlue'];

let cache = null;

function loadCalibration(file = DATA) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/** The settings that change colour and tone; texture settings are left to the sidecar mapping. */
function toneKey(recipe) {
  return TONE_FIELDS.map((f) => `${f}=${recipe[f] ?? ''}`).join(';');
}

/** The camera-calibrated settings for this recipe, or null when it hasn't been calibrated. */
function calibrationFor(recipe, table) {
  const looks = table ?? (cache ??= loadCalibration());
  return looks[toneKey(recipe)] ?? null;
}

module.exports = { calibrationFor, loadCalibration, toneKey };
