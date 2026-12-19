// PaddleOCR (PP-OCRv4 detection + recognition) running on-device through ONNX Runtime Web (WebAssembly).
// Detection finds text lines, recognition reads each one. Output matches the Tesseract path: [{text, confidence 0-100, bbox}].

const abs = (p) => new URL(p, location.href).href;
const DET_MAX_SIDE = 1280;   // page is shrunk to this before detection (multiple of 32)
const DET_THRESH = 0.3;      // pixel is "text" above this probability
const BOX_THRESH = 0.6;      // keep a region only if its mean probability is above this
const UNCLIP = 1.6;          // DB post-processing grows the shrunken text kernels back out
const REC_H = 48;

let ready = null;

async function fetchBuf(url, onProgress, label) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${label} download failed (${res.status})`);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress?.({ status: label, progress: got / total });
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export function loadPaddle(onProgress) {
  if (!ready) {
    ready = (async () => {
      const ort = await import('./vendor/ort/ort.wasm.min.mjs');
      ort.env.wasm.wasmPaths = abs('vendor/ort/');
      ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which GitHub Pages cannot provide
      const [detBuf, recBuf, keys] = await Promise.all([
        fetchBuf(abs('vendor/paddle/det.onnx'), onProgress, 'downloading detector'),
        fetchBuf(abs('vendor/paddle/rec.onnx'), onProgress, 'downloading recogniser'),
        fetch(abs('vendor/paddle/keys.txt')).then((r) => r.text()),
      ]);
      const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const det = await ort.InferenceSession.create(detBuf, opts);
      const rec = await ort.InferenceSession.create(recBuf, opts);
      const dict = ['', ...keys.split(/\r?\n/).filter((l, i, a) => l !== '' || i < a.length - 1), ' '];
      return { ort, det, rec, dict };
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const tick = () => new Promise((r) => setTimeout(r, 0)); // let the UI breathe between heavy steps

// ---- detection ----
function detInput(ort, canvas) {
  const k = Math.min(1, DET_MAX_SIDE / Math.max(canvas.width, canvas.height));
  const w = Math.max(32, Math.round((canvas.width * k) / 32) * 32);
  const h = Math.max(32, Math.round((canvas.height * k) / 32) * 32);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(canvas, 0, 0, w, h);
  const px = c.getContext('2d').getImageData(0, 0, w, h).data;
  const plane = w * h;
  const data = new Float32Array(3 * plane);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < plane; i++) {
    for (let ch = 0; ch < 3; ch++) data[ch * plane + i] = (px[i * 4 + ch] / 255 - mean[ch]) / std[ch];
  }
  return { tensor: new ort.Tensor('float32', data, [1, 3, h, w]), w, h, sx: canvas.width / w, sy: canvas.height / h };
}

// Connected regions of the thresholded probability map -> boxes (axis-aligned; comic lettering is nearly always upright).
export function boxesFromProbMap(prob, w, h, { thresh = DET_THRESH, boxThresh = BOX_THRESH, unclip = UNCLIP, minSide = 3 } = {}) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || prob[start] <= thresh) continue;
    let sp = 0, n = 0, sum = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p / w) | 0;
      n++; sum += prob[p];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !seen[p - 1] && prob[p - 1] > thresh) { seen[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < w - 1 && !seen[p + 1] && prob[p + 1] > thresh) { seen[p + 1] = 1; stack[sp++] = p + 1; }
      if (y > 0 && !seen[p - w] && prob[p - w] > thresh) { seen[p - w] = 1; stack[sp++] = p - w; }
      if (y < h - 1 && !seen[p + w] && prob[p + w] > thresh) { seen[p + w] = 1; stack[sp++] = p + w; }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (n < 12 || Math.min(bw, bh) < minSide || sum / n < boxThresh) continue;
    const d = (bw * bh * unclip) / (2 * (bw + bh));
    boxes.push({ x0: Math.max(0, x0 - d), y0: Math.max(0, y0 - d), x1: Math.min(w, x1 + 1 + d), y1: Math.min(h, y1 + 1 + d), score: sum / n });
  }
  return boxes;
}

// ---- recognition ----
function recInput(ort, canvas, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const w = Math.min(1200, Math.max(16, Math.ceil((REC_H * bw) / bh)));
  const c = document.createElement('canvas');
  c.width = w; c.height = REC_H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, REC_H);
  ctx.drawImage(canvas, b.x0, b.y0, bw, bh, 0, 0, w, REC_H);
  const px = ctx.getImageData(0, 0, w, REC_H).data;
  const plane = w * REC_H;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) for (let ch = 0; ch < 3; ch++) data[ch * plane + i] = (px[i * 4 + ch] / 255 - 0.5) / 0.5;
  return new ort.Tensor('float32', data, [1, 3, REC_H, w]);
}

function ctcDecode(out, dict) {
  const [, T, C] = out.dims;
  const d = out.data;
  let text = '', last = 0, conf = 0, n = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bv = -Infinity;
    for (let c = 0; c < C; c++) { const v = d[t * C + c]; if (v > bv) { bv = v; best = c; } }
    if (best !== 0 && best !== last) { text += dict[best] ?? ''; conf += bv; n++; }
    last = best;
  }
  return { text, confidence: n ? (conf / n) * 100 : 0 };
}

export async function paddleLines(canvas, onProgress) {
  const { ort, det, rec, dict } = await loadPaddle(onProgress);
  onProgress?.({ status: 'recognizing text', progress: 0.05 });
  await tick();
  const inp = detInput(ort, canvas);
  const out = await det.run({ [det.inputNames[0]]: inp.tensor });
  const prob = out[det.outputNames[0]].data;
  const boxes = boxesFromProbMap(prob, inp.w, inp.h)
    .map((b) => ({ x0: b.x0 * inp.sx, y0: b.y0 * inp.sy, x1: b.x1 * inp.sx, y1: b.y1 * inp.sy }))
    .filter((b) => b.y1 - b.y0 >= 8 && (b.x1 - b.x0) >= (b.y1 - b.y0) * 0.5) // skip specks and vertical slivers
    .sort((a, b) => a.y0 - b.y0);
  const lines = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const pad = Math.round((b.y1 - b.y0) * 0.1);
    const crop = { x0: Math.max(0, b.x0 - pad), y0: Math.max(0, b.y0 - pad), x1: Math.min(canvas.width, b.x1 + pad), y1: Math.min(canvas.height, b.y1 + pad) };
    const r = await rec.run({ [rec.inputNames[0]]: recInput(ort, canvas, crop) });
    const { text, confidence } = ctcDecode(r[rec.outputNames[0]], dict);
    if (text.trim()) lines.push({ text: text.trim(), confidence, bbox: { x0: Math.round(b.x0), y0: Math.round(b.y0), x1: Math.round(b.x1), y1: Math.round(b.y1) } });
    onProgress?.({ status: 'recognizing text', progress: 0.1 + 0.9 * ((i + 1) / boxes.length) });
    if (i % 4 === 3) await tick();
  }
  return lines;
}
