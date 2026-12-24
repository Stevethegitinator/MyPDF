/* Wires the interface together. */
'use strict';

const TOOLS = [
  ['select', 'Select'], null, ['text', 'Text'], ['edit', 'Edit PDF'], ['image', 'Image'], ['table', 'Table'], ['sign', 'Sign'], null,
  ['ink', 'Draw'], ['highlight', 'Highlight'], ['shapes', 'Shapes'], ['link', 'Link'], null, ['whiteout', 'White out'], ['redact', 'Redact'],
];
const SHAPES = [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line'], ['arrow', 'Arrow']];
let lastShape = 'rect';

function setTool(t) {
  if (App.editing) finishEditing();
  App.cropping = null;
  App.tool = t;
  if (t !== 'select') App.selected = null;
  document.body.dataset.tool = t;
  if (SHAPES.some(([k]) => k === t)) lastShape = t;
  for (const b of document.querySelectorAll('#tools button')) {
    const on = b.dataset.tool === t || (b.dataset.tool === 'shapes' && SHAPES.some(([k]) => k === t));
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  }
  const s = $('#tools [data-tool=shapes]');
  if (s) s.firstElementChild.innerHTML = icon(lastShape);
  if (App.doc) refresh();
}
function select(id) { if (App.selected === id) return; App.cropping = null; App.selected = id; refresh(); }

function refresh() {
  if (!App.doc) return;
  if (App.selected && !findItem(App.selected)) App.selected = null;
  if (App.cropping !== App.selected) App.cropping = null;
  Viewer.sync();
  Pages.sync();
  Panel.render();
  Viewer.trackCurrent(App.current);
  $('#undo').disabled = !Hist.past.length; $('#redo').disabled = !Hist.future.length;
  if (document.activeElement !== $('#doc-name')) $('#doc-name').value = App.doc.name;
  document.title = `${App.doc.name} – MyPDF`;
  document.body.classList.toggle('has-selection', !!App.selected);
  if (!$('#search').hidden) { clearTimeout(refresh.t); refresh.t = setTimeout(() => Search.find($('#search-input').value, true), 400); }
}

/** A small menu under a button. Items: [label, action, shortcut] or null for a divider. */
function menu(btn, items) {
  if ($('.menu')) { const same = $('.menu').owner === btn; $('.menu').remove(); if (same) return; }
  const el = h('div', { class: 'menu', role: 'menu' }, Array.isArray(items) ? items.map((i) => (i ? h('button', { role: 'menuitem', onclick: () => { close(); i[1](); } }, i[0], i[2] && h('kbd', {}, i[2])) : h('hr'))) : items);
  el.owner = btn;
  const close = () => { el.remove(); removeEventListener('pointerdown', away, true); removeEventListener('keydown', key, true); btn.setAttribute('aria-expanded', 'false'); };
  const away = (e) => { if (!el.contains(e.target) && !btn.contains(e.target)) close(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); }
    const b = [...el.querySelectorAll('button')], d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (d && Array.isArray(items)) { e.preventDefault(); b[(b.indexOf(document.activeElement) + d + b.length) % b.length].focus(); }
  };
  document.body.append(el);
  const r = btn.getBoundingClientRect();
  Object.assign(el.style, { left: `${clamp(r.left, 8, innerWidth - el.offsetWidth - 8)}px`, top: `${Math.min(r.bottom + 6, innerHeight - el.offsetHeight - 8)}px` });
  addEventListener('pointerdown', away, true); addEventListener('keydown', key, true);
  btn.setAttribute('aria-expanded', 'true');
  el.querySelector('button')?.focus();
  el.closeMenu = close;
}

/** The same menu at a point on the page. */
function menuAt(x, y, items) {
  const at = $('#menu-anchor') || h('button', { id: 'menu-anchor', tabIndex: -1, 'aria-hidden': 'true' });
  document.body.append(at);
  Object.assign(at.style, { left: `${x}px`, top: `${y}px` });
  menu(at, items);
}

function tableMenu(btn) {
  const label = h('p', {}, 'Choose a size');
  const cells = [];
  const hint = (r, c) => { label.textContent = `${c + 1} by ${r + 1}`; cells.forEach((b) => b.classList.toggle('on', b.r <= r && b.c <= c)); };
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const b = h('button', { 'aria-label': `${c + 1} columns, ${r + 1} rows`, onpointerenter: () => hint(r, c), onfocus: () => hint(r, c), onclick: () => { $('.menu').closeMenu(); const page = pageById(App.current); insertItem(newTable(r + 1, c + 1, Math.min(page.w - 72, (c + 1) * 130))); } });
    b.r = r; b.c = c; cells.push(b);
  }
  menu(btn, h('div', { class: 'grid-pick' }, h('div', {}, cells), label, h('button', { class: 'link-btn wide-link', onclick: () => { $('.menu').closeMenu(); setTool('tablearea'); } }, 'Edit a table already on the page')));
}

const TOOL_ACTIONS = {
  image: async () => insertImage(await pickFiles('image/*')),
  sign: () => signDialog(),
  table: (btn) => tableMenu(btn),
  shapes: (btn) => menu(btn, SHAPES.map(([k, t]) => [t, () => setTool(k)])),
};
const openPicker = async () => openFiles(await pickFiles('application/pdf,.pdf,image/*'));
const addPicker = async () => { const f = await pickFiles('application/pdf,.pdf,image/*'); if (f.length) addFiles(f); };

let installEvent = null;
function fileMenu(btn) {
  menu(btn, [
    ['New document', newBlank], ['Open…', openPicker, 'Ctrl O'], null,
    ['Save PDF…', saveDialog, 'Ctrl S'], ['Export as images…', exportImages], ['Export tables to Excel…', exportTables], ['Split into several PDFs…', splitDialog], ['Print…', printDoc, 'Ctrl P'],
    ...(installEvent ? [null, ['Install MyPDF', install]] : []),
  ]);
  $('.menu')?.append(h('p', { class: 'version' }, `Version ${APP_VERSION}`));
}
async function install() {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  $('#install').hidden = true;
}

function buildUi() {
  document.querySelectorAll('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)));
  $('#tools').append(...TOOLS.map((t) => (t ? h('button', {
    'data-tool': t[0], 'aria-pressed': 'false', onclick: (e) => { const b = e.currentTarget; if (TOOL_ACTIONS[t[0]]) { finishEditing(); TOOL_ACTIONS[t[0]](b); } else setTool(App.tool === t[0] ? 'select' : t[0]); },
  }, h('span', { html: icon(t[0] === 'shapes' ? 'rect' : t[0]) }), h('span', {}, t[1])) : h('i'))));
  const on = (sel, fn) => $(sel).addEventListener('click', (e) => fn(e.currentTarget));
  on('#home-open', openPicker); on('#home-new', newBlank); on('#install', install);
  on('#file-btn', fileMenu); on('#save-btn', saveDialog);
  on('#undo', () => { finishEditing(); Hist.undo(); }); on('#redo', () => { finishEditing(); Hist.redo(); });
  on('#search-btn', () => ($('#search').hidden ? Search.open() : Search.close()));
  on('#search-close', () => Search.close()); on('#search-next', () => Search.go(1)); on('#search-prev', () => Search.go(-1)); on('#search-redact', () => Search.redactAll());
  $('#search-input').addEventListener('input', (e) => { clearTimeout(Search.t); Search.t = setTimeout(() => Search.find(e.target.value), 200); });
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); Search.go(e.shiftKey ? -1 : 1); } });
  $('#doc-name').addEventListener('change', (e) => change(() => { App.doc.name = e.target.value.trim() || 'Untitled'; }));
  $('#doc-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  on('#zoom-in', () => Viewer.setZoom(App.zoom * 1.2)); on('#zoom-out', () => Viewer.setZoom(App.zoom / 1.2)); on('#zoom-label', () => Viewer.fitWidth());
  on('#organise', () => organise());
  on('#p-add', (b) => menu(b, [['PDF or images…', addPicker], ['Blank page…', async () => { const p = await askPageSize('Add blank pages', 'Add', pageById(App.current)); if (p) insertPages(p); }]]));
  on('#p-rotate', () => Pages.rotate()); on('#p-copy', () => Pages.duplicate()); on('#p-extract', extractPages); on('#p-delete', () => Pages.remove());
  on('#p-up', () => Pages.nudge(-1)); on('#p-down', () => Pages.nudge(1));
  on('#toggle-pages', () => { document.body.classList.toggle('show-pages'); document.body.classList.remove('show-panel'); });
  on('#toggle-panel', () => { document.body.classList.toggle('show-panel'); document.body.classList.remove('show-pages'); });
  on('#panel-close', () => document.body.classList.remove('show-panel'));
}

function onKey(e) {
  if (!App.doc || $('dialog[open]')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), typing = e.target.matches('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range])');
  const run = (fn) => { e.preventDefault(); fn(); };
  if (mod && k === 's') return run(saveDialog);
  if (mod && k === 'o') return run(openPicker);
  if (mod && k === 'p') return run(printDoc);
  if (mod && k === 'f') return run(() => { finishEditing(); Search.open(); });
  if (mod && (k === '=' || k === '+')) return run(() => Viewer.setZoom(App.zoom * 1.2));
  if (mod && k === '-') return run(() => Viewer.setZoom(App.zoom / 1.2));
  if (mod && k === '0') return run(() => Viewer.fitWidth());
  if (e.key === 'Escape') {
    if (!$('#search').hidden && $('#search').contains(e.target)) return Search.close();
    if (typing) return e.target.blur();
    if (document.body.classList.contains('organise')) return organise(false);
    if (App.tool !== 'select') return setTool('select');
    if (App.cropping) return cropImage(false);
    return select(null);
  }
  if (typing) return;
  if (mod && k === 'z') return run(() => (e.shiftKey ? Hist.redo() : Hist.undo()));
  if (mod && k === 'y') return run(() => Hist.redo());
  const s = selection(), inPages = e.target.closest?.('#sidebar') || document.body.classList.contains('organise');
  if (mod && k === 'a' && inPages) return run(() => { App.doc.pages.forEach((p) => App.checked.add(p.id)); Pages.markCurrent(); });
  if (mod && k === 'a') return run(() => {}); // would otherwise highlight the whole interface
  if (mod && k === 'v' && App.clip) return run(() => pasteItem(App.clip));
  if (inPages && !s) {
    if (e.key === 'Delete' || e.key === 'Backspace') return run(() => Pages.remove());
    if (e.altKey && e.key.startsWith('Arrow')) return run(() => Pages.nudge(/Up|Left/.test(e.key) ? -1 : 1));
  }
  if (!s) return;
  if (mod && (k === 'c' || k === 'x') && !String(getSelection())) return run(() => { App.clip = clone(s.item); if (k === 'x') deleteItem(); });
  if (mod && k === 'd') return run(duplicateItem);
  if (e.key === 'Delete' || e.key === 'Backspace') return run(deleteItem);
  if (e.key === 'Enter' && e.target === document.body) return run(() => { if (App.cropping) cropImage(false); else if (s.item.type === 'image') cropImage(true); if (s.item.type === 'text') startTextEdit(s.page, s.item); if (s.item.type === 'table') startCellEdit(s.page, s.item, 0, 0); });
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (d && e.target.closest?.('#panel, #toolbar') === null) run(() => change(() => { const n = e.shiftKey ? 10 : 1; s.item.x += d[0] * n; s.item.y += d[1] * n; }, `nudge${s.item.id}`));
}

function dropTarget() {
  let depth = 0;
  const has = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', (e) => { if (has(e)) { depth++; document.body.classList.add('dropping'); } });
  addEventListener('dragleave', (e) => { if (has(e) && --depth <= 0) { depth = 0; document.body.classList.remove('dropping'); } });
  addEventListener('dragover', (e) => { if (has(e)) e.preventDefault(); });
  addEventListener('drop', (e) => {
    if (!has(e)) return;
    e.preventDefault(); depth = 0; document.body.classList.remove('dropping');
    const files = [...e.dataTransfer.files];
    if (App.doc) addFiles(files); else openFiles(files);
  });
}

async function start() {
  buildUi(); Viewer.init(); Pages.init(); dropTarget();
  document.body.dataset.tool = 'select';
  addEventListener('keydown', onKey);
  // Clicking elsewhere finishes typing; the options panel may restyle it meanwhile.
  addEventListener('pointerdown', (e) => { if (App.editing && !e.target.closest('.editor, #panel, #toggle-panel, #viewer')) finishEditing(); }, true);
  addEventListener('beforeunload', (e) => { if (App.dirty) { e.preventDefault(); e.returnValue = ''; } });
  $('#update button').onclick = () => location.reload(); // warns first if anything is unsaved
  await Metrics.init();
  // Installed app: "Open with MyPDF" from the computer's file manager.
  window.launchQueue?.setConsumer(async (p) => { if (p.files?.length) openFiles(await Promise.all(p.files.map((f) => f.getFile()))); });
  document.documentElement.dataset.ready = '1';
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('#install').hidden = false; });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  const hadOne = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // An installed app can stay open for days, so look again whenever it is brought back.
    const look = () => { if (!document.hidden) reg.update().catch(() => { /* offline */ }); };
    look(); addEventListener('visibilitychange', look); setInterval(look, 3600000);
  }).catch((e) => console.warn('Offline use is unavailable', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadOne) return;
    if (!App.doc) location.reload(); else $('#update').hidden = false;
  });
}
start();
