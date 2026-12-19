// IndexedDB: a small library of recently opened comics (so you can resume in one tap) and a cache of OCR results.
// Every call fails soft: if storage is unavailable or full, the app still works, it just remembers less.
const DB_NAME = 'comic-reader';
const MAX_COMICS = 6;
const MAX_BYTES = 600 * 1024 * 1024;
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('meta', { keyPath: 'id' });   // {id, name, size, page, pageCount, lastOpened}
        d.createObjectStore('blobs');                      // id -> File/Blob
        d.createObjectStore('ocr');                        // cacheKey -> {bubbles, panels}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
async function tx(stores, mode, fn) {
  const d = await db();
  const t = d.transaction(stores, mode);
  const out = await fn(...[].concat(stores).map((s) => t.objectStore(s)));
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return out;
}
const soft = (fn, fallback) => async (...a) => { try { return await fn(...a); } catch { return fallback; } };

export const comicId = (file) => `${file.name}|${file.size}`;

export const listComics = soft(async () => {
  const all = await tx('meta', 'readonly', (m) => wrap(m.getAll()));
  return all.sort((a, b) => b.lastOpened - a.lastOpened);
}, []);

export const getBlob = soft((id) => tx('blobs', 'readonly', (b) => wrap(b.get(id))), null);

// Save (or refresh) a comic. Returns false if it could not be stored.
export const saveComic = soft(async (file, meta) => {
  const id = comicId(file);
  const existing = await tx('meta', 'readonly', (m) => wrap(m.get(id)));
  await tx(['meta', 'blobs'], 'readwrite', async (m, b) => {
    await wrap(m.put({ id, name: file.name, size: file.size, page: 0, pageCount: 0, ...existing, ...meta, lastOpened: Date.now() }));
    if (!existing) await wrap(b.put(file, id));
  });
  // Keep the library small: drop the oldest comics beyond the count or size budget.
  const all = await listComics();
  let total = 0;
  const drop = [];
  all.forEach((c, i) => { total += c.size; if (i >= MAX_COMICS || (total > MAX_BYTES && i > 0)) drop.push(c.id); });
  for (const d of drop) await removeComic(d);
  return true;
}, false);

export const updateProgress = soft(async (id, page, pageCount) => {
  await tx('meta', 'readwrite', async (m) => {
    const cur = await wrap(m.get(id));
    if (cur) await wrap(m.put({ ...cur, page, pageCount: pageCount || cur.pageCount, lastOpened: Date.now() }));
  });
}, undefined);

export const removeComic = soft(async (id) => {
  await tx(['meta', 'blobs'], 'readwrite', async (m, b) => { await wrap(m.delete(id)); await wrap(b.delete(id)); });
  // and its cached OCR
  await tx('ocr', 'readwrite', (o) => new Promise((res) => {
    const range = IDBKeyRange.bound(id + '#', id + '#\uffff');
    const c = o.openCursor(range);
    c.onsuccess = () => { const cur = c.result; if (cur) { cur.delete(); cur.continue(); } else res(); };
    c.onerror = () => res();
  }));
}, undefined);

export const getOcr = soft((key) => tx('ocr', 'readonly', (o) => wrap(o.get(key))), null);
export const putOcr = soft((key, value) => tx('ocr', 'readwrite', (o) => wrap(o.put(value, key))), undefined);
