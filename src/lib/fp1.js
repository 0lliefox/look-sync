'use strict';

// Reads the recipes FUJIFILM X RAW STUDIO saves as .FP1 XML files and matches
// a photo's recorded recipe against them.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { XMLParser } = require('fast-xml-parser');

const X_RAW_STUDIO_DIR = path.join(os.homedir(), 'Library/Application Support/com.fujifilm.denji/X RAW STUDIO');

// FilmSimulation enum values, as listed in X RAW STUDIO's XRFC.dylib.
const FILM_SIMULATIONS = {
  Provia: ['provia', null],
  Velvia: ['velvia', null],
  Astia: ['astia', null],
  Classic: ['classicChrome', null],
  NEGAhi: ['proNegHi', null],
  NEGAStd: ['proNegStd', null],
  Acros: ['acros', null],
  AcrosYe: ['acros', 'Ye'],
  AcrosR: ['acros', 'R'],
  AcrosG: ['acros', 'G'],
  BW: ['monochrome', null],
  BYe: ['monochrome', 'Ye'],
  BR: ['monochrome', 'R'],
  BG: ['monochrome', 'G'],
  Sepia: ['sepia', null],
  Eterna: ['eterna', null],
  ClassicNEGA: ['classicNeg', null],
  BleachBypass: ['bleachBypass', null],
  NostalgicNEGA: ['nostalgicNeg', null],
  Reala: ['realaAce', null],
};

const WHITE_BALANCES = {
  Auto: 'auto',
  Auto_White: 'autoWhite',
  Auto_Ambience: 'autoAmbience',
  Custom1: 'custom1',
  Custom2: 'custom2',
  Custom3: 'custom3',
  Temperature: 'kelvin',
  Daylight: 'daylight',
  Shade: 'shade',
  FLight1: 'fluorescent1',
  FLight2: 'fluorescent2',
  FLight3: 'fluorescent3',
  Incand: 'incandescent',
  UWater: 'underwater',
};

const LEVELS = { OFF: 'off', WEAK: 'weak', STRONG: 'strong' };
const SIZES = { SMALL: 'small', LARGE: 'large' };

const MONO_SIMS = new Set(['acros', 'monochrome', 'sepia']);

// Fields that define a look. White balance is left out on purpose: it is
// usually changed per scene, and Lightroom takes it from the RAF as shot.
const LOOK_FIELDS = [
  'filmSim', 'monoFilter', 'grain', 'grainSize', 'colorChrome', 'colorChromeBlue', 'dynamicRange',
  'highlight', 'shadow', 'color', 'sharpness', 'noiseReduction', 'clarity', 'monoWarmCool', 'monoMagentaGreen',
];

const parser = new XMLParser({ parseTagValue: false, ignoreAttributes: false });

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Parses the text of one .FP1 file into { name, recipe }. */
function parseFp1(xml, fallbackName) {
  const group = parser.parse(xml)?.ConversionProfile?.PropertyGroup;
  if (!group) throw new Error('Not an X RAW STUDIO conversion profile');
  const v = (key) => (typeof group[key] === 'string' ? group[key] : undefined);

  const sim = FILM_SIMULATIONS[v('FilmSimulation')];
  if (!sim) throw new Error(`Unknown FilmSimulation "${v('FilmSimulation')}"`);
  const [filmSim, monoFilter] = sim;
  const mono = MONO_SIMS.has(filmSim);
  const grain = LEVELS[v('GrainEffect')] ?? 'off';
  const whiteBalance = WHITE_BALANCES[v('WhiteBalance')] ?? 'auto';

  return {
    name: group['@_label'] || fallbackName,
    recipe: {
      filmSim,
      monoFilter,
      grain,
      grainSize: grain === 'off' ? null : SIZES[v('GrainEffectSize')] ?? 'small',
      colorChrome: LEVELS[v('ChromeEffect')] ?? 'off',
      colorChromeBlue: LEVELS[v('ColorChromeBlue')] ?? 'off',
      whiteBalance,
      wbShiftR: num(v('WBShiftR')) ?? 0,
      wbShiftB: num(v('WBShiftB')) ?? 0,
      kelvin: whiteBalance === 'kelvin' ? num(String(v('WBColorTemp')).replace(/K$/, '')) : null,
      dynamicRange: num(v('DynamicRange')),
      highlight: num(v('HighlightTone')) ?? 0,
      shadow: num(v('ShadowTone')) ?? 0,
      color: mono ? null : num(v('Color')) ?? 0,
      sharpness: num(v('Sharpness')) ?? 0,
      noiseReduction: num(v('NoisReduction')) ?? 0,
      clarity: num(v('Clarity')) ?? 0,
      monoWarmCool: mono ? num(v('BlackImageTone')) ?? 0 : null,
      monoMagentaGreen: mono ? num(v('MonochromaticColor_RG')) ?? 0 : null,
    },
  };
}

/** Loads every saved recipe for a camera model (e.g. "X-T5"), across firmware folders. */
function loadRecipes(model, baseDir = X_RAW_STUDIO_DIR) {
  const modelDir = path.join(baseDir, model);
  if (!model || !fs.existsSync(modelDir)) return [];
  const recipes = [];
  for (const sub of fs.readdirSync(modelDir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const dir = path.join(modelDir, sub.name);
    for (const file of fs.readdirSync(dir)) {
      if (!/\.FP[123]$/i.test(file)) continue;
      const fullPath = path.join(dir, file);
      try {
        recipes.push({ ...parseFp1(fs.readFileSync(fullPath, 'utf8'), path.parse(file).name), file: fullPath });
      } catch (err) {
        recipes.push({ name: path.parse(file).name, file: fullPath, error: err.message });
      }
    }
  }
  return recipes;
}

const CAMERA_RECIPES = path.join(__dirname, 'camera-recipes.json');

/** The camera's own C1-C7 custom settings (tools/camera/read_slots.py), for this model. */
function loadCameraRecipes(model, file = CAMERA_RECIPES) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.model !== model) return [];
    return data.slots.map((s) => ({ name: s.name, recipe: s.recipe, slot: s.slot }));
  } catch {
    return [];
  }
}

function differences(recipe, saved) {
  const diffs = [];
  for (const field of LOOK_FIELDS) {
    const a = recipe[field];
    const b = saved[field];
    if (a === null || a === undefined || b === null || b === undefined) continue;
    // burst shots record clarity 0 because the camera skips it; that's still the same recipe
    if (field === 'clarity' && recipe.continuous && a === 0) continue;
    if (a !== b) diffs.push({ field, value: a, recipeValue: b });
  }
  return diffs;
}

const MAX_NEAR_DIFFS = 4;

/**
 * Finds the saved recipe a photo's settings came from.
 * Returns { type: 'exact', name } | { type: 'near', name, diffs } | { type: 'custom' }.
 */
function matchRecipe(recipe, library) {
  let best = null;
  for (const saved of library) {
    if (saved.error) continue;
    if (saved.recipe.filmSim !== recipe.filmSim || saved.recipe.monoFilter !== recipe.monoFilter) continue;
    const diffs = differences(recipe, saved.recipe);
    if (!best || diffs.length < best.diffs.length) best = { name: saved.name, diffs };
  }
  if (!best || best.diffs.length > MAX_NEAR_DIFFS) return { type: 'custom' };
  return best.diffs.length === 0 ? { type: 'exact', name: best.name } : { type: 'near', ...best };
}

module.exports = { parseFp1, loadRecipes, loadCameraRecipes, matchRecipe, LOOK_FIELDS, X_RAW_STUDIO_DIR };
