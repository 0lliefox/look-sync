'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sony = require('../src/lib/sony');
const { writeSidecars, groupItems } = require('../src/lib/sync');
const tags = require('./fixtures/sonyTags');

test('decodes the processing the camera applied, not the menu setting', () => {
  assert.deepEqual(sony.decodeTags(tags.CINE1), {
    make: 'sony', processing: 'Cine1', pictureProfile: true, style: 'Standard',
    saturation: 17, contrast: 0, sharpness: 0, dro: 'off', effect: null, iso: 6400,
  });
  const portrait = sony.decodeTags(tags.IAUTO_PORTRAIT);
  assert.equal(portrait.processing, 'Portrait');
  assert.equal(portrait.pictureProfile, false);
  assert.equal(portrait.dro, 'auto');
  assert.equal(sony.decodeTags(tags.NEUTRAL).processing, 'Neutral');
  assert.equal(sony.decodeTags(tags.STILL_PROFILE).pictureProfile, true);
  assert.throws(() => sony.decodeTags({ 'IFD0:ID-271:Make': 'SONY' }), /No Sony picture profile/);
});

test('labels and profiles for Sony looks', () => {
  const look = (t) => sony.decodeTags(t);
  assert.equal(sony.label(look(tags.CINE1)), 'Cine1 profile, saturation +17');
  assert.equal(sony.label(look(tags.IAUTO_PORTRAIT)), 'Portrait, DRO auto');
  assert.equal(sony.label(look(tags.STILL_PROFILE)), 'Still profile, saturation +25');
  assert.equal(sony.resolveProfile(look(tags.NEUTRAL)).cameraProfile, 'Camera Neutral');
  assert.equal(sony.resolveProfile(look(tags.IAUTO_PORTRAIT)).cameraProfile, 'Camera Portrait');
  assert.equal(sony.resolveProfile(look(tags.CINE1)).cameraProfile, 'Camera Standard');
  assert.notEqual(sony.signature(look(tags.CINE1)), sony.signature(look(tags.STILL_PROFILE)));
  const effect = look({ ...tags.IAUTO_PORTRAIT, 'Sony:ID-8206:PictureEffect': 33 });
  assert.match(sony.resolveProfile(effect).warning, /Soft Focus/);
});

test('Sony develop settings: as-shot white balance, calibrated curves when fitted', () => {
  const look = sony.decodeTags(tags.CINE1);
  const profile = sony.resolveProfile(look);
  const plain = sony.toCrs(look, profile, { calibration: null });
  assert.equal(plain.attrs.WhiteBalance, 'As Shot');
  assert.equal(plain.attrs.CameraProfile, 'Camera Standard');
  assert.equal(plain.curves, null);
  const table = { [sony.signature(look)]: { attrs: { Saturation: -12 }, curves: { ToneCurvePV2012: [[0, 10], [255, 245]] }, realPhoto: {} } };
  assert.equal(sony.calibrationFor(look, { [sony.signature(look)]: { attrs: {}, curves: {} } }), null);
  const cal = sony.toCrs(look, profile, { calibration: sony.calibrationFor(look, table) });
  assert.equal(cal.attrs.Saturation, -12);
  assert.equal(cal.attrs.ToneCurveName2012, 'Custom');
  assert.equal(cal.calibrated, true);
});

test('Sony sharpening is fitted once; noise reduction follows ISO', () => {
  const table = {
    sharpening: { Sharpness: 60, SharpenRadius: 0.8, SharpenDetail: 50, SharpenEdgeMasking: 0 },
    noiseReduction: [{ maxIso: 200, LuminanceSmoothing: 0 }, { maxIso: 3200, LuminanceSmoothing: 20 }, { maxIso: 102400, LuminanceSmoothing: 40 }],
  };
  const high = sony.decodeTags(tags.CINE1);
  const low = sony.decodeTags(tags.IAUTO_PORTRAIT);
  assert.deepEqual(sony.textureFor(high, table), { Sharpness: 60, SharpenRadius: '+0.8', SharpenDetail: 50, SharpenEdgeMasking: 0, LuminanceSmoothing: 40 });
  assert.equal(sony.textureFor(low, table).LuminanceSmoothing, 0);
  assert.equal(sony.textureFor({ ...low, iso: 800 }, table).LuminanceSmoothing, 20);
  const attrs = sony.toCrs(high, sony.resolveProfile(high), { calibration: null, texture: table }).attrs;
  assert.equal(attrs.LuminanceSmoothing, 40);
  assert.equal(sony.toCrs(high, sony.resolveProfile(high), { calibration: null, texture: null }).attrs.Sharpness, undefined);
});

test('ARW items are grouped and written like RAFs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-sync-sony-'));
  const look = sony.decodeTags(tags.CINE1);
  const item = {
    make: 'sony',
    rafName: 'DSC00062.ARW',
    source: 'DSC00062.JPG',
    sidecar: path.join(dir, 'DSC00062.xmp'),
    hasSidecar: false,
    edited: false,
    conflict: false,
    catalog: null,
    recipe: look,
    signature: sony.signature(look),
    match: { type: 'sony' },
    profile: sony.resolveProfile(look),
  };
  const [group] = groupItems([item], { [item.signature]: 'Kodak-ish' });
  assert.equal(group.label, 'Kodak-ish');
  assert.equal(group.make, 'sony');
  const result = writeSidecars({ items: [item], mode: 'skip' });
  assert.deepEqual(result.written, ['DSC00062.ARW']);
  const xml = fs.readFileSync(item.sidecar, 'utf8');
  assert.match(xml, /crs:CameraProfile="Camera Standard"/);
  assert.match(xml, /Recipe: Cine1 profile, saturation \+17/);
  fs.rmSync(dir, { recursive: true });
});
