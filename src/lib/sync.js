'use strict';

// Scans a folder of raw files (Fujifilm RAF, Sony ARW) and writes their sidecars.
// Kept free of Electron so it can be tested and reused from the command line.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readRecipe } = require('./fujiMeta');
const { loadRecipes, loadCameraRecipes, matchRecipe } = require('./fp1');
const { signature, labelFor, describe, filmSimName } = require('./recipeNames');
const { resolveProfile, loadLookProfiles } = require('./profiles');
const { toCrs, buildSidecarXmp, parseSidecarMetadata, buildPresetXmp, isOwnSidecar } = require('./lightroom');
const { lookupFolder } = require('./catalog');
const { calibrationFor } = require('./calibration');
const sony = require('./sony');

const PRESET_DIR = path.join(os.homedir(), 'Library/Application Support/Adobe/CameraRaw/Settings/Fuji Recipes');
const PRESET_GROUP = 'Fuji Recipes';
const CONCURRENCY = 8;

async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Files that exist only in the cloud (OneDrive/iCloud placeholders, flagged
 * "dataless" by macOS). Checking flags reads metadata only, never the file.
 */
function onlineOnlyFiles(files) {
  const result = new Set();
  for (let i = 0; i < files.length; i += 200) {
    const chunk = files.slice(i, i + 200);
    let out = '';
    try {
      out = execFileSync('/usr/bin/stat', ['-f', '%Sf', ...chunk], { encoding: 'utf8' });
    } catch {
      continue;
    }
    out.split('\n').forEach((flags, k) => {
      if (k < chunk.length && flags.includes('dataless')) result.add(chunk[k]);
    });
  }
  return result;
}

function makeContext() {
  const recipes = new Map();
  const looks = new Map();
  return {
    recipesFor(model) {
      // the camera's current C1-C7 slots first, so their names win ties
      if (!recipes.has(model)) recipes.set(model, [...loadCameraRecipes(model), ...loadRecipes(model)]);
      return recipes.get(model);
    },
    looksFor(model) {
      if (!looks.has(model)) looks.set(model, loadLookProfiles(`Fujifilm ${model}`));
      return looks.get(model);
    },
  };
}

const isSony = (item) => item.make === 'sony';

/**
 * Whether writing this photo's sidecar needs the user's say-so: it has edits
 * in Lightroom, or a sidecar that isn't safe to replace. Our own sidecar is
 * safe only when the catalog knows the photo, and so would have shown any
 * edits. Another tool's sidecar, one still in the cloud, or a photo the catalog
 * can't find (not imported, or its folder moved) is not.
 */
function needsDecision({ edited, hasSidecar, ownSidecar, catalog }) {
  return Boolean(edited || (hasSidecar && !(ownSidecar && catalog)));
}

function isOwnSidecarFile(file) {
  try {
    return isOwnSidecar(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/** The label for a look: your name for it, else the matched recipe (Fuji) or the Sony look's name. */
function lookLabel(item, userNames = {}) {
  if (!isSony(item)) return labelFor(item.recipe, item.match, userNames);
  return userNames[item.signature] ?? sony.label(item.recipe);
}

/**
 * Reads every raw file in `folder` (its JPG twin first) and checks for existing
 * sidecars and Lightroom edits. Returns { items, groups, catalog, recipes }.
 * `rafName` is the raw file's name, whichever make it is.
 */
async function scanFolder({ folder, exiftool, catalogPath, userNames = {}, onProgress = () => {}, context = makeContext() }) {
  const entries = fs.readdirSync(folder);
  const byLower = new Map(entries.map((name) => [name.toLowerCase(), name]));
  const rafs = entries.filter((name) => /\.(raf|arw)$/i.test(name) && !name.startsWith('._')).sort();

  const catalog = catalogPath ? await lookupFolder(catalogPath, folder) : { available: false, reason: 'No catalog selected' };
  const photos = entries.filter((name) => /\.(raf|arw|jpe?g|hif|xmp)$/i.test(name)).map((name) => path.join(folder, name));
  const cloudOnly = onlineOnlyFiles(photos);

  let done = 0;
  const items = await mapPool(rafs, CONCURRENCY, async (rafName) => {
    const base = path.parse(rafName).name;
    const twin = ['.jpg', '.jpeg', '.hif'].map((ext) => byLower.get(`${base}${ext}`.toLowerCase())).find(Boolean);
    const sidecarName = byLower.get(`${base}.xmp`.toLowerCase()) ?? `${base}.xmp`;
    const item = {
      make: /\.arw$/i.test(rafName) ? 'sony' : 'fujifilm',
      rafName,
      raf: path.join(folder, rafName),
      source: twin ?? rafName,
      sidecar: path.join(folder, sidecarName),
      hasSidecar: byLower.has(`${base}.xmp`.toLowerCase()),
      catalog: catalog.available ? catalog.photos.get(rafName.toLowerCase()) ?? null : null,
    };
    item.edited = Boolean(item.catalog?.edited);
    item.ownSidecar = item.hasSidecar && !cloudOnly.has(item.sidecar) && isOwnSidecarFile(item.sidecar);
    item.conflict = needsDecision(item);
    // Reading an online-only OneDrive/iCloud file downloads it, so only files
    // already on disk are read: the JPG twin if local, else the RAF, else skip.
    const twinLocal = twin && !cloudOnly.has(path.join(folder, twin));
    const rafLocal = !cloudOnly.has(item.raf);
    if (!twinLocal && !rafLocal) {
      item.cloudOnly = true;
      item.error = 'Online-only (not downloaded) — skipped so nothing is downloaded';
      onProgress(++done, rafs.length);
      return item;
    }
    if (!twinLocal) item.source = rafName;
    const read = isSony(item) ? sony.readLook : readRecipe;
    try {
      let result;
      try {
        result = await read(path.join(folder, item.source), exiftool);
      } catch (err) {
        if (item.source === rafName || !rafLocal) throw err;
        item.source = rafName;
        result = await read(item.raf, exiftool);
      }
      item.model = result.model;
      item.recipe = result.recipe;
      if (isSony(item)) {
        item.signature = sony.signature(result.recipe);
        item.match = { type: 'sony' };
        item.profile = sony.resolveProfile(result.recipe);
      } else {
        item.signature = signature(result.recipe);
        item.match = matchRecipe(result.recipe, context.recipesFor(result.model));
        item.profile = resolveProfile(result.recipe, context.looksFor(result.model));
      }
    } catch (err) {
      item.error = err.message;
    }
    onProgress(++done, rafs.length);
    return item;
  });

  return { items, groups: groupItems(items, userNames), catalog: { available: catalog.available, reason: catalog.reason ?? null } };
}

/** One entry per distinct look, most photos first. */
function groupItems(items, userNames = {}) {
  const groups = new Map();
  for (const item of items) {
    if (item.error) continue;
    if (!groups.has(item.signature)) {
      groups.set(item.signature, {
        signature: item.signature,
        make: item.make,
        label: lookLabel(item, userNames),
        userNamed: Boolean(userNames[item.signature]),
        matchType: item.match.type,
        filmSim: isSony(item) ? item.recipe.processing : filmSimName(item.recipe),
        profileName: item.profile.profileName,
        warning: item.profile.warning,
        calibrated: Boolean(isSony(item) ? sony.calibrationFor(item.recipe) : calibrationFor(item.recipe)),
        settings: isSony(item) ? sony.describe(item.recipe) : describe(item.recipe),
        files: [],
      });
    }
    groups.get(item.signature).files.push({
      name: item.rafName,
      source: item.source,
      hasSidecar: item.hasSidecar,
      edited: item.edited,
    });
  }
  return [...groups.values()].sort((a, b) => b.files.length - a.files.length);
}

function backupPath(sidecar) {
  const bak = `${sidecar}.bak`;
  return fs.existsSync(bak) ? `${sidecar}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}` : bak;
}

/**
 * Writes sidecars. `mode` is 'skip' | 'overwrite' | 'ask'; with 'ask',
 * `decisions[rafName]` ('skip' | 'overwrite') settles each conflict and any
 * conflict without a decision is skipped.
 */
function writeSidecars({ items, mode, decisions = {}, userNames = {} }) {
  const result = { written: [], skipped: [], failed: [] };
  for (const item of items) {
    if (item.error) {
      result.failed.push({ name: item.rafName, error: item.error });
      continue;
    }
    if (item.conflict) {
      const decision = mode === 'ask' ? decisions[item.rafName] ?? 'skip' : mode;
      if (decision !== 'overwrite') {
        result.skipped.push(item.rafName);
        continue;
      }
    }
    try {
      let meta = item.catalog ?? {};
      if (item.hasSidecar) {
        const existing = fs.readFileSync(item.sidecar, 'utf8');
        if (!item.catalog) meta = parseSidecarMetadata(existing);
        if (!isOwnSidecar(existing)) fs.copyFileSync(item.sidecar, backupPath(item.sidecar));
      }
      const xml = buildSidecarXmp({
        crs: isSony(item) ? sony.toCrs(item.recipe, item.profile) : toCrs(item.recipe, item.profile),
        meta,
        recipeLabel: lookLabel(item, userNames),
      });
      const tmp = `${item.sidecar}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, xml);
      fs.renameSync(tmp, item.sidecar);
      result.written.push(item.rafName);
    } catch (err) {
      result.failed.push({ name: item.rafName, error: err.message });
    }
  }
  return result;
}

function safeFileName(name) {
  return name.replace(/[/\\:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/**
 * Writes Lightroom Develop presets: one per saved X RAW STUDIO recipe, plus one
 * per scanned look that isn't an exact saved recipe.
 */
function exportPresets({ model, scannedItems = [], userNames = {}, destDir = PRESET_DIR, context = makeContext() }) {
  fs.mkdirSync(destDir, { recursive: true });
  const looks = context.looksFor(model);
  const presets = new Map();
  for (const saved of context.recipesFor(model)) {
    if (!saved.error) presets.set(signature(saved.recipe), { name: saved.name, recipe: saved.recipe });
  }
  for (const item of scannedItems) {
    if (item.error || isSony(item) || presets.has(item.signature)) continue;
    presets.set(item.signature, { name: labelFor(item.recipe, item.match, userNames), recipe: item.recipe });
  }
  const written = [];
  for (const { name, recipe } of presets.values()) {
    const crs = toCrs(recipe, resolveProfile(recipe, looks), { includeWhiteBalance: false });
    const file = path.join(destDir, `${safeFileName(name)}.xmp`);
    fs.writeFileSync(file, buildPresetXmp({ name, group: PRESET_GROUP, crs, cameraName: `Fujifilm ${model}` }));
    written.push(file);
  }
  return { destDir, written };
}

module.exports = { scanFolder, groupItems, writeSidecars, exportPresets, makeContext, needsDecision, PRESET_DIR };
