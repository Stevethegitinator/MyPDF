/* The right-hand panel: options for the selected item or tool, else the document. */
'use strict';

const field = (label, control, cls = '') => h('label', { class: `field ${cls}` }, h('span', {}, label), control);
const check = (label, checked, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, 'data-k': label, onchange: (e) => onchange(e.target.checked) }), h('span', {}, label));
const options = (list, value) => list.map(([v, t]) => h('option', { value: v, selected: v === value }, t));

const Panel = {
  key: null,
  render() {
    const root = $('#panel-body'), sel = selection();
    const type = sel ? sel.item.type : ['select', 'edittext'].includes(App.tool) ? 'doc' : App.tool;
    const key = `${type}|${App.selected}`, focus = document.activeElement;
    const typing = root.contains(focus) && focus.matches('input:not([type=checkbox]), textarea');
    if (typing && key === this.key) return;
    const fk = root.contains(focus) && focus.dataset.k;
    const top = root.scrollTop, same = key === this.key;
    this.key = key;
    $('#panel-title').textContent = { doc: 'Document', text: 'Text', image: 'Image', table: 'Table', ink: 'Pen', highlight: 'Highlight', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', link: 'Link', whiteout: 'White out', redact: 'Redact' }[type];
    root.replaceChildren(...(type === 'doc' ? this.doc() : this.item(type, sel)).filter(Boolean));
    if (same) root.scrollTop = top;
    if (fk) [...root.querySelectorAll('[data-k]')].find((e) => e.dataset.k === fk)?.focus();
  },

  item(type, sel) {
    const o = sel ? sel.item : App.defaults[type] || {};
    const set = (props, key) => {
      const run = () => { Object.assign(o, props); if (sel) fitItem(o); };
      if (sel && type in App.defaults && type !== 'link') Object.assign(App.defaults[type], clone(props));
      if (!sel) { run(); this.render(); } else if (App.editing) { run(); App.editing.restyle(); this.render(); } else change(run, key && `${o.id}${key}`);
    };
    const colour = (label, prop) => field(label, h('input', { type: 'color', value: o[prop] || '#ffffff', oninput: (e) => set({ [prop]: e.target.value }, prop) }), 'row');
    const optional = (label, prop, fallback) => h('div', { class: 'pair' }, check(label, !!o[prop], (on) => set({ [prop]: on ? fallback : null })), o[prop] && h('input', { type: 'color', 'aria-label': `${label} colour`, value: o[prop], oninput: (e) => set({ [prop]: e.target.value }, prop) }));
    const num = (label, prop, min, max, step = 1) => field(label, h('input', { type: 'number', min, max, step, value: Math.round(o[prop] * 100) / 100, oninput: (e) => { const v = parseFloat(e.target.value); if (v >= min && v <= max) set({ [prop]: v }, prop); } }), 'row');
    const opacity = () => field('Opacity', h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: o.opacity ?? 1, oninput: (e) => set({ opacity: Number(e.target.value) }, 'opacity') }));
    const font = () => field('Font', h('select', { 'data-k': 'font', onchange: (e) => set({ font: e.target.value }) }, options([['sans', 'Helvetica'], ['serif', 'Times'], ['mono', 'Courier']], o.font)));
    const align = () => h('div', { class: 'seg', role: 'group', 'aria-label': 'Alignment' }, ['left', 'center', 'right'].map((a) => h('button', { type: 'button', 'data-k': a, class: o.align === a ? 'on' : '', 'aria-pressed': String(o.align === a), onclick: () => set({ align: a }) }, { left: 'Left', center: 'Centre', right: 'Right' }[a])));
    const styleBtn = (prop, label, name) => h('button', { type: 'button', 'data-k': prop, class: o[prop] ? 'on' : '', 'aria-pressed': String(!!o[prop]), title: name, 'aria-label': name, html: label, onclick: () => set({ [prop]: !o[prop] }) });
    const note = (t) => h('p', { class: 'note' }, t);
    const out = [];

    if (type === 'text') {
      out.push(font(), num('Size', 'size', 4, 400), h('div', { class: 'seg', role: 'group', 'aria-label': 'Style' }, styleBtn('bold', '<b>B</b>', 'Bold'), styleBtn('italic', '<i>I</i>', 'Italic'), styleBtn('underline', '<u>U</u>', 'Underline')),
        align(), colour('Colour', 'color'), optional('Background', 'bg', '#fff6c9'), num('Line spacing', 'lh', 0.8, 3, 0.1), opacity());
      if (sel) out.push(note('Double-click the text to edit it.'));
    } else if (type === 'image') out.push(opacity(), note('Hold Shift while resizing to stretch.'));
    else if (type === 'ink') out.push(colour('Colour', 'color'), num('Thickness', 'strokeW', 0.5, 40, 0.5), opacity());
    else if (type === 'highlight') out.push(colour('Colour', 'color'), opacity());
    else if (type === 'rect' || type === 'ellipse') out.push(colour('Outline', 'stroke'), num('Outline width', 'strokeW', 0, 40, 0.5), optional('Fill', 'fill', '#dfeee9'), opacity());
    else if (type === 'line' || type === 'arrow') out.push(colour('Colour', 'stroke'), num('Thickness', 'strokeW', 0.5, 40, 0.5), opacity());
    else if (type === 'whiteout') out.push(colour('Cover colour', 'fill'), note('White out only hides what is under it. The original stays in the file. To remove it for good, use Redact.'));
    else if (type === 'redact') out.push(note('Drag over anything that must not be seen. When you save, it is permanently removed from the new file.'), note('Pages with redactions are saved as pictures, so nothing can be recovered from behind the black boxes. Run Recognise text first if they should stay searchable.'));
    else if (type === 'link') {
      if (!sel) out.push(note('Drag over the area that should be clickable.'));
      else {
        const url = h('input', { type: 'text', inputMode: 'url', placeholder: 'example.com', value: o.url || '', oninput: (e) => set({ url: e.target.value, page: null }, 'url'), onblur: () => { if (o.url && !cleanUrl(o.url)) toast('That web address can’t be used as a link.', 'error'); } });
        out.push(field('Web or email address', url), field('Or go to page', h('select', { 'data-k': 'lp', onchange: (e) => set({ page: e.target.value || null, url: '' }) }, options([['', 'None'], ...App.doc.pages.map((p, i) => [p.id, `Page ${i + 1}`])], o.page || ''))));
      }
    } else if (type === 'table' && sel) {
      const cols = (n) => set({ cells: o.cells.map((r) => (n > 0 ? [...r, ''] : r.slice(0, -1))), cols: (() => { const c = n > 0 ? [...o.cols, 1 / o.cols.length] : o.cols.slice(0, -1); const t = c.reduce((a, b) => a + b, 0); return c.map((x) => x / t); })() });
      const rows = (n) => set({ cells: n > 0 ? [...o.cells, Array(o.cols.length).fill('')] : o.cells.slice(0, -1) });
      const step = (label, n, fn) => h('div', { class: 'field row' }, h('span', {}, label), h('div', { class: 'stepper' }, h('button', { type: 'button', 'data-k': `${label}-`, 'aria-label': `Remove last ${label.slice(0, -1).toLowerCase()}`, disabled: n <= 1, html: icon('minus'), onclick: () => fn(-1) }), h('output', {}, n), h('button', { type: 'button', 'data-k': `${label}+`, 'aria-label': `Add ${label.slice(0, -1).toLowerCase()}`, html: icon('plus'), onclick: () => fn(1) })));
      out.push(note('Double-click a cell to type. Tab moves on, and cells copied from a spreadsheet paste straight in.'), step('Rows', o.cells.length, rows), step('Columns', o.cols.length, cols),
        check('Header row', o.header, (v) => set({ header: v })), o.header && colour('Header colour', 'headerBg'), check('Shade alternate rows', o.zebra, (v) => set({ zebra: v })),
        font(), num('Text size', 'size', 4, 72), align(), colour('Text colour', 'color'), colour('Border', 'stroke'), num('Border width', 'strokeW', 0, 10, 0.25), optional('Background', 'bg', '#ffffff'), opacity());
    }
    if (sel) {
      const b = (ic, label, fn) => h('button', { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, 'data-k': label, html: icon(ic), onclick: fn });
      out.push(h('div', { class: 'item-actions' }, b('front', 'Bring to front', () => reorder(1)), b('back', 'Send to back', () => reorder(-1)), b('copy', 'Duplicate', duplicateItem), b('trash', 'Delete', deleteItem)));
    }
    return out;
  },

  doc() {
    const s = App.doc.settings;
    const set = (obj, prop, v, key = true) => change(() => { obj[prop] = v; }, key && `doc${prop}`);
    const text = (label, obj, prop) => field(label, h('input', { type: 'text', value: obj[prop], oninput: (e) => set(obj, prop, e.target.value) }));
    const number = (label, obj, prop, min, max) => field(label, h('input', { type: 'number', min, max, value: obj[prop], oninput: (e) => { const v = Number(e.target.value); if (e.target.value && v >= min && v <= max) set(obj, prop, v); } }), 'row');
    const colour = (label, obj, prop) => field(label, h('input', { type: 'color', value: obj[prop], oninput: (e) => set(obj, prop, e.target.value) }), 'row');
    const group = (title, open, ...kids) => h('details', { open: this.open?.has(title) ?? open, ontoggle: (e) => { (this.open ||= new Set())[e.target.open ? 'add' : 'delete'](title); } }, h('summary', {}, title), h('div', { class: 'group' }, kids));
    this.open ||= new Set(['Text in this document']);
    const w = s.watermark, n = s.numbers;
    return [
      group('Text in this document', true, h('p', { class: 'note' }, 'Make scans and photos searchable. Everything happens on this device.'),
        h('button', { class: 'btn', onclick: recogniseDialog }, 'Recognise text'), h('button', { class: 'btn', onclick: copyAllText }, 'Copy all text')),
      group('Watermark', false, check('Show watermark', w.on, (v) => set(w, 'on', v, false)), w.on && [text('Text', w, 'text'), number('Size', w, 'size', 6, 400), number('Angle', w, 'angle', -180, 180), colour('Colour', w, 'color'),
        field('Opacity', h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: w.opacity, oninput: (e) => set(w, 'opacity', Number(e.target.value)) }))]),
      group('Page numbers', false, field('Position', h('select', { 'data-k': 'npos', onchange: (e) => set(n, 'pos', e.target.value, false) }, options([['off', 'Off'], ['footer-center', 'Bottom centre'], ['footer-right', 'Bottom right'], ['footer-left', 'Bottom left'], ['header-center', 'Top centre'], ['header-right', 'Top right'], ['header-left', 'Top left']], n.pos))),
        n.pos !== 'off' && [field('Style', h('select', { 'data-k': 'nfmt', onchange: (e) => set(n, 'format', e.target.value, false) }, options([['{page}', '1'], ['Page {page}', 'Page 1'], ['{page} / {pages}', '1 / 10'], ['{page} of {pages}', '1 of 10'], ['Page {page} of {pages}', 'Page 1 of 10']], n.format))),
          number('Start at', n, 'start', 0, 99999), check('Skip the first page', n.skipFirst, (v) => set(n, 'skipFirst', v, false))]),
      group('Header and footer', false, ...['header', 'footer'].map((z) => h('fieldset', {}, h('legend', {}, z === 'header' ? 'Header' : 'Footer'), text('Left', s[z], 'left'), text('Centre', s[z], 'center'), text('Right', s[z], 'right'))),
        h('p', { class: 'note' }, 'Use {page}, {pages}, {date} or {file} to fill those in automatically.'), number('Text size', s, 'hfSize', 5, 40), colour('Colour', s, 'hfColor')),
    ];
  },
};

/* ---------- item commands ---------- */
function insertItem(it, center = true) {
  const { page, x, y } = Viewer.viewCenter();
  fitItem(it);
  if (center) { it.x = x - it.w / 2; it.y = clamp(y - it.h / 2, 0, Math.max(0, page.h - it.h)); }
  setTool('select');
  App.selected = it.id;
  change(() => page.items.push(it));
}
function reorder(dir) {
  const s = selection();
  if (s) change(() => { const a = s.page.items; a.splice(a.indexOf(s.item), 1); if (dir > 0) a.push(s.item); else a.unshift(s.item); });
}
function pasteItem(src, dx = 14) {
  const it = { ...clone(src), id: uid() };
  it.x += dx; it.y += dx;
  App.selected = it.id;
  const page = selection()?.page || pageById(App.current);
  it.x = Math.min(it.x, page.w - 20); it.y = Math.min(it.y, page.h - 20);
  change(() => page.items.push(it));
}
function duplicateItem() {
  finishEditing();
  const s = selection();
  if (!s) return;
  const it = { ...clone(s.item), id: uid(), x: s.item.x + 14, y: s.item.y + 14 };
  App.selected = it.id;
  change(() => s.page.items.push(it));
}
function deleteItem() {
  finishEditing();
  const s = selection();
  if (!s) return;
  App.selected = null;
  change(() => s.page.items.splice(s.page.items.indexOf(s.item), 1));
}
