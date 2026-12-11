'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } = require('electron');
const { exiftool } = require('exiftool-vendored');
const { scanFolder, groupItems, writeSidecars, exportPresets, makeContext } = require('./lib/sync');
const { DEFAULT_CATALOG } = require('./lib/catalog');
const { loadNames, saveNames } = require('./lib/recipeNames');

let win;
let lastScan = null;
const context = makeContext();

const namesFile = () => path.join(app.getPath('userData'), 'recipe-names.json');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    return { catalogPath: DEFAULT_CATALOG, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    return { catalogPath: DEFAULT_CATALOG };
  }
}

function saveSettings(settings) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), `${JSON.stringify(settings, null, 2)}\n`);
}

// The renderer only needs display data, not the full recipe objects.
function summarize(scan, userNames) {
  const ok = scan.items.filter((i) => !i.error);
  return {
    folder: scan.folder,
    catalog: scan.catalog,
    groups: groupItems(scan.items, userNames),
    totals: {
      photos: scan.items.length,
      edited: ok.filter((i) => i.edited).length,
      withSidecar: ok.filter((i) => i.hasSidecar).length,
      conflicts: ok.filter((i) => i.conflict).length,
    },
    errors: scan.items.filter((i) => i.error).map((i) => ({ name: i.rafName, error: i.error })),
    conflicts: ok.filter((i) => i.conflict).map((i) => ({ name: i.rafName, hasSidecar: i.hasSidecar, edited: i.edited })),
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 720,
    height: 600,
    minWidth: 560,
    minHeight: 440,
    title: 'Look Sync',
    titleBarStyle: 'hiddenInset',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer/index.html'));
}

ipcMain.handle('get-settings', () => loadSettings());

// `npm start -- <folder>` opens straight into that folder.
ipcMain.handle('initial-folder', () => {
  const arg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-'));
  return arg && fs.existsSync(arg) && fs.statSync(arg).isDirectory() ? path.resolve(arg) : null;
});

ipcMain.handle('pick-folder', async () => {
  const res = await dialog.showOpenDialog(win, { title: 'Choose a folder of raw files', properties: ['openDirectory'] });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('pick-catalog', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose your Lightroom Classic catalog',
    properties: ['openFile'],
    filters: [{ name: 'Lightroom catalog', extensions: ['lrcat'] }],
  });
  if (res.canceled) return null;
  const settings = { ...loadSettings(), catalogPath: res.filePaths[0] };
  saveSettings(settings);
  return settings;
});

ipcMain.handle('scan', async (_event, folder) => {
  const userNames = loadNames(namesFile());
  const scan = await scanFolder({
    folder,
    exiftool,
    catalogPath: loadSettings().catalogPath,
    userNames,
    context,
    onProgress: (done, total) => win?.webContents.send('scan-progress', { done, total }),
  });
  lastScan = { ...scan, folder };
  return summarize(lastScan, userNames);
});

ipcMain.handle('rename-group', (_event, signature, name) => {
  const names = loadNames(namesFile());
  if (name && name.trim()) names[signature] = name.trim();
  else delete names[signature];
  saveNames(namesFile(), names);
  return lastScan ? summarize(lastScan, names) : null;
});

ipcMain.handle('write-sidecars', (_event, { mode, decisions }) => {
  if (!lastScan) throw new Error('Scan a folder first');
  return writeSidecars({ items: lastScan.items, mode, decisions, userNames: loadNames(namesFile()) });
});

ipcMain.handle('export-presets', () => {
  const model = lastScan?.items.find((i) => i.model && i.make !== 'sony')?.model;
  if (!model) throw new Error('Scan a folder of Fujifilm photos first');
  return exportPresets({ model, scannedItems: lastScan.items, userNames: loadNames(namesFile()), context });
});

ipcMain.handle('reveal', (_event, target) => shell.showItemInFolder(target));

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  exiftool.end();
});
