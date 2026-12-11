'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { decodeTags } = require('../src/lib/fujiMeta');
const { loadRecipes, matchRecipe } = require('../src/lib/fp1');
const { resolveProfile, loadLookProfiles } = require('../src/lib/profiles');
const { signature } = require('../src/lib/recipeNames');
const { parseSidecarMetadata, buildSidecarXmp, isOwnSidecar } = require('../src/lib/lightroom');
const { writeSidecars, needsDecision } = require('../src/lib/sync');
const { lookupFolder } = require('../src/lib/catalog');
const tags = require('./fixtures/tags');

const library = loadRecipes('X-T5', path.join(__dirname, 'fixtures/xrawstudio'));
const looks = loadLookProfiles('Fujifilm X-T5', [path.join(__dirname, 'fixtures/looks')]);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'look-sync-test-'));
}

function makeItem(dir, name, { hasSidecar = false, edited = false, catalog = null } = {}) {
  const recipe = decodeTags(tags.PRO_NEG_160C);
  const sidecar = path.join(dir, `${name}.xmp`);
  if (hasSidecar) {
    fs.writeFileSync(sidecar, `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="5"/></rdf:RDF></x:xmpmeta>`);
  }
  return {
    rafName: `${name}.RAF`,
    sidecar,
    hasSidecar,
    edited,
    conflict: hasSidecar || edited,
    catalog,
    recipe,
    signature: signature(recipe),
    match: matchRecipe(recipe, library),
    profile: resolveProfile(recipe, looks),
  };
}

test('new photos are written; conflicts follow Skip, Overwrite and Ask', () => {
  for (const [mode, decisions, expectWritten] of [
    ['skip', {}, ['NEW.RAF']],
    ['overwrite', {}, ['NEW.RAF', 'EDITED.RAF', 'SIDECAR.RAF']],
    ['ask', { 'SIDECAR.RAF': 'overwrite' }, ['NEW.RAF', 'SIDECAR.RAF']],
  ]) {
    const dir = tempDir();
    const items = [
      makeItem(dir, 'NEW'),
      makeItem(dir, 'EDITED', { edited: true, catalog: { edited: true, rating: 3, keywords: [] } }),
      makeItem(dir, 'SIDECAR', { hasSidecar: true }),
    ];
    const result = writeSidecars({ items, mode, decisions });
    assert.deepEqual(result.written.sort(), [...expectWritten].sort(), `mode ${mode}`);
    assert.equal(result.failed.length, 0);
    fs.rmSync(dir, { recursive: true });
  }
});

test('overwriting backs up the old sidecar and keeps its rating', () => {
  const dir = tempDir();
  const item = makeItem(dir, 'SIDECAR', { hasSidecar: true });
  const original = fs.readFileSync(item.sidecar, 'utf8');
  writeSidecars({ items: [item], mode: 'overwrite' });
  assert.equal(fs.readFileSync(`${item.sidecar}.bak`, 'utf8'), original);
  const written = fs.readFileSync(item.sidecar, 'utf8');
  assert.match(written, /crs:HasSettings="True"/);
  assert.equal(parseSidecarMetadata(written).rating, 5);
  fs.rmSync(dir, { recursive: true });
});

test('catalog metadata is carried into the sidecar and the recipe keyword added', () => {
  const dir = tempDir();
  const item = makeItem(dir, 'CAT', { catalog: { edited: false, rating: 2, label: 'Green', caption: null, keywords: [['Trips', 'Lisbon']] } });
  writeSidecars({ items: [item], mode: 'skip', userNames: {} });
  const meta = parseSidecarMetadata(fs.readFileSync(item.sidecar, 'utf8'));
  assert.equal(meta.rating, 2);
  assert.equal(meta.label, 'Green');
  assert.deepEqual(meta.keywords, [['Trips', 'Lisbon'], ['Recipe: PRO NEG 160C']]);
  fs.rmSync(dir, { recursive: true });
});

test('unreadable files are reported, not written', () => {
  const result = writeSidecars({ items: [{ rafName: 'BAD.RAF', error: 'No Fujifilm film simulation tags found' }], mode: 'skip' });
  assert.deepEqual(result.failed, [{ name: 'BAD.RAF', error: 'No Fujifilm film simulation tags found' }]);
});

test('catalog lookup finds edits since the last metadata read, ratings and keywords', async () => {
  const dir = tempDir();
  const photos = path.join(dir, 'photos');
  fs.mkdirSync(photos);
  const db = path.join(dir, 'Test.lrcat');
  const root = `${fs.realpathSync(dir)}/`;
  execFileSync('/usr/bin/sqlite3', [db, `
    CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, absolutePath TEXT);
    CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, rootFolder INTEGER, pathFromRoot TEXT);
    CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, folder INTEGER, baseName TEXT, extension TEXT);
    CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, rootFile INTEGER, masterImage INTEGER, rating NUMERIC, colorLabels TEXT);
    CREATE TABLE Adobe_imageDevelopSettings (image INTEGER, hasDevelopAdjustmentsEx NUMERIC);
    CREATE TABLE AgLibraryIPTC (image INTEGER, caption TEXT);
    CREATE TABLE AgLibraryKeywordImage (image INTEGER, tag INTEGER);
    CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, name TEXT, parent INTEGER);
    CREATE TABLE Adobe_libraryImageDevelopHistoryStep (id_local INTEGER PRIMARY KEY, image INTEGER, name TEXT, dateCreated REAL);
    INSERT INTO AgLibraryRootFolder VALUES (1, '${root}');
    INSERT INTO AgLibraryFolder VALUES (10, 1, 'photos/'), (11, 1, 'other/');
    INSERT INTO AgLibraryFile VALUES (100, 10, 'DSCF0001', 'RAF'), (101, 10, 'DSCF0002', 'RAF'), (102, 11, 'DSCF0003', 'RAF'),
      (103, 10, 'DSCF0004', 'RAF'), (104, 10, 'DSCF0005', 'RAF'), (105, 10, 'DSCF0006', 'RAF');
    INSERT INTO Adobe_images VALUES (1000, 100, NULL, 4, 'Red'), (1001, 101, NULL, NULL, ''), (1002, 102, NULL, 1, ''), (1003, 100, 1000, 5, ''),
      (1004, 103, NULL, NULL, ''), (1005, 104, NULL, NULL, ''), (1006, 105, NULL, NULL, '');
    INSERT INTO Adobe_imageDevelopSettings VALUES (1000, 1.0), (1001, 1.0), (1002, 1.0), (1004, 1.0), (1005, 1.0), (1006, 1.0);
    -- 0001 edited after import; 0002 only had our sidecar read and was exported;
    -- 0004 was edited, then metadata was read over it; 0005 edited after a metadata read;
    -- 0006 has adjustments but its history was cleared.
    INSERT INTO Adobe_libraryImageDevelopHistoryStep (image, name, dateCreated) VALUES
      (1000, 'Import (02/11/2026 13:20:11)', 1), (1000, 'Exposure', 2),
      (1001, 'Import (02/11/2026 13:20:11)', 1), (1001, 'From Metadata', 2), (1001, 'Export - Hard Drive (02/11/2026 13:52:00)', 3),
      (1004, 'Import (02/11/2026 13:20:11)', 1), (1004, 'Shadows', 2), (1004, 'From Metadata', 3),
      (1005, 'Import (02/11/2026 13:20:11)', 1), (1005, 'From Metadata', 2), (1005, 'Crop Rectangle', 3);
    INSERT INTO AgLibraryKeyword VALUES (1, NULL, NULL), (2, 'Trips', 1), (3, 'Lisbon', 2);
    INSERT INTO AgLibraryKeywordImage VALUES (1000, 3);
  `]);

  const result = await lookupFolder(db, photos);
  assert.equal(result.available, true);
  assert.equal(result.photos.size, 5, 'other folders and virtual copies are ignored');
  assert.deepEqual(result.photos.get('dscf0001.raf'), { edited: true, rating: 4, label: 'Red', caption: null, keywords: [['Trips', 'Lisbon']] });
  assert.equal(result.photos.get('dscf0002.raf').edited, false, 'reading our sidecar and exporting are not edits');
  assert.equal(result.photos.get('dscf0004.raf').edited, false, 'edits before the last metadata read are gone');
  assert.equal(result.photos.get('dscf0005.raf').edited, true, 'an edit after the metadata read counts');
  assert.equal(result.photos.get('dscf0006.raf').edited, true, 'cleared history falls back to the adjustments flag');

  assert.equal((await lookupFolder(path.join(dir, 'missing.lrcat'), photos)).available, false);
  fs.rmSync(dir, { recursive: true });
});

test('our own sidecars are recognised and rewritten without a backup', () => {
  const ours = buildSidecarXmp({ crs: { attrs: { HasSettings: 'True' } }, meta: {}, recipeLabel: null });
  assert.equal(isOwnSidecar(ours), true);
  assert.equal(isOwnSidecar(ours.replace('look-sync', 'fuji-recipe-sync')), true, 'sidecars from before the rename');
  assert.equal(isOwnSidecar('<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0-c000">'), false);

  const dir = tempDir();
  const item = makeItem(dir, 'OURS', { hasSidecar: true });
  fs.writeFileSync(item.sidecar, ours);
  Object.assign(item, { ownSidecar: true, conflict: false });
  const result = writeSidecars({ items: [item], mode: 'ask' });
  assert.deepEqual(result.written, ['OURS.RAF']);
  assert.equal(fs.existsSync(`${item.sidecar}.bak`), false);
  fs.rmSync(dir, { recursive: true });
});

test('only our own sidecar on a photo the catalog knows is replaced without asking', () => {
  const known = { edited: false, rating: null, keywords: [] };
  assert.equal(needsDecision({ hasSidecar: false, catalog: null }), false, 'new photo');
  assert.equal(needsDecision({ hasSidecar: true, ownSidecar: true, catalog: known }), false, 'our sidecar, catalog shows no edits');
  assert.equal(needsDecision({ hasSidecar: true, ownSidecar: true, catalog: null }), true, 'catalog can\'t vouch for it');
  assert.equal(needsDecision({ hasSidecar: true, ownSidecar: false, catalog: known }), true, "another app's sidecar");
  assert.equal(needsDecision({ edited: true, hasSidecar: true, ownSidecar: true, catalog: known }), true, 'edited in Lightroom');
});
