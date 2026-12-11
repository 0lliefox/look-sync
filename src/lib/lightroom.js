'use strict';

// Turns a Fujifilm recipe into Lightroom Classic develop settings (crs:) and
// writes them as XMP sidecars or Develop presets.

const crypto = require('node:crypto');
const { XMLParser } = require('fast-xml-parser');
const { calibrationFor } = require('./calibration');
const { textureFor } = require('./texture');

// Process and settings versions written by this Lightroom Classic install
// (read from develop settings in the catalog).
const PROCESS_VERSION = '15.4';
const SETTINGS_VERSION = '17.2';

// Every Fuji-to-Lightroom scale factor lives here so the look can be tuned
// against the camera JPGs. Fuji steps are the camera's -4..+4 style values.
const MAPPING = {
  // Tone and saturation: slider = intercept + profile base + sum(per-step slope * recipe value).
  // Calibrated on 81 X-T5 shots (28 looks) by rendering the RAFs through Camera
  // Raw and fitting to the camera's own JPGs; see README "Calibration".
  tone: {
    intercept: { Exposure2012: 0.11, ParametricShadows: 27, ParametricDarks: -12, ParametricLights: 6, ParametricHighlights: 19 },
    perStep: {
      highlight: { ParametricHighlights: 18 }, // Fuji + is harder (brighter) highlights
      shadow: { ParametricShadows: -18 }, // Fuji + is harder (darker) shadows
      color: { Saturation: 8.6 },
      drStop: { ParametricShadows: -7, ParametricHighlights: -27 }, // per stop above DR100
    },
    // How far each Adobe profile sits from the camera's own film sim.
    profileBase: {
      'Camera CLASSIC CHROME': { Saturation: -8 },
      'Camera CLASSIC Neg': { Exposure2012: 0.1, Saturation: 15 },
      'Camera ETERNA/Cinema': { Saturation: -35 },
      'Camera NOSTALGIC Neg': { Exposure2012: 0.05, Saturation: -7 },
      'Camera Pro Neg Hi': { Exposure2012: 0.25, Saturation: 13 },
      'Camera REALA ACE': { Exposure2012: 0.1 }, // only 3 calibration shots
    },
  },
  clarityPerStep: 8, // crs:Clarity2012 per Fuji clarity step
  sharpnessBase: 40, // Lightroom's default raw sharpening
  sharpnessPerStep: 8,
  noiseReductionPerStep: 3, // crs:LuminanceSmoothing per step above Fuji's -4 (weakest = 0)
  grainAmount: { weak: 25, strong: 50 },
  grainSize: { small: 20, large: 40 },
  grainFrequency: { small: 50, large: 60 },
  // Colour chrome deepens saturated colours: darker and slightly richer.
  colorChrome: {
    weak: { luminance: -5, saturation: 3 },
    strong: { luminance: -10, saturation: 6 },
    hues: ['Red', 'Orange', 'Yellow', 'Green'],
  },
  colorChromeBlue: {
    weak: { luminance: -8, saturation: 4 },
    strong: { luminance: -15, saturation: 8 },
    hues: ['Blue', 'Aqua'],
  },
  monoTonePerStep: 3, // split-toning saturation per Fuji warm/cool or magenta/green step
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));

function monoTone(warmCool, magentaGreen) {
  if (!warmCool && !magentaGreen) return null;
  const rad = (deg) => (deg * Math.PI) / 180;
  // Warm/cool and magenta/green are combined as a vector on the hue wheel.
  const x = (warmCool || 0) * Math.cos(rad(40)) + (magentaGreen || 0) * Math.cos(rad(120));
  const y = (warmCool || 0) * Math.sin(rad(40)) + (magentaGreen || 0) * Math.sin(rad(120));
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const saturation = clamp(Math.hypot(x, y) * MAPPING.monoTonePerStep, 0, 100);
  return { hue: Math.round(hue), saturation };
}

function toneSliders(recipe, profile) {
  const { intercept, perStep, profileBase } = MAPPING.tone;
  const drStops = recipe.dynamicRange ? Math.log2(recipe.dynamicRange / 100) : 0;
  const values = { Exposure2012: 0, Saturation: 0, ParametricShadows: 0, ParametricDarks: 0, ParametricLights: 0, ParametricHighlights: 0 };
  const add = (sliders, times = 1) => {
    for (const [slider, v] of Object.entries(sliders ?? {})) values[slider] += v * times;
  };
  add(intercept);
  add(profileBase[profile.profileName]);
  add(perStep.highlight, recipe.highlight);
  add(perStep.shadow, recipe.shadow);
  add(perStep.color, recipe.color ?? 0);
  add(perStep.drStop, drStops);
  if (profile.grayscale || recipe.color === null) values.Saturation = 0;
  return {
    Exposure2012: Math.round(values.Exposure2012 * 100) / 100,
    Saturation: clamp(values.Saturation, -100, 100),
    ParametricShadows: clamp(values.ParametricShadows, -100, 100),
    ParametricDarks: clamp(values.ParametricDarks, -100, 100),
    ParametricLights: clamp(values.ParametricLights, -100, 100),
    ParametricHighlights: clamp(values.ParametricHighlights, -100, 100),
  };
}

/**
 * Builds the develop settings for one recipe. `profile` comes from
 * profiles.resolveProfile. Returns { attrs: { crsName: value }, look, curves, calibrated }.
 *
 * Recipes calibrated against the camera (calibration.js) use their fitted point
 * curve and colour settings; everything else uses the slider model in MAPPING.
 * Pass `calibration: null` to force the slider model.
 *
 * Grain, clarity, sharpening and noise reduction come from the camera texture
 * calibration (texture.js) when there is one; `texture: null` forces MAPPING.
 */
function toCrs(recipe, profile, { includeWhiteBalance = true, calibration, texture } = {}) {
  const cal = calibration === undefined ? calibrationFor(recipe) : calibration;
  const attrs = {
    Version: SETTINGS_VERSION,
    ProcessVersion: PROCESS_VERSION,
  };
  if (includeWhiteBalance) attrs.WhiteBalance = 'As Shot';
  attrs.CameraProfile = profile.cameraProfile;
  attrs.ConvertToGrayscale = profile.grayscale ? 'True' : 'False';
  if (cal) {
    Object.assign(attrs, cal.attrs);
    // Lightroom ignores per-channel curves unless the curve is named "Custom".
    if (cal.curves) attrs.ToneCurveName2012 = 'Custom';
  } else {
    const sliders = toneSliders(recipe, profile);
    Object.assign(attrs, {
      Exposure2012: sliders.Exposure2012,
      ParametricShadows: sliders.ParametricShadows,
      ParametricDarks: sliders.ParametricDarks,
      ParametricLights: sliders.ParametricLights,
      ParametricHighlights: sliders.ParametricHighlights,
      ParametricShadowSplit: 25,
      ParametricMidtoneSplit: 50,
      ParametricHighlightSplit: 75,
      Saturation: sliders.Saturation,
    });
  }
  const tex = texture === undefined ? textureFor(recipe) : texture && textureFor(recipe, texture);
  if (tex) {
    Object.assign(attrs, tex);
  } else {
    Object.assign(attrs, {
      Clarity2012: clamp(recipe.clarity * MAPPING.clarityPerStep, -100, 100),
      Sharpness: clamp(MAPPING.sharpnessBase + recipe.sharpness * MAPPING.sharpnessPerStep, 0, 150),
      LuminanceSmoothing: clamp((recipe.noiseReduction + 4) * MAPPING.noiseReductionPerStep, 0, 100),
      GrainAmount: recipe.grain === 'off' ? 0 : MAPPING.grainAmount[recipe.grain],
    });
    if (recipe.grain !== 'off') {
      attrs.GrainSize = MAPPING.grainSize[recipe.grainSize ?? 'small'];
      attrs.GrainFrequency = MAPPING.grainFrequency[recipe.grainSize ?? 'small'];
    }
  }

  // Calibrated looks already include colour chrome in their fitted colour settings.
  if (!profile.grayscale && !cal) {
    for (const [effect, level] of [['colorChrome', recipe.colorChrome], ['colorChromeBlue', recipe.colorChromeBlue]]) {
      const settings = MAPPING[effect][level];
      if (!settings) continue;
      for (const hue of MAPPING[effect].hues) {
        // Orange carries skin tones, so it gets half the effect.
        const weight = hue === 'Orange' || hue === 'Aqua' ? 0.5 : 1;
        attrs[`LuminanceAdjustment${hue}`] = Math.round(settings.luminance * weight);
        attrs[`SaturationAdjustment${hue}`] = Math.round(settings.saturation * weight);
      }
    }
  }

  const tone = monoTone(recipe.monoWarmCool, recipe.monoMagentaGreen);
  if (tone) {
    Object.assign(attrs, {
      SplitToningShadowHue: tone.hue,
      SplitToningShadowSaturation: tone.saturation,
      SplitToningHighlightHue: tone.hue,
      SplitToningHighlightSaturation: tone.saturation,
      SplitToningBalance: 0,
    });
  }

  attrs.HasSettings = 'True';
  return { attrs, look: profile.look, curves: cal ? cal.curves : null, calibrated: Boolean(cal) };
}

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function attrLines(prefix, attrs, indent) {
  return Object.entries(attrs).map(([k, v]) => `${indent}${prefix}:${k}="${esc(v)}"`);
}

function bag(tag, items, indent) {
  if (!items.length) return [];
  return [
    `${indent}<${tag}>`,
    `${indent} <rdf:Bag>`,
    ...items.map((item) => `${indent}  <rdf:li>${esc(item)}</rdf:li>`),
    `${indent} </rdf:Bag>`,
    `${indent}</${tag}>`,
  ];
}

function alt(tag, text, indent) {
  return [
    `${indent}<${tag}>`,
    `${indent} <rdf:Alt>`,
    `${indent}  <rdf:li xml:lang="x-default">${esc(text)}</rdf:li>`,
    `${indent} </rdf:Alt>`,
    `${indent}</${tag}>`,
  ];
}

// Point curves (crs:ToneCurvePV2012 and per-channel variants) are rdf:Seq
// lists of "x, y" pairs on a 0-255 scale.
function curveXml(curves, indent) {
  return Object.entries(curves ?? {}).flatMap(([name, points]) => [
    `${indent}<crs:${name}>`,
    `${indent} <rdf:Seq>`,
    ...points.map(([x, y]) => `${indent}  <rdf:li>${Math.round(x)}, ${Math.round(y)}</rdf:li>`),
    `${indent} </rdf:Seq>`,
    `${indent}</crs:${name}>`,
  ]);
}

function lookXml(look, indent) {
  return [
    `${indent}<crs:Look>`,
    `${indent} <rdf:Description`,
    ...attrLines('crs', {
      Name: look.name,
      Amount: '1',
      UUID: look.uuid,
      SupportsAmount: look.supportsAmount,
      SupportsMonochrome: look.supportsMonochrome,
      SupportsOutputReferred: look.supportsOutputReferred,
      Copyright: look.copyright,
    }, `${indent}   `).map((line, i, all) => (i === all.length - 1 ? `${line}>` : line)),
    ...alt('crs:Group', look.group, `${indent}  `),
    `${indent}  <crs:Parameters>`,
    `${indent}   <rdf:Description`,
    ...attrLines('crs', look.parameters, `${indent}     `).map((line, i, all) => (i === all.length - 1 ? `${line}/>` : line)),
    `${indent}  </crs:Parameters>`,
    `${indent} </rdf:Description>`,
    `${indent}</crs:Look>`,
  ];
}

const RECIPE_KEYWORD_PREFIX = 'Recipe: ';
// Written into every sidecar so the app can recognise its own; 'fuji-recipe-sync' is the old name.
const SIDECAR_TOOL = 'look-sync';
const OWN_TOOLS = [SIDECAR_TOOL, 'fuji-recipe-sync'];

/** True when a sidecar was written by this app (rather than Lightroom or another tool). */
function isOwnSidecar(xml) {
  const tool = /x:xmptk="([^"]*)"/.exec(xml)?.[1];
  return OWN_TOOLS.includes(tool);
}

/**
 * Builds a complete XMP sidecar. `meta` carries what Lightroom would otherwise
 * lose on "Read Metadata from Files": { rating, label, caption, keywords: [[path]] }.
 */
function buildSidecarXmp({ crs, meta = {}, recipeLabel }) {
  const keywordPaths = (meta.keywords ?? []).filter((p) => p.length && !p[p.length - 1].startsWith(RECIPE_KEYWORD_PREFIX));
  const recipeKeyword = recipeLabel ? `${RECIPE_KEYWORD_PREFIX}${recipeLabel}` : null;
  const subjects = [...new Set([...keywordPaths.map((p) => p[p.length - 1]), ...(recipeKeyword ? [recipeKeyword] : [])])];
  const hierarchical = [...new Set([...keywordPaths.map((p) => p.join('|')), ...(recipeKeyword ? [recipeKeyword] : [])])];

  const xmpAttrs = {};
  if (meta.rating) xmpAttrs.Rating = meta.rating;
  if (meta.label) xmpAttrs.Label = meta.label;

  const I = '   ';
  const head = [...attrLines('xmp', xmpAttrs, I), ...attrLines('crs', crs.attrs, I)];
  head[head.length - 1] += '>';

  return [
    `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="${SIDECAR_TOOL}">`,
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about=""',
    '    xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
    '    xmlns:dc="http://purl.org/dc/elements/1.1/"',
    '    xmlns:lr="http://ns.adobe.com/lightroom/1.0/"',
    '    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"',
    ...head,
    ...(meta.caption ? alt('dc:description', meta.caption, I) : []),
    ...bag('dc:subject', subjects, I),
    ...bag('lr:hierarchicalSubject', hierarchical, I),
    ...curveXml(crs.curves, I),
    ...(crs.look ? lookXml(crs.look, I) : []),
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '',
  ].join('\n');
}

const sidecarParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => name === 'rdf:Description' || name === 'rdf:li',
});

function listItems(node) {
  const items = node?.['rdf:Bag']?.['rdf:li'] ?? node?.['rdf:Seq']?.['rdf:li'] ?? [];
  return items.map((li) => (typeof li === 'object' ? li['#text'] ?? '' : li)).filter(Boolean);
}

/** Pulls rating, label, caption and keywords out of an existing sidecar, to carry them over. */
function parseSidecarMetadata(xml) {
  const descriptions = sidecarParser.parse(xml)?.['x:xmpmeta']?.['rdf:RDF']?.['rdf:Description'] ?? [];
  const meta = { rating: null, label: null, caption: null, keywords: [] };
  for (const d of descriptions) {
    const rating = d['xmp:Rating'];
    if (rating !== undefined) meta.rating = Number(typeof rating === 'object' ? rating['#text'] : rating) || null;
    const label = d['xmp:Label'];
    if (label !== undefined) meta.label = (typeof label === 'object' ? label['#text'] : label) || null;
    const caption = d['dc:description']?.['rdf:Alt']?.['rdf:li']?.[0];
    if (caption) meta.caption = typeof caption === 'object' ? caption['#text'] ?? null : caption;
    const hierarchical = listItems(d['lr:hierarchicalSubject']);
    const flat = listItems(d['dc:subject']);
    if (hierarchical.length) meta.keywords = hierarchical.map((k) => k.split('|'));
    else if (flat.length && !meta.keywords.length) meta.keywords = flat.map((k) => [k]);
  }
  return meta;
}

/** Builds a Lightroom Develop preset that applies a recipe by hand. */
function buildPresetXmp({ name, group, crs, cameraName }) {
  const presetAttrs = {
    PresetType: 'Normal',
    Cluster: '',
    UUID: crypto.randomUUID().replace(/-/g, '').toUpperCase(),
    SupportsAmount: 'False',
    SupportsColor: 'True',
    SupportsMonochrome: 'True',
    SupportsHighDynamicRange: 'True',
    SupportsNormalDynamicRange: 'True',
    SupportsSceneReferred: 'True',
    SupportsOutputReferred: 'False',
    CameraModelRestriction: cameraName,
    Copyright: '',
    ContactInfo: '',
  };
  const I = '   ';
  const head = [...attrLines('crs', presetAttrs, I), ...attrLines('crs', crs.attrs, I)];
  head[head.length - 1] += '>';
  return [
    `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="${SIDECAR_TOOL}">`,
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about=""',
    '    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"',
    ...head,
    ...alt('crs:Name', name, I),
    ...alt('crs:Group', group, I),
    ...curveXml(crs.curves, I),
    ...(crs.look ? lookXml(crs.look, I) : []),
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '',
  ].join('\n');
}

module.exports = { toCrs, buildSidecarXmp, parseSidecarMetadata, buildPresetXmp, isOwnSidecar, MAPPING, RECIPE_KEYWORD_PREFIX };
