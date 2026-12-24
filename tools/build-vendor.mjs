// Regenerates vendor/ from npm packages. The app itself has no build step: you
// only need this to upgrade a library. Everything is wrapped as a classic script
// so MyPDF also works when index.html is opened straight from disk (file://),
// where browsers block modules, fetch() and worker URLs.
//
//   npm i pdfjs-dist@4.10.38 @cantoo/pdf-lib@2.11.1 @pdf-lib/fontkit@1.1.1 \
//         tesseract.js@7.0.0 @tesseract.js-data/eng@1.0.0 esbuild @fontsource/{dancing-script,...}
//   node tools/build-vendor.mjs <path to that node_modules>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const nm = path.resolve(process.argv[2] || 'node_modules');
const out = path.resolve(import.meta.dirname, '../vendor');
const esbuild = (await import(pathToFileURL(`${nm}/esbuild/lib/main.js`))).default;
const read = (f, enc = 'utf8') => fs.readFileSync(`${nm}/${f}`, enc);
const write = (f, s) => fs.writeFileSync(`${out}/${f}`, s);
const asString = (s) => JSON.stringify(s).replace(/<\/script/gi, '<\\/script');
const strip = (s) => s.replace(/\/\/# sourceMappingURL=.*$/gm, '');

const iife = async (entry, globalName) => (await esbuild.build({
  entryPoints: [`${nm}/${entry}`], bundle: true, minify: true, format: 'iife',
  globalName, write: false, platform: 'browser', legalComments: 'none',
  external: ['module', 'fs', 'http', 'https', 'url', 'canvas', 'path2d'],
  define: { 'import.meta.url': '""' }, logLevel: 'error',
})).outputFiles[0].text;

fs.mkdirSync(out, { recursive: true });
write('pdf.js', await iife('pdfjs-dist/legacy/build/pdf.mjs', 'pdfjsLib'));
write('pdf.worker.js', `window.PDF_WORKER_SOURCE=${asString(await iife('pdfjs-dist/legacy/build/pdf.worker.mjs', 'pdfjsWorker'))};`);
write('pdf-lib.js', strip(read('@cantoo/pdf-lib/dist/pdf-lib.min.js')));
write('fontkit.js', strip(read('@pdf-lib/fontkit/dist/fontkit.umd.min.js')));

const dir = (d) => Object.fromEntries(fs.readdirSync(`${nm}/${d}`)
  .filter((f) => !f.startsWith('LICENSE'))
  .map((f) => [f, read(`${d}/${f}`, 'base64')]));
write('pdf-fonts.js', `window.PDF_FONTS=${JSON.stringify(dir('pdfjs-dist/standard_fonts'))};`);
write('pdf-cmaps.js', `window.PDF_CMAPS=${JSON.stringify(dir('pdfjs-dist/cmaps'))};`);

// tesseract.js 7.0.0 passes a supplied model's bytes where its name belongs.
const fixLangs = (s) => {
  const fixed = s.replaceAll('"string"==typeof t?t:t.data', '"string"==typeof t?t:t.code');
  if (fixed === s) throw new Error('tesseract.js changed: check whether the language name fix is still needed');
  return fixed;
};
// Text recognition: engine, worker and English model in one lazily loaded file.
const worker = `${strip(read('tesseract.js-core/tesseract-core-simd-lstm.wasm.js'))}
;self.TesseractCore=self.TesseractCore||self.TesseractCoreWASM;
${fixLangs(strip(read('tesseract.js/dist/worker.min.js')))}`;
write('ocr.js', `${strip(read('tesseract.js/dist/tesseract.min.js'))}
;window.OCR_WORKER_SOURCE=${asString(worker)};
window.OCR_ENG_MODEL=${JSON.stringify(read('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'base64'))};`);

// Handwriting styles for typed signatures.
const hands = ['dancing-script', 'great-vibes', 'caveat', 'sacramento', 'allura', 'homemade-apple', 'mr-dafoe', 'herr-von-muellerhoff', 'alex-brush', 'parisienne', 'satisfy', 'reenie-beanie', 'kristi', 'la-belle-aurore', 'mrs-saint-delafield', 'marck-script'];
const title = (s) => s.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
write('sign-fonts.js', `window.SIGN_FONTS=${JSON.stringify(Object.fromEntries(hands.map((f) => [title(f), read(`@fontsource/${f}/files/${f}-latin-400-normal.woff2`, 'base64')])))};`);

write('LICENSES.txt', [
  ['pdf.js (Apache-2.0)', 'pdfjs-dist/LICENSE'],
  ['Foxit fonts bundled with pdf.js', 'pdfjs-dist/standard_fonts/LICENSE_FOXIT'],
  ['Liberation fonts bundled with pdf.js', 'pdfjs-dist/standard_fonts/LICENSE_LIBERATION'],
  ['@cantoo/pdf-lib (MIT)', '@cantoo/pdf-lib/LICENSE.md'],
  ['tesseract.js, tesseract.js-core and the English model (Apache-2.0)', 'tesseract.js/LICENSE.md'],
  ...hands.map((f) => [`${title(f)} font`, `@fontsource/${f}/LICENSE`]),
].map(([t, f]) => `===== ${t} =====\n\n${read(f)}`).join('\n\n')
  + '\n\n===== @pdf-lib/fontkit (MIT) =====\n\nhttps://github.com/Hopding/fontkit\n');
