// Opens a PDF or CBZ and renders any page to a canvas.
const MAX_SIDE = 2000; // px; plenty for OCR, still light on phone memory

const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const isImage = (n) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(n) && !/(^|\/)(__MACOSX|\.)/.test(n);

function fitSize(w, h) {
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
}

// Decide by the file's first bytes, not its name: many ".cbr" files are really zips and vice versa.
async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const str = (n) => String.fromCharCode(...b.slice(0, n));
  if (str(4) === '%PDF') return 'pdf';
  if (str(4) === 'Rar!') return 'rar';
  if (str(2) === 'PK') return 'zip';
  return null;
}

export async function openComic(file) {
  const kind = (await sniff(file)) || (/\.pdf$/i.test(file.name) ? 'pdf' : /\.(cbr|rar)$/i.test(file.name) ? 'rar' : 'zip');
  if (kind === 'pdf') return openPdf(file);
  if (kind === 'rar') return openCbr(file);
  if (/\.(cb7|7z)$/i.test(file.name)) throw new Error('CB7/7z files are not supported. Convert to CBZ or PDF.');
  return openCbz(file);
}

async function openPdf(file) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  return {
    pageCount: doc.numPages,
    async render(i) {
      const page = await doc.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      const [w] = fitSize(base.width, base.height);
      const viewport = page.getViewport({ scale: w / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      page.cleanup();
      return canvas;
    },
  };
}

async function openCbz(file) {
  if (!window.JSZip) throw new Error('Zip library failed to load.');
  const zip = await window.JSZip.loadAsync(file);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir && isImage(n)).sort(naturalSort);
  if (!names.length) throw new Error('No images found in this archive.');
  return {
    pageCount: names.length,
    async render(i) {
      return toCanvas(await zip.files[names[i]].async('blob'));
    },
  };
}

async function toCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const [w, h] = fitSize(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return canvas;
}

async function openCbr(file) {
  const { createExtractorFromData } = await import('./vendor/unrar/unrar.min.js');
  const wasmBinary = await (await fetch(new URL('./vendor/unrar/unrar.wasm', location.href))).arrayBuffer();
  const data = new Uint8Array(await file.arrayBuffer());
  let extractor;
  try {
    extractor = await createExtractorFromData({ wasmBinary, data });
  } catch (e) {
    throw new Error('Could not read this RAR archive (' + (e.message || e) + ')');
  }
  const headers = [...extractor.getFileList().fileHeaders];
  if (headers.some((h) => h.flags.encrypted)) throw new Error('This archive is password protected.');
  const names = headers.filter((h) => !h.flags.directory && isImage(h.name)).map((h) => h.name).sort(naturalSort);
  if (!names.length) throw new Error('No images found in this archive.');
  return {
    pageCount: names.length,
    async render(i) {
      const [{ extraction }] = [...extractor.extract({ files: [names[i]] }).files];
      return toCanvas(new Blob([extraction.slice()])); // v2 API: `extraction` is the bytes themselves
    },
  };
}
