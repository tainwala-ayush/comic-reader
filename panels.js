// Panel detection by recursive "XY-cut": split the page wherever a full row or column is gutter-coloured,
// which yields panels in reading order. Pure functions on a grayscale array, so they run in Node tests too.

function median(arr) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[a.length >> 1];
}

// gray: Uint8Array w*h. Returns panels [{x0,y0,x1,y1}] in the same pixel space, or [] when the page has no clear panel structure.
export function detectPanels(gray, w, h, { rtl = false, tol = 16, minFrac = 0.07, cutFrac = 0.975, maxPanels = 24 } = {}) {
  // Gutter colour = what the page border mostly is (white for most comics, black for some).
  const ring = [];
  const m = Math.max(1, Math.round(Math.min(w, h) * 0.01));
  for (let x = 0; x < w; x += 2) { ring.push(gray[m * w + x], gray[(h - 1 - m) * w + x]); }
  for (let y = 0; y < h; y += 2) { ring.push(gray[y * w + m], gray[y * w + (w - 1 - m)]); }
  const bg = median(ring);
  const g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = Math.abs(gray[i] - bg) < tol ? 1 : 0;

  const minW = Math.max(6, Math.round(w * minFrac));
  const minH = Math.max(6, Math.round(h * minFrac));
  const minGut = Math.max(2, Math.round(Math.min(w, h) * 0.008));

  // Bands of non-gutter rows (axis 'y') or columns (axis 'x') inside region r.
  function bands(r, axis) {
    const lenA = axis === 'y' ? r.y1 - r.y0 : r.x1 - r.x0;
    const lenB = axis === 'y' ? r.x1 - r.x0 : r.y1 - r.y0;
    const isCut = new Uint8Array(lenA);
    for (let a = 0; a < lenA; a++) {
      let count = 0;
      for (let b = 0; b < lenB; b++) {
        const x = axis === 'y' ? r.x0 + b : r.x0 + a;
        const y = axis === 'y' ? r.y0 + a : r.y0 + b;
        count += g[y * w + x];
      }
      isCut[a] = count / lenB >= cutFrac ? 1 : 0;
    }
    // A run of cut lines separates bands if it is a real gutter (thick enough) or a margin at the region's edge.
    const seps = [];
    for (let a = 0; a < lenA; ) {
      if (!isCut[a]) { a++; continue; }
      let e = a;
      while (e < lenA && isCut[e]) e++;
      if (e - a >= minGut || a === 0 || e === lenA) seps.push([a, e]);
      a = e;
    }
    const out = [];
    let cursor = 0;
    for (const [s, e] of seps) { if (s > cursor) out.push([cursor, s]); cursor = e; }
    if (cursor < lenA) out.push([cursor, lenA]);
    return out;
  }

  const result = [];
  function cut(r, depth) {
    if (depth < 12) {
      for (const axis of ['y', 'x']) {
        const bs = bands(r, axis).filter(([s, e]) => e - s >= (axis === 'y' ? minH : minW));
        const whole = axis === 'y' ? r.y1 - r.y0 : r.x1 - r.x0;
        const trimmed = bs.length === 1 && bs[0][1] - bs[0][0] < whole * 0.97;
        if (bs.length > 1 || trimmed) {
          const ordered = axis === 'x' && rtl ? [...bs].reverse() : bs;
          for (const [s, e] of ordered) {
            cut(axis === 'y' ? { x0: r.x0, x1: r.x1, y0: r.y0 + s, y1: r.y0 + e } : { y0: r.y0, y1: r.y1, x0: r.x0 + s, x1: r.x0 + e }, depth + 1);
          }
          return;
        }
      }
    }
    result.push(r);
  }
  cut({ x0: 0, y0: 0, x1: w, y1: h }, 0);

  if (result.length < 2 || result.length > maxPanels) return [];
  return result;
}

// Downscale a canvas and run detectPanels; returns panels in the canvas's own pixel space.
export function panelsFromCanvas(canvas, opts = {}) {
  const k = Math.min(1, 420 / Math.max(canvas.width, canvas.height));
  const w = Math.max(8, Math.round(canvas.width * k)), h = Math.max(8, Math.round(canvas.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8;
  return detectPanels(gray, w, h, opts).map((p) => ({ x0: p.x0 / k, y0: p.y0 / k, x1: p.x1 / k, y1: p.y1 / k }));
}
