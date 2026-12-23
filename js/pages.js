/* The page list: thumbnails, reordering, and the full-window organiser. */
'use strict';

const Pages = {
  thumbs: new Map(), anchor: null,
  init() {
    this.root = $('#thumbs');
    this.io = new IntersectionObserver((es) => {
      for (const e of es) { const t = this.thumbs.get(e.target.dataset.id); if (t) { t.live = e.isIntersecting; if (t.live) this.draw(t); } }
    }, { root: this.root, rootMargin: '300px' });
    this.root.addEventListener('dragover', (e) => {
      if (!this.dragging) return;
      e.preventDefault();
      const over = e.target.closest('.thumb');
      this.root.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop', 'after'));
      if (!over) return;
      const b = over.getBoundingClientRect(), grid = document.body.classList.contains('organise');
      this.after = grid ? e.clientX > b.left + b.width / 2 : e.clientY > b.top + b.height / 2;
      this.over = over.dataset.id;
      over.classList.add('drop'); over.classList.toggle('after', this.after);
    });
    this.root.addEventListener('drop', (e) => {
      if (!this.dragging) return;
      e.preventDefault(); e.stopPropagation();
      if (this.over) this.moveTo(this.over, this.after);
      this.endDrag();
    });
  },
  endDrag() { this.dragging = false; this.over = null; this.root.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop', 'after')); },
  /** The ticked pages, or the current one when none are ticked. */
  targets() {
    const t = App.doc.pages.filter((p) => App.checked.has(p.id));
    return t.length ? t : App.doc.pages.filter((p) => p.id === App.current);
  },
  moveTo(id, after) {
    const moving = this.targets(), rest = App.doc.pages.filter((p) => !moving.includes(p));
    let i = rest.findIndex((p) => p.id === id);
    if (i < 0) return;
    change(() => { rest.splice(i + (after ? 1 : 0), 0, ...moving); App.doc.pages = rest; });
  },
  nudge(dir) {
    const ids = new Set(this.targets().map((p) => p.id));
    change(() => {
      const a = App.doc.pages, order = dir < 0 ? a.map((_, i) => i) : a.map((_, i) => a.length - 1 - i);
      for (const i of order) {
        const j = i + dir;
        if (ids.has(a[i].id) && a[j] && !ids.has(a[j].id)) [a[i], a[j]] = [a[j], a[i]];
      }
    });
  },
  rotate() {
    const list = this.targets();
    change(() => {
      for (const p of list) {
        const { w, h: H } = p;
        p.items.forEach((it) => turnItem(it, w, H));
        if (p.ocr) {
          const words = clone(App.assets.get(p.ocr).words).map((x) => turnItem(x, w, H));
          p.ocr = uid();
          App.assets.set(p.ocr, { words });
        }
        p.w = H; p.h = w;
        if (p.src) p.rot = (p.rot + 90) % 360;
      }
    });
  },
  duplicate() {
    const list = this.targets(), copies = list.map((p) => ({ ...clone(p), id: uid(), items: clone(p.items).map((i) => ({ ...i, id: uid() })) }));
    change(() => App.doc.pages.splice(App.doc.pages.indexOf(list[list.length - 1]) + 1, 0, ...copies));
  },
  remove() {
    const list = this.targets();
    if (list.length === App.doc.pages.length) return toast('A document needs at least one page.', 'error');
    const at = App.doc.pages.indexOf(list[0]);
    change(() => { App.doc.pages = App.doc.pages.filter((p) => !list.includes(p)); });
    App.checked.clear();
    Viewer.goTo(App.doc.pages[Math.min(at, App.doc.pages.length - 1)].id);
    this.sync();
    toast(`${list.length === 1 ? 'Page' : `${list.length} pages`} deleted. Undo brings ${list.length === 1 ? 'it' : 'them'} back.`);
  },
  click(id, e) {
    const ids = App.doc.pages.map((p) => p.id);
    if (e.shiftKey && this.anchor) {
      const [a, b] = [ids.indexOf(this.anchor), ids.indexOf(id)].sort((x, y) => x - y);
      ids.slice(a, b + 1).forEach((x) => App.checked.add(x));
    } else if (e.ctrlKey || e.metaKey) this.toggle(id);
    else App.checked.clear();
    if (!e.shiftKey) this.anchor = id;
    if (!document.body.classList.contains('organise')) Viewer.goTo(id); else { App.current = id; }
    this.markCurrent();
  },
  toggle(id) { if (!App.checked.delete(id)) App.checked.add(id); this.anchor = id; this.markCurrent(); },

  sync() {
    const ids = new Set(App.doc.pages.map((p) => p.id));
    for (const id of [...App.checked]) if (!ids.has(id)) App.checked.delete(id);
    if (!ids.has(App.current)) App.current = App.doc.pages[0].id;
    for (const [id, t] of this.thumbs) if (!ids.has(id)) { this.io.unobserve(t.el); t.el.remove(); this.thumbs.delete(id); }
    App.doc.pages.forEach((page, i) => {
      let t = this.thumbs.get(page.id);
      if (!t) {
        const canvas = h('canvas'), mini = h('div', { class: 'mini', inert: true }), sheet = h('span', { class: 'sheet' }, canvas, mini);
        const btn = h('button', { class: 'thumb-btn', onclick: (e) => this.click(page.id, e), ondblclick: () => { organise(false); Viewer.goTo(page.id); } }, sheet, h('span', { class: 'num' }));
        const tick = h('input', { type: 'checkbox', class: 'tick', onchange: () => this.toggle(page.id) });
        const el = h('div', {
          class: 'thumb', 'data-id': page.id, draggable: true,
          ondragstart: (e) => {
            if (!App.checked.has(page.id)) { App.checked.clear(); App.current = page.id; this.markCurrent(); }
            this.dragging = true; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'page');
          },
          ondragend: () => this.endDrag(),
        }, tick, btn);
        t = { el, canvas, mini, sheet, btn, tick, num: btn.lastChild };
        this.thumbs.set(page.id, t);
        this.io.observe(el);
      }
      t.page = page;
      t.num.textContent = i + 1;
      t.btn.setAttribute('aria-label', `Page ${i + 1}`);
      t.tick.setAttribute('aria-label', `Select page ${i + 1}`);
      if (this.root.children[i] !== t.el) this.root.insertBefore(t.el, this.root.children[i] || null);
      if (t.live) this.draw(t);
    });
    this.markCurrent();
  },
  async draw(t) {
    const { page } = t, W = 128, s = Math.min(W / page.w, 168 / page.h);
    Object.assign(t.sheet.style, { width: `${page.w * s}px`, height: `${page.h * s}px` });
    Object.assign(t.mini.style, { width: `${page.w}px`, height: `${page.h}px`, transform: `scale(${s})` });
    t.mini.replaceChildren(...page.items.map(renderItem), ...decorations(page).map(renderItem));
    const key = `${page.rot}|${page.w}`;
    if (t.key === key) return;
    t.key = key;
    try { await paintPage(page, t.canvas, s * 2); } catch { /* leaves the thumbnail blank */ }
  },
  markCurrent() {
    for (const [id, t] of this.thumbs) {
      t.el.classList.toggle('current', id === App.current);
      t.el.classList.toggle('checked', App.checked.has(id));
      t.tick.checked = App.checked.has(id);
    }
    const n = App.checked.size;
    this.root.classList.toggle('picking', n > 0);
    $('#pages-title').textContent = n ? `${n} selected` : 'Pages';
    if (!this.dragging) this.thumbs.get(App.current)?.el.scrollIntoView({ block: 'nearest' });
  },
};

function organise(on = !document.body.classList.contains('organise')) {
  document.body.classList.toggle('organise', on);
  document.body.classList.remove('show-pages');
  $('#organise-label').textContent = on ? 'Done' : 'Organise';
  if (!on) requestAnimationFrame(() => Viewer.goTo(App.current));
}
