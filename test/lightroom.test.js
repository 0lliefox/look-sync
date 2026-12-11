'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { XMLValidator } = require('fast-xml-parser');
const { decodeTags } = require('../src/lib/fujiMeta');
const { resolveProfile, loadLookProfiles } = require('../src/lib/profiles');
const { toCrs, buildSidecarXmp, parseSidecarMetadata, buildPresetXmp } = require('../src/lib/lightroom');
const tags = require('./fixtures/tags');

const looks = loadLookProfiles('Fujifilm X-T5', [path.join(__dirname, 'fixtures/looks')]);

test('Nostalgic Neg resolves to the installed look profile', () => {
  const profile = resolveProfile(decodeTags(tags.PRO_NEG_160C), looks);
  assert.equal(profile.profileName, 'Camera NOSTALGIC Neg');
  assert.equal(profile.cameraProfile, 'Camera PROVIA/Standard');
  assert.equal(profile.look.uuid, 'eb139fd741f44978b0f05060770dcbe0');
  assert.equal(profile.look.parameters.RGBTable, 'D2586BEC87DD7D2E326BE4EE7F1D91AB');
  assert.equal(profile.warning, null);
});

test('plain film sims map straight to camera profiles', () => {
  assert.equal(resolveProfile(decodeTags(tags.PORTRA_VARIANT), looks).cameraProfile, 'Camera CLASSIC CHROME');
  const acros = resolveProfile(decodeTags(tags.ACROS_RED), looks);
  assert.equal(acros.cameraProfile, 'Camera ACROS+R Filter');
  assert.equal(acros.grayscale, true);
});

test('a missing look profile falls back to Adobe Standard with a warning', () => {
  const profile = resolveProfile(decodeTags(tags.PRO_NEG_160C), new Map());
  assert.equal(profile.cameraProfile, 'Adobe Standard');
  assert.match(profile.warning, /NOSTALGIC Neg/);
});

test('recipe settings map onto Lightroom sliders', () => {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const { attrs, look } = toCrs(recipe, resolveProfile(recipe, looks), { calibration: null, texture: null });
  assert.equal(attrs.WhiteBalance, 'As Shot');
  // Highlights 19 + 18*(-1.5) - 27*1 stop (DR200); Shadows 27 - 18*(-1.5) - 7*1; Saturation -7 + 8.6*4
  assert.equal(attrs.ParametricHighlights, -35);
  assert.equal(attrs.ParametricShadows, 47);
  assert.equal(attrs.Saturation, 27);
  assert.equal(attrs.Exposure2012, 0.16, 'global +0.11 plus Nostalgic Neg +0.05');
  assert.equal(attrs.Clarity2012, -8);
  assert.equal(attrs.Sharpness, 32);
  assert.equal(attrs.LuminanceSmoothing, 0);
  assert.equal(attrs.GrainAmount, 25);
  assert.equal(attrs.GrainSize, 20);
  assert.equal(attrs.LuminanceAdjustmentRed, -10, 'strong colour chrome');
  assert.equal(attrs.LuminanceAdjustmentBlue, -8, 'weak colour chrome FX blue');
  assert.equal(attrs.HasSettings, 'True');
  assert.equal(look.name, 'Camera NOSTALGIC Neg');
});

test('higher DR settings pull highlights down', () => {
  const dr100 = decodeTags({ ...tags.PORTRA_VARIANT, 'FujiFilm:DevelopmentDynamicRange': 100 });
  const dr400 = decodeTags(tags.PORTRA_VARIANT);
  const hl = (r) => toCrs(r, resolveProfile(r, looks), { calibration: null }).attrs.ParametricHighlights;
  assert.equal(hl(dr100) - hl(dr400), 54, 'two stops at 27 each');
});

test('monochrome recipes turn grayscale on and skip colour chrome', () => {
  const recipe = decodeTags(tags.ACROS_RED);
  const { attrs } = toCrs(recipe, resolveProfile(recipe, looks), { calibration: null });
  assert.equal(attrs.ConvertToGrayscale, 'True');
  assert.equal(attrs.Saturation, 0);
  assert.equal(attrs.LuminanceAdjustmentRed, undefined);
  assert.ok(attrs.SplitToningShadowSaturation > 0, 'warm/cool toning applied');
});

test('sidecar XML is well formed and carries settings, look and metadata', () => {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const xml = buildSidecarXmp({
    crs: toCrs(recipe, resolveProfile(recipe, looks)),
    meta: { rating: 4, label: 'Red', caption: 'Pier & "sea"', keywords: [['Places', 'Whitley Bay'], ['Recipe: old']] },
    recipeLabel: 'PRO NEG 160C',
  });
  assert.equal(XMLValidator.validate(xml), true);
  assert.match(xml, /crs:CameraProfile="Camera PROVIA\/Standard"/);
  assert.match(xml, /<crs:Look>[\s\S]*crs:UUID="eb139fd741f44978b0f05060770dcbe0"[\s\S]*crs:RGBTable="D2586BEC87DD7D2E326BE4EE7F1D91AB"/);
  assert.match(xml, /xmp:Rating="4"/);
  assert.match(xml, /Pier &amp; &quot;sea&quot;/);

  const meta = parseSidecarMetadata(xml);
  assert.equal(meta.rating, 4);
  assert.equal(meta.label, 'Red');
  assert.equal(meta.caption, 'Pier & "sea"');
  assert.deepEqual(meta.keywords, [['Places', 'Whitley Bay'], ['Recipe: PRO NEG 160C']], 'old recipe keyword replaced');
});

test('metadata is read from a Lightroom-style sidecar with child elements', () => {
  const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <xmp:Rating>2</xmp:Rating>
      <dc:subject><rdf:Bag><rdf:li>beach</rdf:li></rdf:Bag></dc:subject>
    </rdf:Description></rdf:RDF></x:xmpmeta>`;
  assert.deepEqual(parseSidecarMetadata(xml), { rating: 2, label: null, caption: null, keywords: [['beach']] });
});

test('presets leave white balance alone and are restricted to the camera', () => {
  const recipe = decodeTags(tags.PORTRA_VARIANT);
  const xml = buildPresetXmp({
    name: 'PORTRA 800',
    group: 'Fuji Recipes',
    crs: toCrs(recipe, resolveProfile(recipe, looks), { includeWhiteBalance: false }),
    cameraName: 'Fujifilm X-T5',
  });
  assert.equal(XMLValidator.validate(xml), true);
  assert.doesNotMatch(xml, /WhiteBalance=/);
  assert.match(xml, /crs:CameraModelRestriction="Fujifilm X-T5"/);
  assert.match(xml, /<rdf:li xml:lang="x-default">PORTRA 800<\/rdf:li>/);
});

test('camera-calibrated looks use their fitted curve and colour settings', () => {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const calibration = {
    attrs: { SaturationAdjustmentBlue: 6, LuminanceAdjustmentGreen: -9, Saturation: 12 },
    curves: { ToneCurvePV2012: [[0, 0], [64, 70], [128, 140], [255, 255]] },
  };
  const crs = toCrs(recipe, resolveProfile(recipe, looks), { calibration, texture: null });
  assert.equal(crs.calibrated, true);
  assert.equal(crs.attrs.Saturation, 12);
  assert.equal(crs.attrs.ParametricHighlights, undefined, 'slider model is not mixed in');
  assert.equal(crs.attrs.LuminanceAdjustmentRed, undefined, 'colour chrome comes from the calibration');
  assert.equal(crs.attrs.GrainAmount, 25, 'texture settings still follow the recipe');
  const xml = buildSidecarXmp({ crs, recipeLabel: 'PRO NEG 160C' });
  assert.equal(XMLValidator.validate(xml), true);
  assert.match(xml, /<crs:ToneCurvePV2012>\s*<rdf:Seq>\s*<rdf:li>0, 0<\/rdf:li>\s*<rdf:li>64, 70<\/rdf:li>/);
});

test('uncalibrated recipes fall back to the slider model', () => {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const crs = toCrs(recipe, resolveProfile(recipe, looks), { calibration: null });
  assert.equal(crs.calibrated, false);
  assert.equal(crs.curves, null);
  assert.ok(crs.attrs.ParametricHighlights !== undefined);
});

test('calibrated curves are declared as a custom curve so Lightroom applies the colour channels', () => {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const lin = [[0, 0], [255, 255]];
  const calibration = { attrs: {}, curves: { ToneCurvePV2012: lin, ToneCurvePV2012Red: lin, ToneCurvePV2012Green: lin, ToneCurvePV2012Blue: [[0, 0], [128, 140], [255, 255]] } };
  const crs = toCrs(recipe, resolveProfile(recipe, looks), { calibration });
  assert.equal(crs.attrs.ToneCurveName2012, 'Custom');
  assert.match(buildSidecarXmp({ crs }), /<crs:ToneCurvePV2012Blue>[\s\S]*128, 140/);
});

test('camera-calibrated texture sets sharpening, noise reduction, clarity and grain', () => {
  const texture = {
    neutral: { lightroom: { Sharpness: 30, SharpenRadius: 0.8, SharpenDetail: 20, LuminanceSmoothing: 45, Texture: -10 } },
    sharpness: { '-1': { lightroom: { Sharpness: 22, SharpenRadius: 0.7 } }, '-2': { lightroom: { Sharpness: 12, SharpenRadius: 0.7 } } },
    noiseReduction: { '-4': { lightroom: { LuminanceSmoothing: 20 } } },
    clarity: { '-1': { lightroom: { Clarity2012: -9 } } },
    grain: { 'weak/small': { lightroom: { GrainAmount: 31, GrainSize: 18, GrainFrequency: 44 } } },
  };
  const recipe = decodeTags(tags.PRO_NEG_160C); // sharpness -1, NR -4, clarity -1, grain weak small
  const { attrs } = toCrs(recipe, resolveProfile(recipe, looks), { calibration: null, texture });
  assert.deepEqual(
    [attrs.Sharpness, attrs.SharpenRadius, attrs.SharpenDetail, attrs.LuminanceSmoothing, attrs.Texture, attrs.Clarity2012],
    [22, '+0.7', 20, 20, -10, -9],
  );
  assert.deepEqual([attrs.GrainAmount, attrs.GrainSize, attrs.GrainFrequency], [31, 18, 44]);

  const plain = { ...recipe, sharpness: 0, noiseReduction: 0, clarity: 0, grain: 'off', grainSize: null };
  const neutral = toCrs(plain, resolveProfile(plain, looks), { calibration: null, texture }).attrs;
  assert.deepEqual([neutral.Sharpness, neutral.LuminanceSmoothing, neutral.Clarity2012, neutral.GrainAmount], [30, 45, 0, 0]);

  const corrected = { ...texture, realPhoto: { LuminanceSmoothingOffset: -30, SharpenDetail: 50 } };
  const real = toCrs(recipe, resolveProfile(recipe, looks), { calibration: null, texture: corrected }).attrs;
  assert.deepEqual([real.LuminanceSmoothing, real.SharpenDetail], [0, 50], 'real-photo correction, clamped at 0');

  const unmeasured = { ...recipe, sharpness: -3 };
  assert.equal(toCrs(unmeasured, resolveProfile(unmeasured, looks), { calibration: null, texture }).attrs.Sharpness, 12, 'nearest calibrated value');
});
