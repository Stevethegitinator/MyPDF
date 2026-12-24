/* MyPDF core: helpers, document state, undo history and opening files.
   Plain classic scripts, loaded in order from index.html, so the app also runs
   from file://. Every coordinate is in points, measured from the top-left corner
   of the page as it is displayed (after rotation). */
'use strict';

const APP_VERSION = 7; // raise together with VERSION in sw.js

const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clone = (o) => structuredClone(o);

/** Small element builder: h('div', {class: 'x', onclick: fn}, child, ...) */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v; // only ever used with our own icon markup
    else if (k in el && !['list', 'form'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function svgEl(tag, attrs = {}, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

const PAGE_SIZES = {
  A4: [595.28, 841.89], Letter: [612, 792], Legal: [612, 1008],
  A3: [841.89, 1190.55], A5: [419.53, 595.28],
};

const freshSettings = () => ({
  watermark: { on: false, text: 'DRAFT', size: 90, color: '#7a8590', opacity: 0.25, angle: 45 },
  numbers: { pos: 'off', format: '{page} of {pages}', start: 1, skipFirst: false },
  header: { left: '', center: '', right: '' },
  footer: { left: '', center: '', right: '' },
  hfSize: 10, hfColor: '#444b52',
});

const App = {
  doc: null,            // {name, pages, forms, settings}: everything undo covers
  sources: new Map(),   // opened PDFs: id -> {bytes, password, pdf, pages, ...}
  assets: new Map(),    // images and recognised text, referenced by id
  zoom: 1, tool: 'select', selected: null, current: null, checked: new Set(),
  dirty: false,
  defaults: {
    text: { font: 'sans', size: 14, bold: false, italic: false, underline: false, align: 'left', color: '#111418', bg: null, lh: 1.3, opacity: 1 },
    ink: { color: '#1b4fa0', strokeW: 2, opacity: 1 },
    highlight: { color: '#ffe14d', opacity: 1 },
    rect: { stroke: '#c2362b', strokeW: 2, fill: null, opacity: 1 },
    ellipse: { stroke: '#c2362b', strokeW: 2, fill: null, opacity: 1 },
    line: { stroke: '#c2362b', strokeW: 2, opacity: 1 },
    arrow: { stroke: '#c2362b', strokeW: 2, opacity: 1 },
    whiteout: { fill: '#ffffff' }, redact: {}, link: { url: '', page: null },
  },
};

/* ---------- undo ---------- */
const Hist = {
  past: [], future: [], lastKey: null, lastTime: 0,
  reset() { this.past = []; this.future = []; this.lastKey = null; },
  begin() { return clone(App.doc); },
  /** Record the change made since begin(). Returns false if nothing changed. */
  end(before) {
    if (JSON.stringify(before) === JSON.stringify(App.doc)) return false;
    this.past.push(before);
    if (this.past.length > 80) this.past.shift();
    this.future = [];
    this.lastKey = null;
    App.dirty = true;
    refresh();
    return true;
  },
  step(from, to) {
    if (!from.length) return;
    to.push(clone(App.doc));
    App.doc = from.pop();
    App.dirty = true;
    this.lastKey = null;
    refresh();
  },
  undo() { this.step(this.past, this.future); },
  redo() { this.step(this.future, this.past); },
};

/** Apply an undoable change. Repeated changes with the same key (dragging a
    slider, typing in a field) collapse into one undo step. */
function change(fn, key = null) {
  const now = Date.now();
  const merge = key && key === Hist.lastKey && now - Hist.lastTime < 1200;
  const before = merge ? null : Hist.begin();
  fn();
  if (merge) { App.dirty = true; refresh(); } else Hist.end(before);
  Hist.lastKey = key;
  Hist.lastTime = now;
}

/* ---------- lookups ---------- */
const pageById = (id) => App.doc?.pages.find((p) => p.id === id);
function findItem(id) {
  for (const page of App.doc?.pages || []) {
    const item = page.items.find((i) => i.id === id);
    if (item) return { page, item };
  }
  return null;
}
const selection = () => (App.selected ? findItem(App.selected) : null);
const isRedacted = (p) => p.items.some((i) => i.type === 'redact');

/* ---------- feedback ---------- */
function toast(msg, kind = '') {
  const el = h('div', { class: `toast ${kind}` }, msg);
  $('#toasts').querySelectorAll('.toast:not(.error)').forEach((t) => t.remove());
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 8000 : 4000);
}

/** Runs a slow job behind a progress card. fn receives (setText, isCancelled). */
async function busy(text, fn, cancellable = false) {
  let cancelled = false;
  const label = h('p', {}, text);
  const card = h('div', { class: 'busy', role: 'status' }, h('div', { class: 'busy-card' },
    h('div', { class: 'spinner' }), label,
    cancellable && h('button', { class: 'btn', onclick: () => { cancelled = true; label.textContent = 'Stopping…'; } }, 'Cancel')));
  document.body.append(card);
  await new Promise((r) => setTimeout(r, 30));
  try {
    return await fn((t) => { if (!cancelled) label.textContent = t; }, () => cancelled);
  } finally { card.remove(); }
}

/** Modal dialog. Resolves with onOk's result, or null when dismissed. */
function dialog({ title, body, ok = 'OK', onOk = () => true, wide = false, cancel = 'Cancel' }) {
  return new Promise((resolve) => {
    let result = null;
    const err = h('p', { class: 'error', role: 'alert' });
    const okBtn = ok && h('button', { class: 'btn primary', type: 'submit' }, ok);
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        try {
          const r = await onOk();
          if (r === false) return;
          result = r;
          dlg.close();
        } catch (ex) { err.textContent = ex.message; }
      },
    },
    h('header', {}, h('h2', {}, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', html: icon('close'), onclick: () => dlg.close() })),
    h('div', { class: 'dlg-body' }, body), err,
    h('footer', {}, cancel && h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, cancel), okBtn));
    const dlg = h('dialog', { class: wide ? 'wide' : '', 'aria-label': title, onclose: () => { dlg.remove(); resolve(result); } }, form);
    document.body.append(dlg);
    dlg.showModal();
    const first = dlg.querySelector('.dlg-body input:not([type=radio]):not([type=checkbox]), .dlg-body select');
    (first || okBtn)?.focus();
  });
}
const confirmDialog = (title, text, ok) => dialog({ title, body: h('p', {}, text), ok });

/* ---------- lazily loaded vendor packs ---------- */
const loaded = {};
const loadScript = (src) => (loaded[src] ||= new Promise((res, rej) => {
  document.head.append(h('script', { src, onload: res, onerror: () => { delete loaded[src]; rej(new Error(`Could not load ${src}`)); } }));
}));
const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ---------- pdf.js ---------- */
let pdfWorker;
function getPdfWorker() {
  if (!pdfWorker) {
    const url = URL.createObjectURL(new Blob([PDF_WORKER_SOURCE], { type: 'text/javascript' }));
    pdfWorker = new pdfjsLib.PDFWorker({ port: new Worker(url) });
  }
  return pdfWorker;
}
class PackCMaps {
  async fetch({ name }) {
    await loadScript('vendor/pdf-cmaps.js');
    return { cMapData: fromBase64(PDF_CMAPS[`${name}.bcmap`]), isCompressed: true };
  }
}
class PackFonts {
  async fetch({ filename }) {
    await loadScript('vendor/pdf-fonts.js');
    return fromBase64(PDF_FONTS[filename]);
  }
}
function pdfjsOpen(bytes, extra = {}) {
  return pdfjsLib.getDocument({
    data: bytes.slice(), worker: getPdfWorker(), useWorkerFetch: false, isEvalSupported: false, enableXfa: false,
    CMapReaderFactory: PackCMaps, StandardFontDataFactory: PackFonts, verbosity: 0, ...extra,
  });
}

/** Parses a PDF, asking for its password when it has one. Null if the user gives up. */
async function openSource(bytes, name) {
  let password = '';
  const task = pdfjsOpen(bytes);
  let gaveUp = false;
  task.onPassword = async (retry, reason) => {
    const input = h('input', { type: 'password', autocomplete: 'off', required: true });
    const pw = await dialog({
      title: 'This PDF is locked',
      body: [h('p', {}, reason === 2 ? 'That password didn’t work. Try again.' : `Enter the password to open “${name}”.`), h('label', { class: 'field' }, 'Password', input)],
      ok: 'Unlock', onOk: () => input.value,
    });
    if (pw === null) { gaveUp = true; task.destroy(); } else { password = pw; retry(pw); }
  };
  let pdf;
  try { pdf = await task.promise; } catch (e) {
    if (gaveUp) return null;
    throw new Error(`“${name}” could not be opened. It may be damaged or not a PDF.`);
  }
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    const [x0, y0, x1, y1] = p.view;
    pages.push({ view: [x0, y0, x1, y1], rotate: ((p.rotate % 360) + 360) % 360, cw: x1 - x0, ch: y1 - y0 });
  }
  const src = { id: uid(), name, bytes, password, pdf, pages, textCache: new Map(), annots: new Map() };
  App.sources.set(src.id, src);
  return src;
}

function pagesFromSource(src) {
  return src.pages.map((p, idx) => {
    const side = p.rotate % 180 !== 0;
    return { id: uid(), src: src.id, idx, rot: p.rotate, w: side ? p.ch : p.cw, h: side ? p.cw : p.ch, items: [], ocr: null };
  });
}
const blankPage = (w, hgt) => ({ id: uid(), src: null, idx: 0, rot: 0, w, h: hgt, items: [], ocr: null });

/** Viewport whose units are our page points, times scale. */
async function pageViewport(page, scale = 1) {
  const p = await App.sources.get(page.src).pdf.getPage(page.idx + 1);
  const unit = p.getViewport({ scale: 1, rotation: page.rot }).width / page.w;
  return { p, vp: p.getViewport({ scale: scale / unit, rotation: page.rot }) };
}

/* ---------- images ---------- */
/** Keeps PNG and plain JPEG bytes as they are; anything else becomes a PNG. */
async function addImageAsset(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { URL.revokeObjectURL(url); throw new Error(`“${blob.name || 'That file'}” is not an image this browser can read.`); }
  let bytes = new Uint8Array(await blob.arrayBuffer());
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  // PDFs ignore the EXIF orientation of phone photos, so bake it in.
  const exif = isJpg && new TextDecoder('latin1').decode(bytes.slice(0, 4096)).includes('Exif');
  const w = img.naturalWidth || 600, hgt = img.naturalHeight || 400;
  let kind = isJpg ? 'jpg' : 'png', finalUrl = url;
  if (exif || !(isPng || isJpg)) {
    const c = h('canvas', { width: w, height: hgt });
    c.getContext('2d').drawImage(img, 0, 0, w, hgt);
    kind = exif ? 'jpg' : 'png';
    const out = await canvasBlob(c, exif ? 'image/jpeg' : 'image/png', 0.93);
    bytes = new Uint8Array(await out.arrayBuffer());
    finalUrl = URL.createObjectURL(out);
    URL.revokeObjectURL(url);
  }
  const id = uid();
  App.assets.set(id, { kind, bytes, url: finalUrl, w, h: hgt });
  return id;
}
const canvasBlob = (c, type = 'image/png', q) => new Promise((res, rej) =>
  c.toBlob((b) => (b ? res(b) : rej(new Error('The image was too large for this browser.'))), type, q));

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImage = (f) => f.type.startsWith('image/');

/** Turns any mix of PDFs and images into pages. */
async function filesToPages(files) {
  const out = [];
  for (const f of files) {
    try {
      if (isPdf(f)) {
        const src = await openSource(new Uint8Array(await f.arrayBuffer()), f.name);
        if (src) out.push(...pagesFromSource(src));
      } else if (isImage(f)) {
        const asset = await addImageAsset(f);
        const a = App.assets.get(asset);
        const s = Math.min(1, 842 / Math.max(a.w, a.h));
        const page = blankPage(Math.max(36, a.w * s), Math.max(36, a.h * s));
        page.items.push({ id: uid(), type: 'image', asset, x: 0, y: 0, w: page.w, h: page.h, rot: 0, opacity: 1 });
        out.push(page);
      } else toast(`“${f.name}” is not a PDF or an image.`, 'error');
    } catch (e) { toast(e.message, 'error'); }
  }
  return out;
}

function startDocument(name, pages) {
  App.doc = { name, pages, forms: {}, settings: freshSettings() };
  App.selected = null; App.current = pages[0].id; App.checked = new Set(); App.dirty = false;
  Hist.reset();
  document.body.classList.add('has-doc');
  document.body.classList.remove('organise');
  setTool('select');
  Viewer.reset();
  refresh();
  Viewer.fitWidth();
}

async function openFiles(files) {
  files = [...files];
  if (!files.length) return;
  if (App.dirty && !(await confirmDialog('Open another file?', 'Changes you haven’t saved in this document will be lost.', 'Discard and open'))) return;
  const pages = await busy('Opening…', () => filesToPages(files));
  if (pages.length) startDocument(files[0].name.replace(/\.[^.]+$/, ''), pages);
}

async function addFiles(files, at = null) {
  const pages = await busy('Adding pages…', () => filesToPages([...files]));
  if (pages.length) insertPages(pages, at);
}
function insertPages(pages, at = null) {
  const i = at ?? (App.doc.pages.findIndex((p) => p.id === App.current) + 1);
  change(() => App.doc.pages.splice(i, 0, ...pages));
  Viewer.goTo(pages[0].id);
  toast(pages.length === 1 ? 'Page added' : `${pages.length} pages added`);
}

function pickFiles(accept, multiple = true) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, hidden: true, onchange: () => { resolve([...input.files]); input.remove(); }, oncancel: () => { resolve([]); input.remove(); } });
    document.body.append(input);
    input.click();
  });
}
function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
