'use strict';

// Read-only access to a Lightroom Classic catalog (.lrcat, SQLite) through
// macOS's built-in sqlite3, so there is no native module to rebuild for Electron.
// Nothing here ever writes to the catalog.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_CATALOG = path.join(os.homedir(), 'Pictures/Lightroom/Lightroom Catalog.lrcat');
const SQLITE = '/usr/bin/sqlite3';

// db: { file, readonly }. Only a private snapshot copy is opened writable.
function query(db, sql) {
  return new Promise((resolve, reject) => {
    execFile(SQLITE, [...(db.readonly ? ['-readonly'] : []), '-json', db.file, sql], { maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout.trim() ? JSON.parse(stdout) : []);
    });
  });
}

function realpathOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function idList(ids) {
  return ids.map((id) => Number(id)).filter(Number.isFinite).join(',');
}

// If Lightroom holds a lock, or a read-only open fails (a catalog Lightroom
// left in WAL mode needs a -shm file that read-only sqlite can't create),
// read a snapshot copy instead.
async function withReadableCatalog(catalogPath, fn) {
  try {
    return await fn({ file: catalogPath, readonly: true });
  } catch (err) {
    if (!/locked|busy|unable to open/i.test(err.message)) throw err;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-sync-'));
    try {
      const copy = path.join(dir, 'catalog.lrcat');
      fs.copyFileSync(catalogPath, copy);
      if (fs.existsSync(`${catalogPath}-wal`)) fs.copyFileSync(`${catalogPath}-wal`, `${copy}-wal`);
      return await fn({ file: copy, readonly: false });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function keywordPath(id, keywords) {
  const names = [];
  for (let k = keywords.get(id); k && k.name; k = keywords.get(k.parent)) names.unshift(k.name);
  return names;
}

/**
 * Looks up the photos a catalog holds for one folder on disk.
 * Resolves to { available: true, photos: Map<lowercased file name, info> } or
 * { available: false, reason }. Each info is { edited, rating, label, caption, keywords: [[...path]] }.
 */
async function lookupFolder(catalogPath, folder) {
  if (!catalogPath || !fs.existsSync(catalogPath)) {
    return { available: false, reason: `Catalog not found: ${catalogPath}` };
  }
  const target = realpathOrNull(folder);
  if (!target) return { available: false, reason: `Folder not found: ${folder}` };

  try {
    return await withReadableCatalog(catalogPath, async (db) => {
      const folders = await query(db, `
        SELECT fo.id_local AS id, rf.absolutePath || fo.pathFromRoot AS dir
        FROM AgLibraryFolder fo JOIN AgLibraryRootFolder rf ON rf.id_local = fo.rootFolder`);
      const folderIds = folders.filter((f) => realpathOrNull(f.dir) === target).map((f) => f.id);
      const photos = new Map();
      if (folderIds.length === 0) return { available: true, photos };

      // A photo is edited when its develop history has a real edit after the
      // last "From Metadata" step: reading metadata replaced everything before
      // it, and Import, Export and From Metadata steps aren't edits. With no
      // history at all (cleared by the user), fall back to Lightroom's flag.
      const images = await query(db, `
        SELECT i.id_local AS id, f.baseName AS base, f.extension AS ext, i.rating, i.colorLabels AS label,
               coalesce(ds.hasDevelopAdjustmentsEx, 0) AS adjusted, ipt.caption,
               (SELECT count(*) FROM Adobe_libraryImageDevelopHistoryStep h WHERE h.image = i.id_local) AS steps,
               (SELECT count(*) FROM Adobe_libraryImageDevelopHistoryStep h
                WHERE h.image = i.id_local AND h.name <> 'From Metadata'
                  AND h.name NOT LIKE 'Import (%' AND h.name NOT LIKE 'Export - %'
                  AND h.dateCreated > coalesce((SELECT max(m.dateCreated) FROM Adobe_libraryImageDevelopHistoryStep m
                                                WHERE m.image = i.id_local AND m.name = 'From Metadata'), -1e18)) AS edits
        FROM AgLibraryFile f
        JOIN Adobe_images i ON i.rootFile = f.id_local AND i.masterImage IS NULL
        LEFT JOIN Adobe_imageDevelopSettings ds ON ds.image = i.id_local
        LEFT JOIN AgLibraryIPTC ipt ON ipt.image = i.id_local
        WHERE f.folder IN (${idList(folderIds)})`);
      if (images.length === 0) return { available: true, photos };

      const keywordRows = await query(db, `
        SELECT ki.image, ki.tag FROM AgLibraryKeywordImage ki WHERE ki.image IN (${idList(images.map((i) => i.id))})`);
      const keywords = new Map();
      if (keywordRows.length > 0) {
        for (const k of await query(db, 'SELECT id_local AS id, name, parent FROM AgLibraryKeyword')) keywords.set(k.id, k);
      }
      const keywordsByImage = new Map();
      for (const row of keywordRows) {
        const kwPath = keywordPath(row.tag, keywords);
        if (kwPath.length === 0) continue;
        if (!keywordsByImage.has(row.image)) keywordsByImage.set(row.image, []);
        keywordsByImage.get(row.image).push(kwPath);
      }

      for (const img of images) {
        photos.set(`${img.base}.${img.ext}`.toLowerCase(), {
          edited: Number(img.edits) > 0 || (Number(img.steps) === 0 && Number(img.adjusted) > 0),
          rating: img.rating ? Number(img.rating) : null,
          label: img.label || null,
          caption: img.caption || null,
          keywords: keywordsByImage.get(img.id) ?? [],
        });
      }
      return { available: true, photos };
    });
  } catch (err) {
    return { available: false, reason: `Could not read catalog: ${err.message}` };
  }
}

module.exports = { lookupFolder, DEFAULT_CATALOG };
