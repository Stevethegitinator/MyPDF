/* Changing tables, and sending them to Excel or Google Sheets. */
'use strict';

/* ---------- rows and columns ---------- */
const Tbl = {
  insertRow(t, i) {
    t.cells.splice(i, 0, Array(t.cols.length).fill(''));
    if (t.rowOpts) { const near = t.rowOpts[i] && i > 0 ? t.rowOpts[i] : t.rowOpts[Math.max(0, i - 1)]; t.rowOpts.splice(i, 0, near?.h ? { h: near.h } : {}); }
  },
  deleteRow(t, i) { if (t.cells.length > 1) { t.cells.splice(i, 1); t.rowOpts?.splice(i, 1); } },
  insertCol(t, i) {
    t.cells.forEach((r) => r.splice(i, 0, ''));
    t.cols.splice(i, 0, 1 / t.cols.length);
    t.colAlign?.splice(i, 0, 'left');
    this.normalise(t);
  },
  deleteCol(t, i) {
    if (t.cols.length < 2) return;
    t.cells.forEach((r) => r.splice(i, 1)); t.cols.splice(i, 1); t.colAlign?.splice(i, 1);
    this.normalise(t);
  },
  normalise(t) { const sum = t.cols.reduce((a, b) => a + b, 0); t.cols = t.cols.map((c) => c / sum); },
};

/* ---------- the values to send ---------- */
/** Cell texts, leaving out anything under a redaction. */
function safeCells(page, it) {
  const marks = page.items.filter((i) => i.type === 'redact').map(bounds);
  if (!marks.length) return it.cells.map((r) => [...r]);
  const { colW, rows } = layoutTable(it), cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  let y = 0;
  return it.cells.map((row, r) => {
    let x = 0;
    const out = row.map((text, c) => {
      const [dx, dy] = rotVec(x + colW[c] / 2 - it.w / 2, y + rows[r].h / 2 - it.h / 2, it.rot || 0);
      const box = bounds({ x: cx + dx - colW[c] / 2, y: cy + dy - rows[r].h / 2, w: colW[c], h: rows[r].h, rot: it.rot });
      x += colW[c];
      return marks.some((m) => overlaps(box, m)) ? '' : text;
    });
    y += rows[r].h;
    return out;
  });
}
/** Every table in the document: added or edited ones, and ruled ones still in the PDF. */
async function allTables(say, cancelled) {
  const out = [];
  for (const [i, page] of App.doc.pages.entries()) {
    if (cancelled()) break;
    say(`Looking for tables on page ${i + 1} of ${App.doc.pages.length}`);
    const marks = page.items.filter((q) => q.type === 'redact').map(bounds);
    const found = [
      ...page.items.filter((q) => q.type === 'table').map((it) => ({ y: it.y, cells: safeCells(page, it), widths: it.cols.map((c) => c * it.w), header: it.header })),
      ...(await findTables(page)).map((t) => ({ y: t.y, cells: t.cells.map((r) => r.map((ws) => cellText(ws.filter((w) => !marks.some((m) => overlaps(w, m)))))), widths: t.xs.slice(1).map((x, k) => x - t.xs[k]), header: t.cells[0].flat().length > 0 && t.cells[0].flat().every((w) => w.bold) })),
    ].filter((t) => t.cells.flat().some((c) => c.trim())).sort((a, b) => a.y - b.y);
    found.forEach((t, k) => out.push({ ...t, name: found.length > 1 ? `Page ${i + 1} table ${k + 1}` : `Page ${i + 1}` }));
  }
  return out;
}

/** Reads a cell as a number when that is safe. Codes such as 007 stay text. */
function cellValue(text) {
  const t = text.trim().replace(/[\u2212\u2013](?=[\d$£€.])/, '-');
  const m = t.match(/^(\()?(-)?\s?([$£€])?\s?(-)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s?(%)?(\))?$/);
  if (!m || !!m[1] !== !!m[8] || (/^0\d/.test(m[5])) || m[5].replace(/,/g, '').length + (m[6]?.length || 0) > 15) return null;
  let value = Number(m[5].replace(/,/g, '') + (m[6] || ''));
  if (m[1] || m[2] || m[4]) value = -value;
  const dec = !!m[6];
  if (m[7]) return { value: Number((value / 100).toPrecision(15)), style: dec ? 'pct2' : 'pct' };
  if (m[3]) return { value, style: { $: 'usd', '£': 'gbp', '€': 'eur' }[m[3]] + (dec ? '2' : '') };
  return { value, style: m[5].includes(',') ? (dec ? 'th2' : 'th') : dec && m[6].length === 3 ? 'dec2' : 'plain' };
}

/* ---------- the Excel file ---------- */
const xml = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (n) => (n > 25 ? colName(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
const FORMATS = { plain: 0, dec2: 2, th: 3, th2: 4, pct: 9, pct2: 10, usd: 164, usd2: 165, gbp: 166, gbp2: 167, eur: 168, eur2: 169 };
const STYLE_ORDER = ['text', 'head', ...Object.keys(FORMATS)];

function makeXlsx(tables) {
  const names = new Set();
  const sheets = tables.map((t, i) => {
    const base = (t.name || `Table ${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 26).trim() || `Table ${i + 1}`;
    let name = base, n = 2;
    while (names.has(name.toLowerCase())) name = `${base} ${n++}`;
    names.add(name.toLowerCase());
    const rows = t.cells.map((row, r) => `<row r="${r + 1}">${row.map((text, c) => {
      const ref = `${colName(c)}${r + 1}`, head = t.header && r === 0, num = head ? null : cellValue(text);
      if (num) return `<c r="${ref}" s="${STYLE_ORDER.indexOf(num.style)}"><v>${num.value}</v></c>`;
      return text ? `<c r="${ref}" s="${head ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>` : head ? `<c r="${ref}" s="1"/>` : '';
    }).join('')}</row>`).join('');
    const cols = t.widths.map((w, c) => {
      const longest = Math.max(...t.cells.map((r) => Math.max(...r[c].split('\n').map((q) => q.length))));
      return `<col min="${c + 1}" max="${c + 1}" width="${clamp(Math.max(longest + 2, w / 7), 8, 60).toFixed(1)}" customWidth="1"/>`;
    }).join('');
    const view = t.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
    return { name, xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${view}<cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>` };
  });
  const NS = 'http://schemas.openxmlformats.org', REL = `${NS}/officeDocument/2006/relationships`, TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const money = [['usd', '&quot;$&quot;'], ['gbp', '&quot;£&quot;'], ['eur', '&quot;€&quot;']].flatMap(([k, s]) => [[FORMATS[k], `${s}#,##0`], [FORMATS[`${k}2`], `${s}#,##0.00`]]);
  const xf = (o = '') => `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" ${o}</xf>`;
  const styles = `<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="${money.length}">${money.map(([id, f]) => `<numFmt numFmtId="${id}" formatCode="${f}"/>`).join('')}</numFmts>`
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6EAEE"/></patternFill></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${STYLE_ORDER.length}">${xf('applyAlignment="1"><alignment vertical="top" wrapText="1"/>')}<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>${Object.values(FORMATS).map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const enc = new TextEncoder(), HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files = {
    '[Content_Types].xml': `<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${NS}/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styles,
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml])),
  };
  return zip(Object.entries(files).map(([name, s]) => ({ name, bytes: enc.encode(HEAD + s) })), `${TYPE}.sheet`);
}

function selectedTable() {
  finishEditing();
  const s = selection();
  return s?.item.type === 'table' ? { name: 'Table', cells: safeCells(s.page, s.item), widths: s.item.cols.map((c) => c * s.item.w), header: s.item.header } : null;
}
function downloadTable() {
  const t = selectedTable();
  if (t) { download(makeXlsx([t]), `${fileName(App.doc.name)}-table.xlsx`); toast('Table saved as an Excel file'); }
}
/** Puts the table on the clipboard, ready to paste into Google Sheets or Excel. */
async function copyTable() {
  const t = selectedTable();
  if (!t) return;
  // A spreadsheet would run text starting with these as a formula, so mark it as plain text.
  const rows = t.cells.map((r) => r.map((c) => { const s = c.replace(/\s+/g, ' ').trim(); return /^[=+@-]/.test(s) && !cellValue(s) ? `'${s}` : s; }));
  const plain = rows.map((r) => r.join('\t')).join('\n'), html = `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${xml(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  try {
    if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([plain], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
    else await navigator.clipboard.writeText(plain);
    toast('Copied. Paste it into Google Sheets or Excel.');
  } catch { toast('The browser blocked copying. Use Download for Excel instead.', 'error'); }
}
async function exportTables() {
  finishEditing();
  await attempt('Looking for tables…', async (say, cancelled) => {
    const tables = await allTables(say, cancelled);
    if (cancelled()) return;
    if (!tables.length) return toast('No tables with lines were found. For others, choose Edit PDF and mark the table’s area first.', 'error');
    download(makeXlsx(tables), `${fileName(App.doc.name)}-tables.xlsx`);
    toast(tables.length === 1 ? 'One table exported' : `${tables.length} tables exported, one per sheet`);
  }, true);
}
