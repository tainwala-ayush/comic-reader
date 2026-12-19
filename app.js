import { openComic } from './source.js';
import { readPage } from './ocr.js';
import * as lib from './store.js';

const VERSION = 5;
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const settings = {
  rate: store.get('rate', 1), voice: store.get('voice', ''), capVoice: store.get('capVoice', ''),
  autoplay: store.get('autoplay', true), rtl: store.get('rtl', false), showImg: store.get('showImg', true),
  engine: store.get('engine', 'paddle'), skipSfx: store.get('skipSfx', true), keepAlive: store.get('keepAlive', true),
  showPanels: store.get('showPanels', false),
};

let comic = null, comicKey = '', page = 0;
let canvas = null, panels = [];
const cache = new Map();   // page index -> Promise<{bubbles, panels, canvas}>
let bubbles = [], cur = -1, playing = false, token = 0, wakeLock = null;

const status = (t) => { $('status').textContent = t; };
function show(isReader) {
  $('welcome').hidden = isReader;
  $('reader').hidden = !isReader;
  $('controls').hidden = !isReader;
  $('libBtn').hidden = !isReader;
}

function setPlayIcon() {
  $('play').innerHTML = playing ? '&#10074;&#10074;' : '&#9654;';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
}

// ---------- Library (welcome screen) ----------
const fmtMB = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

async function renderLibrary() {
  const items = await lib.listComics();
  const ul = $('library');
  ul.innerHTML = '';
  $('libHead').hidden = !items.length;
  for (const c of items) {
    const li = document.createElement('li');
    const info = document.createElement('button');
    info.className = 'libItem';
    const pct = c.pageCount ? Math.round(((c.page + 1) / c.pageCount) * 100) : 0;
    info.innerHTML = '<b></b><span></span><i><u></u></i>';
    info.querySelector('b').textContent = c.name.replace(/\.[^.]+$/, '');
    info.querySelector('span').textContent = c.pageCount ? `Page ${c.page + 1} of ${c.pageCount} · ${fmtMB(c.size)}` : fmtMB(c.size);
    info.querySelector('u').style.width = `${pct}%`;
    info.onclick = async () => {
      const blob = await lib.getBlob(c.id);
      if (!blob) { alert('That comic is no longer stored. Open the file again.'); renderLibrary(); return; }
      openFile(new File([blob], c.name, { type: blob.type }), { stored: true });
    };
    const del = document.createElement('button');
    del.className = 'icon small';
    del.textContent = '\u2715';
    del.setAttribute('aria-label', 'Remove from library');
    del.onclick = async () => { await lib.removeComic(c.id); renderLibrary(); };
    li.append(info, del);
    ul.appendChild(li);
  }
}

// ---------- Bubbles list and highlight ----------
function renderBubbles() {
  const ol = $('bubbles');
  ol.innerHTML = '';
  bubbles.forEach((b, i) => {
    const li = document.createElement('li');
    li.textContent = b.text;
    if (b.caption) li.classList.add('cap');
    li.onclick = () => { playing = true; speakFrom(i); };
    ol.appendChild(li);
  });
}

function renderPanels() {
  const box = $('panelBox');
  box.innerHTML = '';
  if (!settings.showPanels || !canvas) return;
  panels.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'panel';
    d.style.left = `${(p.x0 / canvas.width) * 100}%`;
    d.style.top = `${(p.y0 / canvas.height) * 100}%`;
    d.style.width = `${((p.x1 - p.x0) / canvas.width) * 100}%`;
    d.style.height = `${((p.y1 - p.y0) / canvas.height) * 100}%`;
    d.textContent = i + 1;
    box.appendChild(d);
  });
}

function markCurrent() {
  [...$('bubbles').children].forEach((li, i) => li.classList.toggle('on', i === cur));
  const hl = $('hl');
  const b = bubbles[cur];
  if (!b || !canvas || !settings.showImg) { hl.hidden = true; return; }
  const pad = 6;
  hl.hidden = false;
  hl.style.left = `${((b.x0 - pad) / canvas.width) * 100}%`;
  hl.style.top = `${((b.y0 - pad) / canvas.height) * 100}%`;
  hl.style.width = `${((b.x1 - b.x0 + 2 * pad) / canvas.width) * 100}%`;
  hl.style.height = `${((b.y1 - b.y0 + 2 * pad) / canvas.height) * 100}%`;
  $('bubbles').children[cur]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Tap a speech bubble on the page image to start reading from it.
$('pageWrap').addEventListener('click', (e) => {
  if (!canvas || !bubbles.length) return;
  const r = canvas.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * canvas.width, y = ((e.clientY - r.top) / r.height) * canvas.height;
  let best = -1, bd = Infinity;
  bubbles.forEach((b, i) => {
    const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
    const d = Math.hypot(dx, dy);
    if (d < bd) { bd = d; best = i; }
  });
  if (best >= 0 && bd < canvas.width * 0.06) { playing = true; speakFrom(best); }
});

// ---------- OCR with prefetch and cache ----------
function progress(m) {
  if (!m.status) return;
  const pct = Math.round((m.progress || 0) * 100);
  if (m.status === 'recognizing text') status(`Reading page… ${pct}%`);
  else status(`Preparing reader: ${m.status} ${pct}%`);
}

const ocrKey = (i) => `${comicKey}#${i}|v${VERSION}|${settings.engine}|${settings.rtl ? 'r' : 'l'}|${settings.skipSfx ? 's' : 'a'}`;

function pageData(i) {
  if (!cache.has(i)) {
    const p = (async () => {
      const c = await comic.render(i);
      const key = ocrKey(i);
      let r = await lib.getOcr(key);
      if (!r) {
        r = await readPage(c, { engine: settings.engine, rtl: settings.rtl, skipSfx: settings.skipSfx }, progress);
        lib.putOcr(key, { bubbles: r.bubbles, panels: r.panels });
      }
      return { bubbles: r.bubbles, panels: r.panels, canvas: c };
    })();
    p.catch(() => cache.delete(i));
    cache.set(i, p);
  }
  return cache.get(i);
}

function trimCache() {
  for (const k of cache.keys()) if (Math.abs(k - page) > 2) cache.delete(k);
}

// ---------- Page loading ----------
async function loadPage(i, { autoStart = false } = {}) {
  if (!comic || i < 0 || i >= comic.pageCount) return false;
  stopSpeech();
  const my = ++token;
  page = i;
  store.set('pos:' + comicKey, page);
  lib.updateProgress(comicKey, page, comic.pageCount);
  $('pageNo').textContent = page + 1;
  bubbles = []; cur = -1; renderBubbles();
  $('hl').hidden = true;
  status('Reading page…');
  let res;
  try { res = await pageData(i); } catch (e) { if (my === token) status('Could not read this page: ' + e.message); return false; }
  if (my !== token) return false;
  canvas = res.canvas;
  panels = res.panels || [];
  const wrap = $('pageWrap');
  wrap.querySelector('canvas')?.remove();
  wrap.insertBefore(canvas, wrap.firstChild);
  wrap.classList.toggle('hidden-img', !settings.showImg);
  bubbles = res.bubbles;
  renderBubbles();
  renderPanels();
  const caps = bubbles.filter((b) => b.caption).length;
  status(bubbles.length
    ? `${bubbles.length} text block${bubbles.length > 1 ? 's' : ''}${caps ? ` (${caps} caption${caps > 1 ? 's' : ''})` : ''}${panels.length ? ` in ${panels.length} panels` : ''}`
    : 'No readable text on this page');
  trimCache();
  if (i + 1 < comic.pageCount) pageData(i + 1).catch(() => {}); // prefetch next
  if (autoStart || playing) { playing = true; setPlayIcon(); speakFrom(0); }
  updateMediaSession();
  return true;
}

async function nextPage(auto) {
  if (page + 1 >= comic.pageCount) { playing = false; setPlayIcon(); status('End of comic'); stopKeepAlive(); releaseWake(); return; }
  const ok = await loadPage(page + 1, { autoStart: auto });
  if (ok && auto && !bubbles.length && playing) nextPage(true); // skip text-free pages
}

// ---------- Speech ----------
const synth = window.speechSynthesis;

function stopSpeech() { token++; synth?.cancel(); }

function voiceByUri(uri) { return (synth?.getVoices() || []).find((v) => v.voiceURI === uri) || null; }
function pickVoice() {
  const voices = synth?.getVoices() || [];
  return voiceByUri(settings.voice) || voices.find((v) => v.lang?.toLowerCase().startsWith('en') && v.localService) || voices.find((v) => v.lang?.toLowerCase().startsWith('en')) || null;
}

function speakFrom(i) {
  if (!synth) { status('This browser has no speech synthesis.'); return; }
  synth.cancel();
  const my = ++token;
  if (i >= bubbles.length) {
    if (settings.autoplay) nextPage(true); else { playing = false; setPlayIcon(); stopKeepAlive(); }
    return;
  }
  cur = i; markCurrent(); setPlayIcon(); requestWake(); startKeepAlive();
  const b = bubbles[i];
  const u = new SpeechSynthesisUtterance(b.text);
  let v = pickVoice();
  u.rate = settings.rate;
  if (b.caption) {
    const cv = settings.capVoice && voiceByUri(settings.capVoice);
    if (cv) v = cv; else { u.pitch = 0.8; u.rate = settings.rate * 0.95; } // no separate voice chosen: lower and slower
  }
  if (v) { u.voice = v; u.lang = v.lang; }
  u.onend = () => { if (my === token && playing) speakFrom(i + 1); };
  u.onerror = (e) => { if (my === token && e.error !== 'interrupted' && e.error !== 'canceled') { playing = false; setPlayIcon(); status('Speech error: ' + e.error); } };
  synth.speak(u);
}

function togglePlay() {
  if (!comic) return;
  if (playing) {
    playing = false; token++; synth?.cancel(); setPlayIcon(); releaseWake(); stopKeepAlive();
    return;
  }
  playing = true; setPlayIcon();
  speakFrom(Math.max(0, cur));
}

// ---------- Keeping playback alive / lock-screen controls ----------
let keepEl = null;
function silentWav() {
  const sr = 8000, n = sr; // 1 second of silence, 16-bit mono
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
function startKeepAlive() {
  if (!settings.keepAlive) return;
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    if (!keepEl) { keepEl = new Audio(silentWav()); keepEl.loop = true; keepEl.setAttribute('playsinline', ''); keepEl.volume = 0.01; }
    if (keepEl.paused) keepEl.play().catch(() => {});
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  } catch { /* unsupported */ }
}
function stopKeepAlive() {
  try {
    keepEl?.pause();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  } catch { /* ignore */ }
}

async function requestWake() {
  try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } } catch { /* not allowed */ }
}
function releaseWake() { try { wakeLock?.release(); } catch { /* ignore */ } wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && playing) requestWake(); });

function updateMediaSession() {
  if (!('mediaSession' in navigator) || !comic) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: `Page ${page + 1} of ${comic.pageCount}`, artist: $('title').textContent, album: 'Comic Reader' });
  } catch { /* ignore */ }
  const safe = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* unsupported */ } };
  safe('play', () => { if (!playing) togglePlay(); });
  safe('pause', () => { if (playing) togglePlay(); });
  safe('stop', () => { if (playing) togglePlay(); });
  safe('nexttrack', () => { playing = true; nextPage(true); });
  safe('previoustrack', () => { playing = true; loadPage(page - 1, { autoStart: true }); });
  safe('seekforward', () => { if (bubbles.length) { playing = true; speakFrom(Math.min(cur + 1, bubbles.length)); } });
  safe('seekbackward', () => { if (bubbles.length) { playing = true; speakFrom(Math.max(cur - 1, 0)); } });
}

// ---------- Opening files ----------
async function openFile(file, { stored = false } = {}) {
  if (!file) return;
  stopSpeech(); playing = false; setPlayIcon(); stopKeepAlive();
  show(true); cache.clear();
  $('title').textContent = file.name.replace(/\.[^.]+$/, '');
  status('Opening comic…');
  try {
    comic = await openComic(file);
  } catch (e) {
    comic = null; show(false); renderLibrary(); alert('Could not open that file: ' + e.message); return;
  }
  comicKey = lib.comicId(file);
  $('pageTotal').textContent = comic.pageCount;
  $('jump').max = comic.pageCount;
  if (!stored) await lib.saveComic(file, { pageCount: comic.pageCount });
  const meta = (await lib.listComics()).find((c) => c.id === comicKey);
  const saved = meta ? meta.page : store.get('pos:' + comicKey, 0);
  const ok = await loadPage(Math.min(saved || 0, comic.pageCount - 1));
  if (ok && saved > 0) status(`Resumed at page ${page + 1}. ` + $('status').textContent);
}

function goLibrary() {
  stopSpeech(); playing = false; setPlayIcon(); stopKeepAlive(); releaseWake();
  show(false); renderLibrary();
}

// ---------- Wiring ----------
const pick = () => $('fileInput').click();
$('openBtn').onclick = pick;
$('openBtn2').onclick = pick;
$('libBtn').onclick = goLibrary;
$('fileInput').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
$('play').onclick = togglePlay;
$('next').onclick = () => nextPage(playing);
$('prev').onclick = () => loadPage(page - 1, { autoStart: playing });
$('fwd').onclick = () => { if (bubbles.length) { playing = true; speakFrom(Math.min(cur + 1, bubbles.length)); } };
$('back').onclick = () => { if (bubbles.length) { playing = true; speakFrom(Math.max(cur - 1, 0)); } };

$('settingsBtn').onclick = () => $('settings').showModal();
$('jumpBtn').onclick = () => { const n = parseInt($('jump').value, 10); if (n >= 1 && comic && n <= comic.pageCount) loadPage(n - 1, { autoStart: playing }); };

const reload = () => { cache.clear(); if (comic) loadPage(page, { autoStart: playing }); };
function bindSetting(id, key, prop = 'checked', after) {
  const el = $(id);
  el[prop] = settings[key];
  el.onchange = () => { settings[key] = prop === 'checked' ? el.checked : el.value; store.set(key, settings[key]); after?.(); };
}
bindSetting('autoplay', 'autoplay');
bindSetting('rtl', 'rtl', 'checked', reload);
bindSetting('skipSfx', 'skipSfx', 'checked', reload);
bindSetting('engine', 'engine', 'value', reload);
bindSetting('keepAlive', 'keepAlive', 'checked', () => { if (!settings.keepAlive) stopKeepAlive(); else if (playing) startKeepAlive(); });
bindSetting('showImg', 'showImg', 'checked', () => { $('pageWrap').classList.toggle('hidden-img', !settings.showImg); markCurrent(); });
bindSetting('showPanels', 'showPanels', 'checked', renderPanels);
$('rate').value = settings.rate;
$('rateOut').textContent = `${Number(settings.rate).toFixed(1)}×`;
$('rate').oninput = (e) => {
  settings.rate = parseFloat(e.target.value); store.set('rate', settings.rate);
  $('rateOut').textContent = `${settings.rate.toFixed(1)}×`;
};

function fillVoices() {
  const voices = (synth?.getVoices() || []).filter((v) => v.lang?.toLowerCase().startsWith('en') || v.voiceURI === settings.voice);
  for (const [id, key, first] of [['voice', 'voice', null], ['capVoice', 'capVoice', 'Same voice, lower pitch']]) {
    const sel = $(id);
    sel.innerHTML = '';
    if (first) { const o = document.createElement('option'); o.value = ''; o.textContent = first; sel.appendChild(o); }
    voices.forEach((v) => {
      const o = document.createElement('option');
      o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})${v.localService ? '' : ' · online'}`;
      sel.appendChild(o);
    });
    if (key === 'voice') { const chosen = pickVoice(); if (chosen) sel.value = chosen.voiceURI; } else sel.value = settings.capVoice;
  }
}
if (synth) { fillVoices(); synth.onvoiceschanged = fillVoices; }
$('voice').onchange = (e) => { settings.voice = e.target.value; store.set('voice', settings.voice); };
$('capVoice').onchange = (e) => { settings.capVoice = e.target.value; store.set('capVoice', settings.capVoice); };

$('version').textContent = `Version ${VERSION}`;
renderLibrary();

if ('serviceWorker' in navigator) {
  // When a new version takes over, reload once so the page matches it (unless a comic is open).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !comic) location.reload(); });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
