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
  const upper = (t.match(/[A-Z]/g) || []).length;
  // Comic lettering is all caps; OCR sometimes returns a few lowercase letters, so treat mostly-caps text as caps.
  if (letters.length > 3 && upper / letters.length >= 0.6) {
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

// Sound effects (BOOM, KRAK) are lettered much bigger than dialogue. Drop short lines that tower over the page's usual text height.
export function dropSfx(lines, factor = 2.2) {
  if (lines.length < 4) return lines;
  const hs = lines.map((l) => l.bbox.y1 - l.bbox.y0).sort((a, b) => a - b);
  const med = hs[hs.length >> 1];
  return lines.filter((l) => {
    const words = l.text.trim().split(/\s+/).length;
    return !((l.bbox.y1 - l.bbox.y0) > factor * med && words <= 3);
  });
}

export function panelIndex(b, panels) {
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  let best = -1, bd = Infinity;
  panels.forEach((p, i) => {
    const dx = Math.max(p.x0 - cx, 0, cx - p.x1), dy = Math.max(p.y0 - cy, 0, cy - p.y1);
    const d = Math.hypot(dx, dy);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

// Read panel by panel (panels come already in reading order), then bubble by bubble inside each panel.
export function orderByPanels(bubbles, panels, rtl = false) {
  if (!panels || panels.length < 2) return orderBubbles(bubbles, rtl);
  const groups = panels.map(() => []);
  bubbles.forEach((b) => groups[panelIndex(b, panels)].push(b));
  return groups.flatMap((g, i) => orderBubbles(g, rtl).map((b) => ({ ...b, panel: i })));
}

// Narration boxes: tinted fill (usually yellow/cream), or a wide flat box hugging a panel's top or bottom edge.
export function isCaption(b, panel, fill) {
  if (fill) {
    const mx = Math.max(fill.r, fill.g, fill.b), mn = Math.min(fill.r, fill.g, fill.b);
    const sat = mx ? (mx - mn) / mx : 0;
    if (sat > 0.22 && mx > 140) return true;
  }
  if (panel) {
    const ph = panel.y1 - panel.y0, pw = panel.x1 - panel.x0;
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    const edge = b.y0 - panel.y0 < 0.08 * ph || panel.y1 - b.y1 < 0.08 * ph;
    if (edge && bw >= 0.85 * pw && bw / Math.max(1, bh) >= 3) return true;
  }
  return false;
}

export function extractBubbles(lines, { rtl = false, minConf = 50, panels = [], skipSfx = true, fillOf = null } = {}) {
  const good = splitWideLines(lines.filter((l) => usableLine(l, minConf)));
  const kept = skipSfx ? dropSfx(good) : good;
  const bubbles = groupLines(kept)
    .map((b) => ({ ...b, text: cleanText(b.text) }))
    .filter((b) => alnum(b.text) >= 2);
  return orderByPanels(bubbles, panels, rtl).map((b) => ({
    ...b,
    caption: isCaption(b, panels[b.panel], fillOf ? fillOf(b) : null),
  }));
}
