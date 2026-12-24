/* Things you add to a page: how they are measured, laid out and shown.
   export.js draws the same layouts into the PDF, so both must agree. */
'use strict';

const CSS_FONT = {
  sans: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  serif: '"Times New Roman", Times, "Liberation Serif", serif',
  mono: '"Courier New", Courier, "Liberation Mono", monospace',
};
// Ascent and descent of the fonts above, used to place baselines.
const FONT_METRICS = { sans: [0.905, 0.212], serif: [0.891, 0.216], mono: [0.833, 0.3] };
const PDF_FONT = {
  sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
const pdfFontName = (o) => PDFLib.StandardFonts[PDF_FONT[o.font || 'sans'][(o.bold ? 1 : 0) + (o.italic ? 2 : 0)]];
const cssFont = (o, size = o.size) => `${o.italic ? 'italic ' : ''}${o.bold ? '700 ' : ''}${size}px ${CSS_FONT[o.font || 'sans']}`;

const measureCtx = document.createElement('canvas').getContext('2d');
const Metrics = {
  fonts: {}, widths: new Map(),
  async init() {
    const doc = await PDFLib.PDFDocument.create();
    for (const n of Object.values(PDF_FONT).flat()) {
      const name = PDFLib.StandardFonts[n];
      this.fonts[name] = await doc.embedFont(name);
    }
    this.basic = new Set(this.fonts[PDFLib.StandardFonts.Helvetica].getCharacterSet());
  },
  /** Can the fonts built into every PDF reader show this? (pdf-lib would write "?" otherwise.) */
  encodable(s) { return [...s].every((c) => this.basic.has(c.codePointAt(0))); },
  /** Width of one character at size 1. Falls back to the browser's own fonts. */
  char(ch, o) {
    const name = pdfFontName(o), key = name + ch;
    let w = this.widths.get(key);
    if (w === undefined) {
      if (this.encodable(ch)) w = this.fonts[name].widthOfTextAtSize(ch, 1);
      else {
        measureCtx.font = cssFont(o, 100);
        w = measureCtx.measureText(ch).width / 100;
      }
      this.widths.set(key, w);
    }
    return w;
  },
  width(s, o) { let w = 0; for (const ch of s) w += this.char(ch, o); return w * o.size; },
};

/** Greedy word wrap. Returns the lines as strings. */
function wrapText(text, o, maxW) {
  const lines = [];
  for (const para of String(text).replace(/\r/g, '').replace(/\t/g, '    ').split('\n')) {
    let line = '';
    for (let word of para.split(/(?<=\s)/)) {
      if (Metrics.width((line + word).trimEnd(), o) <= maxW) { line += word; continue; }
      if (line) { lines.push(line.trimEnd()); line = ''; }
      while (word.length > 1 && Metrics.width(word.trimEnd(), o) > maxW) {
        const chars = [...word];
        let n = 1;
        while (n < chars.length && Metrics.width(chars.slice(0, n + 1).join(''), o) <= maxW) n++;
        lines.push(chars.slice(0, n).join(''));
        word = chars.slice(n).join('');
      }
      line = word;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

const TEXT_PAD = 2, CELL_PAD = 5, CELL_LH = 1.25;
function layoutText(it) {
  const lines = wrapText(it.text, it, Math.max(4, it.w - TEXT_PAD * 2) + 0.01);
  return { lines, lineH: it.size * it.lh, h: lines.length * it.size * it.lh + TEXT_PAD * 2 };
}

const tableLine = (it) => it.size * (it.lh || CELL_LH);
const tableAlign = (it, c) => it.colAlign?.[c] || it.align;
function layoutTable(it) {
  const colW = it.cols.map((c) => c * it.w);
  const pad = it.pad ?? CELL_PAD, vpad = it.vpad ?? pad, lineH = tableLine(it);
  const rows = it.cells.map((row, r) => {
    const head = it.header && r === 0, own = it.rowOpts?.[r] || {};
    const style = { font: it.font, size: it.size, bold: head || !!own.bold, color: (head && it.headerColor) || it.color };
    const cells = row.map((t, c) => wrapText(t, style, Math.max(4, colW[c] - pad * 2) + 0.01));
    const h = Math.max(own.h ?? it.rowH, Math.max(...cells.map((l) => l.length)) * lineH + vpad * 2);
    const tops = cells.map((l) => (it.valign === 'middle' ? (h - l.length * lineH) / 2 : vpad)); // where each cell's text starts
    return { cells, h, style, tops };
  });
  return { colW, rows, h: rows.reduce((s, r) => s + r.h, 0) };
}

function newTable(rows, cols, w) {
  return {
    id: uid(), type: 'table', x: 0, y: 0, w, h: 0, rot: 0, opacity: 1,
    cells: Array.from({ length: rows }, () => Array(cols).fill('')), cols: Array(cols).fill(1 / cols),
    rowH: 24, header: true, zebra: false, font: 'sans', size: 11, align: 'left',
    color: '#111418', headerBg: '#e6eaee', stroke: '#8b949d', strokeW: 0.75, bg: null,
  };
}

/* ---------- geometry ---------- */
const rotVec = (x, y, deg) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
};
/** Resize while keeping the side opposite to (hx, hy) still, even when rotated. */
function setSize(it, w, hgt, hx = 1, hy = 1) {
  const [dx, dy] = rotVec(((w - it.w) * hx) / 2, ((hgt - it.h) * hy) / 2, it.rot || 0);
  const cx = it.x + it.w / 2 + dx, cy = it.y + it.h / 2 + dy;
  it.w = w; it.h = hgt; it.x = cx - w / 2; it.y = cy - hgt / 2;
}
/** Text and tables get their height from their content. */
function fitItem(it) {
  if (it.type === 'text') setSize(it, it.w, layoutText(it).h);
  if (it.type === 'table') setSize(it, it.w, layoutTable(it).h);
  return it;
}
/** Bounding box on the page, taking rotation into account. */
function bounds(it) {
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  const a = ((it.rot || 0) * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const w = it.w * c + it.h * s, hgt = it.w * s + it.h * c;
  return { x: cx - w / 2, y: cy - hgt / 2, w, h: hgt };
}
const overlaps = (a, b, pad = 0) =>
  a.x < b.x + b.w + pad && a.x + a.w > b.x - pad && a.y < b.y + b.h + pad && a.y + a.h > b.y - pad;

/** Carry an item along when its page (W by H before) turns 90 degrees clockwise. */
function turnItem(it, W, H) {
  if (it.type === 'line' || it.type === 'arrow') {
    const pts = linePoints(it).map(([x, y]) => [H - y, x]);
    return setLine(it, pts[0], pts[1]);
  }
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  it.x = H - cy - it.w / 2;
  it.y = cx - it.h / 2;
  it.rot = ((it.rot || 0) + 90) % 360;
  return it;
}
const linePoints = (it) => it.pts.map(([x, y]) => [it.x + x * it.w, it.y + y * it.h]);
function setLine(it, [x1, y1], [x2, y2]) {
  it.x = Math.min(x1, x2); it.y = Math.min(y1, y2);
  it.w = Math.abs(x2 - x1); it.h = Math.abs(y2 - y1); it.rot = 0;
  it.pts = [[x1 > x2 ? 1 : 0, y1 > y2 ? 1 : 0], [x1 > x2 ? 0 : 1, y1 > y2 ? 0 : 1]];
  return it;
}
/** Shaft end and head corners of an arrow, in the item's own box. */
function arrowShape(it) {
  const [[ax, ay], [bx, by]] = it.pts.map(([x, y]) => [x * it.w, y * it.h]);
  const len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len;
  const s = Math.min(len, 6 + it.strokeW * 3);
  const base = [bx - ux * s, by - uy * s];
  return { a: [ax, ay], base, head: [[bx, by], [base[0] - uy * s * 0.45, base[1] + ux * s * 0.45], [base[0] + uy * s * 0.45, base[1] - ux * s * 0.45]] };
}
const inkPath = (it) => it.strokes.map((s) => {
  const p = s.map(([x, y]) => [+(x * it.w).toFixed(2), +(y * it.h).toFixed(2)]);
  if (p.length === 1) return `M${p[0]} L${p[0][0] + 0.1},${p[0][1]}`;
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length - 1; i++) d += ` Q${p[i]} ${(p[i][0] + p[i + 1][0]) / 2},${(p[i][1] + p[i + 1][1]) / 2}`;
  return `${d} L${p[p.length - 1]}`;
}).join(' ');

/* ---------- on-screen rendering ---------- */
function itemContent(it) {
  if (it.type === 'text') {
    const { lines, lineH } = layoutText(it);
    return h('div', {
      class: 'txt', style: {
        font: cssFont(it), lineHeight: `${lineH}px`, color: it.color, textAlign: it.align, padding: `${TEXT_PAD}px`,
        background: it.bg || 'none', textDecoration: it.underline ? 'underline' : 'none',
      },
    }, lines.map((l) => h('div', {}, l || '\u200b')));
  }
  if (it.type === 'image') {
    const c = it.crop || { x: 0, y: 0, w: 1, h: 1 };
    return h('div', { class: 'pic', style: { transform: `scale(${it.flipX ? -1 : 1}, ${it.flipY ? -1 : 1})` } },
      h('img', { src: App.assets.get(it.asset).url, alt: '', draggable: false, style: { width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%` } }));
  }
  if (it.type === 'cert') return h('div', { class: 'stamp' }, certParts(it).map((p) => renderItem({ ...p, id: '' })));
  if (it.type === 'table') {
    const { colW, rows } = layoutTable(it);
    const edge = h('div', { class: 'edge', style: { inset: `${-it.strokeW / 2}px`, border: `solid ${it.stroke}`, borderWidth: it.rules === 'rows' ? `${it.strokeW}px 0` : `${it.strokeW}px` } });
    return h('div', { class: 'tbl' }, rows.map((row, r) =>
      h('div', { class: 'tr', style: { height: `${row.h}px`, background: tableRowFill(it, r) || 'none' } }, row.cells.map((lines, c) =>
        h('div', {
          class: 'td', 'data-r': r, 'data-c': c, style: {
            width: `${colW[c]}px`, padding: `${row.tops[c]}px ${it.pad ?? CELL_PAD}px 0`, font: cssFont({ ...row.style }), lineHeight: `${tableLine(it)}px`,
            color: row.style.color, textAlign: tableAlign(it, c),
            boxShadow: `${c && it.rules !== 'rows' ? `inset ${it.strokeW}px 0 ${it.stroke}` : 'none'}${r ? `, inset 0 ${it.strokeW}px ${it.stroke}` : ''}`.replace(/^none, /, ''),
          },
        }, lines.map((l) => h('div', {}, l || '\u200b')))))), edge);
  }
  if (['rect', 'ellipse', 'line', 'arrow', 'ink'].includes(it.type)) {
    const svg = svgEl('svg', { width: Math.max(it.w, 0.01), height: Math.max(it.h, 0.01), overflow: 'visible' });
    const st = { stroke: it.stroke || 'none', 'stroke-width': it.strokeW, fill: it.fill || 'none' };
    if (!it.strokeW) st.stroke = 'none';
    if (it.type === 'rect') svg.append(svgEl('rect', { width: it.w, height: it.h, ...st }));
    if (it.type === 'ellipse') svg.append(svgEl('ellipse', { cx: it.w / 2, cy: it.h / 2, rx: it.w / 2, ry: it.h / 2, ...st }));
    if (it.type === 'ink') svg.append(svgEl('path', { d: inkPath(it), fill: 'none', stroke: it.color, 'stroke-width': it.strokeW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    if (it.type === 'line' || it.type === 'arrow') {
      const { a, base, head } = arrowShape(it);
      const b = it.type === 'arrow' ? base : head[0];
      const hit = svgEl('line', { x1: a[0], y1: a[1], x2: head[0][0], y2: head[0][1], stroke: 'transparent', 'stroke-width': 14 });
      svg.append(hit, svgEl('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: it.stroke, 'stroke-width': it.strokeW }));
      if (it.type === 'arrow') svg.append(svgEl('polygon', { points: head.map((p) => p.join()).join(' '), fill: it.stroke }));
    }
    return svg;
  }
  if (it.type === 'link') return h('span', { class: 'link-tag' }, it.url || (it.page ? `Page ${App.doc.pages.findIndex((p) => p.id === it.page) + 1 || '?'}` : 'Link'));
  return null;
}
const tableRowFill = (it, r) => (it.header && r === 0 ? it.headerBg : it.rowOpts?.[r]?.bg ? it.rowOpts[r].bg : it.zebra && r % 2 === 0 ? '#f4f6f8' : it.bg);

function renderItem(it) {
  const el = h('div', {
    class: `item ${it.type}${App.editing?.id === it.id ? ' hidden' : ''}`, 'data-id': it.id,
    style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px`, transform: it.rot ? `rotate(${it.rot}deg)` : '', opacity: it.opacity ?? 1 },
  });
  if (it.type === 'highlight') el.style.background = it.color;
  if (it.type === 'whiteout') el.style.background = it.fill;
  const c = itemContent(it);
  if (c) el.append(c);
  return el;
}

/* ---------- watermark, headers, footers, page numbers ---------- */
function decorations(page) {
  const s = App.doc.settings, out = [];
  const index = App.doc.pages.indexOf(page), count = App.doc.pages.length;
  const n = s.numbers;
  const last = count + Number(n.start || 1) - 1;
  const fill = (t) => t.replaceAll('{page}', index + Number(n.start || 1)).replaceAll('{pages}', last)
    .replaceAll('{date}', new Date().toLocaleDateString()).replaceAll('{file}', App.doc.name);
  const base = { type: 'text', font: 'sans', lh: 1.3, bg: null, rot: 0, opacity: 1 };
  for (const zone of ['header', 'footer']) {
    for (const align of ['left', 'center', 'right']) {
      const parts = [fill(s[zone][align])];
      if (n.pos === `${zone}-${align}` && !(n.skipFirst && index === 0)) parts.push(fill(n.format));
      const text = parts.filter(Boolean).join('  ');
      if (!text) continue;
      const it = { ...base, id: 'deco', text, align, size: s.hfSize, color: s.hfColor, x: 34, w: page.w - 68, y: 0, h: 0 };
      it.h = layoutText(it).h;
      it.y = zone === 'header' ? 22 : page.h - 22 - it.h;
      out.push(it);
    }
  }
  const wm = s.watermark;
  if (wm.on && wm.text.trim()) {
    const it = { ...base, id: 'deco', text: wm.text, align: 'center', bold: true, size: wm.size, color: wm.color, opacity: wm.opacity, rot: -wm.angle, x: 0, y: 0, w: 0, h: 0 };
    it.w = Math.max(...wm.text.split('\n').map((l) => Metrics.width(l, it))) + 8;
    it.h = layoutText(it).h;
    it.x = (page.w - it.w) / 2; it.y = (page.h - it.h) / 2;
    out.push(it);
  }
  return out;
}
