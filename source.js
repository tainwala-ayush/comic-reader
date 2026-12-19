// Opens a PDF or CBZ and renders any page to a canvas.
const MAX_SIDE = 2000; // px; plenty for OCR, still light on phone memory

const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const isImage = (n) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(n) && !/(^|\/)(__MACOSX|\.)/.test(n);

function fitSize(w, h) {
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
}

export async function openComic(file) {
  const name = file.name || 'comic';
  const isPdf = /\.pdf$/i.test(name) || file.type === 'application/pdf';
  if (isPdf) return openPdf(file);
  if (/\.cb7$|\.cbr$|\.rar$/i.test(name)) throw new Error('CBR/RAR files are not supported. Convert to CBZ or PDF.');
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
      const blob = await zip.files[names[i]].async('blob');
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
    },
  };
}
