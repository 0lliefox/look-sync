'use strict';

// Sony looks: reads the style or picture profile a Sony camera records in its
// maker notes and turns it into Lightroom develop settings. Sony has no camera
// recipe format, so a "look" is the processing the camera applied (creative
// style, scene or picture-profile gamma) plus its saturation, contrast,
// sharpness, DRO and picture effect. Looks are calibrated on your own RAW+JPG
// pairs (tools/camera/refine_real.py --looks src/lib/calibrated-sony-looks.json),
// and sharpening and noise reduction the same way (tools/camera/fit_sony_texture.py).

const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, 'calibrated-sony-looks.json');
const TEXTURE = path.join(__dirname, 'calibrated-sony-texture.json');

// Same versions as lightroom.js writes.
const PROCESS_VERSION = '15.4';
const SETTINGS_VERSION = '17.2';

const READ_ARGS = [
  '-G1:7', '-n', '-a', '-fast',
  '-Sony:CreativeStyle', '-Sony:PictureProfile', '-Sony:Saturation', '-Sony:Contrast', '-Sony:Sharpness',
  '-Sony:DynamicRangeOptimizer', '-Sony:PictureEffect', '-Sony:ColorMode',
  '-ExifIFD:ISO', '-IFD0:Make', '-IFD0:Model',
];

// PictureProfile values from ExifTool's Sony.pm (%pictureProfile2010). Below 10
// it is the still processing; from 10 up, the picture profile's gamma.
const PROCESSING = {
  0: 'Standard',
  1: 'Portrait',
  3: 'Night Portrait',
  4: 'B&W',
  5: 'Clear',
  6: 'Deep',
  7: 'Light',
  8: 'Vivid',
  9: 'Real',
  10: 'Movie',
  22: 'ITU709',
  24: 'Cine1',
  25: 'Cine2',
  26: 'Cine3',
  27: 'Cine4',
  28: 'S-Log2',
  29: 'ITU709 (800%)',
  31: 'S-Log3',
  33: 'HLG2',
  34: 'HLG3',
};

// Adobe's camera-matching profiles for Sony creative styles.
const PROFILES = {
  Standard: 'Camera Standard',
  Neutral: 'Camera Neutral',
  Portrait: 'Camera Portrait',
  'Night Portrait': 'Camera Portrait',
  'B&W': 'Camera Monochrome',
  Clear: 'Camera Clear',
  Deep: 'Camera Deep',
  Light: 'Camera Light',
  Vivid: 'Camera Vivid',
};

const DRO = { 0: 'off', 1: 'standard', 2: 'advanced auto', 3: 'auto', 8: 'Lv1', 9: 'Lv2', 10: 'Lv3', 11: 'Lv4', 12: 'Lv5', 16: 'Lv1', 17: 'Lv2', 18: 'Lv3', 19: 'Lv4', 20: 'Lv5', 21: 'Lv6', 22: 'Lv7' };

const EFFECTS = {
  1: 'Toy Camera', 2: 'Pop Color', 3: 'Posterization', 4: 'Posterization B/W', 5: 'Retro Photo', 6: 'Soft High Key',
  7: 'Partial Color', 8: 'Partial Color', 9: 'Partial Color', 10: 'Partial Color', 13: 'High Contrast Monochrome',
  16: 'Toy Camera', 17: 'Toy Camera', 18: 'Toy Camera', 19: 'Toy Camera', 20: 'Toy Camera',
  32: 'Soft Focus', 33: 'Soft Focus', 34: 'Soft Focus', 48: 'Miniature', 49: 'Miniature', 50: 'Miniature', 51: 'Miniature',
  52: 'Miniature', 53: 'Miniature', 54: 'Miniature', 64: 'HDR Painting', 65: 'HDR Painting', 66: 'HDR Painting',
  80: 'Rich-tone Monochrome', 97: 'Water Color', 98: 'Water Color', 112: 'Illustration', 113: 'Illustration', 114: 'Illustration',
};

const LOOK_FIELDS = ['processing', 'style', 'saturation', 'contrast', 'sharpness', 'dro', 'effect'];

/** Finds a tag in readRaw output keyed like "Sony:ID-567:PictureProfile". */
function tag(tags, id, name) {
  return tags[`Sony:ID-${id}:${name}`];
}

/** Turns numeric ExifTool tags (-G1:7 -n -a) into a Sony look. */
function decodeTags(tags) {
  // 0x0237 holds the processing actually applied: in iAuto the scene the camera picked.
  const applied = tag(tags, 567, 'PictureProfile') ?? tag(tags, 568, 'PictureProfile');
  if (applied === undefined) throw new Error('No Sony picture profile tags found');
  const style = String(tag(tags, 45088, 'CreativeStyle') ?? 'Standard');
  const saturation = Number(tag(tags, 8197, 'Saturation') ?? 0);
  let processing = PROCESSING[applied] ?? `Profile ${applied}`;
  // Standard and Neutral share a gamma; the creative style (or colour mode 12) tells them apart.
  if (applied === 0 && (style === 'Neutral' || tag(tags, 45097, 'ColorMode') === 12)) processing = 'Neutral';
  const effect = Number(tag(tags, 8206, 'PictureEffect') ?? 0);
  return {
    make: 'sony',
    processing,
    // A picture profile is on when it sets a movie gamma, or a saturation beyond a creative style's ±3.
    pictureProfile: applied >= 10 || Math.abs(saturation) > 3,
    style,
    saturation,
    contrast: Number(tag(tags, 8196, 'Contrast') ?? 0),
    sharpness: Number(tag(tags, 8198, 'Sharpness') ?? 0),
    dro: DRO[tag(tags, 45093, 'DynamicRangeOptimizer')] ?? 'off',
    effect: effect ? EFFECTS[effect] ?? `Effect ${effect}` : null,
    // Not part of the look: the camera's noise reduction follows it.
    iso: tags['ExifIFD:ID-34855:ISO'] ?? null,
  };
}

/** Reads the look from one ARW/JPG using an exiftool-vendored instance. */
async function readLook(file, exiftool) {
  const tags = await exiftool.readRaw(file, { readArgs: READ_ARGS });
  const make = tags['IFD0:ID-271:Make'];
  if (make && !/sony/i.test(make)) throw new Error(`Not a Sony file (${make})`);
  return { model: tags['IFD0:ID-272:Model'] ?? null, recipe: decodeTags(tags) };
}

/** Stable key for "the same look". */
function signature(look) {
  return ['make=sony', ...LOOK_FIELDS.map((field) => `${field}=${look[field] ?? ''}`)].join(';');
}

const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');

/** Default name for a look, e.g. "Cine1 profile, saturation +17". */
function label(look) {
  const parts = [];
  if (look.pictureProfile) {
    parts.push(`${look.processing === 'Standard' ? 'Still' : look.processing} profile`);
  } else {
    parts.push(look.processing);
  }
  if (look.saturation) parts.push(`saturation ${signed(look.saturation)}`);
  if (look.contrast) parts.push(`contrast ${signed(look.contrast)}`);
  if (look.sharpness) parts.push(`sharpness ${signed(look.sharpness)}`);
  if (look.dro !== 'off' && !look.pictureProfile) parts.push(`DRO ${look.dro}`);
  if (look.effect) parts.push(look.effect);
  return parts.length > 1 ? `${parts[0]}, ${parts.slice(1).join(', ')}` : parts[0];
}

/** Short summary chips for the UI. */
function describe(look) {
  const parts = [look.pictureProfile ? `${look.processing} gamma` : look.processing];
  parts.push(`Saturation ${signed(look.saturation)}`, `Contrast ${signed(look.contrast)}`, `Sharp ${signed(look.sharpness)}`);
  parts.push(`DRO ${look.dro}`);
  if (look.effect) parts.push(look.effect);
  return parts;
}

/** The Adobe profile a look starts from. Returns the same shape as profiles.resolveProfile. */
function resolveProfile(look) {
  const name = (!look.pictureProfile && PROFILES[look.processing]) || 'Camera Standard';
  let warning = null;
  if (look.effect) warning = `the camera's ${look.effect} effect isn't reproduced`;
  else if (look.pictureProfile && !calibrationFor(look)) warning = `no calibration for this picture profile yet, so ${name} is used as is`;
  return { cameraProfile: name, grayscale: look.processing === 'B&W', look: null, profileName: name, warning };
}

let cache = null;
let textureCache;

function loadCalibration(file = DATA) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function loadTexture(file = TEXTURE) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const radius = (r) => `${r >= 0 ? '+' : ''}${Number(r).toFixed(1)}`;

/** Sharpening and noise reduction fitted on real photos, by ISO; null when there is no table. */
function textureFor(look, table) {
  const t = table === undefined ? (textureCache === undefined ? (textureCache = loadTexture()) : textureCache) : table;
  if (!t) return null;
  const attrs = {};
  if (t.sharpening) {
    const { Sharpness, SharpenRadius, SharpenDetail, SharpenEdgeMasking } = t.sharpening;
    Object.assign(attrs, { Sharpness, SharpenRadius: radius(SharpenRadius), SharpenDetail, SharpenEdgeMasking });
  }
  const bands = t.noiseReduction ?? [];
  const band = look.iso ? bands.find((b) => look.iso <= b.maxIso) ?? bands[bands.length - 1] : bands[0];
  if (band) attrs.LuminanceSmoothing = band.LuminanceSmoothing;
  return attrs;
}

/**
 * The calibration fitted on your own photos for this look, or null. Looks the
 * fit hasn't kept (no realPhoto report) start from Adobe's profile alone.
 */
function calibrationFor(look, table) {
  const looks = table ?? (cache ??= loadCalibration());
  const entry = looks[signature(look)];
  return entry?.realPhoto ? entry : null;
}

/**
 * Develop settings for a Sony look, in the shape lightroom.toCrs returns.
 * White balance stays "As Shot": the ARW carries the camera's Kelvin and shift.
 * Sharpening and noise reduction come from the fitted texture table
 * (`texture: null` leaves them at Lightroom's defaults).
 */
function toCrs(look, profile, { includeWhiteBalance = true, calibration, texture } = {}) {
  const cal = calibration === undefined ? calibrationFor(look) : calibration;
  const attrs = { Version: SETTINGS_VERSION, ProcessVersion: PROCESS_VERSION };
  if (includeWhiteBalance) attrs.WhiteBalance = 'As Shot';
  attrs.CameraProfile = profile.cameraProfile;
  attrs.ConvertToGrayscale = profile.grayscale ? 'True' : 'False';
  if (cal) {
    Object.assign(attrs, cal.attrs);
    if (cal.curves) attrs.ToneCurveName2012 = 'Custom';
  }
  const tex = texture === undefined ? textureFor(look) : texture && textureFor(look, texture);
  if (tex) Object.assign(attrs, tex);
  attrs.HasSettings = 'True';
  return { attrs, look: null, curves: cal ? cal.curves : null, calibrated: Boolean(cal) };
}

module.exports = { decodeTags, readLook, signature, label, describe, resolveProfile, calibrationFor, loadCalibration, textureFor, toCrs, READ_ARGS };
