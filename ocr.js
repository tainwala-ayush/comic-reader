// On-device OCR via Tesseract.js (all files served from ./vendor, so it works offline once cached).
import { extractBubbles } from './text.js';

let workerPromise = null;
let chain = Promise.resolve(); // one page at a time

const abs = (p) => new URL(p, location.href).href;

function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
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
      // (The worker's default is single-block mode, which glues side-by-side bubbles together;
      // sparse-text mode, PSM 11, returned nothing on coloured panels.)
      await w.setParameters({ tessedit_pageseg_mode: '3' });
      return w;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

export function ocrPage(canvas, opts = {}, onProgress) {
  const run = async () => {
    const worker = await getWorker(onProgress);
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    let lines = data.lines;
    if (!lines && data.blocks) {
      lines = data.blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    }
    return extractBubbles(lines || [], opts);
  };
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}
