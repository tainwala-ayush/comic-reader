# Comic Reader

Reads comics aloud on your phone. Open a PDF, CBZ or CBR; text is found on-device with OCR (Tesseract.js) and spoken with the phone's own voice. Nothing is uploaded.

## Use it
1. Open the app's web address on your phone (GitHub Pages, see below).
2. Add it to the home screen (Share menu on iPhone, ⋮ menu on Android).
3. Open it once on Wi-Fi so the reading models (about 45 MB) get cached; after that it works offline.
4. Tap **Open**, pick a PDF, CBZ or CBR, press play. Comics you open are kept in the app (up to 6, 600 MB) under **Continue reading**, so you can resume in one tap.

Tap a speech bubble on the page to start reading from it. Captions (narration boxes) are read in a lower voice, or in a second voice you choose in settings.

Settings (gear icon): voice, caption voice, speed, auto page turn, right-to-left for manga, skip sound effects, keep playing when locked (experimental), show detected panels, text reader (PaddleOCR or Tesseract), jump to page.

## How a page is read
1. The page is rendered to an image (at most 2000 px on the long side).
2. **PaddleOCR** (PP-OCRv4 detector and recogniser, ONNX, run with ONNX Runtime Web in WebAssembly) finds and reads text lines. Tesseract 5 is available as an alternative engine.
3. Lines are merged into speech bubbles; sound effects (much larger lettering than the page's dialogue) are dropped; missing spaces are restored with a word list.
4. **Panels** are found by recursive gutter cutting (XY-cut) and bubbles are read panel by panel, then top-to-bottom and left-to-right inside each panel (reversed for manga).
5. Narration boxes are detected by a tinted fill or a wide flat box on a panel's edge.
6. Results are cached in IndexedDB, so a page you have read before is instant.

## Deploy
Static files only, no build step. In the repo's Settings → Pages, choose "Deploy from a branch", branch `main`, folder `/ (root)`.

## Layout
- `index.html`, `style.css`, `app.js`: interface, library and playback
- `source.js`: opens PDF (PDF.js), CBZ (JSZip) and CBR (WASM unrar), renders pages to canvas
- `ocr.js`: page pipeline and the Tesseract path; `paddle.js`: PaddleOCR on ONNX Runtime
- `text.js`: bubble grouping, sound-effect filter, reading order, caption detection; `panels.js`: panel detection; `split.js` + `words.txt`: space recovery
- `store.js`: IndexedDB library and OCR cache
- `sw.js`: service worker (app files network-first, `vendor/` cache-first)
- `vendor/`: PDF.js 4.10 (legacy build), Tesseract.js 5.1 with English data, JSZip, node-unrar-js 2.0 (bundled with esbuild into `vendor/unrar/unrar.min.js`, plus its WASM), ONNX Runtime Web (single-threaded WASM), PP-OCRv4 detection and recognition models (PaddleOCR, Apache-2.0, from the MIT-licensed `@gutenye/ocr-models` package)

## Limits
- English letters only. The recogniser also knows Chinese characters, but the app targets English lettering.
- Stylised lettering and text over busy art may be missed or misread. Rotated lettering is not read.
- Panel detection needs clear gutters. Full-bleed pages, overlapping or borderless panels fall back to row order.
- Caption detection is a heuristic; some narration boxes will be read as speech, and some speech as narration.
- CBR/CBZ are read fully into memory, so very large archives (several hundred MB) may fail on low-memory phones. CB7/7z is not supported.
- Playing with the screen locked depends on the phone and browser; iPhone Safari may still pause speech.
