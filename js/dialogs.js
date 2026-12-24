/* Saving, exporting, splitting, signatures, text recognition and search. */
'use strict';

const fileName = (s) => (s || 'document').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || 'document';
const pdfBlob = (bytes) => new Blob([bytes], { type: 'application/pdf' });

/** "1-3, 5" to page lists, one per comma. Throws a readable message. */
function parseRanges(text, max) {
  const groups = text.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) throw new Error(`“${s}” isn’t a page range. Try something like 1-3, 5.`);
    const a = Number(m[1]), b = Number(m[2] || m[1]);
    if (a < 1 || b > max || a > b) throw new Error(`“${s}” is outside this document’s ${max} page${max === 1 ? '' : 's'}.`);
    return App.doc.pages.slice(a - 1, b);
  });
  if (!groups.length) throw new Error('Enter at least one page.');
  return groups;
}

async function saveDialog() {
  finishEditing();
  const pages = App.doc.pages, marks = pages.reduce((n, p) => n + p.items.filter((i) => i.type === 'redact').length, 0), redPages = pages.filter(isRedacted).length;
  const srcIds = new Set(pages.map((p) => p.src).filter(Boolean));
  let hasForm = false;
  let wasSigned = false;
  for (const id of srcIds) for (const f of Object.values((await App.sources.get(id).pdf.getFieldObjects().catch(() => null)) || {}).flat()) { if (f.type === 'signature') wasSigned = true; else hasForm = true; }
  const signer = certItems(pages)[0]?.it.name;
  const name = h('input', { type: 'text', value: App.doc.name, required: true });
  const pw = h('input', { type: 'password', autocomplete: 'new-password' }), pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const allow = Object.fromEntries([['print', 'Printing'], ['copy', 'Copying text and images'], ['edit', 'Editing']].map(([k, t]) => [k, { el: h('input', { type: 'checkbox', checked: true }), t }]));
  const secure = h('div', { class: 'group', hidden: true }, h('div', { class: 'two' }, field('Password', pw), field('Repeat password', pw2)),
    h('fieldset', {}, h('legend', {}, 'People with the password can use'), Object.values(allow).map((a) => h('label', { class: 'check' }, a.el, h('span', {}, a.t)))),
    h('p', { class: 'note' }, 'The password can’t be recovered if you forget it. Most PDF apps respect the limits above, but they are not a guarantee.'));
  const lock = h('input', { type: 'checkbox' });
  const useSecurity = h('input', { type: 'checkbox', onchange: () => { secure.hidden = !useSecurity.checked; if (useSecurity.checked) pw.focus(); } });
  const opts = await dialog({
    title: 'Save PDF', ok: 'Save PDF',
    body: [field('File name', name),
      marks > 0 && h('p', { class: 'callout' }, `${marks} redacted area${marks === 1 ? '' : 's'} on ${redPages} page${redPages === 1 ? '' : 's'} will be permanently removed from this file. ${redPages === 1 ? 'That page becomes a picture' : 'Those pages become pictures'}${hasForm ? ', and form fields become plain text' : ''}. Your original file is not changed.`),
      signer && h('p', { class: 'callout' }, `This PDF will be signed by ${signer} with the date and time you save it. Changing the saved file afterwards breaks the signature.`),
      wasSigned && h('p', { class: 'callout' }, 'A digital signature already in this PDF will no longer be valid in the new file. It stays visible as a picture. Your original file is not changed.'),
      hasForm && !marks && h('label', { class: 'check' }, lock, h('span', {}, 'Turn form fields into plain text')),
      h('label', { class: 'check' }, useSecurity, h('span', {}, 'Protect with a password')), secure],
    onOk: () => {
      if (useSecurity.checked) {
        if (!pw.value) throw new Error('Enter a password, or turn protection off.');
        if (pw.value !== pw2.value) throw new Error('The two passwords don’t match.');
      }
      return { name: name.value, flatten: lock.checked, security: useSecurity.checked ? {
        userPassword: pw.value, ownerPassword: Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join(''),
        permissions: { printing: allow.print.el.checked ? 'highResolution' : false, copying: allow.copy.el.checked, contentAccessibility: true, modifying: allow.edit.el.checked, annotating: allow.edit.el.checked, fillingForms: allow.edit.el.checked, documentAssembly: allow.edit.el.checked },
      } : null };
    },
  });
  if (!opts) return;
  await attempt('Saving…', async () => {
    const bytes = await buildPdf(pages, opts);
    download(pdfBlob(bytes), `${fileName(opts.name)}.pdf`);
    App.dirty = false;
    toast(marks ? `${signer ? 'Signed and saved' : 'Saved'}. The redacted areas are gone from the new file.` : signer ? 'Signed and saved' : 'Saved');
  });
}
async function attempt(label, fn, cancellable) {
  try { return await busy(label, fn, cancellable); } catch (e) { console.error(e); toast(`That didn’t work: ${e.message || e}`, 'error'); return null; }
}

async function exportImages() {
  finishEditing();
  const which = h('select', {}, options([['all', 'All pages'], ['sel', App.checked.size ? 'Selected pages' : 'Current page']], App.checked.size ? 'sel' : 'all'));
  const type = h('select', {}, options([['image/png', 'PNG'], ['image/jpeg', 'JPEG']], 'image/png'));
  const dpi = h('select', {}, options([['96', 'Screen (96 dpi)'], ['150', 'Good (150 dpi)'], ['300', 'Print (300 dpi)']], '150'));
  const o = await dialog({ title: 'Export as images', ok: 'Export', body: [field('Pages', which), h('div', { class: 'two' }, field('Format', type), field('Quality', dpi))], onOk: () => ({ which: which.value, type: type.value, dpi: Number(dpi.value) }) });
  if (!o) return;
  await attempt('Preparing pages…', async (say, cancelled) => {
    const pages = o.which === 'all' ? App.doc.pages : Pages.targets(), ext = o.type === 'image/png' ? 'png' : 'jpg', files = [];
    const bytes = await buildPdf(pages, { flatten: true });
    await rasterPages(bytes, o.dpi, async (canvas, i) => {
      say(`Page ${i + 1} of ${pages.length}`);
      const n = App.doc.pages.indexOf(pages[i]) + 1;
      files.push({ name: `${fileName(App.doc.name)}-${String(n).padStart(3, '0')}.${ext}`, bytes: new Uint8Array(await (await canvasBlob(canvas, o.type, 0.92)).arrayBuffer()) });
    }, cancelled);
    if (cancelled()) return;
    if (files.length === 1) download(new Blob([files[0].bytes], { type: o.type }), files[0].name); else download(zip(files), `${fileName(App.doc.name)}-images.zip`);
  }, true);
}

async function extractPages() {
  finishEditing();
  const pages = Pages.targets();
  await attempt('Extracting…', async () => {
    const nums = pages.map((p) => App.doc.pages.indexOf(p) + 1);
    download(pdfBlob(await buildPdf(pages)), `${fileName(App.doc.name)}-pages-${nums.length > 4 ? `${nums[0]}-to-${nums[nums.length - 1]}` : nums.join('-')}.pdf`);
    toast(`${pages.length} page${pages.length === 1 ? '' : 's'} saved as a new PDF`);
  });
}

async function splitDialog() {
  finishEditing();
  const n = App.doc.pages.length;
  if (n < 2) return toast('There is only one page, so nothing to split.');
  const every = h('input', { type: 'number', min: 1, max: n - 1, value: 1 }), ranges = h('input', { type: 'text', placeholder: '1-3, 4-6, 7' });
  const byEvery = h('input', { type: 'radio', name: 'split', checked: true }), byRange = h('input', { type: 'radio', name: 'split' });
  every.onfocus = () => { byEvery.checked = true; }; ranges.onfocus = () => { byRange.checked = true; };
  const groups = await dialog({
    title: 'Split into several PDFs', ok: 'Split',
    body: [h('div', { class: 'choice' }, h('label', { class: 'check' }, byEvery, h('span', {}, 'Every so many pages')), field('Pages in each file', every)), h('div', { class: 'choice' }, h('label', { class: 'check' }, byRange, h('span', {}, 'By page ranges')), field('One file per range', ranges))],
    onOk: () => {
      if (byRange.checked) return parseRanges(ranges.value, n);
      const k = Math.floor(Number(every.value));
      if (!(k >= 1)) throw new Error('Enter how many pages each file should have.');
      return Array.from({ length: Math.ceil(n / k) }, (_, i) => App.doc.pages.slice(i * k, (i + 1) * k));
    },
  });
  if (!groups) return;
  await attempt('Splitting…', async (say, cancelled) => {
    const files = [];
    for (const [i, g] of groups.entries()) {
      if (cancelled()) return;
      say(`File ${i + 1} of ${groups.length}`);
      files.push({ name: `${fileName(App.doc.name)}-${String(i + 1).padStart(2, '0')}.pdf`, bytes: await buildPdf(g) });
    }
    if (files.length === 1) download(pdfBlob(files[0].bytes), files[0].name); else download(zip(files), `${fileName(App.doc.name)}-split.zip`);
    toast(`Split into ${files.length} file${files.length === 1 ? '' : 's'}`);
  }, true);
}

async function printDoc() {
  finishEditing();
  await attempt('Preparing to print…', async () => {
    const url = URL.createObjectURL(pdfBlob(await buildPdf(App.doc.pages, { flatten: true })));
    $('#print-frame')?.remove();
    const f = h('iframe', { id: 'print-frame', src: url, title: 'Print', style: { position: 'fixed', width: '1px', height: '1px', left: '-10px', border: 0 } });
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { open(url, '_blank'); } };
    document.body.append(f);
  });
}

/* ---------- new pages and images ---------- */
async function askPageSize(title, ok, cur = null) {
  const size = h('select', {}, cur && h('option', { value: 'same' }, 'Same as current page'), Object.keys(PAGE_SIZES).map((k) => h('option', { value: k }, k)));
  const dir = h('select', {}, options([['p', 'Portrait'], ['l', 'Landscape']], 'p')), count = h('input', { type: 'number', min: 1, max: 200, value: 1 });
  const dirField = field('Orientation', dir);
  size.onchange = () => { dirField.hidden = size.value === 'same'; };
  dirField.hidden = !!cur;
  return dialog({
    title, ok, body: [field('Page size', size), dirField, field('Number of pages', count)],
    onOk: () => {
      const n = Math.floor(Number(count.value));
      if (!(n >= 1 && n <= 200)) throw new Error('Choose between 1 and 200 pages.');
      let [w, hh] = size.value === 'same' ? [cur.w, cur.h] : PAGE_SIZES[size.value];
      if (size.value !== 'same' && dir.value === 'l') [w, hh] = [hh, w];
      return Array.from({ length: n }, () => blankPage(w, hh));
    },
  });
}
async function newBlank() {
  if (App.dirty && !(await confirmDialog('Start a new document?', 'Changes you haven’t saved in this document will be lost.', 'Discard and start new'))) return;
  const pages = await askPageSize('New blank document', 'Create');
  if (pages) startDocument('Untitled', pages);
}
async function insertImage(files) {
  for (const f of files) {
    try { insertAsset(await addImageAsset(f), 0.6); } catch (e) { toast(e.message, 'error'); }
  }
}
function insertAsset(asset, share) {
  const a = App.assets.get(asset), page = pageById(App.current);
  const s = Math.min((page.w * share) / a.w, (page.h * share) / a.h, 1);
  insertItem({ id: uid(), type: 'image', asset, x: 0, y: 0, w: a.w * s, h: a.h * s, rot: 0, opacity: 1 });
}

/* ---------- signature ---------- */
let lastSignature = null; // { asset, cert }
const SIGN_STYLES = ['Dancing Script', 'Great Vibes', 'Caveat', 'Sacramento', 'Allura', 'Homemade Apple', 'Mr Dafoe', 'Herr Von Muellerhoff', 'Alex Brush', 'Parisienne', 'Satisfy', 'Reenie Beanie', 'Kristi', 'La Belle Aurore', 'Mrs Saint Delafield', 'Marck Script'];
const signFamily = (name) => `"${name}", "Segoe Script", cursive`;
let signFonts = null;
const loadSignFonts = () => (signFonts ||= loadScript('vendor/sign-fonts.js').then(() => Promise.all(Object.entries(SIGN_FONTS).map(async ([name, data]) => document.fonts.add(await new FontFace(name, fromBase64(data)).load())))).catch((e) => { signFonts = null; throw e; }));
const remembered = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
function placeSignature({ asset, cert }) {
  lastSignature = { asset, cert };
  if (!cert) return insertAsset(asset, 0.3);
  const page = pageById(App.current), w = Math.min(250, page.w * 0.6);
  insertItem({ id: uid(), type: 'cert', asset, ...cert, date: Date.now(), x: 0, y: 0, w, h: w * 0.3, rot: 0, opacity: 1 });
}
async function signDialog() {
  let mode = 'draw', picked = null, colour = '#14233c', strokes = [], style = remembered('mypdf-sign-style') || SIGN_STYLES[0];
  if (!SIGN_STYLES.includes(style)) style = SIGN_STYLES[0];
  const pad = h('canvas', { class: 'sign-pad', width: 1200, height: 420, 'aria-label': 'Draw your signature here' }), g = pad.getContext('2d');
  const paint = () => {
    g.clearRect(0, 0, 1200, 420); g.strokeStyle = g.fillStyle = colour; g.lineWidth = 7; g.lineCap = g.lineJoin = 'round';
    for (const s of strokes) {
      g.beginPath(); g.moveTo(...s[0]);
      for (let i = 1; i < s.length - 1; i++) g.quadraticCurveTo(...s[i], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
      g.lineTo(...(s.length > 1 ? s[s.length - 1] : [s[0][0] + 0.1, s[0][1]])); g.stroke();
    }
  };
  const at = (e) => { const b = pad.getBoundingClientRect(); return [((e.clientX - b.left) / b.width) * 1200, ((e.clientY - b.top) / b.height) * 420]; };
  pad.onpointerdown = (e) => { pad.setPointerCapture(e.pointerId); strokes.push([at(e)]); paint(); };
  pad.onpointermove = (e) => { if (pad.hasPointerCapture(e.pointerId)) { strokes[strokes.length - 1].push(at(e)); paint(); } };
  const choices = SIGN_STYLES.map((name) => h('button', { type: 'button', role: 'radio', class: 'sign-style', title: name, 'aria-label': name, style: { fontFamily: signFamily(name) }, onclick: () => { style = name; preview(); } }));
  const typed = h('input', { type: 'text', placeholder: 'Your name', maxlength: 80, value: remembered('mypdf-name'), oninput: () => preview() });
  const preview = () => choices.forEach((b, i) => { b.textContent = typed.value.trim() || 'Your name'; b.style.color = colour; b.classList.toggle('on', SIGN_STYLES[i] === style); b.setAttribute('aria-checked', String(SIGN_STYLES[i] === style)); });
  const certName = h('input', { type: 'text', maxlength: 80, value: typed.value, autocomplete: 'name' }), reason = h('input', { type: 'text', maxlength: 80, placeholder: 'For example: I approve this document' });
  const certBox = h('div', { class: 'group', hidden: true }, h('div', { class: 'two' }, field('Full name', certName), field('Reason (optional)', reason)),
    h('p', { class: 'note' }, 'Adds your name, the date and the time, and seals the PDF when you save so later changes can be detected. The certificate is made on this device, so other PDF apps will say your identity isn’t verified.'));
  const useCert = h('input', { type: 'checkbox', onchange: () => { certBox.hidden = !useCert.checked; if (useCert.checked && !certName.value) certName.value = typed.value; } });
  const img = h('img', { class: 'sign-img', alt: 'Chosen signature', hidden: true });
  const views = {
    draw: h('div', {}, pad, h('button', { type: 'button', class: 'link-btn', onclick: () => { strokes = []; paint(); } }, 'Clear')),
    type: h('div', {}, field('Name', typed), h('div', { class: 'sign-styles', role: 'radiogroup', 'aria-label': 'Handwriting style' }, choices)),
    image: h('div', {}, h('button', { type: 'button', class: 'btn', onclick: async () => { const [f] = await pickFiles('image/*', false); if (f) { try { picked = await addImageAsset(f); img.src = App.assets.get(picked).url; img.hidden = false; } catch (e) { toast(e.message, 'error'); } } } }, 'Choose image'), img),
  };
  const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': 'Signature type' });
  const show = () => {
    for (const k in views) views[k].hidden = k !== mode;
    if (mode === 'type') { preview(); loadSignFonts().catch((e) => { console.warn('Signature styles', e); toast('The handwriting styles could not be loaded.', 'error'); }); }
    tabs.replaceChildren(...[['draw', 'Draw'], ['type', 'Type'], ['image', 'Image']].map(([k, t]) => h('button', { type: 'button', class: k === mode ? 'on' : '', 'aria-pressed': String(k === mode), onclick: () => { mode = k; show(); } }, t)));
  };
  show();
  const ink = field('Ink', h('input', { type: 'color', value: colour, oninput: (e) => { colour = e.target.value; paint(); preview(); } }), 'row');
  const placed = await dialog({
    title: 'Add a signature', ok: 'Place signature', body: [lastSignature && h('button', { type: 'button', class: 'btn', onclick: (e) => { e.target.closest('dialog').close(); placeSignature(lastSignature); } }, 'Use the last one again'), tabs, ...Object.values(views), ink,
      h('label', { class: 'check' }, useCert, h('span', {}, 'Add a certificate with the date and time')), certBox],
    onOk: async () => {
      const cert = useCert.checked ? { name: certName.value.trim(), reason: reason.value.trim() } : null;
      if (cert) {
        if (!cert.name) throw new Error('Enter your full name for the certificate.');
        const other = certItems(App.doc.pages).find(({ it }) => it.name !== cert.name);
        if (other) throw new Error(`${other.it.name} is already signing this PDF with a certificate, and it can hold only one. Turn the certificate off to add a plain signature.`);
        remember('mypdf-name', cert.name);
      }
      if (mode === 'image') { if (!picked) throw new Error('Choose an image first.'); return { asset: picked, cert }; }
      let c = pad;
      if (mode === 'type') {
        const name = typed.value.trim();
        if (!name) throw new Error('Type your name first.');
        await loadSignFonts().catch(() => { /* falls back to the device's own handwriting font */ });
        remember('mypdf-name', name); remember('mypdf-sign-style', style);
        c = h('canvas', { width: 2400, height: 800 });
        const t = c.getContext('2d'); let size = 260;
        do { t.font = `${size}px ${signFamily(style)}`; size -= 10; } while (t.measureText(name).width > 2000 && size > 20);
        t.fillStyle = colour; t.textBaseline = 'alphabetic'; t.fillText(name, 200, 480);
      } else if (!strokes.length) throw new Error('Draw your signature first.');
      return { asset: await addImageAsset(await canvasBlob(trimCanvas(c))), cert };
    },
  });
  if (placed) placeSignature(placed);
}
function trimCanvas(c) {
  const { width: w, height: H } = c, d = c.getContext('2d').getImageData(0, 0, w, H).data;
  let x0 = w, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const out = h('canvas', { width: x1 - x0 + 9, height: y1 - y0 + 9 });
  out.getContext('2d').drawImage(c, 4 - x0, 4 - y0);
  return out;
}

/* ---------- text recognition ---------- */
async function recogniseDialog() {
  finishEditing();
  const scope = h('select', {}, options([['scan', 'Pages with no text yet'], ['cur', App.checked.size ? 'Selected pages' : 'Current page'], ['all', 'All pages']], 'scan'));
  const go = await dialog({ title: 'Recognise text', ok: 'Start', body: [h('p', {}, 'Reads the words in scans and photos, then adds them invisibly so you can search, copy and edit them.'), field('Pages', scope), h('p', { class: 'note' }, 'Works best with printed English. Nothing leaves this device.')], onOk: () => scope.value });
  if (!go) return;
  await attempt('Loading text recognition…', async (say, cancelled) => {
    let pages = go === 'all' ? App.doc.pages : go === 'cur' ? Pages.targets() : [];
    if (go === 'scan') for (const p of App.doc.pages) if (!ocrWords(p).length && !(await pageRuns(p)).some((r) => r.str.trim()) && (p.src || p.items.some((i) => i.type === 'image'))) pages.push(p);
    if (!pages.length) return toast('Every page already has text.');
    const { worker, end } = await startOcr();
    const results = new Map();
    try {
      for (const [i, p] of pages.entries()) {
        if (cancelled()) break;
        say(`Reading page ${i + 1} of ${pages.length}`);
        results.set(p.id, await recognisePage(worker, p));
      }
    } finally { await end(); }
    const total = [...results.values()].reduce((n, w) => n + w.length, 0);
    if (!results.size) return;
    change(() => { for (const [id, words] of results) setOcr(pageById(id), words); });
    toast(total ? `Found ${total} word${total === 1 ? '' : 's'} on ${results.size} page${results.size === 1 ? '' : 's'}` : 'No readable text was found.');
  }, true);
}
async function startOcr() {
  await loadScript('vendor/ocr.js');
  const url = URL.createObjectURL(new Blob([OCR_WORKER_SOURCE], { type: 'text/javascript' }));
  const worker = await Tesseract.createWorker([{ code: 'eng', data: fromBase64(OCR_ENG_MODEL) }], 1, { workerPath: url, workerBlobURL: false, corePath: url, cacheMethod: 'none' });
  return { worker, end: async () => { await worker.terminate(); URL.revokeObjectURL(url); } };
}
async function recognisePage(worker, page) {
  const scale = Math.min(300 / 72, 4200 / Math.max(page.w, page.h)), canvas = await paintFlat(page, scale);
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const words = [];
  let n = 0;
  for (const b of data.blocks || []) for (const par of b.paragraphs) for (const line of par.lines) { n++; for (const w of line.words) {
    if (!w.text.trim() || w.confidence < 30) continue;
    const flat = line.bbox.y1 - line.bbox.y0 < (w.bbox.y1 - w.bbox.y0) * 1.8 ? line.bbox : w.bbox; // skewed lines have tall boxes
    const bl = line.baseline, along = (w.bbox.x0 - bl.x0) / (bl.x1 - bl.x0 || 1);
    words.push({ type: 'ocr', line: n, base: (bl.y0 + (bl.y1 - bl.y0) * along) / scale, t: w.text, x: w.bbox.x0 / scale, y: flat.y0 / scale, w: (w.bbox.x1 - w.bbox.x0) / scale, h: (flat.y1 - flat.y0) / scale, rot: 0 });
  } }
  return words;
}

/* ---------- reading and searching text ---------- */
/** Every line on a page, with a function giving the box of characters a to b. */
async function pageLines(page) {
  const out = groupLines(await pageRuns(page).catch(() => [])).map((l) => ({
    str: l.str, box: (a, b) => l.parts.filter((p) => p.at < b && p.at + p.run.str.length > a).map((p) => {
      const r = p.run;
      const [x1, x2] = runSpan(r, Math.max(0, a - p.at), Math.min(r.str.length, b - p.at));
      if (r.rot) { // slide along the direction of the text
        const w = x2 - x1, [dx, dy] = rotVec((x1 + x2 - r.w) / 2, 0, r.rot);
        return { x: r.x + r.w / 2 + dx - w / 2, y: r.y + dy, w, h: r.h, rot: r.rot };
      }
      return { x: r.x + x1, y: r.y, w: x2 - x1, h: r.h };
    }),
  }));
  if (ocrWords(page).length) {
    const lines = [];
    for (const w of ocrWords(page)) {
      const l = lines[lines.length - 1], prev = l?.words[l.words.length - 1].w;
      if (prev && !w.rot && Math.abs(prev.y - w.y) < 2 && w.x > prev.x) { l.words.push({ w, at: l.str.length + 1 }); l.str += ` ${w.t}`; } else lines.push({ str: w.t, words: [{ w, at: 0 }] });
    }
    out.push(...lines.map((l) => ({ str: l.str, box: (a, b) => l.words.filter((q) => q.at < b && q.at + q.w.t.length > a).map(({ w }) => ({ x: w.x, y: w.y, w: w.w, h: w.h, rot: w.rot }))
      .reduce((all, r) => { // one box across neighbouring words, spaces included
        const p = all[all.length - 1];
        if (p && !p.rot) { const y = Math.min(p.y, r.y); p.h = Math.max(p.y + p.h, r.y + r.h) - y; p.y = y; p.w = r.x + r.w - p.x; } else all.push(r);
        return all;
      }, []) })));
  }
  for (const it of page.items) {
    if (it.type === 'text') out.push(...layoutText(it).lines.map((s, i, a) => ({ str: s, box: () => [it.rot ? { x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot } : { x: it.x, y: it.y + (i * it.h) / a.length, w: it.w, h: it.h / a.length }] })));
    if (it.type === 'table') out.push({ str: it.cells.map((r) => r.join('\t')).join('\n'), box: () => [{ x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot }] });
  }
  return out;
}
async function copyAllText() {
  const parts = [];
  for (const p of App.doc.pages) parts.push((await pageLines(p)).map((l) => l.str).join('\n'));
  const text = parts.join('\n\n').trim();
  if (!text) return toast('No text here yet. For a scan, run Recognise text first.');
  try { await navigator.clipboard.writeText(text); toast('Text copied'); } catch { download(new Blob([text], { type: 'text/plain' }), `${fileName(App.doc.name)}.txt`); }
}

const Search = {
  run: 0,
  open() { if (document.body.classList.contains('organise')) organise(false); $('#search').hidden = false; $('#search-input').focus(); $('#search-input').select(); },
  close() { $('#search').hidden = true; $('#search-input').value = ''; this.find(''); },
  async find(q, keep = false) {
    const run = ++this.run, found = [];
    q = q.trim().replace(/\s+/g, ' ').toLowerCase();
    if (q && App.doc) for (const page of App.doc.pages) {
      const lines = await pageLines(page);
      if (run !== this.run) return;
      // Search across line breaks, remembering which line each character is on.
      let all = ''; const map = [];
      lines.forEach((l, li) => { [...`${l.str} `.replace(/\s/g, ' ')].forEach((ch) => { /* one entry per code unit */ for (let k = 0; k < ch.length; k++) map.push(li); all += ch; }); });
      const low = all.toLowerCase().length === all.length ? all.toLowerCase() : all;
      const starts = []; let n = 0; lines.forEach((l) => { starts.push(n); n += l.str.length + 1; });
      for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + q.length)) {
        const rects = [];
        for (let li = map[i]; li <= map[i + q.length - 1]; li++) rects.push(...lines[li].box(Math.max(0, i - starts[li]), Math.min(lines[li].str.length, i + q.length - starts[li])));
        if (rects.length) found.push({ page: page.id, rects });
      }
    }
    if (run !== this.run) return;
    Viewer.matches = found; if (!keep) Viewer.matchAt = -1;
    $('#search-redact').hidden = !found.length;
    $('#search-count').textContent = q ? (found.length ? `${found.length} found` : 'No matches') : '';
    if (found.length && !keep) this.go(1); else for (const v of Viewer.views.values()) if (v.live) Viewer.renderMarks(v);
  },
  go(dir) {
    const m = Viewer.matches;
    if (!m.length) return;
    Viewer.matchAt = (Viewer.matchAt + dir + m.length) % m.length;
    const hit = m[Viewer.matchAt];
    Viewer.goTo(hit.page, hit.rects[0].y);
    $('#search-count').textContent = `${Viewer.matchAt + 1} of ${m.length}`;
    for (const v of Viewer.views.values()) Viewer.renderMarks(v);
  },
  redactAll() {
    const m = Viewer.matches;
    change(() => { for (const { page, rects } of m) for (const r of rects) pageById(page).items.push({ id: uid(), type: 'redact', x: r.x - 2.5, y: r.y - 1.5, w: r.w + 5, h: r.h + 3, rot: r.rot || 0, opacity: 1 }); });
    toast(`${m.length} match${m.length === 1 ? '' : 'es'} marked. Check the boxes, then save to remove them.`);
  },
};
