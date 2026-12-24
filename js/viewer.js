/* The scrolling page view: rendering, selecting, moving, resizing and drawing. */
'use strict';

/** Paints the original PDF page (without added items) onto a canvas. */
async function paintPage(page, canvas, scale, { forms = false } = {}) {
  const w = Math.max(1, Math.round(page.w * scale)), hgt = Math.max(1, Math.round(page.h * scale));
  const buf = h('canvas', { width: w, height: hgt });
  const ctx = buf.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hgt);
  if (page.src) {
    const { p, vp } = await pageViewport(page, scale);
    const mode = pdfjsLib.AnnotationMode;
    await p.render({ canvasContext: ctx, viewport: vp, annotationMode: forms ? mode.ENABLE_FORMS : mode.ENABLE }).promise;
  }
  canvas.width = w; canvas.height = hgt;
  canvas.getContext('2d').drawImage(buf, 0, 0);
}

/* ---------- text already on the page ---------- */
/** Text runs of the original page as displayed: {str, x, y, w, h, size, family, ...}. */
async function pageRuns(page) {
  if (!page.src) return [];
  const src = App.sources.get(page.src), key = `${page.idx}:${page.rot}`;
  if (!src.textCache.has(key)) {
    src.textCache.set(key, (async () => {
      const { p, vp } = await pageViewport(page);
      const tc = await p.getTextContent();
      return tc.items.filter((i) => i.str && i.width).map((i) => {
        const m = pdfjsLib.Util.transform(vp.transform, i.transform);
        const size = Math.hypot(m[2], m[3]), st = tc.styles[i.fontName] || {};
        const angle = Math.round((Math.atan2(m[1], m[0]) * 180) / Math.PI);
        const w = i.width * vp.scale, asc = clamp(st.ascent || 0, 0.95, 1.3), hgt = size * (asc + clamp(-st.descent || 0, 0.27, 0.6)); // generous: redaction relies on it
        // Centre of the run, so angled text gets a correct rotated box too.
        const [cx, cy] = rotVec(w / 2, -size * asc + hgt / 2, angle);
        return { str: i.str, x: m[4] + cx - w / 2, y: m[5] + cy - hgt / 2, w, h: hgt, rot: angle, size, base: m[5], family: st.fontFamily || 'sans-serif', fontName: i.fontName, eol: i.hasEOL };
      }).filter((r) => r.str.trim() || r.w < r.size * 3);
    })());
  }
  return src.textCache.get(key);
}

/** Joins neighbouring runs into lines, keeping where each piece came from. */
function ocrLines(words) {
  const lines = [];
  for (const w of words) {
    const l = lines[lines.length - 1], gap = l && w.x - (l.x + l.w);
    if (l && l.line === w.line && gap < Math.max(l.h, w.h) * 1.1) {
      const y = Math.min(l.y, w.y);
      l.str += ` ${w.str}`; l.w = w.x + w.w - l.x; l.h = Math.max(l.y + l.h, w.y + w.h) - y; l.y = y;
    } else lines.push({ ...w, size: w.h, parts: [{ run: w, at: 0 }] });
  }
  return lines;
}
/** Is this picture a screenshot or scan, with things inside it to edit? */
async function isSheet(page, it) {
  if (it.rot || it.w < 120 || it.h < 120) return false;
  const pic = { x: it.x, y: it.y, w: it.w, h: it.h, rot: 0, density: 1 };
  await picturesInside(page, [pic]).catch(() => []);
  return !!pic.flat;
}
function groupLines(runs) {
  const lines = [];
  for (const r of runs) {
    const l = lines[lines.length - 1];
    const gap = l && r.x - (l.x + l.w);
    if (l && !l.rot && !r.rot && Math.abs(l.base - r.base) < 1.5 && gap > -r.size * 0.5 && gap < r.size * 1.2 && Math.abs(l.size - r.size) < 1) {
      if (gap > r.size * 0.15 && !/\s$/.test(l.str) && !/^\s/.test(r.str)) l.str += ' ';
      l.parts.push({ run: r, at: l.str.length });
      l.str += r.str;
      l.w = r.x + r.w - l.x;
      const y = Math.min(l.y, r.y);
      l.h = Math.max(l.y + l.h, r.y + r.h) - y; l.y = y;
    } else if (r.str.trim()) lines.push({ ...r, parts: [{ run: r, at: 0 }] });
  }
  return lines.map((l) => ({ ...l, str: l.str.trimEnd() }));
}
/** x offsets of characters a..b within a run, estimated from a similar font. */
function runSpan(run, a, b) {
  measureCtx.font = `100px ${run.family}`;
  const full = measureCtx.measureText(run.str).width || 1;
  const at = (n) => (measureCtx.measureText(run.str.slice(0, n)).width / full) * run.w;
  return [at(a), at(b)];
}

/* ---------- viewer ---------- */
const Viewer = {
  views: new Map(), io: null, matches: [], matchAt: -1,

  init() {
    this.root = $('#viewer');
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const v = this.views.get(e.target.dataset.id);
        if (!v) continue;
        v.live = e.isIntersecting;
        if (v.live) { this.renderOverlay(v); this.paint(v); } else { v.canvas.width = 0; v.scale = 0; }
      }
    }, { root: this.root, rootMargin: '600px 0px' });
    this.root.addEventListener('scroll', () => { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.trackCurrent()); }, { passive: true });
    this.root.addEventListener('pointerdown', (e) => this.down(e));
    this.root.addEventListener('dblclick', (e) => this.dbl(e));
    this.root.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.setZoom(App.zoom * Math.exp(-e.deltaY / 300), e);
    }, { passive: false });
  },
  reset() { for (const v of this.views.values()) { this.io.unobserve(v.el); v.el.remove(); } this.views.clear(); this.matches = []; this.root.scrollTop = 0; },

  /** Bring the page elements in line with the document. */
  sync() {
    const ids = new Set(App.doc.pages.map((p) => p.id));
    for (const [id, v] of this.views) if (!ids.has(id)) { this.io.unobserve(v.el); v.el.remove(); this.views.delete(id); }
    let prev = null;
    for (const page of App.doc.pages) {
      let v = this.views.get(page.id);
      if (!v) {
        const canvas = h('canvas', { width: 0, height: 0 });
        const layers = Object.fromEntries(['text', 'items', 'deco', 'forms', 'marks', 'targets', 'sel'].map((n) => [n, h('div', { class: `l-${n}` })]));
        const layer = h('div', { class: 'layer' }, canvas, layers.text, layers.items, layers.deco, layers.forms, layers.marks, layers.targets, layers.sel);
        const el = h('section', { class: 'page', 'data-id': page.id }, layer);
        v = { id: page.id, el, layer, canvas, ...layers, scale: 0, live: false };
        this.views.set(page.id, v);
        if (prev) prev.after(el); else this.root.prepend(el);
        this.io.observe(el);
      } else if (prev ? prev.nextElementSibling !== v.el : this.root.firstElementChild !== v.el) {
        if (prev) prev.after(v.el); else this.root.prepend(v.el);
      }
      const rotKey = `${page.rot}|${page.w}`;
      if (v.rotKey !== rotKey) { v.rotKey = rotKey; v.scale = 0; v.textFor = null; }
      this.layout(v, page);
      v.el.setAttribute('aria-label', `Page ${App.doc.pages.indexOf(page) + 1}`);
      if (v.live) { this.renderOverlay(v); this.paint(v); }
      prev = v.el;
    }
  },
  layout(v, page) {
    Object.assign(v.el.style, { width: `${page.w * App.zoom}px`, height: `${page.h * App.zoom}px` });
    Object.assign(v.layer.style, { width: `${page.w}px`, height: `${page.h}px`, transform: `scale(${App.zoom})` });
    v.layer.style.setProperty('--px', `${1 / App.zoom}px`);
  },
  async paint(v) {
    const page = pageById(v.id);
    const want = Math.min(App.zoom * Math.min(devicePixelRatio || 1, 2.5), 4500 / Math.max(page.w, page.h));
    if (v.painting || Math.abs(v.scale - want) < 0.01) return;
    v.painting = true;
    const key = v.rotKey;
    try {
      await paintPage(page, v.canvas, want, { forms: true });
      v.scale = v.rotKey === key ? want : 0;
    } catch (e) { console.warn('Page render', e); v.scale = want; }
    v.painting = false;
    if (!v.live) { v.canvas.width = 0; v.scale = 0; } else if (pageById(v.id)) this.paint(v);
  },
  renderOverlay(v) {
    const page = pageById(v.id);
    if (!page) return;
    v.items.replaceChildren(...page.items.map(renderItem));
    v.deco.replaceChildren(...decorations(page).map(renderItem));
    this.renderSelection(v, page);
    this.renderMarks(v);
    Forms.render(v, page);
    this.renderText(v, page);
  },
  /** Transparent, selectable copy of the page text. With "Edit PDF" its lines, pictures and tables become targets. */
  async renderText(v, page) {
    const key = `${page.src}|${page.idx}|${page.rot}|${page.ocr}|${App.tool === 'edit' ? JSON.stringify(page.items) : ''}|${App.tool === 'edit'}`;
    if (v.textFor === key) return;
    v.textFor = key;
    const runs = await pageRuns(page).catch(() => []);
    const words = ocrWords(page).map((w) => ({ ...w, str: `${w.t} `, family: 'sans-serif' }));
    if (v.textFor !== key) return;
    v.targets.replaceChildren();
    if (App.tool === 'edit') {
      v.text.replaceChildren();
      const readable = () => {
        const list = ocrWords(page), usual = list.map((w) => w.h).sort((x, y) => x - y)[list.length >> 1];
        // One or two huge "letters" are nearly always a drawing that was misread.
        return list.filter((w) => !w.rot && !(w.t.length < 3 && w.h > usual * 2) && !isWordCovered(page, w)).map((w) => ({ ...w, str: w.t }));
      };
      const [found, tables] = await Promise.all([pagePictures(page, readable()), findTables(page)]).catch((e) => { console.warn('Page objects', e); return [{ whole: [], added: [], inside: [] }, []]; });
      if (v.textFor !== key) return;
      const all = [...found.whole, ...found.added], flats = all.filter((i) => i.flat), state = AutoRead.check(page, flats, runs), wordRuns = readable();
      const free = (l) => !tables.some((t) => overlaps({ x: l.x + l.w / 2, y: l.y + l.h / 2, w: 0, h: 0 }, t));
      const lines = [...groupLines(runs).filter((l) => !l.rot && !isCovered(page, l)), ...ocrLines(wordRuns)].filter(free);
      const inside = found.inside.filter((b) => !wordRuns.some((w) => overlaps(w, b) && w.w * w.h > b.w * b.h * 0.6));
      // Clicking a screenshot or scan should pick what is in it, not the whole sheet. That has its own button.
      const sheet = (i) => i.flat && (state === 'reading' || lines.filter((l) => overlaps(l, i)).length > 2);
      v.sheets = all.filter(sheet);
      const target = (cls, label, b, onclick) => h('button', { class: `line-target ${cls}`, 'aria-label': label, title: label, style: { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, transform: b.rot ? `rotate(${b.rot}deg)` : '' }, onclick });
      const pick = (id) => { setTool('select'); select(id); };
      const own = page.items.filter((i) => ['image', 'text', 'table'].includes(i.type) && !v.sheets.some((s) => s.item === i.id));
      const pictures = found.whole.filter((i) => !sheet(i));
      v.targets.replaceChildren(
        ...pictures.map((i) => target('picture', 'Edit this picture', i, () => liftImage(page, v, i))),
        // smaller pictures go on top, so one inside another can still be clicked
        ...[...inside, ...own.filter((i) => i.type === 'image')].sort((a, b) => b.w * b.h - a.w * a.h).map((i) => target('picture', 'Edit this picture', i, () => (i.inside ? liftImage(page, v, i) : pick(i.id)))),
        ...tables.map((t) => target('whole', 'Edit this table', t, (e) => liftTable(page, v, t, e.detail ? this.point(v, e) : null))),
        ...lines.map((l) => target('', `Edit “${l.str}”`, { x: l.x - 2, y: l.y - 1, w: l.w + 4, h: l.h + 2 }, () => replaceLine(page, v, l))),
        // things already changed or added can be picked up again
        ...own.filter((i) => i.type !== 'image').map((i) => (i.type === 'text' ? target('', 'Edit this text', i, () => { setTool('select'); startTextEdit(page, i, Hist.begin(), true); })
          : target('whole', 'Edit this table', i, () => pick(i.id)))));
      if (page.id === App.current) { Panel.key = null; Panel.render(); }
      if (this.wanted?.page === page.id && state === 'ready') { // clicked before the words were known
        const { x, y } = this.wanted;
        this.wanted = null;
        const under = [...v.targets.children].map((el) => ({ el, b: ['left', 'top', 'width', 'height'].map((k) => parseFloat(el.style[k])) })).filter(({ b }) => x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3]).sort((p, q) => p.b[2] * p.b[3] - q.b[2] * q.b[3])[0];
        if (under) under.el.click(); else toast('Click one of the outlined words or pictures to change it.');
      }
      v.reading = state === 'reading';
      if (state === 'ready' && !v.targets.childElementCount && !v.sheets.length && page.id === App.current) toastOnce('Nothing was found to edit here. Drag a box around a picture or table to mark it.');
      return;
    }
    if (page.id === App.current && !runs.some((r) => r.str.trim()) && (await pageGraphics(page).catch(() => ({ images: [] }))).images.some((i) => i.w > 120 && i.h > 120)) toastOnce('This page is a picture. Double-click its words to change them.');
    if (v.textFor !== key) return;
    v.text.replaceChildren(...[...runs, ...words].map((r) => {
      measureCtx.font = `${r.h}px sans-serif`;
      const sx = r.w / (measureCtx.measureText(r.str).width || 1);
      return h('span', { style: { left: `${r.x}px`, top: `${r.y}px`, fontSize: `${r.h}px`, transformOrigin: '0 0', transform: r.rot ? `translate(${r.w / 2}px,${r.h / 2}px) rotate(${r.rot}deg) translate(${-r.w / 2}px,${-r.h / 2}px) scaleX(${sx})` : `scaleX(${sx})` } }, r.str, r.eol ? h('br') : null);
    }));
  },
  renderMarks(v) {
    v.marks.replaceChildren(...this.matches.filter((m) => m.page === v.id).flatMap((m) =>
      m.rects.map((r) => h('div', { class: `mark ${this.matches[this.matchAt] === m ? 'now' : ''}`, style: { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, transform: r.rot ? `rotate(${r.rot}deg)` : '' } }))));
  },
  renderSelection(v, page) {
    const it = page.items.find((i) => i.id === App.selected);
    if (App.editing) return;
    if (!it) { v.sel.replaceChildren(); return; }
    const isLine = it.type === 'line' || it.type === 'arrow';
    const frame = h('div', { class: `frame ${isLine ? 'bare' : ''}`, style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px`, transform: `rotate(${it.rot || 0}deg)` } });
    const handle = (cls, x, y, data) => frame.append(h('div', { class: `handle ${cls}`, style: { left: `${x * 100}%`, top: `${y * 100}%` }, ...data }));
    if (isLine) it.pts.forEach(([x, y], i) => handle('end', x, y, { 'data-end': i }));
    else {
      const set = it.type === 'text' ? [[-1, 0], [1, 0]] : it.type === 'table' ? [[-1, 0], [1, 0], [0, 1]]
        : it.type === 'cert' || (it.type === 'image' && App.cropping !== it.id) ? [[-1, -1], [1, -1], [1, 1], [-1, 1]]
          : [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
      const cur = ['ew', 'nwse', 'ns', 'nesw'];
      for (const [hx, hy] of set) {
        const deg = (Math.atan2(hy, hx) * 180) / Math.PI + (it.rot || 0);
        handle(cur[((Math.round(deg / 45) % 4) + 4) % 4], (hx + 1) / 2, (hy + 1) / 2, { 'data-hx': hx, 'data-hy': hy });
      }
      if (it.type !== 'link' && App.cropping !== it.id) handle('rotate', 0.5, 0, { 'data-rotate': 1, title: 'Rotate' });
      if (it.type === 'table') {
        let x = 0;
        it.cols.slice(0, -1).forEach((c, i) => { x += c; frame.append(h('div', { class: 'col-grip', 'data-col': i, style: { left: `${x * 100}%` } })); });
        let y = 0;
        layoutTable(it).rows.slice(0, -1).forEach((r, i) => { y += r.h; frame.append(h('div', { class: 'row-grip', 'data-row': i, style: { top: `${y}px` } })); });
      }
    }
    v.sel.replaceChildren(frame);
    if (App.cropping === it.id) {
      const c = shownCrop(it);
      const ghost = h('div', { class: 'crop-ghost', style: { left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%`, width: `${100 / c.w}%`, height: `${100 / c.h}%`, transform: `scale(${it.flipX ? -1 : 1}, ${it.flipY ? -1 : 1})` } }, h('img', { src: App.assets.get(it.asset).url, alt: '' }));
      frame.prepend(ghost);
    }
  },

  /* ----- zoom and position ----- */
  setZoom(z, anchor = null) {
    if (!App.doc) return;
    z = clamp(z, 0.2, 5);
    const r = this.root.getBoundingClientRect();
    const cy = anchor ? anchor.clientY : r.top + r.height / 3, cx = anchor ? anchor.clientX : r.left + r.width / 2;
    const v = [...this.views.values()].find((q) => { const b = q.el.getBoundingClientRect(); return b.bottom >= cy; });
    const b = v?.el.getBoundingClientRect();
    const fy = b ? (cy - b.top) / b.height : 0, fx = b ? (cx - b.left) / b.width : 0;
    App.zoom = z;
    for (const p of App.doc.pages) this.layout(this.views.get(p.id), p);
    if (v) {
      const n = v.el.getBoundingClientRect();
      this.root.scrollTop += n.top + fy * n.height - cy;
      this.root.scrollLeft += n.left + fx * n.width - cx;
    }
    $('#zoom-label').textContent = `${Math.round(z * 100)}%`;
    clearTimeout(this.zt);
    this.zt = setTimeout(() => { for (const q of this.views.values()) if (q.live) this.paint(q); }, 140);
  },
  fitWidth() {
    const page = pageById(App.current) || App.doc.pages[0];
    this.setZoom(Math.min(1.6, (this.root.clientWidth - (innerWidth < 760 ? 24 : 80)) / page.w));
  },
  goTo(id, y = null) {
    const v = this.views.get(id);
    if (!v) return;
    App.current = id;
    this.root.scrollTop = v.el.offsetTop - 24 + (y === null ? 0 : Math.max(0, y * App.zoom - this.root.clientHeight / 3));
    this.trackCurrent(id);
  },
  trackCurrent(force = null) {
    if (!App.doc) return;
    const mid = this.root.scrollTop + this.root.clientHeight / 2;
    let id = force;
    if (!id) for (const p of App.doc.pages) { const el = this.views.get(p.id).el; if (el.offsetTop <= mid || !id) id = p.id; }
    if (id !== App.current || force) { App.current = id; Pages.markCurrent(); }
    $('#page-label').textContent = `${App.doc.pages.findIndex((p) => p.id === App.current) + 1} / ${App.doc.pages.length}`;
  },
  /** Middle of the visible part of the current page. */
  viewCenter() {
    const page = pageById(App.current), v = this.views.get(page.id);
    const b = v.layer.getBoundingClientRect(), r = this.root.getBoundingClientRect();
    const top = Math.max(b.top, r.top), bot = Math.min(b.bottom, r.bottom);
    return { page, x: page.w / 2, y: clamp(((top + bot) / 2 - b.top) / App.zoom, 40, page.h - 40) };
  },
  point(v, e) { const b = v.layer.getBoundingClientRect(); return [(e.clientX - b.left) / App.zoom, (e.clientY - b.top) / App.zoom]; },

  /* ----- pointer input ----- */
  down(e) {
    if (e.button || e.target.closest('.editor, .l-forms > *')) return;
    if (App.tool === 'edit') { // a click goes to the target; a mouse drag marks an area
      const el = e.target.closest('.page');
      if (el && e.pointerType === 'mouse') this.band(e, this.views.get(el.dataset.id), pageById(el.dataset.id));
      return;
    }
    let hit = e.target;
    const el = hit.closest('.page');
    if (App.editing) { finishEditing(); hit = document.elementFromPoint(e.clientX, e.clientY) || hit; }
    if (!el) { select(null); return; }
    const v = this.views.get(el.dataset.id), page = pageById(el.dataset.id);
    const start = this.point(v, e);
    if (App.tool === 'select') {
      const frame = hit.closest('.frame');
      if (frame && hit.matches('.handle, .col-grip, .row-grip')) return this.resize(e, v, page, hit.dataset);
      const itemEl = hit.closest('.l-items .item');
      if (!itemEl) { select(null); return; }
      e.preventDefault();
      document.activeElement?.blur?.();
      select(itemEl.dataset.id);
      if (App.cropping) return;
      const it = page.items.find((i) => i.id === itemEl.dataset.id), at = { x: it.x, y: it.y };
      this.drag(e, v, ([x, y]) => {
        it.x = clamp(at.x + x - start[0], 8 - it.w, page.w - 8); it.y = clamp(at.y + y - start[1], 8 - it.h, page.h - 8);
      });
      return;
    }
    e.preventDefault();
    this.create(e, v, page, start);
  },
  /** Follows the pointer; one undo step for the whole gesture. */
  drag(e, v, move, done, before = Hist.begin()) {
    const id = e.pointerId;
    let moved = false;
    const onMove = (ev) => {
      if (ev.pointerId !== id) return;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      moved = true;
      move(this.point(v, ev), ev);
      const page = pageById(v.id);
      v.items.replaceChildren(...page.items.map(renderItem));
      this.renderSelection(v, page);
    };
    const up = (ev) => {
      if (ev.pointerId !== id) return;
      removeEventListener('pointermove', onMove); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      done?.(moved);
      Hist.end(before);
    };
    addEventListener('pointermove', onMove); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  },
  /** Marks an area with a rubber band, then picks up the picture or table inside it. */
  band(e, v, page) {
    const [x0, y0] = this.point(v, e), box = h('div', { class: 'band' });
    let area = null;
    const move = (ev) => {
      if (!area && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
      const [x, y] = this.point(v, ev);
      if (!area) v.sel.replaceChildren(box);
      area = { x: Math.min(x, x0), y: Math.min(y, y0), w: Math.abs(x - x0), h: Math.abs(y - y0) };
      Object.assign(box.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px` });
    };
    const up = (ev) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      box.remove();
      if (!area) { if (v.reading && ev.type === 'pointerup') this.wanted = { page: page.id, x: x0, y: y0 }; return; }
      // The drag may end on a target: do not also click it.
      const stop = (c) => { c.stopPropagation(); c.preventDefault(); };
      addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', stop, true));
      if (ev.type === 'pointerup' && area.w > 10 && area.h > 10) {
        const pick = (kind) => liftArea(page, v, area, kind);
        if (App.tool === 'picarea') pick('picture'); else if (App.tool === 'tablearea') pick('table');
        else menuAt(ev.clientX, ev.clientY, [['Edit as a picture', () => pick('picture')], ['Edit as a table', () => pick('table')]]);
      }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  },
  resize(e, v, page, d) {
    e.preventDefault();
    const it = page.items.find((i) => i.id === App.selected), o = clone(it), p0 = this.point(v, e);
    if (d.rotate) {
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      return this.drag(e, v, ([x, y], ev) => {
        let a = (Math.atan2(y - cy, x - cx) * 180) / Math.PI + 90;
        const snap = Math.round(a / 45) * 45;
        a = ev.shiftKey ? Math.round(a / 15) * 15 : Math.abs(a - snap) < 4 ? snap : Math.round(a);
        it.rot = ((a % 360) + 360) % 360;
      });
    }
    if (d.end !== undefined) {
      return this.drag(e, v, ([x, y], ev) => {
        const pts = linePoints(o), other = pts[1 - d.end];
        pts[d.end] = ev.shiftKey ? snapAngle(other, [x, y]) : [x, y];
        setLine(it, pts[0], pts[1]);
      });
    }
    if (d.col !== undefined) {
      const i = Number(d.col);
      return this.drag(e, v, ([x, y]) => {
        const [dx] = rotVec(x - p0[0], y - p0[1], -(o.rot || 0));
        const both = o.cols[i] + o.cols[i + 1], min = Math.min(16 / o.w, both / 2);
        it.cols[i] = clamp(o.cols[i] + dx / o.w, min, both - min);
        it.cols[i + 1] = both - it.cols[i];
        fitItem(it);
      });
    }
    if (d.row !== undefined) {
      const i = Number(d.row), was = layoutTable(o).rows[i].h;
      return this.drag(e, v, ([x, y]) => {
        const [, dy] = rotVec(x - p0[0], y - p0[1], -(o.rot || 0));
        it.rowOpts = it.cells.map((_, r) => ({ ...o.rowOpts?.[r], ...(r === i ? { h: Math.max(8, was + dy) } : {}) }));
        fitItem(it);
      });
    }
    const hx = Number(d.hx), hy = Number(d.hy);
    if (App.cropping === it.id) {
      const c = shownCrop(o), W = o.w / c.w, H = o.h / c.h; // size of the whole picture
      return this.drag(e, v, ([x, y]) => {
        Object.assign(it, clone(o));
        const [dx, dy] = rotVec(x - p0[0], y - p0[1], -(o.rot || 0)), least = [Math.min(8 / W, c.w), Math.min(8 / H, c.h)];
        let l = c.x, t = c.y, r = c.x + c.w, b = c.y + c.h;
        if (hx < 0) l = clamp(l + dx / W, 0, r - least[0]); if (hx > 0) r = clamp(r + dx / W, l + least[0], 1);
        if (hy < 0) t = clamp(t + dy / H, 0, b - least[1]); if (hy > 0) b = clamp(b + dy / H, t + least[1], 1);
        setSize(it, (r - l) * W, (b - t) * H, hx, hy);
        setCrop(it, { x: l, y: t, w: r - l, h: b - t });
      });
    }
    return this.drag(e, v, ([x, y], ev) => {
      Object.assign(it, clone(o));
      const [dx, dy] = rotVec(x - p0[0], y - p0[1], -(o.rot || 0));
      const min = it.type === 'table' ? 20 * it.cols.length : it.type === 'text' ? 20 : 6;
      let w = Math.max(min, o.w + hx * dx), hh = Math.max(6, o.h + hy * dy);
      if (it.type === 'cert' || (it.type === 'image' && !ev.shiftKey)) { const s = Math.max(w / o.w, hh / o.h); w = o.w * s; hh = o.h * s; }
      if (it.type === 'table' && hy) { // every row stretches together
        const f = Math.max(0.1, (o.h + hy * dy) / o.h), rows = layoutTable(o).rows;
        it.rowOpts = o.cells.map((_, r) => ({ ...o.rowOpts?.[r], h: Math.max(8, rows[r].h * f) }));
      }
      if (it.type === 'text' || it.type === 'table') { setSize(it, w, it.h, hx, 0); fitItem(it); } else setSize(it, w, hh, hx, hy);
    });
  },
  create(e, v, page, [x0, y0]) {
    const tool = App.tool, base = { id: uid(), type: tool, x: x0, y: y0, w: 0, h: 0, rot: 0, opacity: 1, ...clone(App.defaults[tool] || {}) };
    if (tool === 'text') {
      const before = Hist.begin();
      const it = { ...base, text: '', w: Math.max(60, Math.min(260, page.w - x0 - 12)), y: y0 - base.size * base.lh / 2 };
      page.items.push(fitItem(it));
      setTool('select');
      startTextEdit(page, it, before);
      return;
    }
    if (tool === 'tablearea' || tool === 'picarea') return this.band(e, v, page);
    if (tool === 'ink') {
      const pts = [[x0, y0]];
      const place = () => {
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        base.x = Math.min(...xs); base.y = Math.min(...ys);
        base.w = Math.max(0.5, Math.max(...xs) - base.x); base.h = Math.max(0.5, Math.max(...ys) - base.y);
        base.strokes = [pts.map(([x, y]) => [(x - base.x) / base.w, (y - base.y) / base.h])];
      };
      place(); // a tap leaves a dot
      const before = Hist.begin();
      page.items.push(base);
      this.drag(e, v, (p) => { pts.push(p); place(); }, null, before);
      return;
    }
    const isLine = tool === 'line' || tool === 'arrow';
    let added = false;
    this.drag(e, v, ([x, y], ev) => {
      if (!added) { page.items.push(base); added = true; }
      x = clamp(x, 0, page.w); y = clamp(y, 0, page.h);
      if (isLine) return setLine(base, [x0, y0], ev.shiftKey ? snapAngle([x0, y0], [x, y]) : [x, y]);
      if (ev.shiftKey && (tool === 'rect' || tool === 'ellipse')) {
        const s = Math.max(Math.abs(x - x0), Math.abs(y - y0));
        x = x0 + s * Math.sign(x - x0 || 1); y = y0 + s * Math.sign(y - y0 || 1);
      }
      Object.assign(base, { x: Math.min(x0, x), y: Math.min(y0, y), w: Math.abs(x - x0), h: Math.abs(y - y0) });
      return base;
    }, () => {
      if (!added) return;
      if (Math.max(base.w, base.h) < 4) { page.items.splice(page.items.indexOf(base), 1); return; }
      // Marking tools stay on so several areas can be marked in a row.
      if (!['highlight', 'whiteout', 'redact'].includes(tool)) { setTool('select'); App.selected = base.id; }
    });
  },
  /** Double-clicking a picture that is part of the page edits whatever is under the pointer. */
  async editUnder(page, v, e) {
    const [x, y] = this.point(v, e), at = { x, y, w: 0, h: 0 };
    if ((await pageRuns(page).catch(() => [])).some((r) => r.str.trim() && overlaps(at, r))) return; // real text: selects the word
    const { images } = await pageGraphics(page);
    if (!images.some((i) => overlaps(at, bounds(i)) && !isCovered(page, bounds(i)))) return;
    getSelection().removeAllRanges();
    this.wanted = { page: page.id, x, y };
    setTool('edit');
  },
  dbl(e) {
    if (App.tool !== 'select' || e.target.closest('.editor, .handle, .l-forms > *')) return;
    const el = e.target.closest('.l-items .item'), sheet = !el && e.target.closest('.page');
    if (sheet) return this.editUnder(pageById(sheet.dataset.id), this.views.get(sheet.dataset.id), e);
    if (!el) return;
    const f = findItem(el.dataset.id);
    if (f.item.type === 'text') startTextEdit(f.page, f.item);
    if (f.item.type === 'image') { const [x, y] = this.point(this.views.get(f.page.id), e); isSheet(f.page, f.item).then((yes) => { if (yes) { this.wanted = { page: f.page.id, x, y }; setTool('edit'); } else cropImage(true); }); }
    if (f.item.type === 'table') {
      const td = document.elementsFromPoint(e.clientX, e.clientY).find((q) => q.classList.contains('td'));
      startCellEdit(f.page, f.item, Number(td?.dataset.r || 0), Number(td?.dataset.c || 0));
    }
  },
};
function snapAngle([ax, ay], [bx, by]) {
  const len = Math.hypot(bx - ax, by - ay), a = Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI / 12)) * (Math.PI / 12);
  return [ax + Math.cos(a) * len, ay + Math.sin(a) * len];
}
const toldOnce = new Set();
function toastOnce(m) { if (!toldOnce.has(m)) { toldOnce.add(m); toast(m); } }

/* ---------- editing text in place ---------- */
/** With `back`, finishing returns to "Edit PDF" so the next thing can be clicked straight away. */
function startTextEdit(page, it, before = Hist.begin(), back = false) {
  App.selected = it.id;
  const v = Viewer.views.get(page.id);
  const area = h('textarea', {
    class: 'editor', value: it.text, spellcheck: true, 'aria-label': 'Text',
    style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px`, transform: `rotate(${it.rot || 0}deg)`, font: cssFont(it), lineHeight: `${it.size * it.lh}px`, color: it.color, textAlign: it.align, padding: `${TEXT_PAD}px`, background: it.bg || 'transparent' },
    oninput: () => {
      it.text = area.value;
      // A changed line grows sideways as the original would, rather than wrapping onto the next one.
      if (back && !it.rot) it.w = Math.min(page.w - it.x, Math.max(it.w, ...it.text.split('\n').map((t) => Metrics.width(t, it) + TEXT_PAD * 2 + 1)));
      fitItem(it); Object.assign(area.style, { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px` }); },
    onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); finishEditing(); } },
  });
  App.editing = {
    id: it.id,
    restyle: () => Object.assign(area.style, { font: cssFont(it), lineHeight: `${it.size * it.lh}px`, color: it.color, textAlign: it.align, background: it.bg || 'transparent', height: `${fitItem(it).h}px` }),
    finish: () => {
      if (!it.text.trim()) { page.items.splice(page.items.indexOf(it), 1); App.selected = null; }
      const changed = Hist.end(before);
      if (back) setTool('edit'); else if (!changed) refresh();
    },
  };
  refresh();
  v.sel.replaceChildren(area);
  area.focus();
  if (it.text) area.select();
}
function finishEditing() {
  const ed = App.editing;
  if (!ed) return;
  App.editing = null;
  ed.finish();
}

function startCellEdit(page, it, r, c) {
  App.selected = it.id;
  const before = Hist.begin(), v = Viewer.views.get(page.id);
  let area = null;
  const open = () => {
    r = clamp(r, 0, it.cells.length - 1); c = clamp(c, 0, it.cols.length - 1);
    const { colW, rows } = layoutTable(it);
    v.items.replaceChildren(...page.items.map(renderItem));
    const x = colW.slice(0, c).reduce((a, b) => a + b, 0), y = rows.slice(0, r).reduce((a, b) => a + b.h, 0);
    area = h('textarea', {
      class: 'editor cell', value: it.cells[r][c], 'aria-label': `Row ${r + 1}, column ${c + 1}`,
      style: { left: `${x}px`, top: `${y}px`, width: `${colW[c]}px`, height: `${rows[r].h}px`, padding: `${rows[r].tops[c]}px ${it.pad ?? CELL_PAD}px 0`, font: cssFont(rows[r].style), lineHeight: `${tableLine(it)}px`, color: rows[r].style.color, textAlign: tableAlign(it, c), background: tableRowFill(it, r) || '#fff' },
      oninput: () => { it.cells[r][c] = area.value; fitItem(it); { const row = layoutTable(it).rows[r]; Object.assign(area.style, { height: `${row.h}px`, paddingTop: `${row.tops[c]}px` }); } Object.assign(box.style, { top: `${it.y}px`, left: `${it.x}px`, height: `${it.h}px` }); redraw(); },
      onpaste: (e) => {
        const text = e.clipboardData.getData('text/plain');
        if (!text.includes('\t')) return;
        e.preventDefault(); // cells copied from a spreadsheet
        text.replace(/\r/g, '').replace(/\n$/, '').split('\n').forEach((line, i) => {
          if (!it.cells[r + i]) Tbl.insertRow(it, it.cells.length);
          line.split('\t').forEach((t, j) => { if (c + j < it.cols.length) it.cells[r + i][c + j] = t; });
        });
        fitItem(it); open();
      },
      onkeydown: (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); finishEditing(); }
        if (e.key === 'Tab') {
          e.preventDefault();
          c += e.shiftKey ? -1 : 1;
          if (c < 0) { c = it.cols.length - 1; r--; }
          if (c >= it.cols.length) { c = 0; r++; }
          if (r < 0) r = 0;
          if (r >= it.cells.length) { Tbl.insertRow(it, it.cells.length); fitItem(it); }
          open();
        }
      },
    });
    const box = h('div', { class: 'editor-box', style: { left: `${it.x}px`, top: `${it.y}px`, width: `${it.w}px`, height: `${it.h}px`, transform: `rotate(${it.rot || 0}deg)` } }, area);
    v.sel.replaceChildren(box);
    redraw();
    App.editing.cell = { r, c };
    Panel.render();
    area.focus(); area.select();
  };
  const redraw = () => v.items.replaceChildren(...page.items.map(renderItem));
  App.editing = { restyle: () => { fitItem(it); open(); }, moveTo: (r2, c2) => { r = r2; c = c2; }, finish: () => { if (!Hist.end(before)) refresh(); } };
  refresh();
  open();
}

/* ---------- editing text that is part of the PDF ---------- */
/** Covers the original line and puts matching, editable text on top. */
async function replaceLine(page, v, line) {
  const run = line.parts[0].run;
  let font = {};
  if (page.src && run.fontName) {
    const p = await App.sources.get(page.src).pdf.getPage(page.idx + 1);
    try { font = p.commonObjs.get(run.fontName) || {}; } catch { /* not loaded yet */ }
  }
  const name = `${font.name || ''} ${run.family}`.toLowerCase();
  const { bg, fg } = sampleColours(await lookCanvas(page, v), page, line);
  const before = Hist.begin();
  const it = {
    ...clone(App.defaults.text), id: uid(), type: 'text', text: line.str, rot: 0, color: fg, size: Math.round(line.size * 10) / 10, lh: 1.2,
    font: /cour|mono|consol/.test(name) ? 'mono' : /times|serif|roman|georgia|garamond|cambria|minion|palatino|cmr/.test(name.replace('sans-serif', '')) ? 'serif' : 'sans',
    bold: !!font.bold || !!font.black || /bold|black|semibold|heavy/.test(name), italic: !!font.italic || /italic|oblique/.test(name), underline: false, align: 'left', bg: null,
  };
  // Recognised words come without a font size: choose the one that fills the same width.
  if (run.t) it.size = Math.round(clamp((line.w / (Metrics.width(line.str, { ...it, size: 100 }) || 1)) * 100, line.h * 0.6, line.h * 1.5) * 10) / 10;
  const [asc, desc] = FONT_METRICS[it.font];
  it.x = line.x - TEXT_PAD;
  it.y = line.base - TEXT_PAD - (it.size * it.lh - (asc + desc) * it.size) / 2 - asc * it.size;
  it.w = Math.min(page.w - it.x, Math.max(line.w, Metrics.width(line.str, it)) + TEXT_PAD * 2 + 1);
  it.h = 0;
  it.h = layoutText(it).h;
  page.items.push({ id: uid(), type: 'whiteout', x: line.x - 1, y: line.y - 0.5, w: line.w + 2, h: line.h + 1, rot: 0, opacity: 1, fill: bg }, it);
  setTool('select');
  startTextEdit(page, it, before, true);
}
function sampleColours(canvas, page, r, exact = false) {
  const s = canvas.width / page.w, hex = (c) => `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  const w = Math.max(1, Math.round(r.w * s)), hgt = Math.max(1, Math.round(r.h * s));
  if (!canvas.width) return { bg: '#ffffff', fg: '#111418' };
  const d = canvas.getContext('2d').getImageData(Math.round(r.x * s), Math.round(r.y * s), w, hgt).data;
  const count = new Map();
  for (let i = 0; i < d.length; i += 4) { const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]; count.set(k, (count.get(k) || 0) + 1); }
  const rgb = (k) => [k >> 16, (k >> 8) & 255, k & 255];
  const bg = rgb([...count].sort((a, b) => b[1] - a[1])[0][0]);
  let fg = bg, far = -1;
  for (const k of count.keys()) { const c = rgb(k), dist = Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]); if (dist > far) { far = dist; fg = c; } }
  return { bg: hex(bg), fg: far < 40 && !exact ? '#111418' : hex(fg) };
}

/* ---------- filling in forms ---------- */
const Forms = {
  async render(v, page) {
    const canFill = App.tool === 'select';
    v.forms.inert = !canFill;
    if (!page.src) return;
    if (v.forms.contains(document.activeElement)) return; // do not disturb typing
    const src = App.sources.get(page.src);
    const list = (await getAnnots(src, page.idx).catch(() => [])).filter((a) => a.subtype === 'Widget' && a.fieldName && !a.hidden && !(a.annotationFlags & 2) && !a.pushButton && a.fieldType !== 'Sig');
    if (!list.length) return;
    const { vp } = await pageViewport(page);
    if (v.forms.contains(document.activeElement)) return;
    const values = App.doc.forms[src.id] || {};
    const turn = ((page.rot - src.pages[page.idx].rotate + 360) % 360);
    v.forms.replaceChildren(...list.map((a) => {
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
      const box = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
      const side = turn % 180 ? { w: box.h, h: box.w } : box;
      const el = this.control(a, values[a.fieldName] ?? a.fieldValue, side.h, (val, live) => {
        change(() => { (App.doc.forms[src.id] ||= {})[a.fieldName] = val; }, live ? `form${a.fieldName}` : null);
      });
      el.disabled = a.readOnly;
      el.setAttribute('aria-label', a.alternativeText || a.fieldName);
      Object.assign(el.style, { left: `${box.x + (box.w - side.w) / 2}px`, top: `${box.y + (box.h - side.h) / 2}px`, width: `${side.w}px`, height: `${side.h}px`, transform: turn ? `rotate(${turn}deg)` : '' });
      return el;
    }));
  },
  control(a, value, height, set) {
    if (a.checkBox || a.radioButton) {
      const on = a.checkBox ? a.exportValue : a.buttonValue;
      return h('input', { type: a.checkBox ? 'checkbox' : 'radio', name: `f-${a.fieldName}`, checked: value === on, onchange: (e) => { const val = e.target.checked ? on : 'Off'; e.target.blur(); set(val); } });
    }
    const size = a.defaultAppearanceData?.fontSize || clamp(height * 0.62, 6, 12);
    const style = { fontSize: `${size}px` };
    if (a.fieldType === 'Ch') {
      const now = [value].flat().filter(Boolean);
      return h('select', { multiple: a.multiSelect, style, onchange: (e) => { const picked = [...e.target.selectedOptions].map((o) => o.value); if (!a.multiSelect) e.target.blur(); set(a.multiSelect ? picked : picked[0]); } },
        !a.multiSelect && h('option', { value: '' }, ''),
        (a.options || []).map((o) => h('option', { value: o.displayValue, selected: now.includes(o.displayValue) || now.includes(o.exportValue) }, o.displayValue)));
    }
    return h(a.multiLine ? 'textarea' : 'input', { value: value || '', maxLength: a.maxLen || undefined, style: { ...style, textAlign: ['left', 'center', 'right'][a.textAlignment] || 'left' }, oninput: (e) => set(e.target.value, true), onblur: () => setTimeout(refresh) });
  },
};
