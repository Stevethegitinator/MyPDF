/* Finds the pictures and tables that are already part of a PDF page, and turns
   them into items that can be edited. Like "edit text", the original is covered
   with the background colour and an editable copy goes on top. */
'use strict';

/* ---------- reading the page's drawing instructions ---------- */
/** Pictures and straight lines on the original page, in displayed page points. */
async function pageGraphics(page) {
  if (!page.src) return { images: [], lines: [] };
  const src = App.sources.get(page.src), key = `${page.idx}:${page.rot}`;
  src.graphics ||= new Map();
  if (!src.graphics.has(key)) src.graphics.set(key, readGraphics(page));
  return src.graphics.get(key);
}

async function readGraphics(page) {
  const { p, vp } = await pageViewport(page);
  const { fnArray, argsArray } = await p.getOperatorList();
  const { OPS, Util } = pdfjsLib;
  const images = [], lines = [];
  let ctm = vp.transform.slice(), stack = [], path = [], skip = 0;
  const pt = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const addLine = ([x1, y1], [x2, y2]) => {
    if (Math.abs(y1 - y2) < 0.8 && Math.abs(x1 - x2) > 3) lines.push({ dir: 'h', at: (y1 + y2) / 2, a: Math.min(x1, x2), b: Math.max(x1, x2) });
    else if (Math.abs(x1 - x2) < 0.8 && Math.abs(y1 - y2) > 3) lines.push({ dir: 'v', at: (x1 + x2) / 2, a: Math.min(y1, y2), b: Math.max(y1, y2) });
  };
  const paint = (stroke) => {
    for (const s of path) {
      if (s.length === 2) { if (stroke) addLine(s[0], s[1]); continue; }
      const xs = s.map((q) => q[0]), ys = s.map((q) => q[1]);
      const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
      // Many programs draw rules as very thin filled boxes.
      if (y2 - y1 < 2.5) addLine([x1, (y1 + y2) / 2], [x2, (y1 + y2) / 2]);
      else if (x2 - x1 < 2.5) addLine([(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2]);
      else if (stroke) { addLine([x1, y1], [x2, y1]); addLine([x1, y2], [x2, y2]); addLine([x1, y1], [x1, y2]); addLine([x2, y1], [x2, y2]); }
    }
    path = [];
  };
  const strokes = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const fills = new Set([OPS.fill, OPS.eoFill]);
  fnArray.forEach((fn, i) => {
    const a = argsArray[i];
    if (fn === OPS.beginAnnotation) { skip++; return; }
    if (fn === OPS.endAnnotation) { skip--; return; }
    if (skip > 0) return;
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a[0]) ctm = Util.transform(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.constructPath) {
      const [ops, c] = a;
      let j = 0, cur = null, start = null, poly = null;
      const flush = () => { // only straight, axis-aligned pieces matter here
        if (!poly) return;
        const box = poly.length >= 4 && poly.every((q, n) => { const r = poly[(n + 1) % poly.length]; return Math.abs(q[0] - r[0]) < 0.8 || Math.abs(q[1] - r[1]) < 0.8; });
        if (box) path.push(poly); else for (let n = 1; n < poly.length; n++) path.push([poly[n - 1], poly[n]]);
        poly = null;
      };
      for (const op of ops) {
        if (op === OPS.rectangle) { const [x, y, w, hh] = [c[j++], c[j++], c[j++], c[j++]]; path.push([pt(x, y), pt(x + w, y), pt(x + w, y + hh), pt(x, y + hh)]); }
        else if (op === OPS.moveTo) { flush(); cur = start = pt(c[j++], c[j++]); poly = [cur]; }
        else if (op === OPS.lineTo) { cur = pt(c[j++], c[j++]); (poly ||= [cur]).push(cur); }
        else if (op === OPS.closePath) { if (poly && poly.length === 2) poly.push(start); flush(); }
        else { j += op === OPS.curveTo ? 6 : 4; if (poly?.length > 1) flush(); poly = null; }
      }
      flush();
    } else if (strokes.has(fn)) paint(true);
    else if (fills.has(fn)) paint(false);
    else if (fn === OPS.endPath) path = [];
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const o = pt(0, 0), u = pt(1, 0), t = pt(0, 1);
      const w = Math.hypot(u[0] - o[0], u[1] - o[1]), hgt = Math.hypot(t[0] - o[0], t[1] - o[1]);
      const [cx, cy] = pt(0.5, 0.5);
      let rot = (Math.atan2(u[1] - o[1], u[0] - o[0]) * 180) / Math.PI;
      const quarter = Math.round(rot / 90);
      const px = fn === OPS.paintImageXObject ? a[1] : a[0].width;
      let box = { x: cx - w / 2, y: cy - hgt / 2, w, h: hgt, rot, density: px / w };
      // Upright and quarter-turned pictures are lifted just as they appear.
      if (Math.abs(rot - quarter * 90) < 0.5) box = { ...bounds({ ...box, rot: quarter * 90 }), rot: 0, density: px / w };
      if (box.w > 8 && box.h > 8) images.push(box);
    }
  });
  return { images: joinStrips(images).filter((i) => overlaps(bounds(i), { x: 0, y: 0, w: page.w, h: page.h })), lines };
}

/** Some programs cut one picture into many strips; put them back together. */
function joinStrips(list) {
  const out = [];
  for (const i of list) {
    const m = out.find((o) => !o.rot && !i.rot && ((Math.abs(o.x - i.x) < 1 && Math.abs(o.w - i.w) < 1 && Math.abs(o.y + o.h - i.y) < 1) || (Math.abs(o.y - i.y) < 1 && Math.abs(o.h - i.h) < 1 && Math.abs(o.x + o.w - i.x) < 1)));
    if (!m) { out.push({ ...i }); continue; }
    const x = Math.min(m.x, i.x), y = Math.min(m.y, i.y);
    m.w = Math.max(m.x + m.w, i.x + i.w) - x; m.h = Math.max(m.y + m.h, i.y + i.h) - y; m.x = x; m.y = y;
  }
  return out;
}

/** Is this part of the original already hidden by something the user edited? */
const holds = (i, box) => { const b = bounds(i); return b.x <= box.x + 2 && b.y <= box.y + 2 && b.x + b.w >= box.x + box.w - 2 && b.y + b.h >= box.y + box.h - 2; };
const isCovered = (page, box) => page.items.some((i) => i.type === 'whiteout' && !i.rot && holds(i, box));
/** The same for recognised words, which may be read off a picture lying on top of a cover. */
const isWordCovered = (page, box) => [...page.items].reverse().find((i) => (i.type === 'whiteout' || i.type === 'image') && holds(i, box))?.type === 'whiteout';

/* ---------- the page as it looks now ---------- */
/** The original page plus any pictures and covers added since. */
async function paintFlat(page, scale) {
  const canvas = h('canvas');
  await paintPage(page, canvas, scale, { forms: true });
  const g = canvas.getContext('2d');
  for (const it of page.items.filter((i) => i.type === 'image' || i.type === 'whiteout')) {
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.translate(it.x + it.w / 2, it.y + it.h / 2); g.rotate(((it.rot || 0) * Math.PI) / 180);
    g.globalAlpha = it.opacity ?? 1;
    if (it.type === 'whiteout') { g.fillStyle = it.fill; g.fillRect(-it.w / 2, -it.h / 2, it.w, it.h); continue; }
    const img = new Image(), c = it.crop || { x: 0, y: 0, w: 1, h: 1 }, a = App.assets.get(it.asset);
    img.src = a.url;
    await img.decode();
    const iw = img.naturalWidth || a.w, ih = img.naturalHeight || a.h;
    g.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
    g.drawImage(img, c.x * iw, c.y * ih, c.w * iw, c.h * ih, -it.w / 2, -it.h / 2, it.w, it.h);
  }
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1;
  return canvas;
}
/** Where to read colours from: the view's own canvas unless pictures were added. */
const lookCanvas = (page, v) => (v.canvas.width && !page.items.some((i) => i.type === 'image' || i.type === 'whiteout') ? v.canvas : paintFlat(page, 2));

/* ---------- pictures inside a picture ---------- */
/** A screenshot or scan is one flat picture. This finds the illustrations, photos
    and boxes within it by looking for shapes that stand apart from the background. */
async function picturesInside(page, pictures) {
  const big = pictures.filter((i) => !i.rot && i.w > 120 && i.h > 120);
  if (!big.length) return [];
  const S = 2, CELL = 2, NEAR = 2; // pixels per point, points per cell, cells that still count as touching
  const canvas = await paintFlat(page, S), found = [];
  for (const pic of big) {
    const x0 = Math.max(0, Math.ceil(pic.x + 1)), y0 = Math.max(0, Math.ceil(pic.y + 1));
    const cols = Math.floor((Math.min(page.w, pic.x + pic.w - 1) - x0) / CELL), rows = Math.floor((Math.min(page.h, pic.y + pic.h - 1) - y0) / CELL);
    if (cols < 20 || rows < 20) continue;
    const W = cols * CELL * S, d = canvas.getContext('2d').getImageData(x0 * S, y0 * S, W, rows * CELL * S).data;
    const counts = new Map();
    for (let i = 0; i < d.length; i += 28) { const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3); counts.set(k, (counts.get(k) || 0) + 1); }
    const key = [...counts].sort((a, b) => b[1] - a[1])[0][0], sum = [0, 0, 0, 0];
    for (let i = 0; i < d.length; i += 28) if ((((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)) === key) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; sum[3]++; }
    const bg = sum.slice(0, 3).map((v) => v / sum[3]);
    const cells = new Uint8Array(cols * rows);
    let filled = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      let on = false;
      for (let y = 0; y < CELL * S && !on; y++) for (let x = 0; x < CELL * S && !on; x++) {
        const i = ((r * CELL * S + y) * W + c * CELL * S + x) * 4;
        on = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 24;
      }
      if (on) { cells[r * cols + c] = 1; filled++; }
    }
    if (filled > cols * rows * 0.6) continue; // a photo, not a page
    pic.flat = true;
    for (let s = 0; s < cells.length; s++) {
      if (cells[s] !== 1) continue;
      const queue = [s], lines = new Set();
      let a = cols, b = 0, t = rows, e = 0;
      cells[s] = 2;
      while (queue.length) {
        const q = queue.pop(), c = q % cols, r = (q - c) / cols;
        a = Math.min(a, c); b = Math.max(b, c); t = Math.min(t, r); e = Math.max(e, r); lines.add(r);
        for (let y = Math.max(0, r - NEAR); y <= Math.min(rows - 1, r + NEAR); y++) for (let x = Math.max(0, c - NEAR); x <= Math.min(cols - 1, c + NEAR); x++) {
          if (cells[y * cols + x] === 1) { cells[y * cols + x] = 2; queue.push(y * cols + x); }
        }
      }
      // Lines of writing are short with gaps between them; pictures are taller without a break.
      let run = 0, tallest = 0;
      for (let r = t; r <= e; r++) { run = lines.has(r) ? run + 1 : 0; tallest = Math.max(tallest, run); }
      const box = { x: x0 + a * CELL - 1, y: y0 + t * CELL - 1, w: (b - a + 1) * CELL + 2, h: (e - t + 1) * CELL + 2, rot: 0, density: pic.density, inside: true };
      if (tallest * CELL >= 20 && box.w >= 18 && box.w * box.h < pic.w * pic.h * 0.85) found.push(box);
    }
  }
  return found.sort((a, b) => b.w * b.h - a.w * a.h); // smallest last, so it is on top
}
/** Pictures that can be picked up: in the original page, or added and still flat. */
async function pagePictures(page, words) {
  const { images } = await pageGraphics(page);
  const whole = images.filter((i) => !isCovered(page, bounds(i))).map((i) => ({ ...i, flat: false }));
  const added = page.items.filter((i) => i.type === 'image' && !i.rot).map((i) => ({ item: i.id, x: i.x, y: i.y, w: i.w, h: i.h, rot: 0, density: (App.assets.get(i.asset).w * (i.crop?.w || 1)) / i.w }));
  const inside = (await picturesInside(page, [...whole, ...added])).filter((b) => !words.some((w) => overlaps(w, b) && w.w * w.h > b.w * b.h * 0.6)
    && !added.some((i) => holds(b, i) && i.w * i.h > b.w * b.h * 0.6)); // already a picture of its own
  return { whole, added, inside };
}

/* ---------- reading the words in flat pictures ---------- */
/** Recognised words only count while the pictures they were read from stay put. */
const pictureLayout = (page) => JSON.stringify([page.rot, page.items.filter((i) => i.type === 'image' && i.w > 120 && i.h > 120).map((i) => [i.asset, i.x, i.y, i.w, i.h, i.rot || 0, i.crop, i.flipX, i.flipY])]);
const ocrWords = (page) => (page.ocr && page.ocrFor === pictureLayout(page) ? App.assets.get(page.ocr).words : []);
function setOcr(page, words) {
  page.ocr = words.length ? uid() : null;
  if (page.ocr) App.assets.set(page.ocr, { words });
  page.ocrFor = pictureLayout(page);
}

/** Reads screenshots and scans in the background while "Edit PDF" is on. */
const AutoRead = {
  done: new Map(), queue: Promise.resolve(), worker: null, busy: 0,
  key: (page) => `${page.id}|${page.src}|${pictureLayout(page)}`,
  /** 'ready' when there is nothing (more) to read, otherwise 'reading'. */
  check(page, flats, runs) {
    const key = this.key(page);
    // A caption typed over a picture is fine; a scan that already carries its text is not read again.
    const todo = flats.filter((f) => runs.filter((r) => overlaps(r, f)).reduce((n, r) => n + r.str.trim().length, 0) < 60);
    if (!todo.length || ocrWords(page).some((w) => !w.rot)) return 'ready';
    const known = this.done.get(key);
    if (Array.isArray(known)) {
      if (!known.length || known.length < ocrWords(page).length / 2) return 'ready';
      setOcr(page, known); // read before, for example ahead of an undo
      return 'ready';
    }
    if (known !== 'reading') { this.done.set(key, 'reading'); this.queue = this.queue.then(() => this.read(page.id, key, todo, runs)); }
    return 'reading';
  },
  async read(id, key, flats, runs) {
    const page = App.doc?.pages.find((p) => p.id === id);
    if (App.tool !== 'edit' || !page || this.key(page) !== key) { this.done.delete(key); return; }
    clearTimeout(this.stop);
    $('#reading').hidden = false;
    let words = [];
    try {
      this.worker ||= await startOcr();
      words = (await recognisePage(this.worker.worker, page)).filter((w) => {
        const mid = { x: w.x + w.w / 2, y: w.y + w.h / 2, w: 0, h: 0 };
        return flats.some((f) => overlaps(mid, f)) && !runs.some((r) => overlaps(mid, r));
      });
    } catch (e) { console.warn('Reading failed', e); toast('The words in this picture could not be read.', 'error'); }
    $('#reading').hidden = true;
    this.done.set(key, words);
    this.stop = setTimeout(() => { this.worker?.end(); this.worker = null; }, 60000); // it uses a lot of memory
    if (App.doc?.pages.includes(page) || pageById(id)) { Viewer.views.get(id).textFor = null; refresh(); }
  },
};

/* ---------- words ---------- */
/** Single words with their boxes, from the page text and from recognised scans. */
async function pageWords(page) {
  const out = [];
  let font = () => null;
  if (page.src) {
    const p = await App.sources.get(page.src).pdf.getPage(page.idx + 1);
    font = (n) => { try { return p.commonObjs.get(n); } catch { return null; } };
  }
  for (const r of await pageRuns(page).catch(() => [])) {
    if (r.rot) continue;
    const f = font(r.fontName), name = `${f?.name || ''} ${r.family}`.toLowerCase();
    const bold = !!f?.bold || !!f?.black || /bold|black|heavy/.test(name);
    const face = /cour|mono|consol/.test(name) ? 'mono' : /times|serif|roman|georgia|garamond|cambria|minion|cmr/.test(name.replace('sans-serif', '')) ? 'serif' : 'sans';
    for (const m of r.str.matchAll(/\S+/g)) {
      const [x1, x2] = runSpan(r, m.index, m.index + m[0].length);
      out.push({ str: m[0], x: r.x + x1, y: r.y, w: x2 - x1, h: r.h, size: r.size, base: r.base, bold, face });
    }
  }
  for (const w of ocrWords(page)) if (!w.rot && !isWordCovered(page, w)) out.push({ ocr: true, str: w.t, x: w.x, y: w.y, w: w.w, h: w.h, size: w.h * 0.85, base: w.base ?? w.y + w.h * 0.8, bold: false, face: 'sans' });
  return out;
}
/** Words in reading order, grouped into lines. */
function wordLines(words) {
  const lines = [];
  for (const w of [...words].sort((a, b) => a.base - b.base || a.x - b.x)) {
    const l = lines[lines.length - 1];
    if (l && Math.abs(l.base - w.base) < Math.min(l.size, w.size) * 0.45) l.words.push(w); else lines.push({ base: w.base, size: w.size, words: [w] });
  }
  for (const l of lines) l.words.sort((a, b) => a.x - b.x);
  return lines;
}
/** Pieces of one word drawn separately are joined without a space. */
const lineText = (words) => words.reduce((s, w, i) => s + (i && w.x - (words[i - 1].x + words[i - 1].w) > w.size * 0.12 ? ' ' : '') + w.str, '');
const cellText = (words) => wordLines(words).map((l) => lineText(l.words)).join(' ');

/* ---------- finding tables ---------- */
/** Grids made of crossing lines: [{xs, ys, x, y, w, h, vs, hs}] */
function findGrids(lines) {
  const merge = (dir) => {
    const out = [];
    for (const l of lines.filter((q) => q.dir === dir).sort((a, b) => a.at - b.at || a.a - b.a)) {
      const m = out.find((o) => Math.abs(o.at - l.at) < 1.6 && l.a <= o.b + 3 && l.b >= o.a - 3);
      if (m) { m.a = Math.min(m.a, l.a); m.b = Math.max(m.b, l.b); } else out.push({ ...l });
    }
    return out;
  };
  const hs = merge('h'), vs = merge('v'), all = [...hs, ...vs], group = all.map((_, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  hs.forEach((a, i) => vs.forEach((b, k) => {
    if (b.at > a.a - 3 && b.at < a.b + 3 && a.at > b.a - 3 && a.at < b.b + 3) group[root(i)] = root(hs.length + k);
  }));
  const stops = (list) => list.sort((a, b) => a - b).reduce((o, v) => { if (!o.length || v - o[o.length - 1] > 5) o.push(v); return o; }, []);
  const grids = [];
  for (const id of new Set(all.map((_, i) => root(i)))) {
    const h1 = hs.filter((_, i) => root(i) === id), v1 = vs.filter((_, i) => root(hs.length + i) === id);
    if (h1.length < 2 || !v1.length) continue;
    // Tables without side borders: the horizontal rules show where they end.
    const xs = stops([...v1.map((v) => v.at), Math.min(...h1.map((q) => q.a)), Math.max(...h1.map((q) => q.b))]);
    const ys = stops([...h1.map((q) => q.at), Math.min(...v1.map((q) => q.a)), Math.max(...v1.map((q) => q.b))]);
    if (xs.length < 3 || ys.length < 3) continue;
    grids.push({ xs, ys, vs: v1, hs: h1, x: xs[0], y: ys[0], w: xs[xs.length - 1] - xs[0], h: ys[ys.length - 1] - ys[0] });
  }
  return grids;
}

/** Sorts words into the cells of a ruled grid. Merged cells keep their text in the first one. */
function fillGrid(grid, words) {
  const { xs, ys, vs, hs } = grid, rows = ys.length - 1, cols = xs.length - 1;
  const lead = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_q, c) => [r, c]));
  const has = (list, at, mid) => list.some((l) => Math.abs(l.at - at) < 4 && l.a <= mid + 1 && l.b >= mid - 1);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (c && !has(vs, xs[c], (ys[r] + ys[r + 1]) / 2)) lead[r][c] = lead[r][c - 1];
    else if (r && !has(hs, ys[r], (xs[c] + xs[c + 1]) / 2)) lead[r][c] = lead[r - 1][c];
  }
  const cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => []));
  for (const w of words) {
    const x = w.x + w.w / 2, y = w.base - w.size * 0.3;
    const c = xs.findIndex((v, i) => i < cols && x >= v && x < xs[i + 1]), r = ys.findIndex((v, i) => i < rows && y >= v && y < ys[i + 1]);
    if (c >= 0 && r >= 0) { const [a, b] = lead[r][c]; cells[a][b].push(w); }
  }
  return cells;
}

/** Ruled tables on the page that nobody has edited yet. */
async function findTables(page) {
  const { lines } = await pageGraphics(page);
  const words = await pageWords(page);
  return findGrids(lines).map((g) => ({ ...g, cells: fillGrid(g, words), ruled: true }))
    .filter((t) => t.cells.flat().filter((c) => c.length).length >= 2 && !isCovered(page, t))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Works out rows and columns from the spacing of the words inside an area. */
async function tableInArea(page, area) {
  const best = (await findTables(page)).find((t) => {
    const w = Math.min(t.x + t.w, area.x + area.w) - Math.max(t.x, area.x), hh = Math.min(t.y + t.h, area.y + area.h) - Math.max(t.y, area.y);
    return w > 0 && hh > 0 && (w * hh) / Math.min(t.w * t.h, area.w * area.h) > 0.5;
  });
  if (best) return best;
  const words = (await pageWords(page)).filter((w) => { const x = w.x + w.w / 2, y = w.y + w.h / 2; return x > area.x && x < area.x + area.w && y > area.y && y < area.y + area.h && (w.ocr || !isCovered(page, w)); });
  if (!words.length) throw new Error('There is no text in that area. For a scan, run Recognise text first.');
  const rows = wordLines(words);
  const size = rows.map((r) => r.size).sort((a, b) => a - b)[rows.length >> 1];
  // A column gap is a vertical band that (almost) no line writes in.
  const x0 = Math.min(...words.map((w) => w.x)), x1 = Math.max(...words.map((w) => w.x + w.w));
  const n = Math.ceil((x1 - x0) * 2) + 1, used = new Uint16Array(n), allow = Math.floor(rows.length * 0.1);
  for (const r of rows) {
    const mark = new Uint8Array(n);
    for (const w of r.words) mark.fill(1, Math.max(0, Math.floor((w.x - x0) * 2)), Math.ceil((w.x + w.w - x0) * 2));
    mark.forEach((m, i) => { used[i] += m; });
  }
  const extents = [];
  let from = 0, gap = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && used[i] <= allow) { gap++; continue; }
    if (i === n || gap / 2 >= Math.max(4, size * 0.55)) { if (i - gap > from) extents.push([x0 + from / 2, x0 + (i - gap) / 2]); from = i; }
    gap = 0;
  }
  if (extents.length < 2) throw new Error('No columns were found there. Drag closely around the table and try again.');
  const colOf = (w) => { const m = w.x + w.w / 2; let c = 0; extents.forEach((e, i) => { if (i && m > (extents[i - 1][1] + e[0]) / 2) c = i; }); return c; };
  const cells = rows.map((r) => { const row = extents.map(() => []); r.words.forEach((w) => row[colOf(w)].push(w)); return row; });
  const right = extents.map((e, c) => columnAlign(cells, c, e[0], e[1]) === 'right');
  const xs = [x0 - 3, ...extents.slice(1).map((e, i) => (right[i] && !right[i + 1] ? (extents[i][1] + e[0]) / 2 : right[i] ? Math.min(extents[i][1] + 3, e[0]) : Math.max(e[0] - 3, extents[i][1]))), x1 + 3];
  const top = (r) => Math.min(...r.words.map((w) => w.y)), bot = (r) => Math.max(...r.words.map((w) => w.y + w.h));
  const ys = [top(rows[0]) - 1, ...rows.slice(1).map((r, i) => (bot(rows[i]) + top(r)) / 2), bot(rows[rows.length - 1]) + 1];
  const rules = (await pageGraphics(page)).lines.filter((l) => l.dir === 'h' && l.at > ys[0] - 6 && l.at < ys[ys.length - 1] + 6 && l.b - l.a > (x1 - x0) * 0.6);
  return { xs, ys, cells, x: xs[0], y: ys[0], w: xs[xs.length - 1] - xs[0], h: ys[ys.length - 1] - ys[0], ruled: false, rowRules: rules.length >= rows.length * 0.6 };
}

function columnAlign(cells, c, left, right) {
  const body = cells.slice(cells.length > 2 ? 1 : 0).map((r) => r[c]).filter((w) => w.length);
  if (!body.length) return 'left';
  const L = body.map((ws) => Math.min(...ws.map((w) => w.x)) - left), R = body.map((ws) => right - Math.max(...ws.map((w) => w.x + w.w)));
  const spread = (a) => Math.max(...a) - Math.min(...a);
  if (body.length === 1 || (spread(L) < 1.5 && spread(R) < 1.5)) return L[0] > 8 && Math.abs(L[0] - R[0]) < 3 ? 'center' : R[0] + 2 < L[0] ? 'right' : 'left';
  const M = L.map((v, i) => (v - R[i]) / 2);
  const s = { left: spread(L), right: spread(R) - 1, center: spread(M) + 1 };
  return s.right < s.left && s.right <= s.center ? 'right' : s.center < s.left ? 'center' : 'left';
}

/* ---------- making them editable ---------- */
const cellPlain = (t) => t.cells.map((r) => r.map(cellText));

function tableItem(page, canvas, t) {
  const words = t.cells.flat(2), sizes = words.map((w) => w.size).sort((a, b) => a - b);
  const cols = t.xs.slice(1).map((x, i) => (x - t.xs[i]) / t.w), heights = t.ys.slice(1).map((y, i) => y - t.ys[i]);
  const it = newTable(t.cells.length, cols.length, t.w);
  const sample = (r) => sampleColours(canvas, page, { x: t.xs[0] + 1.5, y: t.ys[r] + 1.5, w: t.w - 3, h: Math.max(1, heights[r] - 3) });
  const paper = surroundColour(canvas, page, t);
  const face = words.filter((w) => w.face === 'serif').length > words.length / 2 ? 'serif' : words.filter((w) => w.face === 'mono').length > words.length / 2 ? 'mono' : 'sans';
  const looks = t.cells.map((row, r) => { const all = row.flat(), c = sample(r); return { ...c, bold: all.length > 0 && all.every((w) => w.bold) }; });
  const body = looks[Math.min(1, looks.length - 1)];
  const header = looks.length > 1 && (looks[0].bold || looks[0].bg !== body.bg);
  const inset = words.length ? Math.min(...t.cells.flatMap((row) => row.map((ws, c) => (ws.length ? Math.min(Math.min(...ws.map((w) => w.x)) - t.xs[c], t.xs[c + 1] - Math.max(...ws.map((w) => w.x + w.w))) : 99)))) : 3;
  Object.assign(it, {
    x: t.x, y: t.y, cells: cellPlain(t), cols, font: face, size: Math.round((sizes[sizes.length >> 1] || 10) * 10) / 10,
    header, headerBg: looks[0].bg, headerColor: looks[0].fg, color: body.fg, pad: clamp(Math.round(inset * 2) / 2, 1, 6), vpad: 0.5, valign: 'middle',
    rowOpts: looks.map((l, r) => ({ h: heights[r], ...(r && l.bg !== paper ? { bg: l.bg } : {}), ...(r && l.bold ? { bold: true } : {}) })),
    colAlign: cols.map((_, c) => columnAlign(t.cells, c, t.xs[c], t.xs[c + 1])),
    rules: t.rowRules ? 'rows' : 'all', strokeW: t.ruled || t.rowRules ? 0.75 : 0,
    stroke: t.ruled ? lineColour(canvas, page, t, paper) : '#8b949d',
  });
  it.rowH = 8;
  it.lh = clamp(Math.min(...heights) / it.size - 0.1, 1, CELL_LH);
  // The replacement font can be a little wider: shrink rather than wrap a line that used to fit.
  const single = t.cells.map((r) => r.map((ws) => wordLines(ws).length <= 1));
  const wraps = () => layoutTable(it).rows.some((row, r) => row.cells.some((l, c) => single[r][c] && l.length > 1));
  const min = it.size * 0.8;
  while (it.size > min && wraps()) it.size = Math.round((it.size - 0.2) * 10) / 10;
  return fitItem(it);
}

/** Colour of the grid lines, read along the last row, away from any coloured header. */
function lineColour(canvas, page, t, paper) {
  const n = t.ys.length, y = t.ys[n - 2], hh = t.ys[n - 1] - y, rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), p = rgb(paper);
  const strips = [{ x: t.xs[0] - 1.5, y: y + 3, w: 3, h: Math.max(1, hh - 6) }, { x: t.xs[0] + 3, y: t.ys[n - 1] - 1.5, w: Math.max(1, t.xs[1] - t.xs[0] - 6), h: 3 }];
  const far = strips.flatMap((s) => { const c = sampleColours(canvas, page, s, true); return [c.bg, c.fg]; }).map((c) => [Math.hypot(...rgb(c).map((v, i) => v - p[i])), c]).sort((a, b) => b[0] - a[0])[0];
  return far[0] > 25 ? far[1] : '#8b949d';
}

/** The most common colour just outside a box. */
function surroundColour(canvas, page, b) {
  if (!canvas.width) return '#ffffff';
  const ring = [[b.x - 4, b.y - 4, b.w + 8, 3], [b.x - 4, b.y + b.h + 1, b.w + 8, 3], [b.x - 4, b.y, 3, b.h], [b.x + b.w + 1, b.y, 3, b.h]];
  const votes = {};
  for (const [x, y, w, hh] of ring) {
    const x1 = clamp(x, 0, page.w), y1 = clamp(y, 0, page.h), x2 = clamp(x + w, 0, page.w), y2 = clamp(y + hh, 0, page.h);
    if (x2 - x1 < 1 || y2 - y1 < 1) continue;
    const { bg } = sampleColours(canvas, page, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    votes[bg] = (votes[bg] || 0) + (x2 - x1) * (y2 - y1);
  }
  return Object.entries(votes).sort((a, b2) => b2[1] - a[1])[0]?.[0] || '#ffffff';
}
const cover = (b, fill, grow = 1) => ({ id: uid(), type: 'whiteout', x: b.x - grow, y: b.y - grow, w: b.w + grow * 2, h: b.h + grow * 2, rot: b.rot || 0, opacity: 1, fill });

async function liftTable(page, v, t, at = null) {
  const canvas = await lookCanvas(page, v), it = tableItem(page, canvas, t);
  const pictures = (await pageGraphics(page)).images.filter((i) => overlaps(bounds(i), t) && i.w * i.h < t.w * t.h);
  setTool('select');
  App.selected = it.id;
  change(() => page.items.push(cover(t, surroundColour(canvas, page, t)), it));
  if (pictures.length) toast('Pictures inside the table are covered. Undo brings them back.');
  if (at) {
    const c = t.xs.findIndex((x, i) => at[0] >= x && at[0] < (t.xs[i + 1] ?? Infinity)), r = t.ys.findIndex((y, i) => at[1] >= y && at[1] < (t.ys[i + 1] ?? Infinity));
    startCellEdit(page, it, clamp(r, 0, it.cells.length - 1), clamp(c, 0, it.cols.length - 1));
  }
}
async function liftArea(page, v, area, kind) {
  if (kind === 'picture') {
    const under = [...(await pageGraphics(page)).images, ...page.items.filter((i) => i.type === 'image').map((i) => ({ ...i, density: App.assets.get(i.asset).w / i.w }))].filter((i) => overlaps(bounds(i), area));
    return liftImage(page, v, { ...area, rot: 0, inside: true, density: Math.max(3, ...under.map((i) => i.density)) });
  }
  try { await liftTable(page, v, await tableInArea(page, area)); } catch (e) { toast(e.message, 'error'); }
}

/** Copies a picture off the page as it appears, at its own resolution. */
async function liftImage(page, v, box) {
  await attempt('Getting the picture…', async () => {
    const scale = Math.min(clamp(box.density, 2, 8), 6000 / Math.max(page.w, page.h));
    // An original picture goes underneath anything already changed; a part of one is taken as it looks now.
    const full = box.inside ? await paintFlat(page, scale) : h('canvas');
    if (!box.inside) await paintPage(page, full, scale, { forms: true });
    const vis = box.rot ? box : (() => { const x = Math.max(0, box.x), y = Math.max(0, box.y); return { x, y, w: Math.min(page.w, box.x + box.w) - x, h: Math.min(page.h, box.y + box.h) - y, rot: 0 }; })();
    const c = h('canvas', { width: Math.max(1, Math.round(vis.w * scale)), height: Math.max(1, Math.round(vis.h * scale)) }), g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate((-vis.rot * Math.PI) / 180);
    g.drawImage(full, -(vis.x + vis.w / 2) * scale, -(vis.y + vis.h / 2) * scale);
    const png = await canvasBlob(c), jpg = await canvasBlob(c, 'image/jpeg', 0.95);
    const asset = await addImageAsset(png.size > 200000 && png.size > jpg.size * 1.6 ? jpg : png); // photos stay small, logos stay sharp
    const it = { id: uid(), type: 'image', asset, x: vis.x, y: vis.y, w: vis.w, h: vis.h, rot: Math.round(((vis.rot + 360) % 360) * 10) / 10, opacity: 1 };
    const words = ocrWords(page);
    setTool('select');
    App.selected = it.id;
    change(() => {
      const pair = [cover(vis, surroundColour(full, page, bounds(vis)), vis.rot ? 1.5 : 0.6), it];
      if (box.inside) { // edited words on top of it stay on top
        const above = page.items.filter((i) => i.type !== 'image' && i.type !== 'whiteout' && overlaps(bounds(i), bounds(vis)));
        page.items = [...page.items.filter((i) => !above.includes(i)), ...pair, ...above];
      } else page.items.unshift(...pair);
      if (words.length) page.ocrFor = pictureLayout(page);
    });
  });
}
