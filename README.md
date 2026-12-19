# Comic Reader

Reads comics aloud on your phone. Open a PDF, CBZ or CBR; text is found on-device with OCR (Tesseract.js) and spoken with the phone's own voice. Nothing is uploaded.

## Use it
1. Open the app's web address on your phone (GitHub Pages, see below).
2. Add it to the home screen (Share menu on iPhone, ⋮ menu on Android).
3. Open it once on Wi-Fi so the OCR files (about 15 MB) get cached; after that it works offline.
4. Tap **Open comic**, pick a PDF, CBZ or CBR, press play.

Settings (gear icon): voice, speed, auto page turn, right-to-left for manga, hide page image, jump to page.

## Deploy
Static files only, no build step. In the repo's Settings → Pages, choose "Deploy from a branch", branch `main`, folder `/ (root)`.

## Layout
- `index.html`, `style.css`, `app.js`: interface and playback
- `source.js`: opens PDF (PDF.js) and CBZ (JSZip), renders pages to canvas
- `ocr.js`: Tesseract.js worker; `text.js`: groups OCR lines into speech bubbles and orders them
- `sw.js`: service worker for offline use
- `vendor/`: PDF.js 4.10 (legacy build), Tesseract.js 5.1 with English data, JSZip, node-unrar-js 2.0 (bundled with esbuild into `vendor/unrar/unrar.min.js`, plus its WASM)

## Limits
- English only. Other languages need their traineddata added to `vendor/tesseract/lang/`.
- Stylised lettering and text over busy art may be missed or misread.
- Reading order is rows top-to-bottom, left-to-right (or reversed per row in manga mode); staggered layouts can come out in the wrong order.
- CBR is read fully in memory, so very large archives (several hundred MB) may fail on low-memory phones. CB7/7z is not supported.
- Locked-screen playback depends on the phone and browser.
