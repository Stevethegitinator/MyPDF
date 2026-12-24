/* The right-hand panel: options for the selected item or tool, else the document. */
'use strict';

const field = (label, control, cls = '') => h('label', { class: `field ${cls}` }, h('span', {}, label), control);
const check = (label, checked, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, 'data-k': label, onchange: (e) => onchange(e.target.checked) }), h('span', {}, label));
const options = (list, value) => list.map(([v, t]) => h('option', { value: v, selected: v === value }, t));

const Panel = {
  key: null,
  render() {
    const root = $('#panel-body'), sel = selection();
    const type = sel ? sel.item.type : App.tool === 'select' ? 'doc' : App.tool;
    const cell = App.editing?.cell, key = `${type}|${App.selected}|${cell ? `${cell.r},${cell.c}` : ''}|${App.cropping}`, focus = document.activeElement;
    const typing = root.contains(focus) && focus.matches('input:not([type=checkbox]), textarea');
    if (typing && key === this.key) return;
    const fk = root.contains(focus) && focus.dataset.k;
    const top = root.scrollTop, same = key === this.key;
    this.key = key;
    $('#panel-title').textContent = { doc: 'Document', edit: 'Edit PDF', tablearea: 'Mark a table', picarea: 'Mark a picture', text: 'Text', image: 'Image', cert: 'Signature', table: 'Table', ink: 'Pen', highlight: 'Highlight', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', link: 'Link', whiteout: 'White out', redact: 'Redact' }[type];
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
    const colour = (label, prop) => field(label, h('input', { type: 'color', value: o[prop] || (prop === 'headerColor' && o.color) || '#ffffff', oninput: (e) => set({ [prop]: e.target.value }, prop) }), 'row');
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
    } else if (type === 'cert') {
      const words = (label, prop) => field(label, h('input', { type: 'text', maxlength: 80, value: o[prop] || '', oninput: (e) => { if (prop === 'reason') set({ reason: e.target.value }, prop); else if (e.target.value.trim()) change(() => certItems(App.doc.pages).forEach((c) => { c.it.name = e.target.value; }), `${o.id}name`); } })); // every copy of the stamp has the same signer
      out.push(words('Name', 'name'), words('Reason (optional)', 'reason'), opacity(), note('The date and time are set again when you save, and the PDF is sealed so that later changes can be detected. Add it last: changing the saved file removes the seal.'));
    } else if (type === 'image' && sel) {
      const b = (ic, label, fn, on) => h('button', { type: 'button', class: `icon-btn ${on ? 'on' : ''}`, title: label, 'aria-label': label, 'aria-pressed': on === undefined ? null : String(on), 'data-k': label, html: icon(ic), onclick: fn });
      const edit = (fn, key) => change(() => fn(o), key && `${o.id}${key}`);
      const side = (label, prop, other) => field(label, h('input', { type: 'number', min: 4, max: 5000, value: Math.round(o[prop]), oninput: (e) => { const v = Number(e.target.value); if (v >= 4 && v <= 5000) edit(() => { const f = v / o[prop]; if (prop === 'w') setSize(o, v, o.h * f, 0, 0); else setSize(o, o.w * f, v, 0, 0); }, other); } }));
      if (App.cropping) {
        out.push(note('Drag the edges to choose the part to keep.'), h('button', { type: 'button', class: 'btn primary', onclick: () => cropImage(false) }, 'Done'),
          h('button', { type: 'button', class: 'btn', onclick: () => edit(uncrop) }, 'Show whole picture'));
        return out;
      }
      if (!o.rot && o.w > 120 && o.h > 120) out.push(h('button', { type: 'button', class: 'btn primary', onclick: () => setTool('edit') }, 'Edit what’s inside'));
      out.push(h('div', { class: 'tools-row' }, b('rotateleft', 'Rotate left', () => edit(() => { o.rot = ((o.rot || 0) + 270) % 360; })), b('rotate', 'Rotate right', () => edit(() => { o.rot = ((o.rot || 0) + 90) % 360; })),
        b('fliph', 'Flip left to right', () => edit(() => { o.flipX = !o.flipX; }), !!o.flipX), b('flipv', 'Flip top to bottom', () => edit(() => { o.flipY = !o.flipY; }), !!o.flipY)),
      h('button', { type: 'button', class: 'btn', onclick: () => cropImage(true) }, h('span', { html: icon('crop'), style: { display: 'grid' } }), 'Crop'),
      h('button', { type: 'button', class: 'btn', onclick: replaceImage }, 'Replace picture'),
      h('button', { type: 'button', class: 'btn', onclick: () => setTool('picarea') }, 'Pick out a part'),
      h('div', { class: 'two' }, side('Width', 'w', 'size'), side('Height', 'h', 'size')),
      field('Angle', h('input', { type: 'number', min: -360, max: 360, value: Math.round(o.rot || 0), oninput: (e) => { if (e.target.value !== '' && Math.abs(e.target.value) <= 360) set({ rot: (Number(e.target.value) + 360) % 360 }, 'rot'); } }), 'row'),
      opacity(), note(!o.rot && o.w > 120 && o.h > 120 ? 'Double-click words in the picture to change them. Drag a corner to resize.' : 'Drag a corner to resize. Hold Shift to stretch.'));
    } else if (type === 'edit') {
      out.push(note('Click any text, picture or table on the page to change it.'), h('h3', {}, 'Not outlined?'), note('Drag a box around it, then choose picture or table.'),
        ...(Viewer.views.get(App.current)?.sheets || []).slice(0, 1).map((s) => h('button', { type: 'button', class: 'btn', onclick: () => { if (s.item) { setTool('select'); select(s.item); } else liftImage(pageById(App.current), Viewer.views.get(App.current), s); } }, 'Move the whole picture')),
        h('button', { type: 'button', class: 'btn', onclick: () => setTool('picarea') }, 'Mark a picture'), h('button', { type: 'button', class: 'btn', onclick: () => setTool('tablearea') }, 'Mark a table'),
        note('The original stays in the file, hidden underneath. To remove something private, use Redact.'));
    } else if (type === 'picarea') out.push(note('Drag a box around the part you want. It becomes its own picture that you can move, resize or delete.'));
    else if (type === 'tablearea') out.push(note('Drag a box around the table. For a scan, run Recognise text first.'));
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
      const mut = (fn) => { if (App.editing) { fn(); App.editing.restyle(); this.key = null; this.render(); } else change(() => { fn(); fitItem(o); }); };
      const cols = (n) => mut(() => (n > 0 ? Tbl.insertCol(o, o.cols.length) : Tbl.deleteCol(o, o.cols.length - 1)));
      const rows = (n) => mut(() => (n > 0 ? Tbl.insertRow(o, o.cells.length) : Tbl.deleteRow(o, o.cells.length - 1)));
      const at = App.editing?.cell;
      const act = (label, fn, off) => h('button', { type: 'button', class: 'btn', 'data-k': label, disabled: off, onclick: () => mut(fn) }, label);
      const go = (r, c) => App.editing.moveTo(r, c);
      if (at) {
        out.push(h('h3', {}, `Row ${at.r + 1}, column ${at.c + 1}`), h('div', { class: 'cell-tools' },
          act('Row above', () => { Tbl.insertRow(o, at.r); }), act('Row below', () => { Tbl.insertRow(o, at.r + 1); go(at.r + 1, at.c); }),
          act('Column left', () => { Tbl.insertCol(o, at.c); }), act('Column right', () => { Tbl.insertCol(o, at.c + 1); go(at.r, at.c + 1); }),
          act('Delete row', () => Tbl.deleteRow(o, at.r), o.cells.length < 2), act('Delete column', () => Tbl.deleteCol(o, at.c), o.cols.length < 2)));
      }
      const tableAligner = () => { const now = at ? tableAlign(o, at.c) : o.colAlign ? null : o.align; return h('div', { class: 'seg', role: 'group', 'aria-label': at ? 'Align this column' : 'Align all columns' }, ['left', 'center', 'right'].map((a) => h('button', { type: 'button', 'data-k': a, class: now === a ? 'on' : '', 'aria-pressed': String(now === a), onclick: () => mut(() => { if (at) { o.colAlign ||= o.cols.map(() => o.align); o.colAlign[at.c] = a; } else { o.align = a; delete o.colAlign; } }) }, { left: 'Left', center: 'Centre', right: 'Right' }[a]))); };
      const step = (label, n, fn) => h('div', { class: 'field row' }, h('span', {}, label), h('div', { class: 'stepper' }, h('button', { type: 'button', 'data-k': `${label}-`, 'aria-label': `Remove last ${label.slice(0, -1).toLowerCase()}`, disabled: n <= 1, html: icon('minus'), onclick: () => fn(-1) }), h('output', {}, n), h('button', { type: 'button', 'data-k': `${label}+`, 'aria-label': `Add ${label.slice(0, -1).toLowerCase()}`, html: icon('plus'), onclick: () => fn(1) })));
      out.push(h('button', { type: 'button', class: 'btn', onclick: downloadTable }, 'Download for Excel'), h('button', { type: 'button', class: 'btn', onclick: copyTable }, 'Copy for Google Sheets'),
        !at && note('Double-click a cell to type or to add and remove rows and columns around it. Drag the lines to resize.'), step('Rows', o.cells.length, rows), step('Columns', o.cols.length, cols),
        check('Header row', o.header, (v) => set({ header: v })), o.header && colour('Header colour', 'headerBg'), o.header && colour('Header text', 'headerColor'), check('Shade alternate rows', o.zebra, (v) => mut(() => { o.zebra = v; o.rowOpts?.forEach((r) => { delete r.bg; }); })),
        font(), num('Text size', 'size', 4, 72), tableAligner(), colour('Text colour', 'color'), colour('Border', 'stroke'), num('Border width', 'strokeW', 0, 10, 0.25), optional('Background', 'bg', '#ffffff'), opacity());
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

/* ---------- pictures ---------- */
/** The kept part as it looks on the page: flipping swaps its sides. */
function shownCrop(it) {
  const c = it.crop || { x: 0, y: 0, w: 1, h: 1 };
  return { ...c, x: it.flipX ? 1 - c.x - c.w : c.x, y: it.flipY ? 1 - c.y - c.h : c.y };
}
function setCrop(it, c) {
  c = { ...c, x: it.flipX ? 1 - c.x - c.w : c.x, y: it.flipY ? 1 - c.y - c.h : c.y };
  if (c.w > 0.9995 && c.h > 0.9995) delete it.crop; else it.crop = c;
}
function uncrop(it) {
  if (!it.crop) return;
  const c = shownCrop(it), W = it.w / c.w, H = it.h / c.h;
  const [dx, dy] = rotVec((0.5 - c.x - c.w / 2) * W, (0.5 - c.y - c.h / 2) * H, it.rot || 0);
  it.x += it.w / 2 + dx - W / 2; it.y += it.h / 2 + dy - H / 2; it.w = W; it.h = H;
  delete it.crop;
}
function cropImage(on) { App.cropping = on ? App.selected : null; refresh(); }
async function replaceImage() {
  const s = selection(), [f] = await pickFiles('image/*', false);
  if (!f || !s) return;
  try {
    const asset = await addImageAsset(f), a = App.assets.get(asset);
    change(() => { // same place, fitted inside the old picture's space
      const it = findItem(s.item.id)?.item;
      if (!it) return;
      const k = Math.min(it.w / a.w, it.h / a.h);
      setSize(it, a.w * k, a.h * k, 0, 0);
      it.asset = asset; delete it.crop; delete it.flipX; delete it.flipY;
    });
  } catch (e) { toast(e.message, 'error'); }
}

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
