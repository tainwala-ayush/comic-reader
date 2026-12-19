import { openComic } from './source.js';
import { ocrPage } from './ocr.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const settings = {
  rate: store.get('rate', 1), voice: store.get('voice', ''), autoplay: store.get('autoplay', true),
  rtl: store.get('rtl', false), showImg: store.get('showImg', true),
};

let comic = null, comicKey = '', page = 0;
let canvas = null;
const cache = new Map();   // page index -> Promise<bubbles>
let bubbles = [], cur = -1, playing = false, token = 0, wakeLock = null;

// ---------- UI helpers ----------
const status = (t) => { $('status').textContent = t; };

function show(isReader) {
  $('welcome').hidden = isReader;
  $('reader').hidden = !isReader;
  $('controls').hidden = !isReader;
}

function setPlayIcon() {
  $('play').innerHTML = playing ? '&#10074;&#10074;' : '&#9654;';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
}

function renderBubbles() {
  const ol = $('bubbles');
  ol.innerHTML = '';
  bubbles.forEach((b, i) => {
    const li = document.createElement('li');
    li.textContent = b.text;
    li.onclick = () => { playing = true; speakFrom(i); };
    ol.appendChild(li);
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

// ---------- OCR with prefetch ----------
function progress(m) {
  if (m.status && m.progress != null && m.status !== 'recognizing text') status(`Preparing reader: ${m.status} ${Math.round(m.progress * 100)}%`);
  else if (m.status === 'recognizing text') status(`Reading page… ${Math.round(m.progress * 100)}%`);
}

function bubblesFor(i) {
  if (!cache.has(i)) {
    const p = (async () => {
      const c = await comic.render(i);
      const result = await ocrPage(c, { rtl: settings.rtl }, progress);
      return { bubbles: result, canvas: c };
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
  $('pageNo').textContent = page + 1;
  bubbles = []; cur = -1; renderBubbles();
  $('hl').hidden = true;
  status('Reading page…');
  let res;
  try { res = await bubblesFor(i); } catch (e) { if (my === token) status('Could not read this page: ' + e.message); return false; }
  if (my !== token) return false;
  canvas = res.canvas;
  const wrap = $('pageWrap');
  wrap.querySelector('canvas')?.remove();
  wrap.insertBefore(canvas, $('hl'));
  wrap.classList.toggle('hidden-img', !settings.showImg);
  bubbles = res.bubbles;
  renderBubbles();
  status(bubbles.length ? `${bubbles.length} text block${bubbles.length > 1 ? 's' : ''} found` : 'No readable text on this page');
  trimCache();
  if (i + 1 < comic.pageCount) bubblesFor(i + 1).catch(() => {}); // prefetch next
  if (autoStart || playing) { playing = true; setPlayIcon(); speakFrom(0); }
  updateMediaSession();
  return true;
}

async function nextPage(auto) {
  if (page + 1 >= comic.pageCount) { playing = false; setPlayIcon(); status('End of comic'); releaseWake(); return; }
  const ok = await loadPage(page + 1, { autoStart: auto });
  if (ok && auto && !bubbles.length && playing) nextPage(true); // skip text-free pages
}

// ---------- Speech ----------
const synth = window.speechSynthesis;

function stopSpeech() { token++; synth?.cancel(); }

function pickVoice() {
  const voices = synth?.getVoices() || [];
  return voices.find((v) => v.voiceURI === settings.voice) || voices.find((v) => v.lang?.toLowerCase().startsWith('en') && v.localService) || voices.find((v) => v.lang?.toLowerCase().startsWith('en')) || null;
}

function speakFrom(i) {
  if (!synth) { status('This browser has no speech synthesis.'); return; }
  synth.cancel();
  const my = ++token;
  if (i >= bubbles.length) {
    if (settings.autoplay) nextPage(true); else { playing = false; setPlayIcon(); }
    return;
  }
  cur = i; markCurrent(); setPlayIcon(); requestWake();
  const u = new SpeechSynthesisUtterance(bubbles[i].text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = settings.rate;
  u.onend = () => { if (my === token && playing) speakFrom(i + 1); };
  u.onerror = (e) => { if (my === token && e.error !== 'interrupted' && e.error !== 'canceled') { playing = false; setPlayIcon(); status('Speech error: ' + e.error); } };
  synth.speak(u);
}

function togglePlay() {
  if (!comic) return;
  if (playing) { playing = false; token++; synth?.cancel(); setPlayIcon(); releaseWake(); return; }
  playing = true; setPlayIcon();
  speakFrom(Math.max(0, cur));
}

async function requestWake() {
  try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } } catch { /* not allowed */ }
}
function releaseWake() { try { wakeLock?.release(); } catch { /* ignore */ } wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && playing) requestWake(); });

function updateMediaSession() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: `Page ${page + 1} of ${comic.pageCount}`, artist: $('title').textContent });
  const h = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
  const safe = (a, f) => { try { h(a, f); } catch { /* unsupported */ } };
  safe('play', togglePlay); safe('pause', togglePlay);
  safe('nexttrack', () => { playing = true; nextPage(true); });
  safe('previoustrack', () => { playing = true; loadPage(page - 1, { autoStart: true }); });
}

// ---------- Opening files ----------
async function openFile(file) {
  if (!file) return;
  stopSpeech(); playing = false; setPlayIcon();
  show(true); cache.clear();
  $('title').textContent = file.name.replace(/\.[^.]+$/, '');
  status('Opening comic…');
  try {
    comic = await openComic(file);
  } catch (e) {
    comic = null; show(false); alert('Could not open that file: ' + e.message); return;
  }
  comicKey = `${file.name}|${file.size}`;
  $('pageTotal').textContent = comic.pageCount;
  $('jump').max = comic.pageCount;
  const saved = store.get('pos:' + comicKey, 0);
  const ok = await loadPage(Math.min(saved, comic.pageCount - 1));
  if (ok && saved > 0) status(`Resumed at page ${page + 1}. ` + $('status').textContent);
}

// ---------- Wiring ----------
const pick = () => $('fileInput').click();
$('openBtn').onclick = pick;
$('openBtn2').onclick = pick;
$('fileInput').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
$('play').onclick = togglePlay;
$('next').onclick = () => nextPage(playing);
$('prev').onclick = () => loadPage(page - 1, { autoStart: playing });
$('fwd').onclick = () => { if (bubbles.length) { playing = true; speakFrom(Math.min(cur + 1, bubbles.length)); } };
$('back').onclick = () => { if (bubbles.length) { playing = true; speakFrom(Math.max(cur - 1, 0)); } };

$('settingsBtn').onclick = () => $('settings').showModal();
$('jumpBtn').onclick = () => { const n = parseInt($('jump').value, 10); if (n >= 1 && comic && n <= comic.pageCount) loadPage(n - 1, { autoStart: playing }); };

function bindSetting(id, key, prop = 'checked', after) {
  const el = $(id);
  el[prop] = settings[key];
  el.onchange = () => { settings[key] = prop === 'checked' ? el.checked : el.value; store.set(key, settings[key]); after?.(); };
}
bindSetting('autoplay', 'autoplay');
bindSetting('rtl', 'rtl', 'checked', () => { cache.clear(); if (comic) loadPage(page, { autoStart: playing }); });
bindSetting('showImg', 'showImg', 'checked', () => { $('pageWrap').classList.toggle('hidden-img', !settings.showImg); markCurrent(); });
$('rate').value = settings.rate;
$('rateOut').textContent = `${Number(settings.rate).toFixed(1)}×`;
$('rate').oninput = (e) => {
  settings.rate = parseFloat(e.target.value); store.set('rate', settings.rate);
  $('rateOut').textContent = `${settings.rate.toFixed(1)}×`;
};

function fillVoices() {
  const sel = $('voice');
  const voices = synth?.getVoices() || [];
  sel.innerHTML = '';
  voices.filter((v) => v.lang?.toLowerCase().startsWith('en') || v.voiceURI === settings.voice).forEach((v) => {
    const o = document.createElement('option');
    o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})${v.localService ? '' : ' · online'}`;
    sel.appendChild(o);
  });
  const chosen = pickVoice();
  if (chosen) sel.value = chosen.voiceURI;
}
if (synth) { fillVoices(); synth.onvoiceschanged = fillVoices; }
$('voice').onchange = (e) => { settings.voice = e.target.value; store.set('voice', settings.voice); };

if ('serviceWorker' in navigator) {
  // When a new version takes over, reload once so the page matches it (unless a comic is open).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !comic) location.reload(); });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
