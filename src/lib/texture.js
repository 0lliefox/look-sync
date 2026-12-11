'use strict';

// Texture settings calibrated against the camera itself (tools/camera/fit_texture.py):
// the Lightroom sharpening, noise reduction, clarity and grain that measure like
// the camera's own processing on a synthetic texture chart.

const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, 'calibrated-texture.json');

let cache;

function loadTexture(file = DATA) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const radius = (r) => `${r >= 0 ? '+' : ''}${Number(r).toFixed(1)}`;

/** Lightroom settings for one camera value; the nearest calibrated value when it wasn't measured. */
function entry(table, kind, value) {
  const values = table[kind] ?? {};
  if (values[value]) return values[value].lightroom;
  const numeric = Object.keys(values).map(Number).filter(Number.isFinite);
  if (typeof value !== 'number' || !numeric.length) return {};
  const nearest = numeric.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a));
  return Math.abs(nearest - value) < Math.abs(value) ? values[nearest].lightroom : {};
}

/**
 * Lightroom texture attrs (crs:) for a recipe's grain, clarity, sharpness and
 * noise reduction, or null when there is no texture calibration.
 */
function textureFor(recipe, table) {
  const t = table === undefined ? (cache === undefined ? (cache = loadTexture()) : cache) : table;
  if (!t?.neutral) return null;
  const attrs = { Clarity2012: 0, ...t.neutral.lightroom };
  if (recipe.sharpness) Object.assign(attrs, entry(t, 'sharpness', recipe.sharpness));
  if (recipe.noiseReduction) Object.assign(attrs, entry(t, 'noiseReduction', recipe.noiseReduction));
  if (recipe.clarity) Object.assign(attrs, entry(t, 'clarity', recipe.clarity));
  if (recipe.grain && recipe.grain !== 'off') Object.assign(attrs, entry(t, 'grain', `${recipe.grain}/${recipe.grainSize ?? 'small'}`));
  else attrs.GrainAmount = 0;
  // The chart overstates how hard the camera smooths real sensor noise; this
  // correction was measured on real photos against the camera's JPGs.
  const real = t.realPhoto ?? {};
  if (real.LuminanceSmoothingOffset && attrs.LuminanceSmoothing !== undefined) {
    attrs.LuminanceSmoothing = Math.max(0, Math.min(100, attrs.LuminanceSmoothing + real.LuminanceSmoothingOffset));
  }
  if (real.SharpenDetail !== undefined) attrs.SharpenDetail = real.SharpenDetail;
  if (attrs.SharpenRadius !== undefined) attrs.SharpenRadius = radius(attrs.SharpenRadius);
  return attrs;
}

module.exports = { textureFor, loadTexture };
