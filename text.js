// Pure helpers: turn OCR lines into speech bubbles in reading order. No DOM, so it can be tested in Node.

const alnum = (s) => (s.match(/[A-Za-z0-9]/g) || []).length;

// Keep only lines that look like real lettering, not artwork noise.
export function usableLine(l, minConf = 50) {
  const t = (l.text || '').trim();
  if (!t || l.confidence < minConf) return false;
  const n = alnum(t);
  if (n < 2 && !/^(I|A|\d)$/.test(t)) return false;
  return n / t.replace(/\s/g, '').length >= 0.6;
}

// Merge OCR lines into bubbles: stacked lines with overlapping x-range, or fragments on the same baseline.
export function groupLines(lines) {
  const L = lines.map((l) => ({
    text: l.text.trim(), x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1,
  }));
  const parent = L.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < L.length; i++) {
    for (let j = i + 1; j < L.length; j++) {
      const a = L[i], b = L[j];
      const ha = a.y1 - a.y0, hb = b.y1 - b.y0, h = (ha + hb) / 2;
      const hOver = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const vGap = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
      const hGap = -hOver;
      const minW = Math.min(a.x1 - a.x0, b.x1 - b.x0);
      const similarSize = Math.max(ha, hb) / Math.max(1, Math.min(ha, hb)) < 1.8;
      const stacked = similarSize && hOver > 0.25 * minW && vGap < 0.9 * h && vGap > -0.5 * h;
      const sameLine = similarSize && Math.abs((a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2) < 0.5 * h && hGap < 1.2 * h;
      if (stacked || sameLine) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  L.forEach((l, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(l);
  });
  return [...groups.values()].map((g) => {
    g.sort((p, q) => (Math.abs(p.y0 - q.y0) < 0.5 * (p.y1 - p.y0) ? p.x0 - q.x0 : p.y0 - q.y0));
    return {
      text: g.map((l) => l.text).join(' '),
      x0: Math.min(...g.map((l) => l.x0)), y0: Math.min(...g.map((l) => l.y0)),
      x1: Math.max(...g.map((l) => l.x1)), y1: Math.max(...g.map((l) => l.y1)),
    };
  });
}

// Western order: rows top to bottom, left to right inside a row. rtl flips the inside of rows (manga).
export function orderBubbles(bubbles, rtl = false) {
  const sorted = [...bubbles].sort((a, b) => a.y0 - b.y0);
  const rows = [];
  for (const b of sorted) {
    const row = rows.find((r) => {
      const over = Math.min(r.y1, b.y1) - Math.max(r.y0, b.y0);
      return over > 0.5 * Math.min(r.y1 - r.y0, b.y1 - b.y0);
    });
    if (row) {
      row.items.push(b);
      row.y0 = Math.min(row.y0, b.y0);
      row.y1 = Math.max(row.y1, b.y1);
    } else rows.push({ y0: b.y0, y1: b.y1, items: [b] });
  }
  rows.sort((a, b) => a.y0 - b.y0);
  return rows.flatMap((r) => r.items.sort((a, b) => (rtl ? b.x0 - a.x0 : a.x0 - b.x0)));
}

// Make lettering sound natural: de-hyphenate, tame ALL CAPS, tidy spacing.
export function cleanText(raw) {
  let t = raw.replace(/(\w)-\s+(?=[a-z])/g, '$1').replace(/\s+/g, ' ').trim();
  t = t.replace(/[|_~^`]+/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length > 3 && t === t.toUpperCase()) {
    t = t.toLowerCase()
      .replace(/(^|[.!?]\s+)([a-z])/g, (_, p, c) => p + c.toUpperCase())
      .replace(/\bi\b/g, 'I')
      .replace(/\bi(?='[a-z])/g, 'I');
  }
  return t;
}

// Safety net: if one OCR line spans two bubbles (a big horizontal gap between words), cut it there.
export function splitWideLines(lines, gapFactor = 2.2) {
  return lines.flatMap((l) => {
    const words = (l.words || []).filter((w) => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (words.length < 2) return [l];
    const h = l.bbox.y1 - l.bbox.y0;
    const parts = [[words[0]]];
    for (let i = 1; i < words.length; i++) {
      if (words[i].bbox.x0 - words[i - 1].bbox.x1 > gapFactor * h) parts.push([]);
      parts[parts.length - 1].push(words[i]);
    }
    if (parts.length === 1) return [l];
    return parts.map((ws) => ({
      text: ws.map((w) => w.text.trim()).join(' '),
      confidence: l.confidence,
      bbox: {
        x0: Math.min(...ws.map((w) => w.bbox.x0)), y0: l.bbox.y0,
        x1: Math.max(...ws.map((w) => w.bbox.x1)), y1: l.bbox.y1,
      },
    }));
  });
}

export function extractBubbles(lines, { rtl = false, minConf = 50 } = {}) {
  const good = splitWideLines(lines.filter((l) => usableLine(l, minConf)));
  const bubbles = groupLines(good)
    .map((b) => ({ ...b, text: cleanText(b.text) }))
    .filter((b) => alnum(b.text) >= 2);
  return orderBubbles(bubbles, rtl);
}
