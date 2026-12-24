/* Certificate signatures. The stamp on the page shows who signed and when; on
   saving, the whole file is sealed with a real digital signature (PKCS#7), so
   PDF apps can tell whether it was changed afterwards. The certificate is made
   on this device, so it does not prove who the signer is. */
'use strict';

/* ---------- the stamp ---------- */
let sealTime = null; // while saving, every stamp shows the moment of signing
const pad2 = (n) => String(n).padStart(2, '0');
const utcOffset = (d, colon = ':') => { const m = -d.getTimezoneOffset(), a = Math.abs(m); return `${m < 0 ? '-' : '+'}${pad2(Math.floor(a / 60))}${colon}${pad2(a % 60)}`; };
const dayText = (d) => `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getFullYear()}`;
const clockText = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} UTC${utcOffset(d)}`;

/** The stamp as simple items, so that screen and saved file draw the same thing. */
function certParts(it) {
  const d = sealTime || new Date(it.date), pad = it.h * 0.08, left = it.w * 0.44, room = it.w - left - pad;
  const lines = [['Digitally signed by', false], [it.name, true], [`Date: ${dayText(d)}`, false], [`Time: ${clockText(d)}`, false], ...(it.reason ? [[`Reason: ${it.reason}`, false]] : [])];
  const look = { type: 'text', font: 'sans', color: '#17212a', align: 'left', lh: 1.25, bg: null, rot: 0, opacity: it.opacity ?? 1 };
  const base = Math.min((it.h - pad * 2) / (lines.length * 1.25), it.h * 0.15);
  const step = (it.h - pad * 2) / lines.length, parts = [{ type: 'rect', x: 0, y: 0, w: it.w, h: it.h, stroke: '#8b949d', strokeW: Math.max(0.4, it.h * 0.01), fill: null, opacity: look.opacity }];
  const a = App.assets.get(it.asset), s = Math.min((left - pad * 2) / a.w, (it.h - pad * 2) / a.h);
  parts.push({ type: 'image', asset: it.asset, w: a.w * s, h: a.h * s, x: pad + (left - pad * 2 - a.w * s) / 2, y: (it.h - a.h * s) / 2, opacity: look.opacity });
  lines.forEach(([text, bold], i) => {
    const one = Metrics.width(text, { ...look, bold, size: 100 }) / 100;
    const size = Math.min(base, (room - TEXT_PAD * 2 - 0.5) / one);
    parts.push({ ...look, text, bold, size, x: left, y: pad + i * step + (step - size * 1.25) / 2 - TEXT_PAD, w: room, h: size * 1.25 + TEXT_PAD * 2 });
  });
  return parts;
}
const certItems = (pages) => pages.flatMap((page) => page.items.filter((i) => i.type === 'cert').map((it) => ({ page, it })));

/* ---------- building blocks of certificates (DER) ---------- */
const bytesOf = (...list) => { const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0)); let o = 0; for (const b of list) { out.set(b, o); o += b.length; } return out; };
function der(tag, ...body) {
  const b = bytesOf(...body), n = b.length, len = [];
  if (n < 128) len.push(n); else { for (let v = n; v; v >>>= 8) len.unshift(v & 255); len.unshift(128 | len.length); }
  return bytesOf([tag, ...len], b);
}
const Der = {
  seq: (...p) => der(0x30, ...p),
  set: (...p) => der(0x31, ...p.sort((a, b) => { for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; })),
  int: (b) => der(0x02, b[0] & 128 ? [0] : [], b),
  oid: (s) => { const p = s.split('.').map(Number), out = [p[0] * 40 + p[1]]; for (const v of p.slice(2)) { const x = [v & 127]; for (let q = Math.floor(v / 128); q; q = Math.floor(q / 128)) x.unshift((q & 127) | 128); out.push(...x); } return der(0x06, out); },
  text: (s) => der(0x0c, new TextEncoder().encode(s)),
  time: (d) => { const s = d.toISOString().replace(/[-:T]/g, '').slice(0, 14); return d.getUTCFullYear() < 2050 ? der(0x17, new TextEncoder().encode(`${s.slice(2)}Z`)) : der(0x18, new TextEncoder().encode(`${s}Z`)); },
};
const OID = { rsaSha256: '1.2.840.113549.1.1.11', rsa: '1.2.840.113549.1.1.1', sha256: '2.16.840.1.101.3.4.2.1', data: '1.2.840.113549.1.7.1', signed: '1.2.840.113549.1.7.2', type: '1.2.840.113549.1.9.3', digest: '1.2.840.113549.1.9.4', time: '1.2.840.113549.1.9.5', name: '2.5.4.3', keyUsage: '2.5.29.15' };
const algorithm = (id) => Der.seq(Der.oid(id), der(0x05));

/* ---------- the signer's certificate, kept on this device ---------- */
const Signers = {
  memory: new Map(),
  db() { return new Promise((res, rej) => { const r = indexedDB.open('mypdf-signers', 1); r.onupgradeneeded = () => r.result.createObjectStore('signers', { keyPath: 'name' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async store(mode, fn) { const db = await this.db(); try { return await new Promise((res, rej) => { const q = fn(db.transaction('signers', mode).objectStore('signers')); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); } finally { db.close(); } },
  /** The same person keeps the same certificate, so their documents can be matched. */
  async get(name) {
    if (!globalThis.crypto?.subtle) throw new Error('Certificate signing needs the app opened from its https address or installed.');
    const known = this.memory.get(name) || await this.store('readonly', (s) => s.get(name)).catch(() => null);
    if (known && known.until > Date.now() + 86400000) return known;
    const made = await this.make(name);
    this.memory.set(name, made);
    await this.store('readwrite', (s) => s.put(made)).catch((e) => console.warn('Certificate kept for this visit only', e));
    return made;
  },
  async make(name) {
    // The private key cannot be read out again, not even by this app.
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, false, ['sign', 'verify']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    const serial = crypto.getRandomValues(new Uint8Array(16)); serial[0] = (serial[0] & 127) | 1;
    const who = Der.seq(Der.set(Der.seq(Der.oid(OID.name), Der.text(name)))), from = new Date(Date.now() - 86400000), until = new Date(Date.now() + 5 * 365 * 86400000);
    const usage = Der.seq(Der.seq(Der.oid(OID.keyUsage), der(0x01, [255]), der(0x04, der(0x03, [6, 0xc0]))));
    const body = Der.seq(der(0xa0, Der.int([2])), Der.int(serial), algorithm(OID.rsaSha256), who, Der.seq(Der.time(from), Der.time(until)), who, spki, der(0xa3, usage));
    const cert = Der.seq(body, algorithm(OID.rsaSha256), der(0x03, [0], new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, body))));
    return { name, key: pair.privateKey, cert, serial, who, until: until.getTime() };
  },
};
async function signedMessage(signer, content, when) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
  const attr = (id, v) => Der.seq(Der.oid(id), Der.set(v));
  const attrs = Der.set(attr(OID.type, Der.oid(OID.data)), attr(OID.time, Der.time(when)), attr(OID.digest, der(0x04, digest)));
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer.key, attrs));
  const info = Der.seq(Der.int([1]), Der.seq(signer.who, Der.int(signer.serial)), algorithm(OID.sha256), bytesOf([0xa0], attrs.slice(1)), algorithm(OID.rsa), der(0x04, signature));
  return Der.seq(Der.oid(OID.signed), der(0xa0, Der.seq(Der.int([1]), Der.set(algorithm(OID.sha256)), Der.seq(Der.oid(OID.data)), der(0xa0, signer.cert), Der.set(info))));
}

/* ---------- sealing the file ---------- */
const HOLE = 9999999999; // stands in for numbers only known once the file is written
/** Adds the signature field, still empty, over the first stamp. */
function addSeal(out, { it, pdfPage, rect }, when) {
  const ctx = out.context, stamp = `D:${when.getFullYear()}${pad2(when.getMonth() + 1)}${pad2(when.getDate())}${pad2(when.getHours())}${pad2(when.getMinutes())}${pad2(when.getSeconds())}${utcOffset(when, "'")}'`;
  const value = ctx.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, HOLE, HOLE, HOLE], Contents: L.PDFHexString.of('0'.repeat(12000)), M: L.PDFString.of(stamp), Name: L.PDFHexString.fromText(it.name) });
  if (it.reason) value.set(N('Reason'), L.PDFHexString.fromText(it.reason));
  let acro = out.catalog.lookup(N('AcroForm'));
  if (!acro) { acro = ctx.obj({ Fields: [] }); out.catalog.set(N('AcroForm'), ctx.register(acro)); }
  const look = ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]] })); // the stamp itself is part of the page
  const field = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: L.PDFHexString.fromText(`Signature ${uid()}`), V: ctx.register(value), F: 132, Rect: rect, P: pdfPage.ref, AP: { N: look } }));
  pdfPage.node.addAnnot(field);
  acro.lookup(N('Fields')).push(field);
  acro.set(N('SigFlags'), ctx.obj(3));
}
/** Signs everything in the file except the space the signature itself sits in. */
async function fillSeal(bytes, name, when) {
  const text = new TextDecoder('latin1').decode(bytes), range = text.match(new RegExp(`/ByteRange \\[ ?0 ${HOLE} ${HOLE} ${HOLE} ?\\]`));
  const open = range ? text.indexOf('<', text.indexOf('/Contents', range.index)) : -1, close = text.indexOf('>', open);
  if (open < 0 || close < 0) throw new Error('the signature could not be added.');
  const put = (s, at) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  put(`/ByteRange [0 ${open} ${close + 1} ${bytes.length - close - 1}]`.padEnd(range[0].length), range.index);
  const message = await signedMessage(await Signers.get(name), bytesOf(bytes.subarray(0, open), bytes.subarray(close + 1)), when);
  const hex = Array.from(message, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length > close - open - 1) throw new Error('the signature is too large.');
  put(hex.padEnd(close - open - 1, '0'), open + 1);
  return bytes;
}
/** Signatures already in a file cannot survive a change. Their picture stays, as a plain stamp. */
function retireSignatures(srcDoc) {
  const acro = srcDoc.catalog.lookup(N('AcroForm'));
  if (!(acro instanceof L.PDFDict)) return;
  const walk = (kids, type) => {
    if (!(kids instanceof L.PDFArray)) return;
    for (let i = kids.size() - 1; i >= 0; i--) {
      const d = kids.lookup(i);
      if (!(d instanceof L.PDFDict)) continue;
      const ft = d.lookup(N('FT')) || type, sub = d.lookup(N('Kids'));
      if (ft === N('Sig') && d.lookup(N('V'))) {
        for (const w of sub instanceof L.PDFArray ? sub.asArray().map((r) => srcDoc.context.lookup(r)) : [d]) { w.set(N('Subtype'), N('Stamp')); for (const k of ['FT', 'V', 'T', 'Parent', 'Ff', 'MK', 'DA', 'Lock', 'SV']) w.delete(N(k)); }
        kids.remove(i);
      } else walk(sub, ft);
    }
  };
  walk(acro.lookup(N('Fields')));
}
