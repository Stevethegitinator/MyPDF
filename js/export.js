/* Writes the finished PDF.

   The output is always a brand new file that only the needed objects are copied
   into, so deleted pages never travel along. A page with redactions is not copied
   at all: it is painted to a picture with the marked areas blacked out, and only
   that picture is saved. */
'use strict';

const L = PDFLib;
const N = (s) => L.PDFName.of(s);
const REDACT_DPI = 200;

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return L.rgb((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Matrix from displayed page space (origin bottom-left, y up) to PDF space. */
function frameMatrix(rot, [x0, y0, x1, y1]) {
  const cw = x1 - x0, ch = y1 - y0;
  if (rot === 90) return [0, 1, -1, 0, x0 + cw, y0];
  if (rot === 180) return [-1, 0, 0, -1, x0 + cw, y0 + ch];
  if (rot === 270) return [0, -1, 1, 0, x0, y0 + ch];
  return [1, 0, 0, 1, x0, y0];
}
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Fonts and images are embedded once per output file. */
function makeResources(out) {
  const fonts = new Map(), images = new Map();
  let kit = false, uniKit = null;
  const once = (map, key, make) => { if (!map.has(key)) map.set(key, make()); return map.get(key); };
  return {
    // Fonts go in whole: fontkit's subsetting fails on accented letters such as Ł.
    /** A font able to show the text, or null when only the browser can draw it. */
    async font(text, o) {
      const name = pdfFontName(o);
      if (Metrics.encodable(text)) return once(fonts, name, () => out.embedFont(name));
      await loadScript('vendor/pdf-fonts.js');
      const file = `LiberationSans-${o.bold ? (o.italic ? 'BoldItalic' : 'Bold') : o.italic ? 'Italic' : 'Regular'}.ttf`;
      uniKit ||= fontkit.create(fromBase64(PDF_FONTS['LiberationSans-Regular.ttf']));
      if (![...text].every((c) => uniKit.hasGlyphForCodePoint(c.codePointAt(0)))) return null;
      if (!kit) { out.registerFontkit(fontkit); kit = true; }
      return once(fonts, file, () => out.embedFont(fromBase64(PDF_FONTS[file]), { subset: false }));
    },
    /** Cropped pictures are cut for real, so the hidden part is not in the file. */
    image({ asset, crop }) {
      const a = App.assets.get(asset);
      return once(images, asset + (crop ? JSON.stringify(crop) : ''), async () => {
        const bytes = crop ? await croppedBytes(a, crop) : a.bytes;
        return a.kind === 'jpg' ? out.embedJpg(bytes) : out.embedPng(bytes);
      });
    },
  };
}

async function croppedBytes(a, crop) {
  const img = new Image();
  img.src = a.url;
  await img.decode();
  const w = img.naturalWidth || a.w, hh = img.naturalHeight || a.h;
  const c = h('canvas', { width: Math.max(1, Math.round(w * crop.w)), height: Math.max(1, Math.round(hh * crop.h)) });
  c.getContext('2d').drawImage(img, -w * crop.x, -hh * crop.y, w, hh);
  return new Uint8Array(await (await canvasBlob(c, a.kind === 'jpg' ? 'image/jpeg' : 'image/png', 0.95)).arrayBuffer());
}

/** Text that no bundled font covers (emoji, Chinese, Arabic...) becomes a small picture. */
async function drawTextAsImage(out, page, text, o, x, baseline, w) {
  const S = 5, H = o.size * 1.5, pad = o.size * 0.2;
  const c = h('canvas', { width: Math.ceil((w + pad * 2) * S), height: Math.ceil(H * S) });
  const g = c.getContext('2d');
  g.scale(S, S); g.font = cssFont(o); g.fillStyle = o.color;
  g.fillText(text, pad, o.size * 1.1);
  const png = await out.embedPng(new Uint8Array(await (await canvasBlob(c)).arrayBuffer()));
  page.drawImage(png, { x: x - pad, y: baseline - (H - o.size * 1.1), width: c.width / S, height: c.height / S, opacity: o.opacity });
}

async function drawLine(out, res, page, text, o, x, top, lineH, w) {
  const [asc, desc] = FONT_METRICS[o.font || 'sans'];
  const baseline = -(top + (lineH - (asc + desc) * o.size) / 2 + asc * o.size);
  const color = rgbOf(o.color);
  if (text.trim()) {
    const font = await res.font(text, o);
    if (font) page.drawText(text, { x, y: baseline, size: o.size, font, color, opacity: o.opacity });
    else await drawTextAsImage(out, page, text, o, x, baseline, w);
  }
  if (o.underline && text) {
    page.drawLine({ start: { x, y: baseline - o.size * 0.12 }, end: { x: x + w, y: baseline - o.size * 0.12 }, thickness: o.size * 0.06, color, opacity: o.opacity });
  }
}
const alignX = (align, x, boxW, w) => (align === 'right' ? x + boxW - w : align === 'center' ? x + (boxW - w) / 2 : x);

/** Draws one item. The page origin is the item's own top-left corner, y down as negative. */
async function drawItem(out, res, page, it) {
  const opacity = it.opacity ?? 1;
  const box = (fill, extra = {}) => page.drawRectangle({ x: 0, y: -it.h, width: it.w, height: it.h, color: rgbOf(fill), opacity, ...extra });
  const stroke = it.stroke && it.strokeW ? { borderColor: rgbOf(it.stroke), borderWidth: it.strokeW, borderOpacity: opacity } : {};
  const fill = it.fill ? { color: rgbOf(it.fill), opacity } : {};
  switch (it.type) {
    case 'text': {
      if (it.bg) box(it.bg);
      const { lines, lineH } = layoutText(it);
      for (const [i, line] of lines.entries()) {
        const w = Metrics.width(line, it);
        await drawLine(out, res, page, line, it, alignX(it.align, TEXT_PAD, it.w - TEXT_PAD * 2, w), TEXT_PAD + i * lineH, lineH, w);
      }
      break;
    }
    case 'image':
      if (it.flipX || it.flipY) page.pushOperators(L.concatTransformationMatrix(it.flipX ? -1 : 1, 0, 0, it.flipY ? -1 : 1, it.flipX ? it.w : 0, it.flipY ? -it.h : 0));
      page.drawImage(await res.image(it), { x: 0, y: -it.h, width: it.w, height: it.h, opacity });
      break;
    case 'cert':
      for (const p of certParts(it)) {
        page.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(1, 0, 0, 1, p.x, -p.y));
        await drawItem(out, res, page, p);
        page.pushOperators(L.popGraphicsState());
      }
      break;
    case 'whiteout': box(it.fill); break;
    case 'highlight': box(it.color, { blendMode: L.BlendMode.Multiply }); break;
    case 'rect': if (it.fill || it.strokeW) page.drawRectangle({ x: 0, y: -it.h, width: it.w, height: it.h, ...fill, ...stroke }); break;
    case 'ellipse': if (it.fill || it.strokeW) page.drawEllipse({ x: it.w / 2, y: -it.h / 2, xScale: it.w / 2, yScale: it.h / 2, ...fill, ...stroke }); break;
    case 'ink': page.pushOperators(L.setLineJoin(L.LineJoinStyle.Round)); page.drawSvgPath(inkPath(it), { x: 0, y: 0, borderColor: rgbOf(it.color), borderWidth: it.strokeW, borderOpacity: opacity, borderLineCap: L.LineCapStyle.Round }); break;
    case 'line': case 'arrow': {
      const { a, base, head } = arrowShape(it), b = it.type === 'arrow' ? base : head[0], color = rgbOf(it.stroke);
      page.drawLine({ start: { x: a[0], y: -a[1] }, end: { x: b[0], y: -b[1] }, thickness: it.strokeW, color, opacity });
      if (it.type === 'arrow') page.drawSvgPath(`M${head.map((p) => p.join()).join(' L')} Z`, { x: 0, y: 0, color, opacity });
      break;
    }
    case 'table': {
      const { colW, rows, h: H } = layoutTable(it);
      let y = 0;
      for (const [r, row] of rows.entries()) {
        const bg = tableRowFill(it, r);
        if (bg) page.drawRectangle({ x: 0, y: -(y + row.h), width: it.w, height: row.h, color: rgbOf(bg), opacity });
        let x = 0;
        for (const [c, lines] of row.cells.entries()) {
          const o = { ...row.style, opacity }, lh = tableLine(it), pad = it.pad ?? CELL_PAD;
          for (const [i, line] of lines.entries()) {
            const w = Metrics.width(line, o);
            await drawLine(out, res, page, line, o, alignX(tableAlign(it, c), x + pad, colW[c] - pad * 2, w), y + row.tops[c] + i * lh, lh, w);
          }
          x += colW[c];
        }
        y += row.h;
      }
      if (it.strokeW) {
        const rule = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: -y1 }, end: { x: x2, y: -y2 }, thickness: it.strokeW, color: rgbOf(it.stroke), opacity });
        let p = 0;
        for (const r of [{ h: 0 }, ...rows]) { p += r.h; rule(0, p, it.w, p); }
        p = 0;
        if (it.rules !== 'rows') for (const w of [0, ...colW]) { p += w; rule(p, 0, p, H); }
      }
      break;
    }
    case 'ocr': {
      // Invisible but selectable, stretched to sit exactly over the picture of the word.
      const text = [...it.t].filter((c) => c.codePointAt(0) < 0x2500).join('');
      const o = { font: 'sans', size: it.h };
      const font = text && await res.font(text, o);
      if (!font) break;
      const natural = font.widthOfTextAtSize(text, it.h) || 1;
      page.pushOperators(L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible),
        L.setFontAndSize(page.node.newFontDictionary('OCR', font.ref), it.h), L.setCharacterSqueeze((it.w / natural) * 100),
        L.setTextMatrix(1, 0, 0, 1, 0, -it.h * 0.8), L.showText(font.encodeText(text)), L.endText());
      break;
    }
  }
}

async function drawAll(out, res, pdfPage, matrix, page, items) {
  pdfPage.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(...matrix));
  for (const it of items) {
    const [c, s] = rotVec(1, 0, it.rot || 0);
    const [ox, oy] = rotVec(-it.w / 2, -it.h / 2, it.rot || 0);
    const x = it.x + it.w / 2 + ox, y = it.y + it.h / 2 + oy;
    pdfPage.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(c, -s, s, c, x, page.h - y));
    await drawItem(out, res, pdfPage, it);
    pdfPage.pushOperators(L.popGraphicsState());
  }
  pdfPage.pushOperators(L.popGraphicsState());
}

/* ---------- form fields ---------- */
async function applyForm(src, srcDoc, flatten) {
  const values = App.doc.forms[src.id] || {};
  if (!srcDoc.catalog.get(N('AcroForm'))) return;
  const form = srcDoc.getForm();
  for (const [name, value] of Object.entries(values)) {
    const field = form.getFieldMaybe(name);
    if (!field) continue;
    try {
      if (field instanceof L.PDFTextField) {
        if (field.isRichFormatted?.()) field.disableRichFormatting();
        field.setText(value || undefined);
      } else if (field instanceof L.PDFDropdown || field instanceof L.PDFOptionList) {
        const pick = [value].flat().filter(Boolean);
        if (pick.length) field.select(pick.length === 1 ? pick[0] : pick); else field.clear();
      } else {
        const acro = field.acroField;
        acro.dict.set(N('V'), N(value || 'Off'));
        for (const w of acro.getWidgets()) w.setAppearanceState(N(w.getOnValue()?.decodeText() === value ? value : 'Off'));
      }
    } catch (e) { console.warn('Form field', name, e); toast(`The field “${name}” could not be filled in.`, 'error'); }
  }
  // Values with characters outside basic Latin need a fuller font.
  let font;
  if (Metrics.encodable(Object.values(values).flat().join(' ').replace(/\s/g, ' '))) font = await srcDoc.embedFont(L.StandardFonts.Helvetica);
  else {
    await loadScript('vendor/pdf-fonts.js');
    srcDoc.registerFontkit(fontkit);
    font = await srcDoc.embedFont(fromBase64(PDF_FONTS['LiberationSans-Regular.ttf']), { subset: false });
  }
  form.updateFieldAppearances(font);
  if (flatten) form.flatten({ updateFieldAppearances: false });
  await srcDoc.flush(); // write the fonts now, before pages are copied out
}

/** Rebuilds the form dictionary so fields stay fillable in the new file. */
function keepForm(out, sources) {
  const roots = new Map(), widgets = new Set();
  const get = (d, k) => d.lookup(N(k));
  for (const page of out.getPages()) {
    const annots = page.node.Annots();
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const ref = annots.get(i), w = annots.lookup(i);
      if (!(w instanceof L.PDFDict) || get(w, 'Subtype') !== N('Widget') || !(ref instanceof L.PDFRef)) continue;
      widgets.add(ref);
      let r = ref, d = w;
      while (d.get(N('Parent')) instanceof L.PDFRef) { r = d.get(N('Parent')); d = out.context.lookup(r); }
      roots.set(r, d);
    }
  }
  if (!roots.size) return;
  const prune = (ref, d) => { // drop widgets whose page was not kept
    const kids = get(d, 'Kids');
    if (!(kids instanceof L.PDFArray)) return widgets.has(ref);
    for (let i = kids.size() - 1; i >= 0; i--) if (!prune(kids.get(i), kids.lookup(i))) kids.remove(i);
    return kids.size() > 0;
  };
  const names = new Set();
  const fields = [];
  for (const [ref, d] of roots) {
    prune(ref, d);
    const t = get(d, 'T');
    const name = t?.decodeText?.() ?? 'field';
    let unique = name, n = 2;
    while (names.has(unique)) unique = `${name}_${n++}`;
    names.add(unique);
    if (unique !== name) d.set(N('T'), L.PDFHexString.fromText(unique));
    fields.push(ref);
  }
  const acro = out.context.obj({ Fields: fields });
  for (const { srcDoc, copier } of sources) {
    const from = srcDoc.catalog.lookup(N('AcroForm'));
    if (!(from instanceof L.PDFDict)) continue;
    for (const k of ['DR', 'DA', 'Q']) if (from.get(N(k)) && !acro.get(N(k))) acro.set(N(k), copier.copy(from.get(N(k))));
  }
  out.catalog.set(N('AcroForm'), out.context.register(acro));
}

/* ---------- links and bookmarks ---------- */
async function resolveDest(src, dest) {
  try {
    if (typeof dest === 'string') dest = await src.pdf.getDestination(dest);
    if (!Array.isArray(dest)) return null;
    return typeof dest[0] === 'object' ? await src.pdf.getPageIndex(dest[0]) : dest[0];
  } catch { return null; }
}
const getAnnots = (src, idx) => {
  if (!src.annots.has(idx)) src.annots.set(idx, src.pdf.getPage(idx + 1).then((p) => p.getAnnotations()));
  return src.annots.get(idx);
};

function addLink(out, pdfPage, rect, target) {
  const annot = { Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0] };
  if (target.ref) annot.Dest = [target.ref, 'XYZ', null, null, null];
  else annot.A = { Type: 'Action', S: 'URI', URI: L.PDFString.of(encodeURI(decodeSafe(target.url)).replace(/[()\\]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)) };
  pdfPage.node.addAnnot(out.context.register(out.context.obj(annot)));
}
const decodeSafe = (u) => { try { return decodeURI(u); } catch { return u; } };
/** Adds https:// where it is missing and refuses script-like addresses. */
function cleanUrl(u) {
  u = u.trim();
  if (!u) return '';
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(u)) return `mailto:${u}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[^/:]+:\d/.test(u)) u = `https://${u}`;
  return /^(https?|mailto|tel|ftp):/i.test(u) ? u : '';
}

async function copyOutline(out, plan) {
  let any = false;
  const build = async (src, nodes, refFor) => {
    const made = [];
    for (const n of nodes || []) {
      const idx = await resolveDest(src, n.dest);
      const kids = await build(src, n.items, refFor);
      const ref = idx === null ? null : refFor(idx);
      if (!ref && !kids.length) continue;
      any = true;
      made.push({ title: n.title, ref, kids });
    }
    return made;
  };
  const tree = [];
  for (const { src, refs } of plan) tree.push(...await build(src, await src.pdf.getOutline(), (i) => refs.get(i)));
  if (!any) return;
  const rootRef = out.context.nextRef();
  const write = (nodes, parent) => {
    const refs = nodes.map(() => out.context.nextRef());
    let total = 0;
    nodes.forEach((n, i) => {
      const d = { Title: L.PDFHexString.fromText(n.title || ''), Parent: parent };
      if (n.ref) d.Dest = [n.ref, 'XYZ', null, null, null];
      if (i) d.Prev = refs[i - 1];
      if (i < nodes.length - 1) d.Next = refs[i + 1];
      if (n.kids.length) { const k = write(n.kids, refs[i]); d.First = k.first; d.Last = k.last; d.Count = -n.kids.length; }
      out.context.assign(refs[i], out.context.obj(d));
      total++;
    });
    return { first: refs[0], last: refs[refs.length - 1], total };
  };
  const r = write(tree, rootRef);
  out.context.assign(rootRef, out.context.obj({ Type: 'Outlines', First: r.first, Last: r.last, Count: r.total }));
  out.catalog.set(N('Outlines'), rootRef);
}

/* ---------- pages turned into pictures ---------- */
async function rasterPages(bytes, dpi, onCanvas, isCancelled = () => false) {
  const task = pdfjsOpen(bytes);
  const pdf = await task.promise;
  try {
    for (let i = 0; i < pdf.numPages && !isCancelled(); i++) {
      const p = await pdf.getPage(i + 1);
      const base = p.getViewport({ scale: 1 });
      const scale = Math.min(dpi / 72, 6000 / Math.max(base.width, base.height));
      const vp = p.getViewport({ scale });
      const canvas = h('canvas', { width: Math.max(1, Math.round(vp.width)), height: Math.max(1, Math.round(vp.height)) });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.render({ canvasContext: ctx, viewport: vp }).promise;
      await onCanvas(canvas, i);
      canvas.width = canvas.height = 0;
    }
  } finally { await task.destroy(); }
}

/** JPEG bytes for each redacted page, with the marked areas already painted black. */
async function redactedPictures(pages) {
  const bytes = await buildPdf(pages, { flatten: true, ignoreRedactions: true });
  const pics = new Map();
  await rasterPages(bytes, REDACT_DPI, async (canvas, i) => {
    const page = pages[i], ctx = canvas.getContext('2d'), s = canvas.width / page.w, sy = canvas.height / page.h;
    ctx.fillStyle = '#000';
    for (const it of page.items.filter((x) => x.type === 'redact')) {
      ctx.save();
      ctx.scale(s, sy);
      ctx.translate(it.x + it.w / 2, it.y + it.h / 2);
      ctx.rotate(((it.rot || 0) * Math.PI) / 180);
      const m = 1 / s; // one extra pixel, so no soft edge survives
      ctx.fillRect(-it.w / 2 - m, -it.h / 2 - m, it.w + 2 * m, it.h + 2 * m);
      ctx.restore();
    }
    pics.set(page.id, new Uint8Array(await (await canvasBlob(canvas, 'image/jpeg', 0.92)).arrayBuffer()));
  });
  return pics;
}

/** Last resort for files the PDF writer cannot read: use a picture of the page. */
async function pictureOfSourcePage(page) {
  const scale = Math.min(REDACT_DPI / 72, 6000 / Math.max(page.w, page.h));
  const canvas = h('canvas', { width: Math.round(page.w * scale), height: Math.round(page.h * scale) });
  const { p, vp } = await pageViewport(page, scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await p.render({ canvasContext: ctx, viewport: vp }).promise;
  return new Uint8Array(await (await canvasBlob(canvas, 'image/jpeg', 0.92)).arrayBuffer());
}

/* ---------- the whole document ---------- */
async function buildPdf(pages, options = {}) {
  if (sealTime || !certItems(pages).length) return writePdf(pages, options);
  sealTime = new Date();
  try { return await writePdf(pages, options); } finally { sealTime = null; }
}
async function writePdf(pages, { flatten = false, ignoreRedactions = false, security = null } = {}) {
  const redacted = ignoreRedactions ? [] : pages.filter(isRedacted);
  const pictures = redacted.length ? await redactedPictures(redacted) : new Map();
  if (redacted.length) flatten = true; // field values could repeat what was redacted

  const out = await L.PDFDocument.create();
  const res = makeResources(out);
  const bySource = new Map();
  for (const p of pages) if (p.src && !pictures.has(p.id)) bySource.set(p.src, [...(bySource.get(p.src) || []), p]);

  // Open every source once and strip whatever would drag other pages along.
  const plan = new Map();
  for (const [srcId, used] of bySource) {
    const src = App.sources.get(srcId);
    try {
      const srcDoc = await L.PDFDocument.load(src.bytes, { password: src.password, updateMetadata: false });
      retireSignatures(srcDoc);
      await applyForm(src, srcDoc, flatten).catch((e) => {
        if (redacted.length) throw e;
        console.warn('Form', e);
        toast(`Some form fields in “${src.name}” could not be updated.`, 'error');
      });
      const keep = new Set(used.map((p) => p.idx));
      const srcPages = srcDoc.getPages();
      const links = new Map();
      for (const [i, sp] of srcPages.entries()) {
        const node = sp.node;
        node.delete(N('B'));
        const annots = node.Annots();
        for (let a = (annots?.size() || 0) - 1; a >= 0; a--) {
          const d = annots.lookup(a);
          if (!(d instanceof L.PDFDict)) { annots.remove(a); continue; }
          d.delete(N('P'));
          const action = d.lookup(N('A'));
          if (d.lookup(N('Subtype')) === N('Link') && (d.get(N('Dest')) || (action instanceof L.PDFDict && action.lookup(N('S')) === N('GoTo')))) annots.remove(a);
        }
        if (keep.has(i)) {
          const list = (await getAnnots(src, i)).filter((x) => x.subtype === 'Link' && x.dest);
          links.set(i, (await Promise.all(list.map(async (x) => ({ rect: x.rect, idx: await resolveDest(src, x.dest) })))).filter((x) => x.idx !== null));
        } else for (const k of node.keys()) if (k !== N('Type') && k !== N('Parent')) node.delete(k);
      }
      plan.set(srcId, { src, srcDoc, srcPages, links, copier: L.PDFObjectCopier.for(srcDoc.context, out.context), refs: new Map(), done: new Set() });
    } catch (e) {
      console.warn('Falling back to pictures for', src.name, e);
      toast(`“${src.name}” uses features that can’t be copied, so its pages were saved as pictures.`, 'error');
      plan.set(srcId, { src, broken: true, refs: new Map() });
    }
  }

  const refById = new Map(), later = [];
  let seal = null;
  for (const page of pages) {
    let pdfPage, matrix = [1, 0, 0, 1, 0, 0];
    const s = page.src && !pictures.has(page.id) ? plan.get(page.src) : null;
    const picture = pictures.get(page.id) || (s?.broken ? await pictureOfSourcePage(page) : null);
    if (s && !s.broken) {
      const info = s.src.pages[page.idx];
      // A second copy of the same page needs its own objects.
      const copier = s.done.has(page.idx) ? L.PDFObjectCopier.for(s.srcDoc.context, out.context) : s.copier;
      s.done.add(page.idx);
      const node = copier.copy(s.srcPages[page.idx].node);
      pdfPage = L.PDFPage.of(node, out.context.register(node), out);
      out.addPage(pdfPage);
      pdfPage.setRotation(L.degrees(page.rot));
      matrix = frameMatrix(page.rot, info.view);
      const annots = node.Annots();
      for (let a = 0; a < (annots?.size() || 0); a++) annots.lookup(a).set(N('P'), pdfPage.ref);
      later.push(() => {
        for (const l of s.links.get(page.idx)) { const ref = s.refs.get(l.idx); if (ref) addLink(out, pdfPage, l.rect, { ref }); }
      });
    } else {
      pdfPage = out.addPage([page.w, page.h]);
      if (picture) pdfPage.drawImage(await out.embedJpg(picture), { x: 0, y: 0, width: page.w, height: page.h });
    }
    refById.set(page.id, pdfPage.ref);
    if (s && !s.refs.has(page.idx)) s.refs.set(page.idx, pdfPage.ref);

    const marks = pictures.has(page.id) ? page.items.filter((i) => i.type === 'redact').map(bounds) : [];
    const hidden = (it) => marks.some((m) => overlaps(bounds(it), m, 1));
    const words = ocrWords(page).filter((w) => !hidden(w));
    const items = pictures.has(page.id) ? words
      : [...words, ...page.items.filter((i) => i.type !== 'redact' && i.type !== 'link'), ...decorations(page)];
    if (items.length) await drawAll(out, res, pdfPage, matrix, page, items);

    const stamp = !seal && !ignoreRedactions && page.items.find((i) => i.type === 'cert');
    if (stamp) {
      const b = bounds(stamp), [x1, y1] = apply(matrix, b.x, page.h - b.y - b.h), [x2, y2] = apply(matrix, b.x + b.w, page.h - b.y);
      seal = { it: stamp, pdfPage, rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] };
    }
    for (const it of page.items.filter((i) => i.type === 'link' && !hidden(i))) {
      later.push(() => {
        const b = bounds(it);
        const [x1, y1] = apply(matrix, b.x, page.h - b.y - b.h), [x2, y2] = apply(matrix, b.x + b.w, page.h - b.y);
        const rect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
        if (it.page) { if (refById.has(it.page)) addLink(out, pdfPage, rect, { ref: refById.get(it.page) }); } else if (cleanUrl(it.url || '')) addLink(out, pdfPage, rect, { url: cleanUrl(it.url) });
      });
    }
  }
  later.forEach((fn) => fn());

  const live = [...plan.values()].filter((s) => !s.broken);
  if (!flatten) keepForm(out, live);
  for (const { srcDoc, copier } of live) { // keep hidden layers hidden
    const oc = srcDoc.catalog.get(N('OCProperties'));
    if (oc && !out.catalog.get(N('OCProperties'))) out.catalog.set(N('OCProperties'), copier.copy(oc));
  }
  if (!redacted.length) { // titles and bookmarks could repeat redacted words
    await copyOutline(out, live);
    const info = live[0] && (await live[0].src.pdf.getMetadata().catch(() => null))?.info;
    if (info?.Title) out.setTitle(info.Title);
    if (info?.Author) out.setAuthor(info.Author);
  }
  out.setProducer('MyPDF'); out.setCreator('MyPDF');
  if (seal) addSeal(out, seal, sealTime);
  if (security) out.encrypt(security);
  if (!seal) return out.save();
  return fillSeal(await out.save({ useObjectStreams: false }), seal.it.name, sealTime);
}

/* ---------- zip, for exports that make several files ---------- */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(b) { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; }
/** Stores files uncompressed: PDFs and images are compressed already. */
function zip(files, type = 'application/zip') {
  const parts = [], dir = [];
  let offset = 0;
  for (const { name, bytes } of files) {
    const nm = new TextEncoder().encode(name), crc = crc32(bytes);
    const head = (sig, central) => {
      const b = new DataView(new ArrayBuffer(central ? 46 : 30));
      let o = 0;
      const u16 = (v) => { b.setUint16(o, v, true); o += 2; }, u32 = (v) => { b.setUint32(o, v, true); o += 4; };
      u32(sig); if (central) u16(20); u16(20); u16(0x800); u16(0); u16(0); u16(0x21);
      u32(crc); u32(bytes.length); u32(bytes.length); u16(nm.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(offset); }
      return new Uint8Array(b.buffer);
    };
    dir.push(head(0x02014b50, true), nm);
    parts.push(head(0x04034b50, false), nm, bytes);
    offset += 30 + nm.length + bytes.length;
  }
  const size = dir.reduce((s, x) => s + x.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)], { type });
}
