'use strict';

// Decodes the recipe a Fujifilm camera records in its maker notes.
// Values are read numerically (exiftool -n) and decoded with the tables from
// ExifTool's FujiFilm.pm, so nothing depends on ExifTool's display strings.

const FILM_MODES = {
  0x000: 'provia',
  0x120: 'astia',
  0x200: 'velvia',
  0x400: 'velvia',
  0x500: 'proNegStd',
  0x501: 'proNegHi',
  0x600: 'classicChrome',
  0x700: 'eterna',
  0x800: 'classicNeg',
  0x900: 'bleachBypass',
  0xa00: 'nostalgicNeg',
  0xb00: 'realaAce',
};

// Monochrome film sims are stored in the Saturation tag instead of FilmMode.
const MONO_MODES = {
  0x300: ['monochrome', null],
  0x301: ['monochrome', 'R'],
  0x302: ['monochrome', 'Ye'],
  0x303: ['monochrome', 'G'],
  0x310: ['sepia', null],
  0x500: ['acros', null],
  0x501: ['acros', 'R'],
  0x502: ['acros', 'Ye'],
  0x503: ['acros', 'G'],
};

const COLOR = { 0x0: 0, 0x80: 1, 0x100: 2, 0xc0: 3, 0xe0: 4, 0x180: -1, 0x200: -2, 0x400: -2, 0x4c0: -3, 0x4e0: -4 };
const SHARPNESS = { 0x0: -4, 0x1: -3, 0x2: -2, 0x3: 0, 0x4: 2, 0x5: 3, 0x6: 4, 0x82: -1, 0x84: 1 };
const NOISE_REDUCTION = { 0x0: 0, 0x100: 2, 0x180: 1, 0x1c0: 3, 0x1e0: 4, 0x200: -2, 0x280: -1, 0x2c0: -3, 0x2e0: -4 };
const GRAIN = { 0: 'off', 16: 'weak', 32: 'weak', 48: 'strong', 64: 'strong' };
const GRAIN_SIZE = { 0: null, 16: 'small', 32: 'large' };
const CHROME = { 0: 'off', 32: 'weak', 64: 'strong' };
const WHITE_BALANCE = {
  0x0: 'auto',
  0x1: 'autoWhite',
  0x2: 'autoAmbience',
  0x100: 'daylight',
  0x200: 'shade',
  0x300: 'fluorescent1',
  0x301: 'fluorescent2',
  0x302: 'fluorescent3',
  0x400: 'incandescent',
  0x500: 'flash',
  0x600: 'underwater',
  0xf00: 'custom1',
  0xf01: 'custom2',
  0xf02: 'custom3',
  0xff0: 'kelvin',
};

const READ_ARGS = ['-G1', '-n', '-fast', '-FujiFilm:all', '-IFD0:Make', '-IFD0:Model'];

function lookup(table, value, tagName) {
  if (value === undefined || value === null) return undefined;
  if (!(value in table)) throw new Error(`Unrecognised ${tagName} value 0x${Number(value).toString(16)}`);
  return table[value];
}

// Newer bodies record WB fine-tune multiplied by 20 (Red +1 is stored as 20).
function wbShift(value) {
  return Math.abs(value) > 9 ? Math.round(value / 20) : value;
}

/** Turns grouped numeric ExifTool tags ("FujiFilm:FilmMode": 2560, ...) into a Recipe. */
function decodeTags(tags) {
  const t = (name) => tags[`FujiFilm:${name}`];
  if (t('FilmMode') === undefined && t('Saturation') === undefined) {
    throw new Error('No Fujifilm film simulation tags found');
  }

  const saturation = t('Saturation');
  const mono = MONO_MODES[saturation];
  const filmSim = mono ? mono[0] : lookup(FILM_MODES, t('FilmMode') ?? 0, 'FilmMode');
  const grain = lookup(GRAIN, t('GrainEffectRoughness') ?? 0, 'GrainEffectRoughness');
  const [shiftR = 0, shiftB = 0] = String(t('WhiteBalanceFineTune') ?? '0 0').split(/\s+/).map(Number);
  const whiteBalance = lookup(WHITE_BALANCE, t('WhiteBalance') ?? 0, 'WhiteBalance');

  return {
    filmSim,
    monoFilter: mono ? mono[1] : null,
    grain,
    grainSize: grain === 'off' ? null : lookup(GRAIN_SIZE, t('GrainEffectSize') ?? 16, 'GrainEffectSize') ?? 'small',
    colorChrome: lookup(CHROME, t('ColorChromeEffect') ?? 0, 'ColorChromeEffect'),
    colorChromeBlue: lookup(CHROME, t('ColorChromeFXBlue') ?? 0, 'ColorChromeFXBlue'),
    whiteBalance,
    wbShiftR: wbShift(shiftR),
    wbShiftB: wbShift(shiftB),
    kelvin: whiteBalance === 'kelvin' ? t('ColorTemperature') ?? null : null,
    // With DR on Auto the camera records the DR it picked in AutoDynamicRange.
    dynamicRange: t('DevelopmentDynamicRange') ?? t('AutoDynamicRange') ?? null,
    highlight: -(t('HighlightTone') ?? 0) / 16,
    shadow: -(t('ShadowTone') ?? 0) / 16,
    color: mono ? null : lookup(COLOR, saturation ?? 0, 'Saturation'),
    sharpness: lookup(SHARPNESS, t('Sharpness') ?? 3, 'Sharpness'),
    noiseReduction: lookup(NOISE_REDUCTION, t('NoiseReduction') ?? 0, 'NoiseReduction'),
    clarity: Math.round((t('Clarity') ?? 0) / 1000),
    monoWarmCool: mono ? t('BWAdjustment') ?? 0 : null,
    monoMagentaGreen: mono ? t('BWMagentaGreen') ?? 0 : null,
    // In continuous drive the camera skips clarity and records it as 0.
    continuous: (t('DriveMode') ?? 0) !== 0,
  };
}

/** Reads the recipe from one JPG/RAF/HIF file using an exiftool-vendored instance. */
async function readRecipe(file, exiftool) {
  const tags = await exiftool.readRaw(file, { readArgs: READ_ARGS });
  const make = tags['IFD0:Make'];
  if (make && !/fujifilm/i.test(make)) throw new Error(`Not a Fujifilm file (${make})`);
  return { model: tags['IFD0:Model'] ?? null, recipe: decodeTags(tags) };
}

module.exports = { decodeTags, readRecipe, READ_ARGS };
