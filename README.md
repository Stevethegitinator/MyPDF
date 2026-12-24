# MyPDF

Create, edit, sign and organise PDFs in the browser. Plain HTML, CSS and
JavaScript with no build step. Files are processed on the device and never
uploaded.

## Run it

Open `index.html` directly, or serve the folder to be able to install it and use
it offline:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000. Browsers only offer to install from `localhost`
or an `https://` address, so put this folder on any static host to install it on
other devices. On iPhone and iPad, use Share, then Add to Home Screen. In Chrome
and Edge on a computer, the installed app can also be chosen under "Open with"
for PDF files.

## What it does

- **Create** blank documents, or PDFs from images.
- **Edit** with text, tables, images, signatures, drawing, shapes, highlights,
  links and white out. Form fields can be filled in.
- **Edit PDF** changes what is already on a page: click text, a picture or a
  table. Pictures can be moved, resized, rotated, flipped, cropped or replaced.
  Tables get editable cells, rows and columns. Drag a box around a table that has
  no grid lines. In screenshots and scans, the words are read
  automatically and illustrations inside the flat picture are found too. Drag a
  box around anything that was missed.
- **Sign** by drawing, typing in one of 16 handwriting styles, or from a picture.
  Add a certificate to stamp the name, date and time, and seal the saved file with
  a digital signature. The certificate is self-made, so it shows whether the file
  was changed, not who the signer really is.
- **Export tables** to an Excel file (File menu, one sheet per table), or copy one
  into Google Sheets.
- **Organise**: merge, split, reorder, rotate, duplicate, delete, extract.
- **Finish** with a watermark, page numbers, headers and footers.
- **Redact**, protect with a password (AES-256), and recognise text in scans.
- **Export** as PDF or images, or print.

## Worth knowing

- **Redact** removes content for good: pages with redactions are saved as
  pictures with the marked areas painted out, and form fields, bookmarks and the
  document title are not carried over. **White out** and **Edit PDF** only
  cover the original, which stays in the file.
- Digital signatures already in a PDF stop being valid once it is saved again.
- Edit PDF works on photos and other pictures, but not on logos drawn with lines
  and curves. Merged table cells are split, with the text kept in the first.
- Text recognition is English only.
- When releasing, raise `APP_VERSION` in `js/core.js` and `VERSION` in `sw.js`
  together, so that open and installed copies know to update.
- Text in scripts such as Chinese or Arabic, and emoji, is saved as a picture.

## Code

| File | Role |
| --- | --- |
| `js/core.js` | State, undo, opening files |
| `js/items.js` | Measuring, laying out and showing added items |
| `js/export.js` | Writing the PDF, redaction, forms, zip |
| `js/viewer.js` | Page view, editing gestures, form filling |
| `js/detect.js` | Finding pictures and tables in a page, making them editable |
| `js/certificate.js` | Certificate stamp and digital signature |
| `js/tables.js` | Table changes, Excel and Sheets export |
| `js/pages.js`, `js/panel.js`, `js/dialogs.js`, `js/main.js` | Interface |
| `sw.js`, `manifest.webmanifest` | Offline use and installing |
| `vendor/` | pdf.js, pdf-lib, fontkit, tesseract.js; see `tools/build-vendor.mjs` |

After changing anything in `vendor/`, raise `VENDOR` in `sw.js`.

## Publishing

`.github/workflows/pages.yml` publishes the app to GitHub Pages on every push to
`main`. Set Settings > Pages > Source to "GitHub Actions" first.
