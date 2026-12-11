'use strict';

const $ = (selector) => document.querySelector(selector);

const state = {
  folder: null,
  scan: null,
  catalogName: '',
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// One of the main views is visible at a time: start, loading, folder-view, done.
function show(view) {
  for (const id of ['start', 'loading', 'folder-view', 'done']) $(`#${id}`).hidden = id !== view;
  const folderOpen = view === 'folder-view';
  $('#apply').hidden = !folderOpen;
  $('#presets').hidden = !folderOpen || !state.scan?.groups.some((g) => g.make !== 'sony');
}

async function refreshCatalog(catalog) {
  if (!state.catalogName) state.catalogName = (await window.api.getSettings()).catalogPath.split('/').pop();
  const missing = catalog && !catalog.available;
  $('#catalog').textContent = `Catalog: ${state.catalogName}${missing ? ' (not read)' : ''}`;
  $('#catalog').title = missing ? catalog.reason : 'Choose a different Lightroom catalog';
}

function renderLook(group) {
  const name = el('input', { class: 'name', value: group.label, spellcheck: 'false', title: 'Rename this look' });
  name.addEventListener('click', (event) => event.stopPropagation());
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') name.blur();
    if (event.key === 'Escape') {
      name.value = group.label;
      name.blur();
    }
  });
  name.addEventListener('change', async () => {
    const summary = await window.api.renameGroup(group.signature, name.value.trim());
    if (summary) renderFolder(summary);
  });

  const edited = group.files.filter((f) => f.edited).length;
  const note = group.warning ?? (group.calibrated ? null : 'not calibrated');
  const item = el('li', { class: 'look' },
    el('div', { class: 'look-row' },
      el('span', { class: 'count' }, String(group.files.length)),
      name,
      note ? el('span', { class: 'note' }, note) : null,
      el('span', { class: 'toggle' }, '›'),
    ),
    el('div', { class: 'detail' },
      el('p', {}, `Lightroom profile: ${group.profileName}`),
      el('p', {}, group.settings.join(' · ')),
      edited ? el('p', {}, `${edited} already edited in Lightroom`) : null,
    ),
  );
  item.querySelector('.look-row').addEventListener('click', () => item.classList.toggle('open'));
  return item;
}

function renderFolder(summary) {
  state.scan = summary;
  refreshCatalog(summary.catalog);
  const readable = summary.totals.photos - summary.errors.length;
  $('#folder-name').textContent = state.folder.split('/').pop();
  $('#folder-count').textContent = `${plural(readable, 'photo')} · ${plural(summary.groups.length, 'look')}`;
  $('#looks').replaceChildren(...summary.groups.map(renderLook));

  const notes = [];
  if (summary.totals.conflicts) {
    notes.push(`${plural(summary.totals.conflicts, 'photo')} ${summary.totals.conflicts === 1 ? 'has' : 'have'} Lightroom edits or another app's sidecar. You'll choose which to overwrite.`);
  }
  if (summary.errors.length) {
    notes.push(el('p', { title: summary.errors.map((e) => `${e.name}: ${e.error}`).join('\n') },
      `${plural(summary.errors.length, 'file')} couldn't be read and will be skipped.`));
  }
  if (!summary.catalog.available) notes.push(`Lightroom catalog not read, so edited photos can't be detected (${summary.catalog.reason}).`);
  $('#notes').replaceChildren(...notes.map((n) => (typeof n === 'string' ? el('p', {}, n) : n)));

  $('#apply').textContent = `Apply to ${plural(readable, 'photo')}`;
  $('#apply').disabled = readable === 0;
  show('folder-view');
}

async function scan(folder) {
  state.folder = folder;
  $('#progress-bar').style.width = '0';
  $('#progress-text').textContent = 'Reading photos…';
  show('loading');
  try {
    renderFolder(await window.api.scan(folder));
  } catch (err) {
    show(state.scan ? 'folder-view' : 'start');
    message('Couldn’t read that folder', err.message);
  }
}

window.api.onScanProgress(({ done, total }) => {
  $('#progress-bar').style.width = `${(done / total) * 100}%`;
  $('#progress-text').textContent = `Reading photos… ${done} of ${total}`;
});

function message(title, ...body) {
  $('#message-title').textContent = title;
  $('#message-body').replaceChildren(...body.map((b) => (typeof b === 'string' ? el('p', {}, b) : b)));
  $('#message-dialog').showModal();
}

function askDecisions(conflicts) {
  const list = $('#ask-list');
  list.replaceChildren(...conflicts.map((c) => el('li', {},
    el('span', {}, c.name, el('span', { class: 'why' }, c.edited ? 'edited in Lightroom' : 'sidecar from another app')),
    el('select', { dataset: { name: c.name } },
      el('option', { value: 'skip' }, 'Skip'),
      el('option', { value: 'overwrite' }, 'Overwrite'),
    ),
  )));
  const dialog = $('#ask-dialog');
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'confirm') return resolve(null);
      const decisions = {};
      for (const select of list.querySelectorAll('select')) decisions[select.dataset.name] = select.value;
      resolve(decisions);
    }, { once: true });
    dialog.returnValue = '';
    dialog.showModal();
  });
}

for (const button of document.querySelectorAll('[data-all]')) {
  button.addEventListener('click', () => {
    for (const select of $('#ask-list').querySelectorAll('select')) select.value = button.dataset.all;
  });
}

async function apply() {
  let decisions = {};
  if (state.scan.conflicts.length) {
    decisions = await askDecisions(state.scan.conflicts);
    if (!decisions) return;
  }
  $('#apply').disabled = true;
  try {
    const result = await window.api.writeSidecars({ mode: 'ask', decisions });
    const extra = [
      result.skipped.length ? `${result.skipped.length} skipped` : null,
      result.failed.length ? `${result.failed.length} failed: ${result.failed.slice(0, 3).map((f) => f.name).join(', ')}` : null,
    ].filter(Boolean);
    $('#done-title').textContent = `Applied to ${plural(result.written.length, 'photo')}`;
    $('#done-folder').textContent = state.folder.split('/').pop();
    $('#done-extra').textContent = extra.join(' · ');
    $('#done-extra').hidden = extra.length === 0;
    show('done');
  } catch (err) {
    message('Couldn’t apply the looks', err.message);
  } finally {
    $('#apply').disabled = false;
  }
}

async function presets() {
  try {
    const result = await window.api.exportPresets();
    message(
      `Exported ${plural(result.written.length, 'preset')}`,
      'Restart Lightroom Classic and find them in Develop under Presets → Fuji Recipes.',
    );
  } catch (err) {
    message('Couldn’t export presets', err.message);
  }
}

async function pickFolder() {
  const folder = await window.api.pickFolder();
  if (folder) scan(folder);
}

$('#pick').addEventListener('click', pickFolder);
$('#change').addEventListener('click', pickFolder);
$('#apply').addEventListener('click', apply);
$('#presets').addEventListener('click', presets);
$('#done-ok').addEventListener('click', () => scan(state.folder));

$('#catalog').addEventListener('click', async () => {
  const settings = await window.api.pickCatalog();
  if (!settings) return;
  state.catalogName = settings.catalogPath.split('/').pop();
  refreshCatalog();
  if (state.folder) scan(state.folder);
});

// Drop a folder anywhere on the window to read it.
let dragDepth = 0;
document.addEventListener('dragenter', (event) => {
  event.preventDefault();
  if (++dragDepth === 1) document.body.classList.add('dragging');
});
document.addEventListener('dragleave', () => {
  if (--dragDepth === 0) document.body.classList.remove('dragging');
});
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const file = event.dataTransfer.files[0];
  if (file) scan(window.api.pathForFile(file));
});

refreshCatalog();
show('start');
window.api.initialFolder().then((folder) => folder && scan(folder));
