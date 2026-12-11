'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { decodeTags } = require('../src/lib/fujiMeta');
const { loadRecipes, matchRecipe } = require('../src/lib/fp1');
const { labelFor, signature } = require('../src/lib/recipeNames');
const tags = require('./fixtures/tags');

const XRS = path.join(__dirname, 'fixtures/xrawstudio');
const library = loadRecipes('X-T5', XRS);

test('decodes the PRO NEG 160C shot from its maker notes', () => {
  assert.deepEqual(decodeTags(tags.PRO_NEG_160C), {
    filmSim: 'nostalgicNeg',
    monoFilter: null,
    grain: 'weak',
    grainSize: 'small',
    colorChrome: 'strong',
    colorChromeBlue: 'weak',
    whiteBalance: 'auto',
    wbShiftR: 1,
    wbShiftB: -3,
    kelvin: null,
    dynamicRange: 200,
    highlight: -1.5,
    shadow: -1.5,
    color: 4,
    sharpness: -1,
    noiseReduction: -4,
    clarity: -1,
    monoWarmCool: null,
    monoMagentaGreen: null,
    continuous: false,
  });
});

test('decodes Acros with a red filter from the Saturation tag', () => {
  const recipe = decodeTags(tags.ACROS_RED);
  assert.equal(recipe.filmSim, 'acros');
  assert.equal(recipe.monoFilter, 'R');
  assert.equal(recipe.color, null);
  assert.equal(recipe.highlight, 1);
  assert.equal(recipe.shadow, 3);
  assert.equal(recipe.monoWarmCool, -1);
});

test('uses the DR the camera picked when DR is on Auto', () => {
  const tagsAutoDr = { ...tags.PRO_NEG_160C, 'FujiFilm:DynamicRangeSetting': 0, 'FujiFilm:AutoDynamicRange': 100 };
  delete tagsAutoDr['FujiFilm:DevelopmentDynamicRange'];
  assert.equal(decodeTags(tagsAutoDr).dynamicRange, 100);
});

test('decodes Kelvin white balance', () => {
  const recipe = decodeTags(tags.PORTRA_VARIANT);
  assert.equal(recipe.whiteBalance, 'kelvin');
  assert.equal(recipe.kelvin, 6600);
});

test('rejects files without Fujifilm recipe tags', () => {
  assert.throws(() => decodeTags({ 'IFD0:Make': 'FUJIFILM' }), /No Fujifilm/);
});

test('parses every fixture .FP1 recipe', () => {
  assert.deepEqual(library.map((r) => r.name).sort(), ['KODAK T-MAX P3200', 'PORTRA 800', 'PRO NEG 160C']);
  assert.ok(library.every((r) => !r.error));
  const tmax = library.find((r) => r.name === 'KODAK T-MAX P3200').recipe;
  assert.equal(tmax.filmSim, 'acros');
  assert.equal(tmax.color, null, 'colour does not apply to monochrome');
  assert.equal(tmax.monoWarmCool, -1);
});

test('the photo and its .FP1 recipe decode to the same look', () => {
  const match = matchRecipe(decodeTags(tags.PRO_NEG_160C), library);
  assert.deepEqual(match, { type: 'exact', name: 'PRO NEG 160C' });
});

test('in-camera tweaks are reported as a variant with the differences', () => {
  const recipe = decodeTags(tags.PORTRA_VARIANT);
  const match = matchRecipe(recipe, library);
  assert.equal(match.type, 'near');
  assert.equal(match.name, 'PORTRA 800');
  assert.deepEqual(match.diffs.map((d) => [d.field, d.value]), [['highlight', -1], ['clarity', 0]]);
  assert.equal(labelFor(recipe, match), '≈ PORTRA 800 (highlights −1, clarity 0)');
});

test('a look far from any saved recipe is custom, and a user name wins', () => {
  const recipe = decodeTags(tags.CLASSIC_CHROME_CUSTOM);
  const match = matchRecipe(recipe, library);
  assert.equal(match.type, 'custom');
  assert.equal(labelFor(recipe, match), 'Custom Classic Chrome');
  assert.equal(labelFor(recipe, match, { [signature(recipe)]: 'Street Chrome' }), 'Street Chrome');
});

test('white balance does not affect which look a photo belongs to', () => {
  const a = decodeTags(tags.PORTRA_VARIANT);
  const b = decodeTags({ ...tags.PORTRA_VARIANT, 'FujiFilm:WhiteBalance': 0, 'FujiFilm:WhiteBalanceFineTune': '0 0' });
  assert.equal(signature(a), signature(b));
});

test('burst shots that skipped clarity still match their recipe', () => {
  const burst = decodeTags({ ...tags.PRO_NEG_160C, 'FujiFilm:Clarity': 0, 'FujiFilm:DriveMode': 1 });
  assert.equal(burst.continuous, true);
  assert.deepEqual(matchRecipe(burst, library), { type: 'exact', name: 'PRO NEG 160C' });
  const single = decodeTags({ ...tags.PRO_NEG_160C, 'FujiFilm:Clarity': 0, 'FujiFilm:DriveMode': 0 });
  assert.equal(matchRecipe(single, library).type, 'near', 'a single shot with clarity 0 really differs');
});
