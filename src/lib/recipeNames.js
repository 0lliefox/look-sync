'use strict';

// Groups photos by look and turns recipes into the labels shown in the app and
// written as the Lightroom keyword.

const fs = require('node:fs');
const { LOOK_FIELDS } = require('./fp1');

const FILM_SIM_NAMES = {
  provia: 'Provia',
  velvia: 'Velvia',
  astia: 'Astia',
  classicChrome: 'Classic Chrome',
  proNegHi: 'Pro Neg. Hi',
  proNegStd: 'Pro Neg. Std',
  eterna: 'Eterna',
  classicNeg: 'Classic Neg.',
  bleachBypass: 'Eterna Bleach Bypass',
  nostalgicNeg: 'Nostalgic Neg.',
  realaAce: 'Reala Ace',
  acros: 'Acros',
  monochrome: 'Monochrome',
  sepia: 'Sepia',
};

const FIELD_NAMES = {
  filmSim: 'film sim',
  monoFilter: 'filter',
  grain: 'grain',
  grainSize: 'grain size',
  colorChrome: 'colour chrome',
  colorChromeBlue: 'chrome FX blue',
  dynamicRange: 'DR',
  highlight: 'highlights',
  shadow: 'shadows',
  color: 'colour',
  sharpness: 'sharpness',
  noiseReduction: 'NR',
  clarity: 'clarity',
  monoWarmCool: 'warm/cool',
  monoMagentaGreen: 'magenta/green',
};

const SIGNED_FIELDS = new Set(['highlight', 'shadow', 'color', 'sharpness', 'noiseReduction', 'clarity', 'monoWarmCool', 'monoMagentaGreen']);

function filmSimName(recipe) {
  const name = FILM_SIM_NAMES[recipe.filmSim] ?? recipe.filmSim;
  return recipe.monoFilter ? `${name} +${recipe.monoFilter}` : name;
}

function formatValue(field, value) {
  if (value === null || value === undefined) return 'off';
  if (SIGNED_FIELDS.has(field)) return value > 0 ? `+${value}` : value < 0 ? `−${-value}` : '0';
  if (field === 'dynamicRange') return `DR${value}`;
  return String(value);
}

function formatDiff({ field, value }) {
  if (field === 'dynamicRange') return formatValue(field, value);
  return `${FIELD_NAMES[field]} ${formatValue(field, value)}`;
}

/** Stable key for "the same look": two photos with equal look fields share it. */
function signature(recipe) {
  return LOOK_FIELDS.map((field) => `${field}=${recipe[field] ?? ''}`).join(';');
}

/** The label for a look: your name for it, else the matched recipe, else the film sim. */
function labelFor(recipe, match, userNames = {}) {
  const userName = userNames[signature(recipe)];
  if (userName) return userName;
  if (match.type === 'exact') return match.name;
  if (match.type === 'near') return `≈ ${match.name} (${match.diffs.map(formatDiff).join(', ')})`;
  return `Custom ${filmSimName(recipe)}`;
}

/** Short human-readable summary of every look setting, for the UI. */
function describe(recipe) {
  const parts = [filmSimName(recipe)];
  if (recipe.dynamicRange) parts.push(`DR${recipe.dynamicRange}`);
  parts.push(`H ${formatValue('highlight', recipe.highlight)}`, `S ${formatValue('shadow', recipe.shadow)}`);
  if (recipe.color !== null) parts.push(`Colour ${formatValue('color', recipe.color)}`);
  parts.push(`Clarity ${formatValue('clarity', recipe.clarity)}`, `Sharp ${formatValue('sharpness', recipe.sharpness)}`, `NR ${formatValue('noiseReduction', recipe.noiseReduction)}`);
  parts.push(recipe.grain === 'off' ? 'Grain off' : `Grain ${recipe.grain}/${recipe.grainSize}`);
  parts.push(`Chrome ${recipe.colorChrome}`, `FX blue ${recipe.colorChromeBlue}`);
  return parts;
}

function loadNames(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function saveNames(file, names) {
  fs.writeFileSync(file, `${JSON.stringify(names, null, 2)}\n`);
}

module.exports = { signature, labelFor, describe, filmSimName, loadNames, saveNames, FILM_SIM_NAMES };
