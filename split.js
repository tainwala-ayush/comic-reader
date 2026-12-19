// Re-inserts missing spaces that OCR sometimes drops between tightly set words ("NOWTHETOPRIGHT" -> "NOW THE TOP RIGHT").
// Uses a frequency-ranked English word list (top 40,000 words, from the MIT-licensed wordninja project) and only
// touches long letter runs that are not themselves a known word, and only when they split cleanly into known words.
let wordsPromise = null;
const MIN_LEN = 9;

export function loadWords(url = new URL('./words.txt', import.meta.url).href) {
  if (!wordsPromise) {
    wordsPromise = fetch(url).then((r) => r.text()).then((t) => {
      const rank = new Map();
      t.split('\n').forEach((w, i) => { if (w) rank.set(w, i + 1); });
      return rank;
    }).catch(() => { wordsPromise = null; return null; });
  }
  return wordsPromise;
}

// Split a lowercase run into known words (lowest total "cost" = rarest words penalised), or null.
export function segment(s, rank) {
  const n = s.length;
  const logN = Math.log(rank.size);
  const cost = new Array(n + 1).fill(Infinity);
  const back = new Array(n + 1).fill(0);
  cost[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let k = Math.min(i, 14); k >= 1; k--) {
      const piece = s.slice(i - k, i);
      const r = rank.get(piece);
      if (!r || (k === 1 && piece !== 'a' && piece !== 'i') || (k === 2 && r > 6000)) continue;
      const c = cost[i - k] + Math.log((r + 1) * logN);
      if (c < cost[i]) { cost[i] = c; back[i] = k; }
    }
  }
  if (!isFinite(cost[n])) return null;
  const out = [];
  for (let i = n; i > 0; i -= back[i]) out.unshift(s.slice(i - back[i], i));
  return out.length > 1 ? out : null;
}

export function fixSpaces(text, rank) {
  if (!rank) return text;
  return text.replace(/[A-Za-z]{9,}/g, (tok) => {
    const lower = tok.toLowerCase();
    if (rank.has(lower)) return tok;
    const parts = segment(lower, rank);
    if (!parts) return tok;
    const allCaps = tok === tok.toUpperCase();
    return parts.map((p, i) => (allCaps ? p.toUpperCase() : i === 0 && tok[0] === tok[0].toUpperCase() ? p[0].toUpperCase() + p.slice(1) : p)).join(' ');
  });
}
