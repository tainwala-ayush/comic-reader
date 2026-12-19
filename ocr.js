// Page reading pipeline: OCR (PaddleOCR by default, Tesseract as the alternative) -> bubbles -> panels -> reading order.
import { extractBubbles } from './text.js';
import { panelsFromCanvas } from './panels.js';
import { paddleLines } from './paddle.js';
import { loadWords, fixSpaces } from './split.js';

let tessPromise = null;
let chain = Promise.resolve(); // one page at a time
const abs = (p) => new URL(p, location.href).href;

// ---- Tesseract (alternative engine) ----
function getTesseract(onProgress) {
  if (!tessPromise) {
    tessPromise = (async () => {
      if (!window.Tesseract) throw new Error('OCR library failed to load.');
      const w = await window.Tesseract.createWorker('eng', 1, {
        workerPath: abs('vendor/tesseract/worker.min.js'),
        corePath: abs('vendor/tesseract/core/'),
        langPath: abs('vendor/tesseract/lang/'),
        workerBlobURL: false,
        gzip: true,
        logger: (m) => onProgress?.(m),
      });
      // Automatic page segmentation (PSM 3) splits separate speech bubbles best in testing.
      // (The worker's default is single-block mode, which glues side-by-side bubbles together.)
      await w.setParameters({ tessedit_pageseg_mode: '3' });
      return w;
    })().catch((e) => { tessPromise = null; throw e; });
  }
  return tessPromise;
}

// Grayscale + contrast stretch (2nd-98th percentile) helps Tesseract on coloured panels.
function enhance(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; d[i] = g; hist[g]++; }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

async function tesseractLines(canvas, onProgress) {
  const worker = await getTesseract(onProgress);
  const { data } = await worker.recognize(enhance(canvas), {}, { blocks: true });
  let lines = data.lines;
  if (!lines && data.blocks) lines = data.blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  return lines || [];
}

// ---- Caption detection helper: typical background colour behind a bubble's text ----
function fillSampler(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return (b) => {
    const pad = 4;
    const x = Math.max(0, Math.floor(b.x0 - pad)), y = Math.max(0, Math.floor(b.y0 - pad));
    const w = Math.min(canvas.width - x, Math.ceil(b.x1 - b.x0 + 2 * pad)), h = Math.min(canvas.height - y, Math.ceil(b.y1 - b.y0 + 2 * pad));
    if (w < 2 || h < 2) return null;
    const px = ctx.getImageData(x, y, w, h).data;
    const lum = [];
    for (let i = 0; i < px.length; i += 4) lum.push((px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8);
    const med = lum.slice().sort((p, q) => p - q)[lum.length >> 1];
    let r = 0, g = 0, bl = 0, n = 0;
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      if (lum[j] >= med) { r += px[i]; g += px[i + 1]; bl += px[i + 2]; n++; }
    }
    return n ? { r: r / n, g: g / n, b: bl / n } : null;
  };
}

// opts: { engine: 'paddle' | 'tesseract', rtl, skipSfx }
export function readPage(canvas, opts = {}, onProgress) {
  const run = async () => {
    let lines, minConf, usedEngine = opts.engine || 'paddle';
    if (usedEngine === 'paddle') {
      try {
        lines = await paddleLines(canvas, onProgress);
        minConf = 60;
      } catch (e) {
        console.warn('PaddleOCR unavailable, falling back to Tesseract:', e);
        usedEngine = 'tesseract';
      }
    }
    if (usedEngine === 'tesseract') { lines = await tesseractLines(canvas, onProgress); minConf = 50; }
    const panels = panelsFromCanvas(canvas, { rtl: !!opts.rtl });
    const bubbles = extractBubbles(lines, { rtl: !!opts.rtl, minConf, panels, skipSfx: opts.skipSfx !== false, fillOf: fillSampler(canvas) });
    const rank = await loadWords();
    for (const b of bubbles) b.text = fixSpaces(b.text, rank);
    return { bubbles, panels, engine: usedEngine };
  };
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}
