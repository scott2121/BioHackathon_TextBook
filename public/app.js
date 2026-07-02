'use strict';
// いきもの生態系 — front-end.
// Each entry becomes a "creature": its Wikispecies image is drawn to a small
// <canvas> and animated to look alive (wings flap / body undulates / legs
// shuffle / tentacles sway, per the AI-chosen archetype), while it wanders the
// screen with a personality the AI decided (speed / turniness / altitude bias).
// Click a creature → a popup reveals who submitted it and their two answers.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const DPR = Math.min(2, window.devicePixelRatio || 1);

// Static snapshot mode (GitHub Pages export): no server, entries baked into
// ./data.json, images loaded straight from Wikimedia, all write UI hidden.
// The flag is injected by bin/export-static.js; a live server never sets it.
const STATIC = !!window.STATIC_SNAPSHOT;

let ENTRIES = new Map(); // id -> entry
let CREATURES = new Map(); // id -> view
let STAGE = { w: 0, h: 0 };
let selectedSpecies = null; // chosen in the form
let speciesSearchResults = [];
let speciesSearchSeq = 0;
let speciesPickSeq = 0;
let toastTimer = null;
let tableEdit = null; // { id, nickname, difficulty, solution, saving }
const tableDeleting = new Set(); // entry ids with a delete request in flight
let animClock = 0;
let lastFrame = 0;
let lastCanvasDraw = 0;

const QUESTION_SETS = {
  challenge: {
    q1: 'データベースを使う・作るときに、どんな困難がありましたか？',
    q2: 'その困難をどうやって解決しましたか？',
    p1: 'つまずいたこと・うまくいかなかったことを書いてください',
    p2: '工夫したこと・効いた対処を書いてください',
  },
  useful: {
    q1: 'データベースを使う・作るときに、役立った経験や知見はありますか？',
    q2: 'それはどんな場面で、どのように役立ちましたか？',
    p1: '覚えておいてよかったこと・助けになった経験を書いてください',
    p2: '役立った場面や、得られた効果を書いてください',
  },
  advice: {
    q1: 'データベースを使う・作る人に、おすすめしたいことはありますか？',
    q2: 'なぜおすすめしたいですか？',
    p1: 'ツール・進め方・考え方など、おすすめを書いてください',
    p2: 'おすすめする理由や、注意点を書いてください',
  },
};
const questionSet = (entryOrType) => {
  const type = typeof entryOrType === 'string' ? entryOrType : entryOrType && entryOrType.questionType;
  return QUESTION_SETS[type] || QUESTION_SETS.challenge;
};

const ecosystem = () => $('#ecosystem');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// createdAt は UTC (ISO 8601) 保存。表示は日本時間 (JST) の HH:MM に変換する。
function hhmmJST(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Tokyo' });
}
function imgProxy(url) {
  if (!url) return null;
  // Static export has no proxy; upload.wikimedia.org serves CORS headers, so
  // direct loads still work for <img> and (with crossOrigin) for <canvas>.
  if (STATIC) return url;
  return '/api/img?u=' + encodeURIComponent(url);
}
const isHttpUrl = (u) => /^https?:\/\//i.test(String(u || '')); // never render javascript: hrefs
const looksLikeUrl = (q) => /^https?:\/\//i.test(String(q || '').trim()); // Wikipedia/Wikispecies page URL paste
async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(e.error || r.statusText);
  }
  return r.json();
}
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3400);
}
function gifState(entry) {
  if (entry && entry.gifUrl) return 'ready';
  return (entry && entry.gifStatus) || 'none';
}
function gifStateLabel(entry) {
  const state = gifState(entry);
  if (state === 'queued') return 'Codex GIF 待機中';
  if (state === 'generating') return 'Codexが背景透過GIFを生成中…';
  if (state === 'ready') return 'Codex GIF 完成';
  if (state === 'failed') return 'Codex GIF 生成失敗';
  if (state === 'unavailable') return '元画像がないためGIF生成不可';
  if (state === 'disabled') return 'Codex GIF 生成OFF';
  return '';
}
const isGifWaiting = (entry) => ['queued', 'generating'].includes(gifState(entry));
const keepsStillWhileGifWaits = (view) =>
  isGifWaiting(view.entry) && !(view.spec && view.spec.animateWhileGifWaits);
function debounce(fn, ms) {
  let h;
  return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); };
}
const hashHue = (s) => {
  let h = 0;
  for (let i = 0; i < String(s).length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
};

// ---------------- stage / sizing ----------------
function measureStage() {
  const r = $('#stage').getBoundingClientRect();
  // Fall back if layout isn't ready / viewport is reporting zero, so a transient
  // 0 never collapses every creature into the corner.
  STAGE.w = r.width || window.innerWidth || 1200;
  STAGE.h = r.height || window.innerHeight || 700;
}
// altitude band a creature prefers, as a fraction of stage height (0=top sky)
const bandFraction = (bias) => clamp(0.5 - bias * 0.37, 0.1, 0.9);

// ---------------- creature view ----------------
const BASE_SIZE = 88;
const SPEED_PX = 46;

function createCreature(entry) {
  const wrap = document.createElement('div');
  wrap.className = 'creature';
  wrap.dataset.id = entry.id;
  const gfx = document.createElement('div');
  gfx.className = 'gfx';
  const canvas = document.createElement('canvas');
  gfx.appendChild(canvas);
  const gimg = document.createElement('img'); // shown only if a codex GIF arrives
  gimg.className = 'gif';
  gimg.draggable = false;
  gimg.style.display = 'none';
  gfx.appendChild(gimg);
  const plate = document.createElement('div');
  plate.className = 'nameplate';
  plate.textContent = entry.nickname || '名無し';
  const gifBadge = document.createElement('div');
  gifBadge.className = 'gif-status hidden';
  wrap.appendChild(gfx);
  wrap.appendChild(plate);
  wrap.appendChild(gifBadge);
  ecosystem().appendChild(wrap);

  const spec = entry.creature || {};
  const sp = entry.spawn || { x: Math.random() * 0.8 + 0.1, y: bandFraction(spec.verticalBias || 0) };
  const view = {
    id: entry.id,
    entry,
    spec,
    specKey: JSON.stringify(spec),
    el: wrap,
    gfx,
    canvas,
    ctx: canvas.getContext('2d'),
    gimg,
    gifBadge,
    useGif: false,
    _gifApplied: null,
    img: null,
    imgReady: false,
    placeholder: false,
    nw: 0, nh: 0,
    dw: BASE_SIZE, dh: BASE_SIZE, pad: 12, padv: 14,
    cw: BASE_SIZE, ch: BASE_SIZE,
    x: clamp(sp.x, 0.04, 0.96) * STAGE.w,
    y: clamp(sp.y, 0.04, 0.96) * STAGE.h,
    vx: 0, vy: 0,
    heading: Math.random() * Math.PI * 2,
    facing: Math.random() < 0.5 ? 1 : -1,
    seed: hashHue(entry.id) / 57,
    lean: 0,
  };
  // Clicking is handled by a single delegated listener (see wireChrome) that
  // pixel-tests the actual drawn silhouette, so the transparent margins of the
  // GIF / canvas are NOT clickable.
  loadCreatureImage(view);
  applyImageOrientation(view);
  if (entry.gifUrl) applyGif(view, entry.gifUrl);
  updateGifStatus(view);
  CREATURES.set(entry.id, view);
  return view;
}

function layoutCanvas(view) {
  const spec = view.spec || {};
  const box = clamp(BASE_SIZE * (spec.scale || 1), 42, 220);
  let dw, dh;
  if (view.placeholder || !view.nw) {
    dw = dh = box;
  } else if (view.nw >= view.nh) {
    dw = box; dh = box * (view.nh / view.nw);
  } else {
    dh = box; dw = box * (view.nw / view.nh);
  }
  view.dw = dw; view.dh = dh;
  view.pad = Math.max(9, dw * 0.2); // headroom for horizontal limb sway
  view.padv = Math.max(10, dh * 0.3); // headroom for vertical flap/bob (must exceed max flap amp 0.26·dh)
  const cw = dw + view.pad * 2;
  const ch = dh + view.padv * 2;
  view.cw = cw; view.ch = ch;
  view.canvas.width = Math.round(cw * DPR);
  view.canvas.height = Math.round(ch * DPR);
  view.canvas.style.width = cw + 'px';
  view.canvas.style.height = ch + 'px';
  view.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  positionNameplate(view);
}

function loadCreatureImage(view) {
  const url = view.entry.species && view.entry.species.imageUrl;
  if (!url) { view.placeholder = true; layoutCanvas(view); return; }
  const img = new Image();
  if (STATIC) img.crossOrigin = 'anonymous'; // keep the hit-test canvas untainted
  img.onload = () => {
    view.img = img;
    view.nw = img.naturalWidth || 1;
    view.nh = img.naturalHeight || 1;
    view.imgReady = true;
    view.placeholder = false;
    layoutCanvas(view);
  };
  img.onerror = () => {
    view.placeholder = true;
    view.imgReady = false;
    view._imgUrlTried = null; // allow a later 'entries' broadcast to retry this URL
    layoutCanvas(view);
  };
  img.src = imgProxy(url);
}

// Swap the creature's appearance to a codex-generated transparent animated GIF
// (same-origin under /creatures/). Only takes effect once the GIF actually loads.
// Size the (square) GIF image from the current scale. Movement bounds follow
// the displayed box. Called on GIF load AND whenever scale changes live.
function sizeGif(view) {
  const box = clamp(BASE_SIZE * ((view.spec && view.spec.scale) || 1) * 1.5, 60, 330);
  view.cw = box;
  view.ch = box;
  view.gimg.style.width = box + 'px';
  view.gimg.style.height = 'auto';
  positionNameplate(view);
}

function applyGif(view, gifUrl) {
  view._gifApplied = gifUrl;
  const img = view.gimg;
  img.onload = () => {
    view.useGif = true;
    img.style.display = 'block';
    view.canvas.style.display = 'none';
    sizeGif(view); // after display:block so offsetHeight (used to place the nameplate) is valid
  };
  img.onerror = () => {
    view.useGif = false;
    view._gifApplied = null;
  };
  img.src = gifUrl;
}

// Some microscopy images are stored with the animal's feet pointing upward.
// Keep this separate from the whole-body movement transform so an inverted
// animated GIF can still bob, turn, and walk normally.
function applyImageOrientation(view) {
  const transform = view.spec && view.spec.flipY ? 'scaleY(-1)' : '';
  view.canvas.style.transform = transform;
  view.gimg.style.transform = transform;
  positionNameplate(view); // flipY changes where the drawn top lands
}

// ---------------- physics ----------------
function stepCreature(view, dt) {
  const s = view.spec || {};
  const speed = SPEED_PX * (s.speed || 0.7);
  // wander: drift the heading; turniness sets how jittery
  view.heading += (Math.random() - 0.5) * (0.4 + (s.turniness || 0.4) * 3.0) * dt;
  let dvx = Math.cos(view.heading) * speed;
  let dvy = Math.sin(view.heading) * speed;

  // altitude seeking: pull toward the preferred band, strongest at extremes
  const bandY = bandFraction(s.verticalBias || 0) * STAGE.h;
  const w = Math.min(0.9, Math.abs(s.verticalBias || 0));
  dvy = dvy * (1 - w) + (bandY - view.y) * 2.4 * w;

  // ease toward desired velocity for smoothness
  const k = Math.min(1, dt * 3);
  view.vx += (dvx - view.vx) * k;
  view.vy += (dvy - view.vy) * k;

  view.x += view.vx * dt;
  view.y += view.vy * dt;

  // bounds (reflect)
  const halfW = view.cw / 2;
  const top = view.ch / 2 + 4;
  const bottom = STAGE.h - view.ch / 2 - 2;
  if (view.x < halfW) { view.x = halfW; view.vx = Math.abs(view.vx); view.heading = Math.PI - view.heading; }
  if (view.x > STAGE.w - halfW) { view.x = STAGE.w - halfW; view.vx = -Math.abs(view.vx); view.heading = Math.PI - view.heading; }
  if (view.y < top) { view.y = top; view.vy = Math.abs(view.vy); }
  if (view.y > bottom) { view.y = bottom; view.vy = -Math.abs(view.vy); }

  // Most source photos / Codex GIFs face LEFT. A few near-frontal or
  // oppositely-authored images need their movement-facing rule reversed.
  if (Math.abs(view.vx) > 4) {
    const movementFacing = view.vx < 0 ? 1 : -1;
    view.facing = movementFacing * (s.reverseFacing ? -1 : 1);
  }
  const targetLean = clamp(view.vy * 0.12, -14, 14);
  view.lean += (targetLean - view.lean) * Math.min(1, dt * 4);

  // position wrapper (top-left so canvas center sits at x,y)
  view.el.style.transform = `translate(${(view.x - view.cw / 2).toFixed(1)}px, ${(view.y - view.ch / 2).toFixed(1)}px)`;
  applyGfxTransform(view, animClock);
}

// whole-body transform: facing flip + bob + squash/pulse + lean (per archetype)
function applyGfxTransform(view, t) {
  // The generated GIF already contains its own animation. Do not add a second
  // bob/lean/breathe transform, otherwise the torso moves along with the wings.
  if (view.useGif) {
    view.gfx.style.transform = `scale(${view.facing}, 1)`;
    return;
  }
  // While Codex is creating the real transparent GIF, keep the source photo
  // visually honest: it can travel around the stage, but it must not pretend to
  // be a finished animation by warping the whole rectangular photo.
  if (keepsStillWhileGifWaits(view)) {
    view.gfx.style.transform = `scale(${view.facing}, 1)`;
    return;
  }
  const s = view.spec || {};
  const a = s.archetype || 'walker';
  let bob = 0, sx = 1, sy = 1, lean = view.lean;
  const breathe = 1 + Math.sin(t * 2 + view.seed) * 0.035;
  if (a === 'hopper') {
    const hop = Math.abs(Math.sin(t * (3.2 + (s.speed || 0.7))));
    bob = -hop * (10 + (s.bob || 0.4) * 26);
    const landing = 1 - hop; // 1 at ground contact
    sy = 1 - landing * 0.16 * (0.5 + (s.bob || 0.4));
    sx = 1 / Math.sqrt(sy);
    lean = 0;
  } else if (a === 'floater') {
    sy = breathe + Math.sin(t * (1.6 + (s.speed || 0.5)) + view.seed) * 0.09 * (0.4 + (s.wobble || 0.4));
    sx = 2 - sy; // conserve area-ish
    bob = Math.sin(t * 1.3 + view.seed) * (2 + (s.bob || 0.4) * 4);
  } else if (a === 'flyer') {
    bob = Math.sin(t * (4 + (s.speed || 1)) + view.seed) * (1 + (s.bob || 0.5) * 4);
    sx = breathe; sy = breathe;
  } else if (a === 'walker') {
    const f = t * (2.4 + (s.speed || 0.7) * 2) + view.seed;
    const step = Math.abs(Math.sin(f)); // 0 at footfall, 1 mid-stride
    bob = -step * (3 + (s.bob || 0.4) * 6); // bounce up between steps
    const land = 1 - step;
    sy = breathe - land * 0.05; // squash on footfall
    sx = breathe + land * 0.03;
  } else {
    bob = Math.sin(t * (2.4 + (s.speed || 0.7) * 2) + view.seed) * (s.bob || 0.4) * 3;
    sx = breathe; sy = breathe;
  }
  view.gfx.style.transform =
    `translateY(${bob.toFixed(1)}px) rotate(${lean.toFixed(1)}deg) scale(${(view.facing * sx).toFixed(3)}, ${sy.toFixed(3)})`;
}

// ---------------- drawing (the "alive" wobble) ----------------
function drawCreature(view, t) {
  if (view.useGif) return; // appearance is the animated GIF; nothing to draw
  const ctx = view.ctx;
  ctx.clearRect(0, 0, view.cw, view.ch);
  if (view.placeholder || !view.imgReady) return drawPlaceholder(view, t);
  if (keepsStillWhileGifWaits(view)) {
    ctx.drawImage(view.img, 0, 0, view.nw, view.nh, view.pad, view.padv, view.dw, view.dh);
    return;
  }
  const a = (view.spec && view.spec.archetype) || 'walker';
  if (a === 'walker' || a === 'crawler' || a === 'floater') drawRows(view, t, a);
  else drawColumns(view, t, a); // flyer, swimmer, hopper
}

// vertical displacement per column → wings flap / body undulates
function drawColumns(view, t, a) {
  const { ctx, img, nw, nh, dw, dh, pad, padv } = view;
  const s = view.spec || {};
  const n = clamp(Math.round(dw / 3), 8, 40);
  const ssw = nw / n, dsw = dw / n;
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) / n) * 2 - 1; // -1..1 across width
    let yOff = 0;
    if (a === 'flyer') {
      const amp = (s.flap || 0.5) * dh * 0.26;
      yOff = Math.sin(t * (6 + (s.speed || 1) * 4) + view.seed) * amp * Math.pow(Math.abs(c), 1.3);
    } else if (a === 'swimmer') {
      const amp = (0.35 + (s.wobble || 0.5)) * dh * 0.12;
      yOff = Math.sin(t * (3 + (s.speed || 0.8) * 3) - c * 1.5 * Math.PI + view.seed) * amp;
    } else { // hopper — subtle ripple, main motion is the bob
      const amp = dh * 0.03 * (0.5 + (s.flap || 0.3));
      yOff = Math.sin(t * 5 + view.seed) * amp * Math.abs(c);
    }
    ctx.drawImage(img, i * ssw, 0, ssw, nh, pad + i * dsw, padv + yOff, dsw + 0.7, dh);
  }
}

// horizontal displacement per row → legs shuffle / slither / tentacles sway
function drawRows(view, t, a) {
  const { ctx, img, nw, nh, dw, dh, pad, padv } = view;
  const s = view.spec || {};
  const n = clamp(Math.round(dh / 3), 8, 40);
  const ssh = nh / n, dsh = dh / n;
  for (let i = 0; i < n; i++) {
    const r = (i + 0.5) / n; // 0 top .. 1 bottom
    let xOff = 0;
    if (a === 'walker') {
      const amp = (0.3 + (s.wobble || 0.3) * 0.7) * dw * 0.1;
      const ramp = 0.25 + Math.max(0, (r - 0.35)) * 1.5; // whole body sways a little, legs most
      xOff = Math.sin(t * (5 + (s.speed || 0.8) * 4) - r * 4 + view.seed) * amp * ramp;
    } else if (a === 'crawler') {
      const amp = (0.4 + (s.wobble || 0.6)) * dw * 0.13;
      xOff = Math.sin(t * (2.5 + (s.speed || 0.6) * 2) - r * 1.6 * Math.PI + view.seed) * amp;
    } else { // floater — tentacles below the bell sway
      const amp = (0.4 + (s.wobble || 0.5)) * dw * 0.12;
      const ramp = Math.max(0, (r - 0.3)) * 1.4;
      xOff = Math.sin(t * (1.8 + (s.speed || 0.5)) - r * Math.PI + view.seed) * amp * ramp;
    }
    ctx.drawImage(img, 0, i * ssh, nw, ssh, pad + xOff, padv + i * dsh, dw, dsh + 0.7);
  }
}

function drawPlaceholder(view, t) {
  const ctx = view.ctx;
  const cx = view.cw / 2, cy = view.ch / 2;
  const rad = Math.min(view.dw, view.dh) / 2;
  const hue = hashHue(view.id);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.ellipse(0, 0, rad, rad * 0.86, 0, 0, Math.PI * 2);
  ctx.fillStyle = `hsl(${hue} 55% 72%)`;
  ctx.fill();
  ctx.fillStyle = `hsl(${hue} 45% 30%)`;
  ctx.font = `${Math.round(rad)}px system-ui`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('🐾', 0, rad * 0.06);
  ctx.restore();
}

// ---------------- animation loop ----------------
// Driven by BOTH requestAnimationFrame (smooth while the tab is visible) and a
// setInterval watchdog (keeps creatures moving if the tab is backgrounded, where
// rAF is paused — e.g. a venue display that lost focus). dt is derived from
// elapsed time, so whichever fires first advances the world and the other sees
// ~0 dt — no double-stepping.
function tick() {
  const now = performance.now();
  const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0.016;
  if (dt <= 0) return;
  lastFrame = now;
  animClock += dt;
  for (const view of CREATURES.values()) stepCreature(view, dt);
  if (now - lastCanvasDraw > 32) {
    lastCanvasDraw = now;
    for (const view of CREATURES.values()) drawCreature(view, animClock);
  }
}
function rafLoop() { tick(); requestAnimationFrame(rafLoop); }
function startLoop() {
  requestAnimationFrame(rafLoop);
  setInterval(tick, 200); // watchdog for when rAF is throttled/paused
}

// ---------------- sync with server ----------------
function syncCreature(entry) {
  ENTRIES.set(entry.id, entry);
  let view = CREATURES.get(entry.id);
  if (!view) {
    view = createCreature(entry);
    return;
  }
  view.entry = entry;
  const key = JSON.stringify(entry.creature || {});
  if (key !== view.specKey) {
    const oldScale = (view.spec && view.spec.scale) || 1;
    view.spec = entry.creature || {};
    view.specKey = key;
    if ((view.spec.scale || 1) !== oldScale) {
      if (view.useGif) sizeGif(view); // resize the visible GIF, not just the hidden canvas
      else layoutCanvas(view);
    }
    applyImageOrientation(view);
  }
  // image may have been resolved after spawn (seeded entries)
  const url = entry.species && entry.species.imageUrl;
  if (url && !view.imgReady && view._imgUrlTried !== url) { view._imgUrlTried = url; loadCreatureImage(view); }
  if (entry.gifUrl && view._gifApplied !== entry.gifUrl) applyGif(view, entry.gifUrl); // codex GIF arrived
  $('.nameplate', view.el).textContent = entry.nickname || '名無し';
  updateGifStatus(view);
}

function updateGifStatus(view) {
  const label = gifStateLabel(view.entry);
  const state = gifState(view.entry);
  view.gifBadge.textContent = label;
  view.gifBadge.className = 'gif-status' + (label ? ' ' + state : ' hidden');
}

function removeCreature(id) {
  const v = CREATURES.get(id);
  if (v) { v.el.remove(); CREATURES.delete(id); }
  ENTRIES.delete(id);
}

async function refresh() {
  const d = await api('/api/entries');
  const list = d.entries || [];
  const ids = new Set(list.map((e) => e.id));
  for (const id of [...CREATURES.keys()]) if (!ids.has(id)) removeCreature(id);
  for (const e of list) syncCreature(e);
  updateChrome();
}

function updateChrome() {
  const n = ENTRIES.size;
  $('#count').textContent = n + ' ひき';
  $('#empty').classList.toggle('hidden', n > 0);
  $('#hint').classList.toggle('hidden', n === 0);
  updateGifJobsPanel();
  if (!$('#table-panel').classList.contains('hidden')) renderTable();
}

function updateGifJobsPanel() {
  const panel = $('#gif-jobs');
  const jobs = [...ENTRIES.values()].filter((entry) => isGifWaiting(entry));
  if (!jobs.length) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }
  const active = jobs.find((entry) => gifState(entry) === 'generating') || jobs[0];
  const species = active.species || {};
  const waiting = jobs.length > 1 ? `<div class="gif-jobs-queue">ほか ${jobs.length - 1} 件が待機中</div>` : '';
  panel.innerHTML =
    `<div class="gif-jobs-spinner" aria-hidden="true"></div>` +
    `<div class="gif-jobs-copy"><div class="gif-jobs-title">CodexでGIF生成中</div>` +
    `<div class="gif-jobs-detail">${esc(species.label || species.title || '生きもの')}の背景を抜き、体の一部を動かしています。通常数分かかります。</div>` +
    waiting + `</div>`;
  panel.classList.remove('hidden');
}

// ---------------- pixel-accurate hit testing ----------------
// A creature is drawn as a transparent GIF (its cut-out silhouette) or, before
// the GIF is ready, a photo on a padded canvas. The element itself is a
// rectangle, so a naive click listener treats the transparent margins as part
// of the creature. Instead we sample the alpha channel of the *currently shown*
// frame under the pointer — only opaque pixels count as a hit. A few pixels of
// screen-space slack keep thin limbs comfortably clickable.
const HIT_ALPHA = 20;     // 0..255; alpha below this is treated as empty space
const HIT_SLACK = 6;      // px of forgiveness around the pointer (screen space)
let hitCanvas = null, hitCtx = null;
function hitScratch(w, h) {
  if (!hitCanvas) {
    hitCanvas = document.createElement('canvas');
    hitCtx = hitCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (hitCanvas.width !== w || hitCanvas.height !== h) { hitCanvas.width = w; hitCanvas.height = h; }
  return hitCtx;
}

// Is the pointer over an opaque pixel of this creature's visible graphic?
function creatureHit(view, clientX, clientY) {
  const usingGif = view.useGif;
  const el = usingGif ? view.gimg : view.canvas;
  if (!el || el.style.display === 'none') return false;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  if (clientX < rect.left - HIT_SLACK || clientX > rect.right + HIT_SLACK ||
      clientY < rect.top - HIT_SLACK || clientY > rect.bottom + HIT_SLACK) return false;

  // The graphic can be mirrored horizontally (facing) and, for some sources,
  // flipped vertically. Invert the sampled fraction to hit the right pixel.
  const flipX = view.facing < 0;
  const flipY = !!(view.spec && view.spec.flipY);

  let buf, bw, bh;
  try {
    if (usingGif) {
      bw = view.gimg.naturalWidth || 0;
      bh = view.gimg.naturalHeight || 0;
      if (!bw || !bh) return true; // dimensions unknown → don't block the click
      const ctx = hitScratch(bw, bh);
      ctx.clearRect(0, 0, bw, bh);
      ctx.drawImage(view.gimg, 0, 0, bw, bh); // captures the current animated frame
      buf = ctx.getImageData(0, 0, bw, bh).data;
    } else {
      bw = view.canvas.width;  // backing store (DPR-scaled)
      bh = view.canvas.height;
      if (!bw || !bh) return true;
      buf = view.ctx.getImageData(0, 0, bw, bh).data;
    }
  } catch (_) {
    return true; // can't read pixels (unexpected) → fall back to the box hit
  }

  const offsets = [0, -HIT_SLACK, HIT_SLACK];
  for (const oy of offsets) for (const ox of offsets) {
    let fx = (clientX + ox - rect.left) / rect.width;
    let fy = (clientY + oy - rect.top) / rect.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) continue;
    if (flipX) fx = 1 - fx;
    if (flipY) fy = 1 - fy;
    const px = clamp(Math.floor(fx * bw), 0, bw - 1);
    const py = clamp(Math.floor(fy * bh), 0, bh - 1);
    if (buf[(py * bw + px) * 4 + 3] >= HIT_ALPHA) return true;
  }
  return false;
}

// Topmost creature whose actual pixels sit under the pointer (respects overlap:
// a click falling on a front creature's transparent gap can still reach the one
// behind it).
function creatureAtPoint(clientX, clientY) {
  const seen = new Set();
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const wrap = el.closest && el.closest('.creature');
    if (!wrap || seen.has(wrap)) continue;
    seen.add(wrap);
    const view = CREATURES.get(wrap.dataset.id);
    if (view && creatureHit(view, clientX, clientY)) return view;
  }
  return null;
}

// Distance (in CSS px, from the top of the visible element) to the first row
// that actually contains drawn pixels — i.e. the top of the cut-out silhouette,
// skipping the transparent margin above it. Used to sit the nameplate just above
// the creature instead of above its empty bounding box.
function topOpaqueOffset(view) {
  if (!view.useGif) return view.padv; // photo / placeholder are drawn starting at padv
  const img = view.gimg;
  const W = img.naturalWidth, H = img.naturalHeight;
  const dispH = img.offsetHeight || view.ch;
  if (!W || !H || !dispH) return 0;
  let buf;
  try {
    const ctx = hitScratch(W, H);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    buf = ctx.getImageData(0, 0, W, H).data;
  } catch (_) { return 0; }
  const rowHasPixel = (y) => {
    const base = y * W * 4 + 3;
    for (let x = 0; x < W; x++) if (buf[base + x * 4] >= HIT_ALPHA) return true;
    return false;
  };
  const flipY = !!(view.spec && view.spec.flipY);
  if (flipY) {
    // vertically mirrored: the source's bottom edge is displayed at the top
    for (let y = H - 1; y >= 0; y--) if (rowHasPixel(y)) return ((H - 1 - y) / H) * dispH;
  } else {
    for (let y = 0; y < H; y++) if (rowHasPixel(y)) return (y / H) * dispH;
  }
  return 0;
}

// Pin the nameplate a few px above the drawn top of the creature.
function positionNameplate(view) {
  const plate = $('.nameplate', view.el);
  if (!plate) return;
  plate.style.top = (topOpaqueOffset(view) - 4) + 'px';
}

// ---------------- popup ----------------
function openPopup(view) {
  const e = view.entry;
  const questions = questionSet(e);
  const sp = e.species || {};
  const img = sp.imageUrl
    ? `<img class="pop-img" src="${esc(imgProxy(sp.imageUrl))}" alt="">`
    : `<div class="pop-noimg">🐾</div>`;
  const when = hhmmJST(e.createdAt);
  const persona = e.creature && e.creature.persona ? `<div class="pop-persona">動きの性格：${esc(e.creature.persona)}</div>` : '';
  const gifLabel = gifStateLabel(e);
  const gifStatus = gifLabel ? `<div class="pop-gif-status ${esc(gifState(e))}">${esc(gifLabel)}</div>` : '';
  const pop = $('#popup');
  pop.innerHTML =
    `<div class="pop-top">${img}<div class="pop-head">` +
      `<div class="pop-nick">${esc(e.nickname || '名無し')}<small> さんのいきもの</small></div>` +
      `<div class="pop-species">${esc(sp.label || sp.title || '不明')}` +
        (isHttpUrl(sp.pageUrl) ? ` <a href="${esc(sp.pageUrl)}" target="_blank" rel="noopener">↗</a>` : '') + `</div>` +
      persona +
      gifStatus +
    `</div></div>` +
    `<div class="pop-body">` +
      `<div class="pop-qa"><div class="pop-q">① ${esc(questions.q1)}</div><div class="pop-a">${esc(e.difficulty)}</div></div>` +
      `<div class="pop-qa"><div class="pop-q">② ${esc(questions.q2)}</div><div class="pop-a">${esc(e.solution)}</div></div>` +
    `</div>` +
    `<div class="pop-foot"><span class="when">${esc(when)}</span>` +
      (e.gifUrl ? `<a class="btn ghost pop-gif-dl" href="${esc(e.gifUrl)}" download="${esc(gifFileName(e))}">⬇️ GIF</a>` : '') +
      `<button class="btn ghost pop-close">閉じる</button></div>`;
  pop.classList.remove('hidden');
  // position near the creature, clamped to viewport
  const r = view.el.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = r.left + r.width / 2 - pw / 2;
  let topPos = r.top - ph - 10;
  if (topPos < 8) topPos = r.bottom + 10;
  left = clamp(left, 8, window.innerWidth - pw - 8);
  topPos = clamp(topPos, 8, window.innerHeight - ph - 8);
  pop.style.left = left + 'px';
  pop.style.top = topPos + 'px';
  $('.pop-close', pop).addEventListener('click', closePopup);
}
function closePopup() { $('#popup').classList.add('hidden'); }

// ---------------- answers table ----------------
const QUESTION_TYPE_LABELS = {
  challenge: '困難と解決',
  useful: '役立った経験',
  advice: 'おすすめ・アドバイス',
};

// RFC 4180 quoting: wrap in quotes and double any embedded quote.
const csvCell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;

// Human-friendly GIF filename: "<species>-<nickname>-<id>.gif", sans path chars.
function gifFileName(e) {
  const sp = e.species || {};
  const base = [sp.label || sp.title || 'creature', e.nickname || '', e.id]
    .filter(Boolean).join('-').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
  return base + '.gif';
}

function exportEntriesCsv() {
  const list = [...ENTRIES.values()].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  const header = [
    'ID', 'ニックネーム', '質問タイプ', '質問①', '回答①', '質問②', '回答②',
    'いきもの', 'Wikispecies', '投稿日時',
  ];
  const rows = list.map((e) => {
    const sp = e.species || {};
    const q = questionSet(e);
    return [
      e.id,
      e.nickname || '',
      QUESTION_TYPE_LABELS[e.questionType] || QUESTION_TYPE_LABELS.challenge,
      q.q1, e.difficulty || '',
      q.q2, e.solution || '',
      sp.label || sp.title || '',
      sp.pageUrl || '',
      e.createdAt || '',
    ].map(csvCell).join(',');
  });
  // BOM so Excel opens UTF-8 (Japanese) correctly.
  const csv = '﻿' + [header.map(csvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  a.href = url;
  a.download = `answers-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderTable() {
  const body = $('#table-body');
  const list = [...ENTRIES.values()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  $('#table-count').textContent = list.length + ' 件';
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="6"><div class="table-empty">まだ回答がありません。</div></td></tr>';
    return;
  }
  body.innerHTML = '';
  for (const e of list) {
    const sp = e.species || {};
    const questions = questionSet(e);
    const thumb = sp.imageUrl
      ? `<img src="${esc(imgProxy(sp.imageUrl))}" alt="">`
      : `<div class="sp-noimg">🐾</div>`;
    const tr = document.createElement('tr');
    tr.dataset.id = e.id;
    const editing = tableEdit && tableEdit.id === e.id;
    const deleting = tableDeleting.has(e.id);
    if (editing) {
      tr.className = 'is-editing';
      tr.innerHTML =
        `<td class="c-creature"><div class="tcell-creature">${thumb}<span class="tsp">${esc(sp.label || sp.title || '—')}</span></div>${controlsHtml(e)}</td>` +
        `<td class="c-nick"><input class="table-input edit-nick" type="text" maxlength="40" value="${esc(tableEdit.nickname)}" aria-label="ニックネーム"${deleting ? ' disabled' : ''}></td>` +
        `<td><div class="table-question">① ${esc(questions.q1)}</div><textarea class="table-input edit-difficulty" maxlength="2000" rows="5" aria-label="質問1への回答"${deleting ? ' disabled' : ''}>${esc(tableEdit.difficulty)}</textarea></td>` +
        `<td><div class="table-question">② ${esc(questions.q2)}</div><textarea class="table-input edit-solution" maxlength="2000" rows="5" aria-label="質問2への回答"${deleting ? ' disabled' : ''}>${esc(tableEdit.solution)}</textarea></td>` +
        `<td class="c-time">${esc(hhmmJST(e.createdAt))}</td>` +
        `<td class="c-actions"><div class="table-actions"><button type="button" class="btn primary table-save"${deleting ? ' disabled' : ''}>保存</button><button type="button" class="btn ghost table-cancel"${deleting ? ' disabled' : ''}>取消</button><button type="button" class="btn danger table-delete"${deleting ? ' disabled' : ''}>${deleting ? '削除中…' : '削除'}</button></div><div class="table-edit-error" role="alert"></div></td>`;
      const syncDraft = () => {
        tableEdit.nickname = $('.edit-nick', tr).value;
        tableEdit.difficulty = $('.edit-difficulty', tr).value;
        tableEdit.solution = $('.edit-solution', tr).value;
      };
      $$('.table-input', tr).forEach((input) => {
        input.addEventListener('input', syncDraft);
        input.addEventListener('keydown', (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') saveTableEdit(tr);
        });
      });
      wireCreatureControls(tr, e);
      $('.table-save', tr).addEventListener('click', () => saveTableEdit(tr));
      $('.table-cancel', tr).addEventListener('click', cancelTableEdit);
      $('.table-delete', tr).addEventListener('click', () => deleteTableEntry(e));
    } else {
      tr.innerHTML =
        `<td class="c-creature"><div class="tcell-creature">${thumb}<span class="tsp">${esc(sp.label || sp.title || '—')}</span></div>${controlsHtml(e)}</td>` +
        `<td class="c-nick">${esc(e.nickname || '名無し')}</td>` +
        `<td><div class="table-question">① ${esc(questions.q1)}</div>${esc(e.difficulty)}</td>` +
        `<td><div class="table-question">② ${esc(questions.q2)}</div>${esc(e.solution)}</td>` +
        `<td class="c-time">${esc(hhmmJST(e.createdAt))}</td>` +
        `<td class="c-actions"><button type="button" class="btn ghost table-edit">編集</button></td>`;
      tr.addEventListener('click', () => focusCreature(e.id));
      wireCreatureControls(tr, e);
      $('.table-edit', tr).addEventListener('click', (event) => {
        event.stopPropagation();
        beginTableEdit(e);
      });
    }
    body.appendChild(tr);
  }
}

// A short word for the vertical-preference slider position.
function vbiasLabel(v) {
  return v <= -0.34 ? '低い' : v >= 0.34 ? '高い' : '中層';
}

// Per-row size / motion / facing controls. Shown on *every* answer row (not
// just while editing) so a creature can be tuned directly from the list.
// Values live-preview on input and auto-save (debounced) on change.
function controlsHtml(e) {
  const c = e.creature || {};
  const scale = clamp(Number(c.scale) || 1, 0.5, 2.5);
  const speed = clamp(Number(c.speed) || 0.7, 0.2, 2);
  const vbias = clamp(Number.isFinite(Number(c.verticalBias)) ? Number(c.verticalBias) : 0, -1, 1);
  const rev = !!c.reverseFacing;
  return `<div class="creature-controls">` +
    `<label class="cc-row"><span class="cc-label">大きさ</span><input type="range" class="cc-scale" min="0.5" max="2.5" step="0.05" value="${scale}" aria-label="大きさ"><output class="cc-scale-v">${scale.toFixed(2)}</output></label>` +
    `<label class="cc-row"><span class="cc-label">速さ</span><input type="range" class="cc-speed" min="0.2" max="2" step="0.05" value="${speed}" aria-label="速さ"><output class="cc-speed-v">${speed.toFixed(2)}</output></label>` +
    `<label class="cc-row"><span class="cc-label">高さ</span><input type="range" class="cc-vbias" min="-1" max="1" step="0.1" value="${vbias}" aria-label="上下の好み"><output class="cc-vbias-v">${vbiasLabel(vbias)}</output></label>` +
    `<label class="cc-check"><input type="checkbox" class="cc-flip"${rev ? ' checked' : ''}>左右反転</label>` +
  `</div>`;
}

// Live-apply control values to the wandering creature (no persistence yet).
function previewCreature(id, vals) {
  const entry = ENTRIES.get(id);
  if (!entry) return;
  entry.creature = { ...(entry.creature || {}), ...vals };
  syncCreature(entry);
}

// Persist the creature's manual overrides, debounced so dragging a slider
// doesn't spam the server. Answer text is sent unchanged to pass validation.
const creatureSaveTimers = new Map();
function persistCreature(id) {
  if (STATIC) return; // nowhere to save; preview-only
  const entry = ENTRIES.get(id);
  if (!entry) return;
  clearTimeout(creatureSaveTimers.get(id));
  creatureSaveTimers.set(id, setTimeout(async () => {
    const c = entry.creature || {};
    try {
      await api('/api/entries/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nickname: entry.nickname,
          difficulty: entry.difficulty,
          solution: entry.solution,
          creature: { scale: c.scale, speed: c.speed, verticalBias: c.verticalBias, reverseFacing: c.reverseFacing },
        }),
      });
    } catch (err) {
      toast('設定の保存に失敗しました: ' + err.message, true);
    }
  }, 350));
}

function wireCreatureControls(tr, e) {
  const scaleEl = $('.cc-scale', tr);
  if (!scaleEl) return;
  const speedEl = $('.cc-speed', tr);
  const vbiasEl = $('.cc-vbias', tr);
  const flipEl = $('.cc-flip', tr);
  $('.creature-controls', tr).addEventListener('click', (ev) => ev.stopPropagation()); // don't open the popup
  const onInput = () => {
    const vals = {
      scale: Number(scaleEl.value),
      speed: Number(speedEl.value),
      verticalBias: Number(vbiasEl.value),
      reverseFacing: flipEl.checked,
    };
    $('.cc-scale-v', tr).textContent = vals.scale.toFixed(2);
    $('.cc-speed-v', tr).textContent = vals.speed.toFixed(2);
    $('.cc-vbias-v', tr).textContent = vbiasLabel(vals.verticalBias);
    previewCreature(e.id, vals);
  };
  [scaleEl, speedEl, vbiasEl, flipEl].forEach((el) => {
    el.addEventListener('input', onInput);
    el.addEventListener('change', () => persistCreature(e.id));
  });
}

function beginTableEdit(entry) {
  tableEdit = {
    id: entry.id,
    nickname: entry.nickname || '',
    difficulty: entry.difficulty || '',
    solution: entry.solution || '',
    saving: false,
  };
  renderTable();
  setTimeout(() => {
    const row = $(`tr[data-id="${entry.id}"]`, $('#table-body'));
    if (row) $('.edit-nick', row).focus();
  }, 0);
}

function cancelTableEdit() {
  tableEdit = null;
  renderTable();
}

async function saveTableEdit(row) {
  if (!tableEdit || tableEdit.saving) return;
  const nickname = $('.edit-nick', row).value.trim();
  const difficulty = $('.edit-difficulty', row).value.trim();
  const solution = $('.edit-solution', row).value.trim();
  const error = $('.table-edit-error', row);
  error.textContent = '';
  if (!difficulty) { error.textContent = '質問①に回答してください'; $('.edit-difficulty', row).focus(); return; }
  if (!solution) { error.textContent = '質問②に回答してください'; $('.edit-solution', row).focus(); return; }

  tableEdit.saving = true;
  $$('.btn', row).forEach((button) => { button.disabled = true; });
  try {
    const d = await api('/api/entries/' + encodeURIComponent(tableEdit.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname, difficulty, solution }),
    });
    tableEdit = null;
    syncCreature(d.entry);
    updateChrome();
    toast('回答を保存しました');
  } catch (err) {
    tableEdit.saving = false;
    error.textContent = err.message;
    $$('.btn', row).forEach((button) => { button.disabled = false; });
  }
}

async function deleteTableEntry(entry) {
  if (tableDeleting.has(entry.id)) return;
  const nickname = entry.nickname || '名無し';
  if (!window.confirm(`「${nickname}」さんの回答を削除しますか？\nこの操作は取り消せません。`)) return;

  tableDeleting.add(entry.id);
  renderTable();
  try {
    const d = await api('/api/entries/' + encodeURIComponent(entry.id), { method: 'DELETE' });
    if (!d.ok) throw new Error('回答が見つかりません');
    if (tableEdit && tableEdit.id === entry.id) tableEdit = null;
    removeCreature(entry.id);
    closePopup();
    updateChrome();
    toast('回答を削除しました');
  } catch (err) {
    toast('削除に失敗しました: ' + err.message, true);
  } finally {
    tableDeleting.delete(entry.id);
    if (!$('#table-panel').classList.contains('hidden')) renderTable();
  }
}
function focusCreature(id) {
  const v = CREATURES.get(id);
  if (!v) return;
  $('#table-panel').classList.add('hidden');
  v.el.classList.remove('pulse');
  void v.el.offsetWidth; // restart animation
  v.el.classList.add('pulse');
  openPopup(v);
}

// ---------------- submission form ----------------
function openForm() {
  $('#form-modal').classList.remove('hidden');
  setTimeout(() => $('#ef-nick').focus(), 30);
}
function closeForm() { $('#form-modal').classList.add('hidden'); }
function resetForm() {
  $('#entry-form').reset();
  updateQuestionFields();
  selectedSpecies = null;
  speciesSearchResults = [];
  speciesSearchSeq++;
  speciesPickSeq++;
  $('#sp-selected').classList.add('hidden');
  $('#sp-results').classList.add('hidden');
  $('#sp-results').innerHTML = '';
  $('#sp-search').setAttribute('aria-expanded', 'false');
  $('#ef-error').textContent = '';
}

function updateQuestionFields() {
  const questions = questionSet($('#ef-question-type').value);
  $('#ef-q1-label').innerHTML = `① ${esc(questions.q1)} <em class="req">必須</em>`;
  $('#ef-q2-label').innerHTML = `② ${esc(questions.q2)} <em class="req">必須</em>`;
  $('#ef-diff').placeholder = questions.p1;
  $('#ef-sol').placeholder = questions.p2;
}

function renderSpeciesResults(results) {
  const box = $('#sp-results');
  speciesSearchResults = results;
  if (!results.length) {
    box.innerHTML = '<div class="sp-empty">画像のある生きものが見つかりません</div>';
  } else {
    box.innerHTML = results.map((r, index) => {
      const active = !!(selectedSpecies && selectedSpecies.title === r.title);
      const preview = r.imageUrl
        ? `<img class="sp-item-preview" src="${esc(imgProxy(r.imageUrl))}" alt="">`
        : '<span class="sp-item-noimg" aria-hidden="true">🐾</span>';
      return `<button type="button" class="sp-item${active ? ' active' : ''}" role="option" aria-selected="${active}" aria-pressed="${active}" data-index="${index}">` +
        `${preview}<span class="sp-item-copy">` +
        `<span class="sp-item-line"><span class="sp-item-key">学名</span><span class="sp-item-name">${esc(r.label || r.title)}</span></span>` +
        `<span class="sp-item-line"><span class="sp-item-key">分類</span><span class="sp-item-taxonomy">${esc(r.taxonomyLabel || '分類情報なし')}</span></span></span>` +
        `<span class="sp-item-check" aria-hidden="true">✓</span></button>`;
    }).join('');
    $$('.sp-item', box).forEach((item) => {
      item.addEventListener('click', () => toggleSpecies(results[Number(item.dataset.index)]));
    });
  }
  box.classList.remove('hidden');
  $('#sp-search').setAttribute('aria-expanded', 'true');
}

function refreshSpeciesToggleState() {
  $$('.sp-item', $('#sp-results')).forEach((item) => {
    const result = speciesSearchResults[Number(item.dataset.index)];
    const active = !!(result && selectedSpecies && result.title === selectedSpecies.title);
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', String(active));
    item.setAttribute('aria-pressed', String(active));
  });
}

const runSearch = debounce(async (q, seq) => {
  const box = $('#sp-results');
  if (!q || seq !== speciesSearchSeq) return;
  try {
    const d = await api('/api/species/search?q=' + encodeURIComponent(q));
    if (seq !== speciesSearchSeq) return;
    const results = (d.results || []).filter((result) => result.imageUrl);
    renderSpeciesResults(results);
  } catch (e) {
    if (seq !== speciesSearchSeq) return;
    box.innerHTML = `<div class="sp-empty">検索に失敗しました</div>`;
    box.classList.remove('hidden');
    $('#sp-search').setAttribute('aria-expanded', 'true');
  }
}, 260);

// Resolve a pasted Wikipedia/Wikispecies page URL to its top-right lead image,
// show it as a single candidate, and auto-select it.
async function resolveUrlFromInput(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!looksLikeUrl(url)) return;
  const seq = ++speciesSearchSeq;
  const box = $('#sp-results');
  box.innerHTML = '<div class="sp-loading">ページのメイン画像を読み込み中…</div>';
  box.classList.remove('hidden');
  $('#sp-search').setAttribute('aria-expanded', 'true');
  try {
    const d = await api('/api/species/resolve-url?url=' + encodeURIComponent(url));
    if (seq !== speciesSearchSeq) return;
    const sp = d.species || {};
    if (!sp.imageUrl) {
      box.innerHTML = '<div class="sp-empty">このページのメイン画像が見つかりませんでした</div>';
      box.classList.remove('hidden');
      return;
    }
    const card = {
      title: sp.title,
      label: sp.label || sp.title,
      pageUrl: sp.pageUrl || url,
      imageUrl: sp.imageUrl,
      taxonomyLabel: sp.source === 'wikipedia' ? 'Wikipedia のページ' : 'Wikispecies のページ',
      resolved: true,
    };
    renderSpeciesResults([card]);
    toggleSpecies(card);
  } catch (e) {
    if (seq !== speciesSearchSeq) return;
    box.innerHTML = `<div class="sp-empty">${esc(e.message || '読み込みに失敗しました')}</div>`;
    box.classList.remove('hidden');
    $('#sp-search').setAttribute('aria-expanded', 'true');
  }
}

function clearSelectedSpecies() {
  speciesPickSeq++;
  selectedSpecies = null;
  $('#sp-selected').classList.add('hidden');
  refreshSpeciesToggleState();
}

async function toggleSpecies(candidate) {
  if (!candidate || !candidate.title) return;
  if (selectedSpecies && selectedSpecies.title === candidate.title) {
    clearSelectedSpecies();
    return;
  }
  const pickSeq = ++speciesPickSeq;
  const title = candidate.title;
  const sel = $('#sp-selected');
  sel.classList.remove('hidden');
  const candidatePreview = candidate.imageUrl
    ? `<img src="${esc(imgProxy(candidate.imageUrl))}" alt="">`
    : '<div class="sp-noimg">⏳</div>';
  sel.innerHTML = `${candidatePreview}<div class="sp-meta"><div class="sp-name">${esc(candidate.label || title)}</div><div class="sp-note">選択中・画像を確認しています…</div></div>`;
  selectedSpecies = {
    title,
    label: candidate.label || title,
    pageUrl: candidate.pageUrl || null,
    imageUrl: candidate.imageUrl || null,
  };
  refreshSpeciesToggleState();
  // A candidate resolved from a pasted URL already carries its lead image and
  // page link — don't re-resolve it against Wikispecies by name (that would
  // clobber a Wikipedia pick with an unrelated Wikispecies image).
  if (candidate.resolved) {
    const sp = selectedSpecies;
    const thumb = sp.imageUrl
      ? `<img src="${esc(imgProxy(sp.imageUrl))}" alt="">`
      : `<div class="sp-noimg">🐾</div>`;
    sel.innerHTML =
      `${thumb}<div class="sp-meta"><div class="sp-name">${esc(sp.label || sp.title)}</div>` +
      `<div class="sp-note">${sp.imageUrl ? 'この姿が動き出します' : '画像が見つかりませんでした（代わりのマークで登場します）'}</div></div>` +
      `<button type="button" class="btn ghost sp-change">選択を解除</button>`;
    $('.sp-change', sel).addEventListener('click', () => {
      clearSelectedSpecies();
    });
    return;
  }
  try {
    const d = await api('/api/species/resolve?title=' + encodeURIComponent(title));
    if (pickSeq !== speciesPickSeq || !selectedSpecies || selectedSpecies.title !== title) return;
    selectedSpecies = d.species;
    const sp = d.species;
    const thumb = sp.imageUrl
      ? `<img src="${esc(imgProxy(sp.imageUrl))}" alt="">`
      : `<div class="sp-noimg">🐾</div>`;
    sel.innerHTML =
      `${thumb}<div class="sp-meta"><div class="sp-name">${esc(sp.label || sp.title)}</div>` +
      `<div class="sp-note">${sp.imageUrl ? 'この姿が動き出します' : '画像が見つかりませんでした（代わりのマークで登場します）'}</div></div>` +
      `<button type="button" class="btn ghost sp-change">選択を解除</button>`;
    $('.sp-change', sel).addEventListener('click', () => {
      clearSelectedSpecies();
    });
  } catch (e) {
    if (pickSeq !== speciesPickSeq || !selectedSpecies || selectedSpecies.title !== title) return;
    sel.innerHTML = `<div class="sp-noimg">🐾</div><div class="sp-meta"><div class="sp-name">${esc(title)}</div><div class="sp-note">画像の取得に失敗しましたが、このまま放てます</div></div>`;
  }
}

function wireForm() {
  $('#btn-add').addEventListener('click', openForm);
  $('#ef-question-type').addEventListener('change', updateQuestionFields);
  $('#form-close').addEventListener('click', closeForm);
  $('#form-modal').addEventListener('click', (e) => { if (e.target === $('#form-modal')) closeForm(); });
  $('#sp-search').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    const seq = ++speciesSearchSeq;
    if (!q) {
      speciesSearchResults = [];
      $('#sp-results').classList.add('hidden');
      $('#sp-results').innerHTML = '';
      $('#sp-search').setAttribute('aria-expanded', 'false');
      return;
    }
    // A pasted URL is resolved (not name-searched); prompt for Enter so we don't
    // fire a request on every keystroke while a long URL is being typed.
    if (looksLikeUrl(q)) {
      $('#sp-results').innerHTML = '<div class="sp-hint-url">Wikipedia / Wikispecies のページURLです。Enterキーで読み込みます。</div>';
      $('#sp-results').classList.remove('hidden');
      $('#sp-search').setAttribute('aria-expanded', 'true');
      return;
    }
    $('#sp-results').innerHTML = '<div class="sp-loading">Wikispecies を検索中…</div>';
    $('#sp-results').classList.remove('hidden');
    $('#sp-search').setAttribute('aria-expanded', 'true');
    runSearch(q, seq);
  });
  // Pasting a full URL resolves it immediately (the common case).
  $('#sp-search').addEventListener('paste', (e) => {
    const pasted = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (looksLikeUrl(pasted)) {
      e.preventDefault();
      $('#sp-search').value = pasted.trim();
      resolveUrlFromInput(pasted);
    }
  });
  $('#sp-search').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const value = e.target.value.trim();
    if (looksLikeUrl(value)) {
      e.preventDefault();
      resolveUrlFromInput(value);
      return;
    }
    if (!speciesSearchResults.length) return;
    e.preventDefault();
    const exact = speciesSearchResults.find((result) => result.matchKind === 'exact');
    toggleSpecies(exact || speciesSearchResults[0]);
  });
  $('#sp-random').addEventListener('click', async () => {
    const button = $('#sp-random');
    const seq = ++speciesSearchSeq;
    clearSelectedSpecies();
    button.disabled = true;
    button.textContent = '🎲 選んでいます…';
    $('#sp-results').innerHTML = '<div class="sp-loading">画像付きの生きものを探しています…</div>';
    $('#sp-results').classList.remove('hidden');
    $('#sp-search').setAttribute('aria-expanded', 'true');
    try {
      const data = await api('/api/species/random');
      if (seq !== speciesSearchSeq || !data.species) return;
      $('#sp-search').value = data.species.title;
      renderSpeciesResults([data.species]);
      await toggleSpecies(data.species);
    } catch (error) {
      if (seq !== speciesSearchSeq) return;
      $('#sp-results').innerHTML = '<div class="sp-empty">ランダム選択に失敗しました。もう一度お試しください</div>';
    } finally {
      button.disabled = false;
      button.textContent = '🎲 ランダム';
    }
  });

  $('#entry-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#ef-error');
    err.textContent = '';
    const nickname = $('#ef-nick').value.trim();
    const questionType = $('#ef-question-type').value;
    const questions = questionSet(questionType);
    const difficulty = $('#ef-diff').value.trim();
    const solution = $('#ef-sol').value.trim();
    if (!difficulty) { err.textContent = `①「${questions.q1}」に回答してください`; return; }
    if (!solution) { err.textContent = `②「${questions.q2}」に回答してください`; return; }
    if (!selectedSpecies || !selectedSpecies.title) { err.textContent = '③ 生きものを選んでください'; return; }
    const btn = $('#ef-submit');
    btn.disabled = true;
    try {
      const d = await api('/api/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname, questionType, difficulty, solution, species: selectedSpecies }),
      });
      // spawn immediately (SSE will also arrive; syncCreature dedupes)
      ENTRIES.set(d.entry.id, d.entry);
      syncCreature(d.entry);
      updateChrome();
      closeForm();
      resetForm();
      toast('いきものを放ちました！ Codexが背景透過GIFを生成中です（完成まで数分）');
    } catch (e2) {
      err.textContent = e2.message;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------------- table panel + global handlers ----------------
function wireChrome() {
  $('#btn-table').addEventListener('click', () => {
    const p = $('#table-panel');
    const willOpen = p.classList.contains('hidden');
    if (willOpen) { renderTable(); p.classList.remove('hidden'); }
    else p.classList.add('hidden');
  });
  $('#table-close').addEventListener('click', () => $('#table-panel').classList.add('hidden'));
  $('#table-export').addEventListener('click', () => {
    if (!ENTRIES.size) { toast('まだ回答がありません'); return; }
    exportEntriesCsv();
  });
  // Delegated creature clicks: hit only the drawn silhouette, not the
  // rectangular element. A click on empty space (including a creature's
  // transparent margins) closes any open popup.
  ecosystem().addEventListener('click', (e) => {
    const view = creatureAtPoint(e.clientX, e.clientY);
    if (view) { e.stopPropagation(); openPopup(view); }
    else closePopup();
  });
  document.addEventListener('click', (e) => {
    const pop = $('#popup');
    if (pop.classList.contains('hidden')) return;
    if (!pop.contains(e.target) && !e.target.closest('.creature')) closePopup();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tableEdit) { cancelTableEdit(); return; }
    if (e.key === 'Escape') { closePopup(); closeForm(); $('#table-panel').classList.add('hidden'); }
  });
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      measureStage();
      for (const v of CREATURES.values()) {
        v.x = clamp(v.x, v.cw / 2, STAGE.w - v.cw / 2);
        v.y = clamp(v.y, v.ch / 2, STAGE.h - v.ch / 2);
      }
    }, 150);
  });
}

// ---------------- SSE ----------------
function connectSSE() {
  const es = new EventSource('/events');
  const live = $('#live');
  es.addEventListener('hello', () => { live.textContent = '● ライブ'; live.className = 'live live-on'; });
  es.addEventListener('entries', () => { refresh().catch(() => {}); });
  es.onerror = () => { live.textContent = '● 再接続中'; live.className = 'live live-off'; };
}

// ---------------- bootstrap ----------------
async function init() {
  if (STATIC) document.body.classList.add('static-snapshot');
  measureStage();
  wireForm();
  wireChrome();
  try {
    const state = await api(STATIC ? './data.json' : '/api/state');
    for (const e of state.entries || []) syncCreature(e);
    updateChrome();
  } catch (e) {
    toast('読み込みに失敗しました: ' + e.message, true);
  }
  if (STATIC) {
    const live = $('#live');
    live.textContent = '● 記録スナップショット';
    live.className = 'live live-on';
  } else {
    connectSSE();
  }
  startLoop();
}

init();
