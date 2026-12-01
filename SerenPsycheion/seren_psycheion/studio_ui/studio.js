// Face Studio: the Faces tab of the viewer. The StackChan custom skin, drawn and animated in a page
// (2 Nov 2026). Rendering mirrors SerenSoma's firmware/main/stackchan/avatar/skins/custom: eyes.cpp,
// mouth.cpp, custom.cpp, decorator.cpp, face_manifest.cpp; timings from modifiers/*.h.
//
// The viewer loads this beside the console's script (viewer/ui/head.html), so all of it is inside one
// function: the two share a page, and each has its own $, api and paintRails. From the shell it takes
// getToken and the token modal; from the console's script, TAB_SHOWN.
(() => {
"use strict";
const $ = (s, el = document) => el.querySelector(s);
const VIEW = document.getElementById("faces"), GRID = $("#studioGrid"), PAGE_TITLE = document.title;
const shown = () => VIEW.classList.contains("active");   // the Faces tab is the one being looked at
const SW = 320, SH = 240;
let HOME = null, DIR = "", DOC = null, FILES = [], SOUNDS = [], DIRTY = false, EMO = "neutral";
const IMG = {};            // name -> {img, flip}
let STAMP = Date.now();
let SEL = null;            // selected anchor key for dragging / nudging

// ----------------------------------------------------------------- firmware maths
// utils map_range: integer, truncating like C
const mapRange = (x, a, b, c, d) => Math.trunc((x - a) * (d - c) / (b - a)) + c;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const centred = (outer, inner) => Math.trunc((outer - inner) / 2);   // LV_ALIGN_CENTER
const rint = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1)); // Random::getInt, inclusive

// ----------------------------------------------------------------- server calls
// Psycheion's token is the shell's (🔑 Token, top right): the console and the studio ask for it once.
// The shell's own api() calls everything JSON; this one also sends a PNG or a .zip as it is.
function authed(opts) {
  const o = Object.assign({}, opts || {});
  o.headers = Object.assign({}, o.headers || {});
  const t = getToken(); if (t) o.headers.Authorization = "Bearer " + t;
  return o;
}
const WANTS_TOKEN = "Psycheion wants its token (🔑 Token, top right).";
let NEEDS_TOKEN = false;
async function api(path, opts) {
  let r;
  try { r = await fetch(path, authed(opts)); }
  catch (err) { banner("Can't reach Psycheion. Is it running?"); throw err; }
  if (r.status === 401) { NEEDS_TOKEN = true; banner(WANTS_TOKEN); throw new Error(WANTS_TOKEN); }
  const ct = r.headers.get("Content-Type") || "";
  const body = ct.includes("json") ? await r.json() : r;
  const why = body && (body.detail || body.error);
  if (!r.ok) { banner(`Psycheion said: ${why || r.status}`); throw new Error(why || r.status); }
  banner("");
  return body;
}
// The page's images can't send a token (an <img> has no headers), so the token buys a session cookie
// for /studio/ first; it's HttpOnly and never the token itself.
async function session() { try { await fetch("/api/studio/session", authed({ method: "POST" })); } catch (_) { /* api() says */ } }
function banner(msg) { const b = $("#banner"); b.textContent = msg; b.style.display = msg ? "block" : "none"; }
// A token saved in the shell's modal is tried straight away. A face already open stays as it is, with
// whatever's unsaved: only the session is asked for again.
for (const name of ["saveToken", "clearToken"]) {
  const shells = window[name];
  window[name] = () => {
    shells();
    if (!STARTED || !NEEDS_TOKEN) return;
    NEEDS_TOKEN = false; banner("");
    session().then(() => { if (!DOC) return home(); });
  };
}
function starterDoc(name) {
  return { face: { name: name || "my-face", background: "#16120F", mirror_eyes: true, drawn_eye: "right" },
           parts: { eyes: { socket_size: [64, 52], iris_parallax: 25, right_pos: [52, -18], left_pos: [-52, -18], lids_upper: {}, lids_lower: {} },
                    mouths: { pos: [0, 46], travel: [8, 6], shapes: {} }, brows: { right_pos: [52, -46], left_pos: [-52, -46] }, decorators: {} },
           emotions: {} };
}

// ----------------------------------------------------------------- model
// An eye part is one image (drawn once, the other side mirrored) or {left, right}: a rig
// drawn per side, the way you'd build it to animate. left/right are SCREEN sides
// (left_pos is -x), whatever the layer was called.
const SIDES = ["left", "right"];
const perSide = v => !!v && typeof v === "object";
const sideOf = (v, side) => perSide(v) ? (v[side] || "") : (v || "");
const allNames = v => perSide(v) ? SIDES.map(k => v[k]).filter(Boolean) : (v ? [v] : []);
function setSide(obj, key, side, name) {
  if (!perSide(obj[key])) obj[key] = obj[key] ? { left: obj[key], right: obj[key] } : {};
  if (name) obj[key][side] = name; else delete obj[key][side];
}
// the brow shape an emotion uses by default, when the face has brow shapes
const BROW_SHAPE = { angry: "angry", sad: "sad", crying: "sad", confused: "sad", thinking: "angry" };
function P() { DOC.parts = DOC.parts || {}; return DOC.parts; }
function sect(name) { const p = P(); p[name] = p[name] || {}; return p[name]; }
function resolve() {
  const f = DOC.face || {}, p = DOC.parts || {}, e = p.eyes || {}, m = p.mouths || {}, br = p.brows || {};
  const F = {
    name: f.name || "My Face", background: f.background || "#101010", base: f.base || "",
    // drawn over the whole rig and under the decorators: hair that falls over the face
    overlay: f.overlay || "",
    mirror: f.mirror_eyes !== false, drawn: String(f.drawn_eye || "right").toLowerCase(),
    // the rig: how lids move, what masks the iris, where the brows sit
    lidMode: f.lid_mode || "slide", irisMask: f.iris_mask || "socket", browsAbove: !!f.brows_above_eyes,
    sclera: e.sclera || "", iris: e.iris || "", socket: e.socket_size || [56, 48],
    parallax: e.iris_parallax ?? 25, travelSet: e.iris_travel || null, radius: e.clip_radius || 0,
    glanceLag: clamp(e.glance_lag_ms ?? 40, 0, 300),
    rpos: e.right_pos || [52, -18], lpos: e.left_pos || [-52, -18],
    upper: e.lids_upper || {}, lower: e.lids_lower || {},
    mpos: m.pos || [0, 46], mtravel: m.travel || [8, 6], shapes: m.shapes || {},
    browL: br.left || "", browR: br.right || "", blpos: br.left_pos || [-52, -46], brpos: br.right_pos || [52, -46],
    browShapes: br.shapes || {},
    decorators: p.decorators || {},
  };
  const s = size(sideOf(F.sclera, "right") || sideOf(F.sclera, "left")), i = size(sideOf(F.iris, "right") || sideOf(F.iris, "left"));
  // what's drawn over what, bottom to top; a face that orders its layers says where its brows are by that
  F.layers = layerOrder(f.layers, F.browsAbove, F.decorators);
  if (Array.isArray(f.layers)) F.browsAbove = F.layers.indexOf("brows") > F.layers.indexOf("eyes");
  F.fit = { left: irisFit(F, "left"), right: irisFit(F, "right") };
  F.travel = F.fit.right.travel;
  F.emotions = emotions(F);
  return F;
}
// The face's layers above its base, bottom to top (face.layers; face.py's layer_order is the same sum).
// "brows", "eyes", "mouth", "hair" and "decorators" are always all there: one a face leaves out goes
// back where it sits by default. "dec:<name>" is one decorator given a place of its own; the rest are
// drawn together at "decorators". With no list, the order is the one the firmware has always drawn,
// brows under the eyes or over them as the face says.
// "brow:left" and "brow:right" are one brow given a place of its own (one over the hair, the other
// under): "brows" is then the place of whichever brow hasn't one. This is also what face.json's
// "layers" says, agreed with the firmware's side on 13 Nov 2026.
const LAYER_KINDS = ["brows", "eyes", "mouth", "hair", "decorators"], BROW_ALONE = ["brow:left", "brow:right"];
const LAYER_NAMES = { brows: "brows", eyes: "eyes", mouth: "mouth", hair: "hair (over)", decorators: "decorators",
                      "brow:left": "left brow", "brow:right": "right brow" };
function layerOrder(layers, browsAbove, decorators) {
  const usual = browsAbove ? ["eyes", "brows", "mouth", "hair", "decorators"] : LAYER_KINDS;
  if (!Array.isArray(layers)) return [...usual];
  const out = [];
  for (const t of layers.map(String)) {
    if (out.includes(t)) continue;
    if (LAYER_KINDS.includes(t) || BROW_ALONE.includes(t) || (t.startsWith("dec:") && decorators[t.slice(4)])) out.push(t);
  }
  usual.forEach((t, i) => {
    if (out.includes(t)) return;
    const before = usual.slice(0, i).reverse().find(p => out.includes(p));   // the nearest one that's under it by default
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, t);
  });
  return out;
}
function pick(want, avail) {           // face.py Face._pick: never reference a missing part
  const keys = Object.keys(avail);
  if (!keys.length) return "";
  if (keys.includes(want)) return want;
  for (const fb of ["open", "neutral"]) if (keys.includes(fb)) return fb;
  return keys.sort()[0];
}
function emotions(F) {
  const over = DOC.emotions || {}, out = {};
  for (const [n, d] of Object.entries(HOME.defaults)) out[n] = Object.assign({}, d, over[n] || {});
  for (const [n, d] of Object.entries(over)) if (!out[n]) out[n] = Object.assign({}, HOME.defaults.neutral, d);
  const shapes = Object.keys(F.browShapes);
  for (const [n, pose] of Object.entries(out)) {
    // a wink is one eye: when the face drew a closed lid, winking closes the right one
    if (n === "winking" && !(over[n] && "upper" in over[n]) && F.upper.closed)
      pose.upper = { left: F.upper.open ? "open" : pose.upper, right: "closed" },
      pose.lower = F.lower.closed && !(over[n] && "lower" in over[n]) ? { left: F.lower.neutral ? "neutral" : pose.lower, right: "closed" } : pose.lower;
    // every side picked on its own; pose.upper / pose.lower stay what was asked (name or {left, right})
    pose.lid = { upper: {}, lower: {} };
    for (const sd of SIDES) { pose.lid.upper[sd] = pick(sideOf(pose.upper, sd), F.upper); pose.lid.lower[sd] = pick(sideOf(pose.lower, sd), F.lower); }
    pose.mouth = pick(pose.mouth, F.shapes);
    // one decorator or several: pose.decs is what is drawn, the ones not drawn are named
    const asked = Array.isArray(pose.decorator) ? pose.decorator : (pose.decorator ? [pose.decorator] : []);
    pose.decs = asked.filter(d => F.decorators[d]);
    const missing = asked.filter(d => !F.decorators[d]);
    if (missing.length) pose.decoratorMissing = missing.join(", ");
    if (shapes.length) {
      // drawn brow shapes carry the expression: no default tilt on top of them (a face's own
      // emotion can still set one), and each emotion picks its shape
      if (!(over[n] && "brow" in over[n])) pose.brow = [0, 0];
      const want = (over[n] && over[n].brow_shape) || BROW_SHAPE[n] || "neutral";
      const one = w => shapes.includes(w) ? w : (shapes.includes("neutral") ? "neutral" : shapes[0]);
      pose.brow_shape = want;
      pose.browS = { left: one(sideOf(want, "left")), right: one(sideOf(want, "right")) };
    }
  }
  return out;
}

// ----------------------------------------------------------------- images
function url(name) { return `/studio/file/${encodeURI(DIR)}/${encodeURIComponent(name)}?v=${STAMP}`; }
function load(name) {
  if (!name) return null;
  if (!IMG[name]) {
    const img = new Image();
    IMG[name] = { img, ok: false, missing: false };
    img.onload = () => { IMG[name].ok = true; draw(); refreshChecks(); };
    img.onerror = () => { IMG[name].missing = true; refreshChecks(); };
    img.src = url(name);
  }
  return IMG[name].ok ? IMG[name] : null;
}
function sprite(name, flip) {
  const r = load(name); if (!r) return null;
  if (!flip) return r.img;
  if (!r.flip) {
    const c = document.createElement("canvas"); c.width = r.img.width; c.height = r.img.height;
    const x = c.getContext("2d"); x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(r.img, 0, 0); r.flip = c;
  }
  return r.flip;
}
function size(name) { const r = name && load(name); return r ? { w: r.img.width, h: r.img.height } : null; }

// ----------------------------------------------------------------- the layer inspector
// what to draw, per kind and per side; lids at half alpha to see under them; every part's box
const SHOW = { base: true, sclera: true, iris: true, lower: true, upper: true, brows: true, mouth: true, hair: true, decorator: true,
               left: true, right: true };
const INSPECT = { xray: false, outlines: false, sweep: false };
let RECTS = [];
const RECT_COLOUR = { sclera: "#ffffff", iris: "#4fc3ff", lower: "#ffb14a", upper: "#ff6a5a", brows: "#b48cff",
                      mouth: "#7cc48a", hair: "#c8a06a", decorator: "#ff7ad9", socket: "#78c8ff" };
// The drawn part of an image, [x0, y0, x1, y1], or null: face.py's getbbox on the alpha.
const BOXES = new WeakMap();
function opaqueBox(img) {
  if (!img) return null;
  if (BOXES.has(img)) return BOXES.get(img);
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const x = c.getContext("2d"); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx++) {
    if (d[(y * c.width + xx) * 4 + 3]) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const b = x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
  BOXES.set(img, b);
  return b;
}
// face.py's Compositor.iris_fit: the iris rests in the middle of the drawn eye white, and a full look
// takes its middle half an iris past the white's edge. room: how far it goes and stays inside.
function irisFit(F, side) {
  const s = eyeSprite(F, F.sclera, side), i = eyeSprite(F, F.iris, side);
  const sb = opaqueBox(s), ib = opaqueBox(i);
  if (!sb || !ib) return { offset: [0, 0], travel: F.travelSet || [12, 8], room: null };
  const [sw, sh] = F.socket;
  const sx = centred(sw, s.width), sy = centred(sh, s.height), ix = centred(sw, i.width), iy = centred(sh, i.height);
  const ww = sb[2] - sb[0], wh = sb[3] - sb[1], iw = ib[2] - ib[0], ih = ib[3] - ib[1];
  return {
    offset: [Math.round(sx + (sb[0] + sb[2]) / 2 - ix - (ib[0] + ib[2]) / 2), Math.round(sy + (sb[1] + sb[3]) / 2 - iy - (ib[1] + ib[3]) / 2)],
    travel: F.travelSet || [Math.round(ww / 2 + iw / 2), Math.round(wh / 2 + ih / 2)],
    room: [Math.max(0, Math.trunc((ww - iw) / 2)), Math.max(0, Math.trunc((wh - ih) / 2))] };
}
function eyeSprite(F, val, side) {
  // one image for both: the side that wasn't drawn is its mirror
  return sprite(sideOf(val, side), !perSide(val) && F.mirror && side !== F.drawn);
}

// ----------------------------------------------------------------- live state (the modifiers)
const LIVE = { blink: true, talk: false, breath: true, idle: true, mouse: false, pulse: true,
  eyeOverride: null, mouthWeight: 0, gaze: [0, 0],
  blinkClosed: false, nextBlink: 0, talkOpen: false, nextTalk: 0, idleGaze: [0, 0], idleMouth: [0, 0], idleRot: 0, nextIdle: 0,
  pulseIdx: 0, nextPulse: 0, mouseGaze: [0, 0], t0: performance.now(),
  twitchOn: true, twEmo: null, twNext: 0, twFlips: 0, twShown: false };
// CustomAvatar::tickMotion: there and back for each flick, then a pause
const FLICK_MS = 70;
function twitchNow(pose, now) {
  const tw = LIVE.twitchOn && pose.motion && pose.motion.twitch;
  if (!tw) { LIVE.twShown = false; return null; }
  if (LIVE.twEmo !== EMO) { LIVE.twEmo = EMO; LIVE.twNext = 0; LIVE.twFlips = 0; LIVE.twShown = false; }
  if (now >= LIVE.twNext) {
    if (LIVE.twFlips <= 0) LIVE.twFlips = (tw.flutters || 3) * 2;
    LIVE.twShown = !LIVE.twShown; LIVE.twFlips--;
    const [lo, hi] = tw.every || [2500, 6000];
    LIVE.twNext = now + (LIVE.twFlips > 0 ? FLICK_MS : rint(lo, Math.max(lo, hi)));
  }
  return LIVE.twShown ? tw : null;
}

function tick(now) {
  // BlinkModifier: open 5200 ms (+0..500 jitter), closed 200 ms at weight 25
  if (LIVE.blink && now >= LIVE.nextBlink) {
    LIVE.blinkClosed = !LIVE.blinkClosed;
    LIVE.nextBlink = now + (LIVE.blinkClosed ? 200 : 5200 + rint(0, 500));
  }
  if (!LIVE.blink) LIVE.blinkClosed = false;
  // SpeakingModifier: flip every 180 ms; open 40..80, closed 0..20
  if (LIVE.talk && now >= LIVE.nextTalk) {
    LIVE.talkOpen = !LIVE.talkOpen;
    LIVE.mouthWeight = LIVE.talkOpen ? rint(40, 80) : rint(0, 20);
    LIVE.nextTalk = now + 180;
    syncSliders();
  }
  // IdleExpressionModifier: every 2..6 s: 70% glance, 10% mouth tilt, 20% back to neutral
  if (LIVE.idle && now >= LIVE.nextIdle) {
    const a = rint(0, 100);
    // the right eye (screen left) leads; the other one catches up the face's glance lag later
    LIVE.idlePrev = LIVE.idleGaze; LIVE.idleLagUntil = now + (DOC ? resolve().glanceLag : 40);
    if (a < 70) { LIVE.idleGaze = [rint(-20, 20), rint(-15, 15)]; LIVE.idleMouth = [0, rint(0, 10)]; }
    else if (a < 80) LIVE.idleRot = rint(-30, 30);
    else { LIVE.idleGaze = [0, 0]; LIVE.idleMouth = [0, 0]; LIVE.idleRot = 0; }
    LIVE.nextIdle = now + rint(2000, 6000);
  }
  if (!LIVE.idle) { LIVE.idleGaze = [0, 0]; LIVE.idleMouth = [0, 0]; LIVE.idleRot = 0; }
  // decorator pulse: rotation 150 <-> 200 (tenths of a degree) every 500 ms
  if (now >= LIVE.nextPulse) { LIVE.pulseIdx ^= 1; LIVE.nextPulse = now + 500; }
}

// CustomAvatar::tickRoll: over the top, side to side, once as the pose starts
function rollNow(pose, now) {
  const ms = pose.motion && pose.motion.roll;
  if (LIVE.rollEmo !== EMO) { LIVE.rollEmo = EMO; LIVE.rollT0 = now; }
  if (!ms) return [0, 0];
  const t = now - LIVE.rollT0;
  if (t >= ms) return [0, 0];
  const s = t / ms, r = 90 * Math.min(1, 4 * s, 4 * (1 - s)), a = (160 - 140 * s) * Math.PI / 180;
  return [Math.trunc(r * Math.cos(a)), Math.trunc(-r * Math.sin(a))];
}
function state(F, now) {
  const pose = F.emotions[EMO] || F.emotions.neutral;
  // BreathModifier: sin over 6600 ms, amplitude 16, added to eye and mouth position.y
  const breath = LIVE.breath ? Math.trunc(Math.sin(((now - LIVE.t0) % 6600) / 6600 * 2 * Math.PI) * 16) : 0;
  const sweep = INSPECT.sweep ? [Math.round(Math.cos(now / 900) * 100), Math.round(Math.sin(now / 900) * 100)] : null;
  const g = sweep || (LIVE.mouse ? LIVE.mouseGaze : (LIVE.idle ? LIVE.idleGaze : LIVE.gaze));
  let w = LIVE.eyeOverride ?? pose.eyeOpen;
  if (LIVE.blinkClosed) w = 25;
  const cycle = !LIVE.talk && pose.motion && pose.motion.mouth_cycle;
  const roll = rollNow(pose, now);   // also notes when this pose started, which the mouth and the rails count from
  return { pose, eyeWeight: w, mouthWeight: cycle ? Math.round(50 - 50 * Math.cos(2 * Math.PI * ((now - LIVE.rollT0) % cycle) / cycle)) : LIVE.mouthWeight, twitch: twitchNow(pose, now),
    // a sprite face's eyes don't breathe (BreathModifier skips them): the y is where the iris looks
    eyePos: [clamp(g[0], -100, 100), clamp(g[1], -100, 100)],
    eyePosR: !sweep && !LIVE.mouse && LIVE.idle && now < (LIVE.idleLagUntil || 0) ? LIVE.idlePrev : null,
    roll,
    mouthPos: [LIVE.idleMouth[0], LIVE.idleMouth[1] + breath], mouthRot: LIVE.idleRot,
    decRot: LIVE.pulse ? [150, 200][LIVE.pulseIdx] : 150 };
}

// ----------------------------------------------------------------- render (the custom skin)
function rotated(ctx, img, cx, cy, tenths) {
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(tenths / 10 * Math.PI / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2); ctx.restore();
}
// a pair that's the same on both sides, or {left, right} per side: a pose's look and brow
const pairOf = (v, side) => !v ? [0, 0] : (Array.isArray(v) ? v : (v[side] || [0, 0]));
function eye(ctx, F, st, isLeft) {
  const side = isLeft ? "left" : "right";
  const anchor = isLeft ? F.lpos : F.rpos;
  const [sw, sh] = F.socket;
  const fit = F.fit[side], ep = isLeft ? st.eyePos : (st.eyePosR || st.eyePos), roll = st.roll || [0, 0];
  const ix = mapRange(clamp(ep[0] + pairOf(st.pose.look, side)[0] + roll[0], -100, 100), -100, 100, -fit.travel[0], fit.travel[0]);
  const iy = mapRange(clamp(ep[1] + pairOf(st.pose.look, side)[1] + roll[1], -100, 100), -100, 100, -fit.travel[1], fit.travel[1]);
  // the socket follows the gaze only as far as the iris stays in the white (EyeRig::setPosition)
  const fx = fit.room ? clamp(ix, -fit.room[0], fit.room[0]) : ix, fy = fit.room ? clamp(iy, -fit.room[1], fit.room[1]) : iy;
  const sx = centred(SW, sw) + anchor[0] + Math.trunc(fx * F.parallax / 100);
  const sy = centred(SH, sh) + anchor[1] + Math.trunc(fy * F.parallax / 100);
  if (!SHOW[side]) return [sx, sy, sw, sh];
  const sock = document.createElement("canvas"); sock.width = sw; sock.height = sh;
  const c = sock.getContext("2d");
  if (F.radius > 0) { c.beginPath(); c.roundRect(0, 0, sw, sh, F.radius); c.clip(); }
  const box = (kind, img, x, y) => RECTS.push({ kind, side, x: sx + x, y: sy + y, w: img.width, h: img.height });
  // swap lids: each pose shows its drawn lid where it was drawn; a blink shows the 'closed' drawings
  const swap = F.lidMode === "swap", shut = swap && st.eyeWeight < 50;
  const s = eyeSprite(F, F.sclera, side);
  const scx = s ? centred(sw, s.width) : 0, scy = s ? centred(sh, s.height) : 0;
  if (s && SHOW.sclera) { c.drawImage(s, scx, scy); box("sclera", s, scx, scy); }
  const i = eyeSprite(F, F.iris, side);
  if (i && SHOW.iris) {
    const ixp = centred(sw, i.width) + ix + fit.offset[0], iyp = centred(sh, i.height) + iy + fit.offset[1];
    if (F.irisMask === "sclera" && s) {
      // the iris only shows where the eye white is
      const t = document.createElement("canvas"); t.width = sw; t.height = sh;
      const tc = t.getContext("2d");
      tc.drawImage(i, ixp, iyp);
      tc.globalCompositeOperation = "destination-in";
      tc.drawImage(s, scx, scy);
      c.drawImage(t, 0, 0);
    } else c.drawImage(i, ixp, iyp);
    box("iris", i, ixp, iyp);
  }
  const lv = shut && F.lower.closed ? "closed" : st.pose.lid.lower[side];
  const lo = lv && eyeSprite(F, F.lower[lv], side);
  if (lo && SHOW.lower) {
    c.globalAlpha = INSPECT.xray ? 0.45 : 1;
    c.drawImage(lo, centred(sw, lo.width), sh - lo.height); box("lower", lo, centred(sw, lo.width), sh - lo.height);
    c.globalAlpha = 1;
  }
  const flick = st.twitch && (st.twitch.eye === "both" || st.twitch.eye === side) && F.upper[st.twitch.lid] ? st.twitch.lid : null;
  const uv = shut && F.upper.closed ? "closed" : (flick || st.pose.lid.upper[side]);
  const up = uv && eyeSprite(F, F.upper[uv], side);
  if (up && SHOW.upper) {
    const uy = swap ? 0 : -mapRange(clamp(st.eyeWeight, 0, 100), 0, 100, 0, up.height);
    c.globalAlpha = INSPECT.xray ? 0.45 : 1;
    c.drawImage(up, centred(sw, up.width), uy); box("upper", up, centred(sw, up.width), uy);
    c.globalAlpha = 1;
  }
  ctx.drawImage(sock, sx, sy);
  return [sx, sy, sw, sh];
}
function render(ctx, F, st) {
  RECTS = [];
  ctx.fillStyle = F.background; ctx.fillRect(0, 0, SW, SH);
  const b = SHOW.base && sprite(st.pose.base || F.base); if (b) ctx.drawImage(b, centred(SW, b.width), centred(SH, b.height));
  const brows = (sides = SIDES) => {
    if (!SHOW.brows) return;
    for (const side of sides) {
      if (!SHOW[side]) continue;
      const brow = pairOf(st.pose.brow, side);
      const img = browSprite(F, st.pose.browS ? st.pose.browS[side] : "neutral", side);
      if (!img) continue;
      const pos = side === "left" ? F.blpos : F.brpos, tilt = side === "left" ? brow[1] : -brow[1];
      const x = centred(SW, img.width) + pos[0], y = centred(SH, img.height) + pos[1] + brow[0];
      rotated(ctx, img, x + img.width / 2, y + img.height / 2, tilt);
      RECTS.push({ kind: "brows", side, x, y, w: img.width, h: img.height });
    }
  };
  const sockets = [];
  const eyes = () => { sockets.push(eye(ctx, F, st, true), eye(ctx, F, st, false)); };
  const mouth = () => {
    const frames = F.shapes[st.pose.mouth] || [];
    if (!frames.length || !SHOW.mouth) return;
    const idx = Math.trunc((clamp(st.mouthWeight, 0, 100) * (frames.length - 1) + 50) / 100);
    const m = sprite(frames[clamp(idx, 0, frames.length - 1)]);
    if (!m) return;
    const mx = F.mpos[0] + mapRange(st.mouthPos[0], -100, 100, -F.mtravel[0], F.mtravel[0]);
    const my = F.mpos[1] + mapRange(st.mouthPos[1], -100, 100, -F.mtravel[1], F.mtravel[1]);
    rotated(ctx, m, centred(SW, m.width) + mx + m.width / 2, centred(SH, m.height) + my + m.height / 2, st.mouthRot);
    RECTS.push({ kind: "mouth", x: centred(SW, m.width) + mx, y: centred(SH, m.height) + my, w: m.width, h: m.height });
  };
  const hair = () => {
    // the pose's own overlay when it names one ("" = none): the clown swaps hair as well as base
    const ovName = st.pose.overlay !== undefined ? st.pose.overlay : F.overlay;
    const ov = SHOW.hair && ovName && sprite(ovName);
    if (ov) { ctx.drawImage(ov, centred(SW, ov.width), centred(SH, ov.height)); RECTS.push({ kind: "hair", x: centred(SW, ov.width), y: centred(SH, ov.height), w: ov.width, h: ov.height }); }
  };
  const decorator = dn => {
    const spec = F.decorators[dn], d = SHOW.decorator && spec && sprite(spec.image);
    if (!d) return;
    const a = decAnchor(F, spec), off = spec.offset || [0, 0];
    const x = centred(SW, d.width) + a[0] + off[0], y = centred(SH, d.height) + a[1] + off[1];
    rotated(ctx, d, x + d.width / 2, y + d.height / 2, spec.animate === "pulse" ? st.decRot : 0);
    RECTS.push({ kind: "decorator", x, y, w: d.width, h: d.height });
  };
  // Bottom to top, in the face's own order (F.layers). The eyes are one layer: white, iris, lids, the
  // iris masked inside its socket. A decorator the face has placed on its own is drawn at its place;
  // the rest of the pose's decorators are drawn together where "decorators" sits.
  const shown = st.pose.decs || [], placed = new Set(F.layers.filter(t => t.startsWith("dec:")).map(t => t.slice(4)));
  const together = SIDES.filter(sd => !F.layers.includes("brow:" + sd));   // the brows without a place of their own
  for (const t of F.layers) {
    if (t === "brows") brows(together); else if (t.startsWith("brow:")) brows([t.slice(5)]);
    else if (t === "eyes") eyes(); else if (t === "mouth") mouth(); else if (t === "hair") hair();
    else if (t === "decorators") { for (const dn of shown) if (!placed.has(dn)) decorator(dn); }
    else if (shown.includes(t.slice(4))) decorator(t.slice(4));
  }
  return sockets;
}
function browSprite(F, shape, side) {
  const shapes = F.browShapes;
  if (Object.keys(shapes).length) {
    const set = shapes[shape] || shapes.neutral || Object.values(shapes)[0] || {};
    if (set[side]) return sprite(set[side]);
    const other = set[side === "left" ? "right" : "left"];
    return other && F.mirror ? sprite(other, true) : null;
  }
  if (side === "left") return F.browL ? sprite(F.browL) : sprite(F.browR, F.mirror);
  return F.browR ? sprite(F.browR) : sprite(F.browL, F.mirror);
}
function decAnchor(F, spec) {
  return { left_eye: F.lpos, right_eye: F.rpos, mouth: F.mpos }[spec.anchor || "face"] || [0, 0];
}

// ----------------------------------------------------------------- the stage
const screen = $("#screen"), sctx = screen.getContext("2d");
const off = document.createElement("canvas"); off.width = SW; off.height = SH;
const octx = off.getContext("2d");
let ZOOM = 3;
function anchors(F) {
  const pose = F.emotions[EMO] || {}; const list = [
    ["eyeR", F.rpos, "right eye"], ["eyeL", F.lpos, "left eye"], ["browR", F.brpos, "right brow"], ["browL", F.blpos, "left brow"], ["mouth", F.mpos, "mouth"]];
  for (const dn of pose.decs || []) {
    const spec = F.decorators[dn], a = decAnchor(F, spec), o = spec.offset || [0, 0];
    list.push(["dec:" + dn, [a[0] + o[0], a[1] + o[1]], dn]);
  }
  return list;
}
let RAILS_SHOWN = null;
// The bars beside the screen, LED by LED. Seen from the front, the robot's right rail (0 to 5) is on the
// viewer's left; each bar is drawn front of the head at the top, like the LED picture in the Pose panel.
const RAIL_BARS = { railL: [0, 1, 2, 3, 4, 5], railR: [11, 10, 9, 8, 7, 6] };
function paintRails(pose, now) {
  const L = pose && pose.lights, key = L ? JSON.stringify([L.color, L.leds, L.brightness ?? 40, L.pulse || 0]) : "";
  if (key === RAILS_SHOWN && !(L && L.pulse)) return;
  RAILS_SHOWN = key;
  // the same breath as the robot: full, down to 15%, back
  const since = now - (LIVE.rollT0 ?? now);
  const breath = L && L.pulse ? 0.15 + 0.85 * (0.5 + 0.5 * Math.cos(2 * Math.PI * (since % L.pulse) / L.pulse)) : 1;
  const colors = L ? ledColors(L) : null;
  for (const [id, order] of Object.entries(RAIL_BARS)) {
    const r = $("#" + id);
    if (r.children.length !== order.length) r.replaceChildren(...order.map(() => el("span", { class: "railLed" })));
    order.forEach((i, k) => {
      const seg = r.children[k], c = colors ? colors[i] : LED_OFF;
      seg.style.background = c === LED_OFF ? "" : c;
      seg.title = `LED ${i}: ${c === LED_OFF ? "out" : c}`;
    });
    r.style.opacity = L ? (0.35 + 0.65 * (L.brightness ?? 40) / 100) * breath : 1;
  }
}
function draw() {
  if (!DOC) return;
  const now = performance.now(), F = resolve();
  tick(now);
  const st = state(F, now);
  paintRails(st.pose, now);
  const sockets = render(octx, F, st);
  sctx.imageSmoothingEnabled = false;
  sctx.drawImage(off, 0, 0, SW * ZOOM, SH * ZOOM);
  const z = ZOOM;
  if (!F.base && !allNames(F.sclera).length && !allNames(F.iris).length && !Object.keys(F.upper).length && !Object.values(F.shapes).some(f => f.length)) {
    sctx.fillStyle = "rgba(234,223,210,.85)"; sctx.font = `${6 * z}px system-ui`; sctx.textAlign = "center";
    sctx.fillText("Empty face: nothing drawn here yet.", SW / 2 * z, SH / 2 * z - 6 * z);
    sctx.fillText("Import layers from your .pxp below, then Save.", SW / 2 * z, SH / 2 * z + 6 * z);
    sctx.textAlign = "start";
  }
  if ($("#ovGrid").checked) {
    sctx.strokeStyle = "rgba(255,255,255,.18)"; sctx.beginPath();
    sctx.moveTo(SW / 2 * z, 0); sctx.lineTo(SW / 2 * z, SH * z); sctx.moveTo(0, SH / 2 * z); sctx.lineTo(SW * z, SH / 2 * z); sctx.stroke();
  }
  if ($("#ovSpots").checked || SPOT_DRAW) {
    sctx.lineWidth = 2; sctx.font = "12px system-ui"; sctx.textAlign = "left";
    for (const [name, s] of Object.entries(DOC.touch || {})) {
      const r = s.rect; if (!r || r.length !== 4) continue;
      sctx.strokeStyle = sctx.fillStyle = spotProblem(s) ? "#ff6a5a" : (name === SPOT_DRAW ? "#ffcf5a" : "#7cc48a");
      sctx.strokeRect(r[0] * z + .5, r[1] * z + .5, r[2] * z, r[3] * z);
      const how = { drag: " (drag)", left: " ←", right: " →", up: " ↑", down: " ↓" }[s.gesture] || "";
      sctx.fillText(`${name}${how} → ${s.pose || "?"}`, r[0] * z + 4, r[1] * z + 14);
      if (s.mirror) {
        sctx.setLineDash([6, 4]);
        sctx.strokeRect((SW - r[0] - r[2]) * z + .5, r[1] * z + .5, r[2] * z, r[3] * z);
        sctx.setLineDash([]);
      }
    }
    if (SPOT_SNAPPED) {
      sctx.strokeStyle = "#ffcf5a"; sctx.beginPath(); sctx.moveTo(SW / 2 * z, 0); sctx.lineTo(SW / 2 * z, SH * z); sctx.stroke();
    }
    sctx.lineWidth = 1;
  }
  if ($("#ovSockets").checked) {
    sctx.strokeStyle = "rgba(120,200,255,.6)";
    for (const [x, y, w, h] of sockets) sctx.strokeRect(x * z + .5, y * z + .5, w * z, h * z);
  }
  if (INSPECT.outlines) {
    sctx.lineWidth = 1; sctx.font = "10px system-ui";
    for (const r of RECTS) {
      sctx.strokeStyle = RECT_COLOUR[r.kind] || "#fff";
      sctx.strokeRect(r.x * z + .5, r.y * z + .5, r.w * z, r.h * z);
      sctx.fillStyle = sctx.strokeStyle;
      sctx.fillText(r.kind + (r.side ? ` ${r.side[0].toUpperCase()}` : ""), r.x * z + 2, r.y * z - 2);
    }
  }
  if ($("#ovAnchors").checked) {
    for (const [key, p, label] of anchors(F)) {
      const x = (SW / 2 + p[0]) * z, y = (SH / 2 + p[1]) * z;
      sctx.strokeStyle = key === SEL ? "#ffcf5a" : "rgba(255,140,90,.85)"; sctx.lineWidth = key === SEL ? 2 : 1;
      sctx.beginPath(); sctx.moveTo(x - 6, y); sctx.lineTo(x + 6, y); sctx.moveTo(x, y - 6); sctx.lineTo(x, y + 6); sctx.stroke();
      if (key === SEL) { sctx.fillStyle = "#ffcf5a"; sctx.font = "12px system-ui"; sctx.fillText(`${label} [${p[0]}, ${p[1]}]`, x + 8, y - 8); }
    }
    sctx.lineWidth = 1;
  }
  $("#liveInfo") && ($("#liveInfo").textContent =
    `eye weight ${st.eyeWeight}${LIVE.blinkClosed ? " (blink)" : ""} · mouth weight ${st.mouthWeight} · gaze [${st.eyePos}]`);
}
function loop() { if (shown()) draw(); requestAnimationFrame(loop); }   // on another tab, nothing is drawn

// Whether moving one side moves the other. The eyes follow the Eyes panel's "mirror moves", kept here so
// a rebuild of the panel (every edit, the end of every drag) doesn't tick it back on. The brows follow
// the pose's "Brows move together": untick it and a brow is moved on its own, dragged or typed.
let MIRROR_EYES = true;
function browsLinked() { const p = DOC ? resolve().emotions[EMO] || {} : {}; return !p.brow || Array.isArray(p.brow); }
function setAnchor(key, x, y, rebuild = true) {
  if (key === "eyeR" || key === "eyeL") {
    const e = sect("eyes"); e[key === "eyeR" ? "right_pos" : "left_pos"] = [x, y];
    if (MIRROR_EYES) e[key === "eyeR" ? "left_pos" : "right_pos"] = [-x, y];
  } else if (key === "browR" || key === "browL") {
    const b = sect("brows"); b[key === "browR" ? "right_pos" : "left_pos"] = [x, y];
    if (browsLinked()) b[key === "browR" ? "left_pos" : "right_pos"] = [-x, y];
  } else if (key === "mouth") sect("mouths").pos = [x, y];
  else if (key.startsWith("dec:")) {
    const F = resolve(), spec = sect("decorators")[key.slice(4)], a = decAnchor(F, spec);
    spec.offset = [x - a[0], y - a[1]];
  }
  dirty(); if (rebuild) buildLeft();
}
let DRAG = null;
// Touch spots are drawn on the screen, in screen pixels from the top left, as the firmware reads a tap.
const MIN_SPOT = 40;       // about 5 mm on this panel: narrower than a fingertip, and it gets missed
let SPOT_DRAW = null, SPOT_DRAG = null, SPOT_SNAPPED = false;
const SPOT_SNAP = 8;       // this close to centered, a spot snaps to it; Alt turns that off
function spotProblem(s) {
  const r = s.rect || [];
  if (r.length !== 4) return "no rectangle yet";
  if (r[2] < MIN_SPOT || r[3] < MIN_SPOT) return `only ${r[2]}x${r[3]} px: a fingertip is wider than ${MIN_SPOT}, so it'll get missed`;
  return "";
}
function screenPoint(ev) {
  const r = screen.getBoundingClientRect();
  return [clamp(Math.round((ev.clientX - r.left) / ZOOM), 0, SW), clamp(Math.round((ev.clientY - r.top) / ZOOM), 0, SH)];
}
screen.addEventListener("mousedown", ev => {
  if (SPOT_DRAW && DOC.touch && DOC.touch[SPOT_DRAW]) {
    SPOT_DRAG = screenPoint(ev);
    DOC.touch[SPOT_DRAW].rect = [SPOT_DRAG[0], SPOT_DRAG[1], 0, 0];
    return;
  }
  const F = resolve(), r = screen.getBoundingClientRect();
  const mx = (ev.clientX - r.left) / ZOOM - SW / 2, my = (ev.clientY - r.top) / ZOOM - SH / 2;
  let best = null, bd = 12;
  for (const [key, p] of anchors(F)) { const d = Math.hypot(p[0] - mx, p[1] - my); if (d < bd) { bd = d; best = [key, p]; } }
  SEL = best ? best[0] : null;
  if (best) DRAG = { key: best[0], dx: best[1][0] - mx, dy: best[1][1] - my };
});
window.addEventListener("mousemove", ev => {
  if (SPOT_DRAG) {
    const [x, y] = screenPoint(ev);
    const r2 = [Math.min(x, SPOT_DRAG[0]), Math.min(y, SPOT_DRAG[1]), Math.abs(x - SPOT_DRAG[0]), Math.abs(y - SPOT_DRAG[1])];
    SPOT_SNAPPED = !ev.altKey && r2[2] > 0 && Math.abs(r2[0] + r2[2] / 2 - SW / 2) <= SPOT_SNAP;
    if (SPOT_SNAPPED) { r2[2] -= r2[2] % 2; r2[0] = SW / 2 - r2[2] / 2; }   // pixels: only an even width can truly center
    DOC.touch[SPOT_DRAW].rect = r2;
    return;
  }
  const r = screen.getBoundingClientRect();
  const mx = (ev.clientX - r.left) / ZOOM - SW / 2, my = (ev.clientY - r.top) / ZOOM - SH / 2;
  if (LIVE.mouse) LIVE.mouseGaze = [clamp(Math.round(mx / (SW / 2) * 100), -100, 100), clamp(Math.round(my / (SH / 2) * 100), -100, 100)];
  if (DRAG) setAnchor(DRAG.key, Math.round(mx + DRAG.dx), Math.round(my + DRAG.dy), false);
});
window.addEventListener("mouseup", () => {
  if (SPOT_DRAG) { SPOT_DRAG = null; SPOT_DRAW = null; SPOT_SNAPPED = false; screen.style.cursor = ""; dirty(); buildLeft(); return; }
  if (DRAG) buildLeft();
  DRAG = null;
});
window.addEventListener("keydown", ev => {
  if (!shown() || !SEL || ["INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
  if (!d) return;
  ev.preventDefault();
  const p = anchors(resolve()).find(a => a[0] === SEL); if (!p) return;
  const k = ev.shiftKey ? 5 : 1;
  setAnchor(SEL, p[1][0] + d[0] * k, p[1][1] + d[1] * k);
});

// ----------------------------------------------------------------- folding
// What's folded is remembered in the browser, and survives the panels being rebuilt on every edit.
const FOLDS = JSON.parse(localStorage.studioFolds || "{}");
// first time here: the face and the pose are open, the rest is out of the way until it's wanted
const FOLDED_AT_FIRST = new Set(["eyes", "mouth", "brows", "decorators", "touch spots", "head touches", "sounds", "build-ups",
                                 "import layers", "motion preview", "robot", "checks"]);
function isFolded(key, fallback) { return key in FOLDS ? FOLDS[key] : fallback; }
function setFolded(key, on) { FOLDS[key] = on; localStorage.studioFolds = JSON.stringify(FOLDS); }
const isControl = ev => ev.target.closest("button, input, select, label, summary");
// Any panel can be dragged by its title to anywhere in any column. Where they went is kept in the
// browser, and put back after every rebuild; each panel remembers which builder owns it.
const COLUMNS = ["left", "stage", "right"];
let LAYOUT = JSON.parse(localStorage.studioLayout || "null");
const sectionKey = sec => { const h = sec.querySelector(":scope > h2"); return h ? h.firstChild.textContent.split(/[:(]/)[0].trim().toLowerCase() : ""; };
const columnSections = c => [...$("#" + c).querySelectorAll(":scope > section")];
function applyLayout() {
  if (!LAYOUT) return;
  const all = new Map();
  for (const c of COLUMNS) for (const s of columnSections(c)) all.set(sectionKey(s), s);
  for (const c of COLUMNS) for (const key of LAYOUT[c] || []) {
    if (all.has(key)) { $("#" + c).append(all.get(key)); all.delete(key); }
  }
  for (const s of all.values()) s.parentElement.append(s);   // a panel the layout hasn't heard of goes last
}
function clearHome(home) { for (const s of GRID.querySelectorAll(`section[data-home="${home}"]`)) s.remove(); }
function settle(home) {
  for (const s of columnSections(home)) if (!s.dataset.home) s.dataset.home = home;
  for (const c of COLUMNS) foldSections($("#" + c));
  applyLayout();
}
GRID.addEventListener("pointerdown", ev => {
  const h = ev.target.closest("section.foldable > h2");
  if (!h || ev.button || isControl(ev)) return;
  const sec = h.parentElement, x0 = ev.clientX, y0 = ev.clientY;
  let line = null;
  const move = e => {
    if (!line) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < 6) return;
      line = el("div", { class: "dropLine" });
      sec.classList.add("movingPanel"); document.body.classList.add("movingPanel");
    }
    const c = COLUMNS.find(id => { const r = $("#" + id).getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right; });
    if (!c) return;
    const col = $("#" + c), r = col.getBoundingClientRect();
    if (e.clientY < r.top + 36) col.scrollTop -= 14; else if (e.clientY > r.bottom - 36) col.scrollTop += 14;
    const before = columnSections(c).find(s => s !== sec && e.clientY < s.getBoundingClientRect().top + s.getBoundingClientRect().height / 2);
    col.insertBefore(line, before || null);
  };
  const up = () => {
    window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
    if (!line) return;
    sec.classList.remove("movingPanel"); document.body.classList.remove("movingPanel");
    if (line.parentElement) line.replaceWith(sec);
    LAYOUT = Object.fromEntries(COLUMNS.map(c => [c, columnSections(c).map(sectionKey)]));
    localStorage.studioLayout = JSON.stringify(LAYOUT);
    // that was a move, not a click on the title: don't fold it as well
    const swallow = e => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  };
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
});
for (const s of columnSections("stage")) s.dataset.home = "stage";
$("#resetPanels").onclick = () => {
  LAYOUT = null; delete localStorage.studioLayout;
  for (const s of GRID.querySelectorAll('section[data-home="stage"]')) $("#stage").append(s);
  for (const k of Object.keys(RAILS)) delete RAILS[k];
  applyRails();
  buildAll();
};

// ----------------------------------------------------------------- the side columns
// Each side column folds away behind the handle in its gutter, and is as wide as the gutter is dragged.
// Kept in the browser, like the folds.
const RAILS = JSON.parse(localStorage.studioRails || "{}");   // {L: px, R: px, noL: true, noR: true}
function applyRails() {
  for (const k of ["L", "R"]) {
    const shut = !!RAILS["no" + k], handle = $(`#gut${k} button`), what = k === "L" ? "the parts" : "the pose";
    VIEW.classList.toggle("no" + k, shut);
    if (RAILS[k]) VIEW.style.setProperty("--" + k, RAILS[k] + "px"); else VIEW.style.removeProperty("--" + k);
    handle.textContent = (k === "L") !== shut ? "⟨" : "⟩";   // it points the way the column will go
    handle.title = `${shut ? "Show" : "Hide"} ${what}. Drag the line to make them wider or narrower.`;
    handle.setAttribute("aria-expanded", String(!shut));
  }
  localStorage.studioRails = JSON.stringify(RAILS);
  if (DOC && !localStorage.studioZoom) setZoom(fitZoom());   // a zoom nobody picked follows the room there is
}
for (const k of ["L", "R"]) {
  const gutter = $("#gut" + k), col = $(k === "L" ? "#left" : "#right");
  let dragged = false;
  gutter.addEventListener("pointerdown", ev => {
    if (ev.button || RAILS["no" + k]) return;
    const x0 = ev.clientX, w0 = col.getBoundingClientRect().width;
    const move = e => {
      const dx = e.clientX - x0;
      if (!dragged && Math.abs(dx) < 4) return;
      dragged = true; document.body.classList.add("sizingRail");
      RAILS[k] = clamp(Math.round(w0 + (k === "L" ? dx : -dx)), 240, 560);
      VIEW.style.setProperty("--" + k, RAILS[k] + "px");
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      if (!dragged) return;
      document.body.classList.remove("sizingRail");
      applyRails();
      setTimeout(() => { dragged = false; }, 0);   // after the click this release may still bring
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  });
  $("button", gutter).onclick = () => {
    if (dragged) return;                           // that was the end of a drag, not a press on the handle
    RAILS["no" + k] = !RAILS["no" + k];
    if (!RAILS["no" + k]) delete RAILS["no" + k];
    applyRails();
  };
}
applyRails();
function foldSections(root) {
  for (const sec of root.querySelectorAll(":scope > section")) {
    const h = sec.querySelector(":scope > h2"); if (!h) continue;
    const key = h.firstChild.textContent.split(/[:(]/)[0].trim().toLowerCase();
    sec.classList.add("foldable");
    const show = on => { sec.classList.toggle("collapsed", on); h.setAttribute("aria-expanded", String(!on)); };
    show(isFolded(key, FOLDED_AT_FIRST.has(key)));
    h.tabIndex = 0; h.setAttribute("role", "button");
    const flip = () => { const on = !sec.classList.contains("collapsed"); setFolded(key, on); show(on); };
    h.onclick = ev => { if (!isControl(ev)) flip(); };
    h.onkeydown = ev => { if (ev.target === h && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); flip(); } };
  }
}
// one item inside a panel: its head stays, the rest folds
function foldBox(key, head, body, fallback = true) {
  const box = el("div", { class: "sub fold" + (isFolded(key, fallback) ? " collapsed" : "") });
  box.append(el("div", { class: "row foldhead", onclick: ev => {
    if (isControl(ev)) return;
    const on = !box.classList.contains("collapsed"); setFolded(key, on); box.classList.toggle("collapsed", on);
  } }, el("span", { class: "chev" }), ...head), el("div", { class: "foldbody" }, ...body));
  return box;
}

// ----------------------------------------------------------------- form helpers
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "checked") e.checked = v; else if (v != null) e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
}
function num(label, get, set, step = 1) {
  return el("label", {}, el("span", {}, label), el("input", { type: "number", step, value: get(), oninput: ev => { set(Number(ev.target.value)); dirty(); } }));
}
function pair(label, get, set) {
  const v = get() || [0, 0];
  const a = el("input", { type: "number", value: v[0] }), b = el("input", { type: "number", value: v[1] });
  const ch = () => { set([Number(a.value), Number(b.value)]); dirty(); };
  a.oninput = ch; b.oninput = ch;
  return el("label", {}, el("span", {}, label), a, b);
}
// A part is picked by looking at it: the panels are too narrow for file names, which all start the same.
function fileSel(label, get, set, allowNone = true) {
  const cur = get() || "", gone = cur && !FILES.includes(cur);
  const b = el("button", { type: "button", class: "picker" + (gone ? " missing" : ""), title: gone ? `${cur} is missing` : (cur || "none"),
    onclick: ev => { ev.preventDefault(); openPicker(b, cur, v => { set(v); dirty(); buildAll(); }, allowNone); } });
  if (cur && !gone) b.append(el("img", { class: "thumb", alt: "", src: url(cur) }));
  b.append(el("span", {}, cur || "(none)"));
  return label ? el("label", {}, el("span", {}, label), b) : b;
}
let PICK = null;
function openPicker(anchor, cur, choose, allowNone) {
  PICK = { cur, choose, allowNone };
  const box = $("#picker"), f = $("#pickerFilter");
  f.value = "";
  fillPicker();
  box.classList.add("on");
  // beside the button, kept on screen
  const r = anchor.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
  box.style.left = `${clamp(r.right + bw + 8 < innerWidth ? r.right + 8 : r.left - bw - 8, 8, innerWidth - bw - 8)}px`;
  box.style.top = `${clamp(r.top, 8, innerHeight - bh - 8)}px`;
  f.focus();
}
function closePicker() { $("#picker").classList.remove("on"); PICK = null; }
function pickerChoices() {
  const q = $("#pickerFilter").value.trim().toLowerCase();
  // files named like the current one first: another lid, when a lid is what's being changed
  const stem = PICK.cur.split("_")[0], near = n => (stem && n.startsWith(stem + "_") ? 0 : 1);
  const names = FILES.filter(n => n.toLowerCase().includes(q)).sort((a, b) => near(a) - near(b) || a.localeCompare(b));
  return [...(PICK.allowNone && !q ? [""] : []), ...names];
}
function fillPicker() {
  const grid = $("#pickerGrid"); grid.innerHTML = "";
  for (const n of pickerChoices()) {
    const tile = el("button", { type: "button", class: n === PICK.cur ? "on" : "", title: n || "none", onclick: () => choosePicked(n) });
    tile.append(n ? el("img", { class: "thumb", alt: "", loading: "lazy", src: url(n) }) : el("div", { class: "thumb" }), el("span", {}, n || "(none)"));
    grid.append(tile);
  }
}
function choosePicked(name) { const c = PICK.choose; closePicker(); c(name); }
$("#pickerFilter").addEventListener("input", fillPicker);
$("#pickerFilter").addEventListener("keydown", ev => {
  if (ev.key !== "Enter") return;
  ev.preventDefault();
  const [first] = pickerChoices();
  if (first !== undefined) choosePicked(first);
});
window.addEventListener("mousedown", ev => {
  if (PICK && !ev.target.closest("#picker") && !ev.target.closest(".picker")) closePicker();
});
function textIn(label, get, set) {
  return el("label", {}, el("span", {}, label), el("input", { type: "text", value: get() || "", onchange: ev => { set(ev.target.value); dirty(); buildAll(); } }));
}
function namedMap(title, obj, onAdd, rowFor) {
  const rows = Object.keys(obj).map(k => rowFor(k));
  const head = [el("span", { class: "muted tiny" }, `${title} (${rows.length})`)];
  return foldBox(`map:${title}`, head, [...rows, el("button", { class: "small", onclick: onAdd }, "+ add")], false);
}
// Undo keeps whole copies of the face. Every edit already calls dirty(), so this is the one place to
// watch; a run of changes (a drag, a slider) lands as a single step.
const HIST = { undo: [], redo: [], now: "", saved: null, last: 0 };
function historyStart(saved) {
  HIST.undo = []; HIST.redo = []; HIST.now = JSON.stringify(DOC); HIST.saved = saved ? HIST.now : null; HIST.last = 0;
  historyButtons();
}
function historyNote() {
  const s = JSON.stringify(DOC), t = performance.now();
  if (s === HIST.now) return;
  if (t - HIST.last > 500) { HIST.undo.push(HIST.now); if (HIST.undo.length > 200) HIST.undo.shift(); }
  HIST.now = s; HIST.redo = []; HIST.last = t;
  historyButtons();
}
function historyButtons() { $("#undo").disabled = !HIST.undo.length; $("#redo").disabled = !HIST.redo.length; }
function historyStep(from, to) {
  if (!DOC || !from.length) return;
  to.push(HIST.now);
  HIST.now = from.pop(); HIST.last = 0;
  DOC = JSON.parse(HIST.now);
  LIVE.eyeOverride = null;
  if (!(EMO in HOME.defaults) && !(DOC.emotions && DOC.emotions[EMO])) EMO = "neutral";   // undid the pose being shown
  buildAll();                                // rebuilding fills in empty sections, which isn't an edit
  const clean = HIST.now === HIST.saved;
  HIST.now = JSON.stringify(DOC);
  if (clean) HIST.saved = HIST.now;
  dirty(!clean);
  historyButtons();
}
const undo = () => historyStep(HIST.undo, HIST.redo), redo = () => historyStep(HIST.redo, HIST.undo);
$("#undo").onclick = undo; $("#redo").onclick = redo;
function dirty(on = true) {
  if (on) historyNote();
  DIRTY = on; $("#dirty").textContent = on ? "unsaved changes" : "";
  document.title = (on ? "* " : "") + PAGE_TITLE;
  refreshChecks();
}

// ----------------------------------------------------------------- left: the parts
function buildLeft() { clearHome("left"); buildLeftPanels(); settle("left"); }
function buildLeftPanels() {
  const L = $("#left");
  const f = DOC.face = DOC.face || {};
  const F = resolve();
  L.append(el("section", {}, el("h2", {}, "Face"),
    textIn("Name", () => f.name, v => f.name = v),
    el("label", {}, el("span", {}, "Background"),
      el("input", { type: "color", value: F.background, oninput: ev => { f.background = ev.target.value.toUpperCase(); dirty(); } }),
      el("span", { class: "muted tiny" }, F.background)),
    fileSel("Base", () => f.base, v => f.base = v || undefined),
    fileSel("Hair (over)", () => f.overlay, v => f.overlay = v || undefined),
    el("div", { class: "muted tiny" }, "Hair (over) draws above the eyes, brows and mouth, under the decorators."),
    el("label", {}, el("span", {}, "Mirror eyes"), el("input", { type: "checkbox", checked: F.mirror, onchange: ev => { f.mirror_eyes = ev.target.checked; dirty(); } }),
      el("span", { class: "muted tiny" }, "only for parts given as one image")),
    el("div", { class: "muted tiny", style: "margin-top:6px" }, "The rig:"),
    opt("Lids", F.lidMode, v => f.lid_mode = v, [["slide", "slide"], ["swap", "swap per pose; blink shows 'closed'"]]),
    opt("Iris masked by", F.irisMask, v => f.iris_mask = v, [["socket", "the socket"], ["sclera", "the eye white"]]),
    el("label", {}, el("span", {}, "Brows"), el("input", { type: "checkbox", checked: F.browsAbove, onchange: ev => {
        f.brows_above_eyes = ev.target.checked;
        if (Array.isArray(f.layers)) {             // the face orders its layers: the brows move in that list too
          const o = F.layers.filter(t => t !== "brows");
          o.splice(o.indexOf("eyes") + (ev.target.checked ? 1 : 0), 0, "brows");
          f.layers = o;
        }
        dirty(); buildAll(); } }),
      el("span", { class: "tiny" }, "above the eyes (never in a blink)")),
    el("label", {}, el("span", {}, "Drawn eye"), (() => { const s = el("select", { onchange: ev => { f.drawn_eye = ev.target.value; dirty(); } },
      el("option", { value: "right" }, "right (screen +x)"), el("option", { value: "left" }, "left (screen -x)")); s.value = F.drawn; return s; })())));

  const e = sect("eyes");
  L.append(el("section", {}, el("h2", {}, "Eyes", el("label", { class: "tiny" }, el("input", { type: "checkbox", id: "symLock", checked: MIRROR_EYES,
      onchange: ev => { MIRROR_EYES = ev.target.checked; } }), "mirror moves")),
    pair("Right pos", () => F.rpos, v => { e.right_pos = v; if (MIRROR_EYES) e.left_pos = [-v[0], v[1]]; }),
    pair("Left pos", () => F.lpos, v => { e.left_pos = v; if (MIRROR_EYES) e.right_pos = [-v[0], v[1]]; }),
    pair("Socket size", () => F.socket, v => e.socket_size = v),
    num("Clip radius", () => F.radius, v => e.clip_radius = v),
    num("Iris parallax %", () => F.parallax, v => e.iris_parallax = v),
    num("Glance lag (ms)", () => F.glanceLag, v => e.glance_lag_ms = clamp(Math.round(v) || 0, 0, 300), 10),
    el("div", { class: "muted tiny" }, "In a glance the right eye (screen left) leads and the other lands this much later. 0 moves them together."),
    el("label", {}, el("span", {}, "Iris travel"), el("input", { type: "checkbox", checked: !!e.iris_travel,
      onchange: ev => { if (ev.target.checked) e.iris_travel = [...F.travel]; else delete e.iris_travel; dirty(); buildLeft(); } }),
      el("span", { class: "muted tiny" }, e.iris_travel ? "set by hand" : `auto ${F.travel.join(" x ")}`)),
    ...(e.iris_travel ? [pair("  travel", () => e.iris_travel, v => e.iris_travel = v)] : []),
    sideRow("Eye white", e, "sclera"),
    sideRow("Iris", e, "iris"),
    lidMap("Upper lids (shape variants)", "lids_upper"),
    lidMap("Lower lids", "lids_lower")));

  const m = sect("mouths"); m.shapes = m.shapes || {};
  L.append(el("section", {}, el("h2", {}, "Mouth"),
    pair("Pos", () => F.mpos, v => m.pos = v), pair("Travel", () => F.mtravel, v => m.travel = v),
    namedMap("Shapes: frames are aperture, shut to wide (lip sync reaches 3)", m.shapes,
      () => { const n = prompt("New mouth shape name (e.g. kiss):"); if (n) { m.shapes[n.trim()] = []; setFolded(`mouth:${n.trim()}`, false); dirty(); buildAll(); } },
      k => {
        const frames = el("div", { class: "row" });
        m.shapes[k].forEach((fr, i) => frames.append(fileSel(null, () => fr, v => { if (v) m.shapes[k][i] = v; else m.shapes[k].splice(i, 1); })));
        frames.append(el("button", { class: "small", onclick: () => { m.shapes[k].push(FILES[0] || ""); setFolded(`mouth:${k}`, false); dirty(); buildAll(); } }, "+ frame"));
        // the shape shut is what it looks like, so that's what stays showing
        const first = m.shapes[k][0];
        return foldBox(`mouth:${k}`, [...(first && FILES.includes(first) ? [el("img", { class: "thumb", alt: "", src: url(first) })] : []), el("b", {}, k),
          el("span", { class: "muted tiny" }, `${m.shapes[k].length} frame${m.shapes[k].length === 1 ? "" : "s"}`), el("span", { class: "spacer" }),
          el("button", { class: "small", onclick: () => { if (confirm(`Remove mouth shape ${k}?`)) { delete m.shapes[k]; dirty(); buildAll(); } } }, "×")], [frames]);
      })));

  const b = sect("brows"); b.shapes = b.shapes || {};
  L.append(el("section", {}, el("h2", {}, "Brows"),
    ...(Object.keys(b.shapes).length ? [] : [fileSel("Right image", () => b.right, v => b.right = v || undefined), fileSel("Left image", () => b.left, v => b.left = v || undefined),
      el("div", { class: "muted tiny" }, "One image is enough: the other side is its mirror. Or draw shapes per emotion:")]),
    namedMap("Shapes (L / R): each emotion picks one; angry and sad by default where drawn", b.shapes,
      () => { const n = prompt("New brow shape (e.g. angry, sad, raised):"); if (n) { b.shapes[n.trim()] = {}; dirty(); buildAll(); } },
      k => sideRow(k, b.shapes, k, true)),
    pair("Right pos", () => F.brpos, v => { b.right_pos = v; if (browsLinked()) b.left_pos = [-v[0], v[1]]; }),
    pair("Left pos", () => F.blpos, v => { b.left_pos = v; if (browsLinked()) b.right_pos = [-v[0], v[1]]; }),
    el("div", { class: "muted tiny" }, "Moved together while the pose's \"Brows move together\" is ticked; one at a time while it isn't.")));

  // the left is what the face is made of; what it does about a touch kept up (build-ups) is on the right
  L.append(touchPanel(F));
  L.append(soundsPanel());
  const d = sect("decorators");
  L.append(el("section", {}, el("h2", {}, "Decorators"),
    namedMap("Shown when an emotion names them. Pulse wobbles 15° to 20° every half second.", d,
      () => { const n = prompt("New decorator name (e.g. kiss, music, dizzy):"); if (n) { d[n.trim()] = { image: FILES[0] || "", anchor: "face", offset: [0, 0] }; setFolded(`dec:${n.trim()}`, false); dirty(); buildAll(); } },
      k => {
        const s = d[k];
        const anc = el("select", { onchange: ev => { s.anchor = ev.target.value; dirty(); } }, ...["face", "right_eye", "left_eye", "mouth"].map(a => el("option", { value: a }, a)));
        anc.value = s.anchor || "face";
        const ani = el("select", { onchange: ev => { if (ev.target.value) s.animate = ev.target.value; else delete s.animate; dirty(); } },
          el("option", { value: "" }, "still"), el("option", { value: "pulse" }, "pulse"));
        ani.value = s.animate || "";
        return foldBox(`dec:${k}`, [...(s.image && FILES.includes(s.image) ? [el("img", { class: "thumb", alt: "", src: url(s.image) })] : []), el("b", {}, k), el("span", { class: "spacer" }),
          el("button", { class: "small", onclick: () => { EMO = firstEmotionWith(k) || EMO; buildRight(); } }, "show"),
          el("button", { class: "small", onclick: () => { if (confirm(`Remove decorator ${k}?`)) { delete d[k]; dirty(); buildAll(); } } }, "×")],
          [fileSel("Image", () => s.image, v => s.image = v, false), el("label", {}, el("span", {}, "Anchor"), anc),
           pair("Offset", () => s.offset || [0, 0], v => s.offset = v), el("label", {}, el("span", {}, "Animate"), ani)]);
      })));
  L.append(headPanel(F));
}
function touchPanel(F) {
  const t = DOC.touch || {}, poses = Object.keys(F.emotions);
  const rows = Object.keys(t).map(name => {
    const s = t[name], problem = spotProblem(s);
    const sel = el("select", { onchange: ev => { s.pose = ev.target.value; dirty(); } }, ...poses.map(p => el("option", { value: p }, p)));
    sel.value = s.pose;
    const drawing = SPOT_DRAW === name;
    return el("div", { class: "sub" },
      el("div", { class: "row" }, el("b", {}, name),
        el("button", { class: "small" + (drawing ? " primary" : ""), onclick: () => { SPOT_DRAW = drawing ? null : name; screen.style.cursor = SPOT_DRAW ? "cell" : ""; buildLeft(); } }, drawing ? "drag on the screen…" : "draw"),
        el("button", { class: "small", onclick: () => { if (confirm(`Remove touch spot ${name}?`)) { delete t[name]; if (SPOT_DRAW === name) SPOT_DRAW = null; dirty(); buildLeft(); } } }, "×")),
      el("label", {}, el("span", {}, "Shows"), sel),
      (() => {
        const g = el("select", { onchange: ev => { s.gesture = ev.target.value; dirty(); } },
          ...[["tap", "a tap"], ["drag", "a drag, any way"], ["left", "a drag left"], ["right", "a drag right"], ["up", "a drag up"], ["down", "a drag down"]].map(([v, txt]) => el("option", { value: v }, txt)));
        g.value = s.gesture || "tap";
        return el("label", {}, el("span", {}, "Fires on"), g);
      })(),
      el("label", {}, el("input", { type: "checkbox", checked: !!s.mirror, onchange: ev => { if (ev.target.checked) s.mirror = true; else delete s.mirror; dirty(); } }),
        el("span", { class: "tiny" }, "mirror it on the other side")),
      num("For (ms)", () => s.ms ?? 2000, v => s.ms = clamp(v, 200, 15000), 100),
      ...(s.rect ? [pair("At x, y", () => s.rect.slice(0, 2), v => { s.rect[0] = v[0]; s.rect[1] = v[1]; }), pair("Size", () => s.rect.slice(2), v => { s.rect[2] = v[0]; s.rect[3] = v[1]; })] : []),
      ...(problem ? [el("div", { class: "w tiny" }, problem)] : []));
  });
  return el("section", {}, el("h2", {}, "Touch spots"),
    el("div", { class: "muted tiny" }, "Tap one of these on the robot and it shows that pose, then goes back. Anywhere else is tap to talk. The first one in the list wins where they overlap."),
    ...rows,
    el("button", { class: "small", onclick: () => {
      const n = prompt("Name this spot (e.g. boop, forehead kiss, cheek):"); if (!n || !n.trim()) return;
      const name = n.trim();
      if (t[name]) { alert(`There's already a spot called ${name}.`); return; }
      DOC.touch = t;   // only now: a face that hasn't made any doesn't say anything about them
      t[name] = { pose: poses.includes("happy") ? "happy" : poses[0], ms: 2000 };
      SPOT_DRAW = name; screen.style.cursor = "cell"; dirty(); buildLeft();
    } }, "+ add spot"));
}
// What a touch on top of the head shows. The voice server reads the kind of touch, about a second late.
const HEAD_KINDS = [["stroke_front_to_back", "Stroke, front to back"], ["stroke_back_to_front", "Stroke, back to front"],
                    ["poke_front", "Poke, front"], ["poke_middle", "Poke, middle"], ["poke_back", "Poke, back"],
                    ["finger_rest", "Finger resting"], ["hand", "Whole hand"], ["scritch", "Scritches"],
                    // not a touch, but it's the head being handled: the motion sensor. Left at (nothing), the
                    // robot shows the pose named dizzy if the face draws one. It lasts four seconds, so no ms.
                    ["shake", "Shaken"]];
// Where each kind of touch lands, on the picture of the top of the head. Percent of its height, face end first.
const HEAD_ZONES = { front: [25.5, 22], mid: [48.5, 23.5], back: [72.5, 22] };
const HEAD_LABELS = { front: "Front", mid: "Middle", back: "Back" };
const HEAD_LANDS = { stroke_front_to_back: "all", stroke_back_to_front: "all", poke_front: "front", poke_middle: "mid", poke_back: "back",
                     finger_rest: "one", hand: "all", scritch: "all" };
function headPicture() {
  const zones = {};
  const pic = el("div", { class: "headTop" }, el("img", { src: "/studio/stackChanTop.png", alt: "The top of the head, face end at the top" }));
  for (const [z, [top, height]] of Object.entries(HEAD_ZONES)) {
    zones[z] = el("div", { class: "headZone", style: `top:${top}%;height:${height}%` }, el("span", { class: "label" }, HEAD_LABELS[z]));
    pic.append(zones[z]);
  }
  pic.showKind = kind => {
    const lands = HEAD_LANDS[kind];
    const arrow = kind === "stroke_front_to_back" ? " ↓" : kind === "stroke_back_to_front" ? " ↑" : "";
    for (const z of Object.keys(zones)) {
      const on = !!kind && (lands === "all" || lands === z);
      zones[z].classList.toggle("on", on);
      zones[z].querySelector(".label").textContent = HEAD_LABELS[z] + (on ? arrow : "");
    }
  };
  return pic;
}
function headPanel(F) {
  const poses = Object.keys(F.emotions), h = DOC.head || {}, pic = headPicture();
  return el("section", {}, el("h2", {}, "Head touches"),
    el("div", { class: "muted tiny", style: "text-align:center" }, "↑ face end"), pic,
    el("div", { class: "muted tiny" }, "Once any of these is set, only these answer, and the stock happy face for a pet goes away. Press isn't readable: a light brush looks the same as a firm one."),
    ...HEAD_KINDS.map(([kind, label]) => {
      const s = el("select", { onchange: ev => {
        const v = ev.target.value;
        DOC.head = DOC.head || {};
        if (!v) delete DOC.head[kind];
        else DOC.head[kind] = kind === "shake" ? { pose: v } : { pose: v, ms: (DOC.head[kind] || {}).ms || 2000 };
        if (!Object.keys(DOC.head).length) delete DOC.head;
        dirty(); buildLeft();
      } }, el("option", { value: "" }, "(nothing)"), ...poses.map(p => el("option", { value: p }, p)));
      s.value = (h[kind] || {}).pose || "";
      const row = el("label", {}, el("span", {}, label), s);
      row.onmouseenter = () => pic.showKind(kind);
      row.onmouseleave = () => pic.showKind(null);
      return row;
    }));
}
// ----------------------------------------------------------------- the face's own sounds
// Ogg Opus in the face's sounds/ folder, played by the robot itself (POST /api/sound). A build-up names one.
const SOUND_NAME = /^[a-z0-9_-]{1,24}$/;
function soundsPanel() {
  DOC.sounds = DOC.sounds || {};
  const snd = DOC.sounds;
  const play = file => { const a = new Audio(`/studio/file/${encodeURI(DIR)}/${file.split("/").map(encodeURIComponent).join("/")}?v=${STAMP}`); a.play().catch(() => {}); };
  const rows = Object.entries(snd).map(([name, file]) => {
    const missing = !SOUNDS.includes(file);
    const sel = el("select", { onchange: ev => { snd[name] = ev.target.value; dirty(); } },
      ...SOUNDS.map(f => el("option", { value: f }, f.replace(/^sounds\//, ""))), ...(missing ? [el("option", { value: file }, `${file} (missing)`)] : []));
    sel.value = file;
    return el("div", { class: "row" }, el("b", { style: "min-width:7em" }, name), sel,
      el("button", { type: "button", title: "Play it here", onclick: () => play(sel.value) }, "▶"),
      el("button", { type: "button", title: "Take it off the face (the file stays)", onclick: () => {
        delete snd[name]; if (!Object.keys(snd).length) delete DOC.sounds; dirty(); buildAll(); } }, "✕"));   // all: build-ups list the sounds
  });
  const add = el("button", { type: "button", onclick: () => {
    if (!SOUNDS.length) return alert("Upload a sound first (Upload files…, an .ogg). From a WAV: ffmpeg -i in.wav -ac 1 -c:a libopus -b:a 24k out.ogg");
    const n = (prompt("Name for the sound (a-z, 0-9, - and _):", "") || "").trim().toLowerCase();
    if (!n) return;
    if (!SOUND_NAME.test(n)) return alert("A sound's name is a-z, 0-9, - and _, up to 24.");
    snd[n] = SOUNDS[0]; dirty(); buildAll();
  } }, "+ sound");
  if (!Object.keys(snd).length) delete DOC.sounds;
  return el("section", {}, el("h2", {}, "Sounds"),
    el("div", { class: "muted tiny" }, "Played by the robot itself, from its card. Ogg Opus, mono; under 96 KB each and 256 KB for them all."),
    ...rows, add);
}

// ----------------------------------------------------------------- build-ups
// A touch kept up tips the face over: Psycheion counts these and fires them (never in work hours,
// never with a call open). seconds of the touch, no pause longer than gap; then pose for hold_ms with
// the flash and the sound, then after for after_ms, then back; then it rests.
const BUILDUP_TOUCHES = [["scratching", "Scratching (scritches, and the quick bits they break into)"], ["stroke", "Strokes"],
                         ["poke", "Pokes"], ["scritch", "Scritches only"], ["hand", "A whole hand"], ["finger_rest", "A finger resting"]];
function buildupsPanel(F) {
  const poses = Object.keys(F.emotions), sounds = Object.keys(DOC.sounds || {});
  DOC.buildups = DOC.buildups || {};
  const bu = DOC.buildups;
  const one = name => {
    const b = bu[name];
    const set = (k, v) => { if (v === "" || v == null) delete b[k]; else b[k] = v; dirty(); };
    const select = (k, opts, none) => {
      const s = el("select", { onchange: ev => set(k, ev.target.value) }, ...(none ? [el("option", { value: "" }, none)] : []),
        ...opts.map(o => Array.isArray(o) ? el("option", { value: o[0] }, o[1]) : el("option", { value: o }, o)));
      s.value = b[k] || ""; return s;
    };
    const n = (k, label, dflt, step = 1) => el("label", {}, el("span", {}, label),
      el("input", { type: "number", step, min: 0, value: b[k] ?? dflt, oninput: ev => set(k, ev.target.value === "" ? null : Number(ev.target.value)) }));
    const flash = el("input", { type: "color", value: b.flash || "#ff00a8", oninput: ev => set("flash", ev.target.value) });
    const flashOn = el("input", { type: "checkbox", checked: !!b.flash, onchange: ev => { set("flash", ev.target.checked ? flash.value : null); } });
    const test = el("button", { type: "button", title: "Fire the saved build-up on the robot (Psycheion runs it: not with a call open)", onclick: async () => {
      if (DIRTY) return alert("Save and send the face first: the robot runs the build-up it has.");
      try { await api(`/api/buildups/${encodeURIComponent(name)}/test`, { method: "POST" }); log(`${name}: on its way on the robot.`); }
      catch (e) { log(`${name}: ${e.message}`); }
    } }, "Test on the robot");
    return foldBox(`bu:${name}`, [el("span", {}, name)], [
      el("label", {}, el("span", {}, "Counts"), select("touch", BUILDUP_TOUCHES)),
      n("seconds", "For (s)", 15), n("gap", "A pause over (s) starts over", 3, 0.5), n("rest", "Then rests (s)", 120),
      el("label", {}, el("span", {}, "Tips into"), select("pose", poses)),
      n("hold_ms", "Holds it (ms)", 4000, 100),
      el("label", {}, el("span", {}, "Then"), select("after", poses, "(straight back)")),
      n("after_ms", "For (ms)", 5000, 100),
      el("label", {}, el("span", {}, "Flash"), flashOn, flash),
      el("label", {}, el("span", {}, "Sound"), select("sound", sounds, "(none)")),
      el("div", { class: "row" }, test,
        el("button", { type: "button", onclick: () => { if (confirm(`Remove ${name}?`)) { delete bu[name]; if (!Object.keys(bu).length) delete DOC.buildups; dirty(); buildRight(); } } }, "Remove")),
    ]);
  };
  const add = el("button", { type: "button", onclick: () => {
    const n = (prompt("Name for the build-up (a-z, 0-9, - and _):", "overwhelm") || "").trim().toLowerCase();
    if (!n) return;
    if (!SOUND_NAME.test(n)) return alert("A build-up's name is a-z, 0-9, - and _, up to 24.");
    bu[n] = { touch: "scratching", seconds: 15, gap: 3, rest: 120, pose: poses.includes("surprised") ? "surprised" : poses[0], hold_ms: 4000 };
    setFolded(`bu:${n}`, false); dirty(); buildRight();
  } }, "+ build-up");
  const items = Object.keys(bu).map(one);
  if (!Object.keys(bu).length) delete DOC.buildups;
  return el("section", {}, el("h2", {}, "Build-ups"),
    el("div", { class: "muted tiny" }, "A touch kept up tips the face over. Psycheion counts and fires these: never in work hours, never with a call open."),
    ...items, add);
}
function lidMap(title, key) {
  const e = sect("eyes"); e[key] = e[key] || {};
  if (!(`map:${title} (L / R)` in FOLDS)) FOLDS[`map:${title} (L / R)`] = true;   // lists of lids start folded
  return namedMap(title + " (L / R)", e[key],
    () => { const n = prompt(`New ${key === "lids_upper" ? "upper" : "lower"} lid variant name:`); if (n) { e[key][n.trim()] = {}; dirty(); buildAll(); } },
    k => sideRow(k, e[key], k, true));
}
// a part's file per side: two pickers, left and right (screen sides)
function sideRow(label, obj, key, removable = false) {
  const row = el("div", { class: "siderow" }, el("span", { title: label }, label));
  for (const side of SIDES) {
    const s = fileSel(null, () => sideOf(obj[key], side), v => { setSide(obj, key, side, v); });
    // the panel is narrow, so the whole name is a hover away
    s.title = `${side === "left" ? "screen left (-x)" : "screen right (+x)"}: ${sideOf(obj[key], side) || "none"}`;
    row.append(el("span", { class: "muted tiny" }, side[0].toUpperCase()), s);
  }
  if (!perSide(obj[key]) && obj[key]) row.append(el("span", { class: "muted tiny whole" }, "one image, mirrored"));
  if (removable) row.append(el("button", { class: "small", onclick: () => { delete obj[key]; dirty(); buildAll(); } }, "×"));
  return row;
}
function opt(label, value, set, choices) {
  const sel = el("select", { onchange: ev => { set(ev.target.value); dirty(); buildAll(); } }, ...choices.map(([v, t]) => el("option", { value: v }, t)));
  sel.value = value;
  return el("label", {}, el("span", {}, label), sel);
}
function firstEmotionWith(dec) {
  const F = resolve();
  return Object.keys(F.emotions).find(n => (F.emotions[n].decs || []).includes(dec));
}

// ----------------------------------------------------------------- right: emotions + motion
// A robot isn't needed to make a face. This is for trying one on, for whoever has one.
let BOT = { url: "", hasToken: false }, BOT_MSG = "", BOT_BAD = false, BOT_BUSY = false;
// Which body the buttons below go to: "" is the robot Psycheion drives; any other body Soma lists goes
// through Soma, with that body's own token kept there. Remembered, so a bench body stays picked.
let BODY = localStorage.studioBody || "";
const bodyQ = (sep = "?") => BODY ? `${sep}body=${encodeURIComponent(BODY)}` : "";
const bodyName = () => BODY || ((BOT.bodies || []).find(b => b.driven) || {}).name || "the robot";
function bodyPicker() {
  const others = (BOT.bodies || []).filter(b => !b.driven);
  if (!others.length) { BODY = ""; return null; }
  if (BODY && !others.some(b => b.name === BODY)) BODY = "";
  const driven = (BOT.bodies || []).find(b => b.driven);
  const sel = el("select", { id: "botBody", title: "Which body Try, Let go, Send and Previous face go to",
                             onchange: e => { BODY = e.target.value; localStorage.studioBody = BODY; botSay(`Now working on ${bodyName()}.`); } },
    el("option", { value: "" }, driven ? `${driven.name} (driven)` : "the driven robot"),
    ...others.map(b => el("option", { value: b.name }, b.name + (b.bench ? " (bench)" : "") + (b.occupant ? "" : " (vacant)"))));
  sel.value = BODY;
  return el("label", { class: "row tiny" }, el("span", { class: "muted" }, "Body"), sel);
}
function botSay(msg, bad = false) {
  BOT_MSG = msg; BOT_BAD = bad;
  const m = $("#botMsg"); if (m) { m.textContent = msg; m.className = "tiny " + (bad ? "b" : "muted"); }
}
function botButtons() { for (const b of document.querySelectorAll("#right .botAct")) b.disabled = BOT_BUSY; }
async function watchBotJob() {
  BOT_BUSY = true; botButtons();
  try {
    for (;;) {
      const j = (await api("/api/studio/bot")).job;
      botSay(j.phase, j.ok === false);
      if (!j.running) break;
      await new Promise(f => setTimeout(f, 700));
    }
  } finally { BOT_BUSY = false; botButtons(); }
}
function robotPanel(pose) {
  const act = (label, title, fn, primary) => el("button", { type: "button", class: "botAct" + (primary ? " primary" : ""), title, onclick: fn }, label);
  const sec = el("section", {}, el("h2", {}, "Robot"),
    bodyPicker() || "",        // el() appends what it's handed, and null would show as "null"
    el("p", { class: "tiny muted" }, BOT.url ? `The robot at ${BOT.url}, as Psycheion's config names it${BOT.hasToken ? "" : " (no token set there)"}.`
                                             : "No robot set up in Psycheion's config: faces can be made and saved, not sent."),
    el("div", { class: "row" },
      act("Try this pose", "Show this pose on the robot with its twitch, rail color, look and brow moves as they are here, using the art it already has", async () => {
        const tw = pose.motion && pose.motion.twitch;
        botSay("Asking the robot…");
        // held: locked on the robot, so a touch, a shake or the voice code's neutral doesn't take it away
        await api("/api/studio/bot/try" + bodyQ(), { method: "POST", body: JSON.stringify({ name: EMO, hold: true, twitch: tw || null, lights: pose.lights || null,
          look: pose.look || null, brow: pose.brow || null, mouthCycle: (pose.motion && pose.motion.mouth_cycle) || 0,
          roll: (pose.motion && pose.motion.roll) || 0 }) });
        botSay(`Holding ${EMO} on ${bodyName()} until you let it go.`);
      }),
      act("Let go", "Back to neutral: the robot stops holding the pose that was tried, and touches show again", async () => {
        await api("/api/studio/bot/try" + bodyQ(), { method: "POST", body: JSON.stringify({ name: "neutral" }) });
        botSay(`Let go: ${bodyName()} is back to neutral.`);
      }),
      act("Send this face", "Save, build it, send it over, reboot. The old face stays on the card.", async () => {
        if (DIRTY && !(await saveFace())) { botSay("Not sent: the face wasn't saved."); return; }
        await api(`/api/studio/bot/send?dir=${encodeURIComponent(DIR)}${bodyQ("&")}`, { method: "POST", body: "{}" });
        await watchBotJob();
      }, true),
      act("Previous face", "Swap the face on the card with the one before it", async () => {
        if (!confirm(`Put ${bodyName()}'s previous face back? It reboots to do it.`)) return;
        await api("/api/studio/bot/restore" + bodyQ(), { method: "POST", body: "{}" });
        await watchBotJob();
      })),
    el("div", { id: "botMsg", class: "tiny " + (BOT_BAD ? "b" : "muted") }, BOT_MSG));
  queueMicrotask(botButtons);
  return sec;
}

// ----------------------------------------------------------------- the rails, LED by LED
// The twelve LEDs count round the head in a U: 0 at the front of the robot's right side, back along it
// to 5, across to 6 at the back of its left side and forward to 11. Drawn looking down on the head with
// the screen at the top, like the head-touch picture, so 0 to 5 run down the right of the drawing.
// The front two of each rail (0 and 11 the microphone and reply, 1 and 10 the camera: SerenSoma's
// firmware/main/hal/rails.h, 13 Nov 2026) can be colored too; the robot only lights them over a pose
// while the mic or camera is on. A pose that hasn't colored its LEDs one by one fills the other eight.
const LED_RIGHT = [0, 1, 2, 3, 4, 5], LED_LEFT = [11, 10, 9, 8, 7, 6], LED_OWN = new Set([0, 1, 10, 11]);
const LED_MOOD = [2, 3, 4, 5, 6, 7, 8, 9], LED_OFF = "#000000";
const LED_SEL = new Set([2]);   // the LEDs being colored; kept across rebuilds, so a pose switch keeps them
const isHex = v => /^#?[0-9a-fA-F]{6}$/.test(String(v || "").trim());
const asHex = v => { const s = String(v).trim().toLowerCase(); return s.startsWith("#") ? s : "#" + s; };
// lights.leds is {"<number>": "#rrggbb"} for every LED, "#000000" when it's out. A pose's lights from
// before (one color, perhaps a few LEDs of their own) read the same way: the eight that weren't given one
// are the pose's color. lights.color is kept as the most common lit color, for firmware that shows a pose
// in one color (all of it, until the robot learns the rest: Soma's side).
function ledColors(L) {
  const own = L.leds || {};
  return Array.from({ length: 12 }, (_, i) => own[i] && isHex(own[i]) ? asHex(own[i]) : (LED_MOOD.includes(i) && isHex(L.color) ? asHex(L.color) : LED_OFF));
}
function mostCommon(colors) {
  const lit = colors.filter(c => c !== LED_OFF), n = {};
  for (const c of lit) n[c] = (n[c] || 0) + 1;
  return Object.keys(n).sort((a, b) => n[b] - n[a] || lit.indexOf(a) - lit.indexOf(b))[0] || LED_OFF;
}
// dark ink on a light LED, light ink on a dark one
const inkFor = hex => { const [r, g, b] = hexRGB(hex); return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#000" : "#fff"; };
function ledMap(L, edit) {
  const box = el("div", { class: "sub ledBox" });
  const send = lights => api("/api/studio/bot/leds" + bodyQ(), { method: "POST", body: JSON.stringify({ lights }) });
  // every LED written out, so none falls back on a color that's no longer shown anywhere
  const setColors = (which, hex) => edit(l => {
    const now = ledColors(l);
    for (const i of which) now[i] = hex;
    l.leds = Object.fromEntries(now.map((c, i) => [i, c]));
    l.color = mostCommon(now);
  });
  // only this box is redrawn on a click: rebuilding the column moved the panel under the pointer
  const render = () => {
    const colors = ledColors(pose_lights() || L), cells = {};
    const paint = (i, hex) => { const c = cells[i]; if (!c) return; c.style.background = hex === LED_OFF ? "" : hex; c.style.color = hex === LED_OFF ? "" : inkFor(hex); c.classList.toggle("off", hex === LED_OFF); };
    const cell = i => {
      const c = el("button", { type: "button", class: "led" + (LED_OWN.has(i) ? " own" : "") + (LED_SEL.has(i) ? " on" : ""),
        title: `LED ${i}: ${colors[i] === LED_OFF ? "out" : colors[i]}` + (LED_OWN.has(i) ? ". The microphone and camera light it over this while they're on" : "") +
               ". Click to pick it; Ctrl or Shift and click to pick several",
        onclick: ev => {
          if (ev.ctrlKey || ev.shiftKey || ev.metaKey) { if (LED_SEL.has(i)) LED_SEL.delete(i); else LED_SEL.add(i); }
          else if (LED_SEL.size === 1 && LED_SEL.has(i)) LED_SEL.clear();
          else { LED_SEL.clear(); LED_SEL.add(i); }
          render();
        } }, String(i));
      cells[i] = c; paint(i, colors[i]);
      return c;
    };
    const choose = list => { LED_SEL.clear(); for (const i of list) LED_SEL.add(i); render(); };
    const sel = [...LED_SEL].sort((a, b) => a - b), first = sel.length ? colors[sel[0]] : LED_OFF;
    const mixed = sel.some(i => colors[i] !== first);
    const apply = hex => { setColors(sel, hex); for (const i of sel) paint(i, hex); };
    const hexBox = el("input", { type: "text", class: "hexIn", value: mixed ? "" : first, placeholder: mixed ? "several" : "#rrggbb", spellcheck: "false",
      title: "The color as a hex code: copy it, or paste one in",
      onchange: ev => { if (!isHex(ev.target.value)) { ev.target.value = mixed ? "" : first; return; } const h = asHex(ev.target.value); pick.value = h; apply(h); render(); } });
    const pick = el("input", { type: "color", value: first === LED_OFF ? "#ff4fa0" : first,
      oninput: ev => { hexBox.value = ev.target.value; apply(ev.target.value); }, onchange: () => render() });
    box.replaceChildren(
      el("div", { class: "ledMap" },
        el("div", { class: "ledCol" }, ...LED_LEFT.map(cell)),
        el("div", { class: "ledHead" }, el("span", { class: "tiny" }, "screen"), el("span", { class: "muted tiny" }, "top of the head")),
        el("div", { class: "ledCol" }, ...LED_RIGHT.map(cell))),
      el("div", { class: "row ledPick" },
        el("button", { class: "small", onclick: () => choose(LED_MOOD) }, "the eight"),
        el("button", { class: "small", onclick: () => choose([...Array(12).keys()]) }, "all"),
        el("button", { class: "small", title: "LEDs 0 to 5: the robot's right side", onclick: () => choose(LED_RIGHT) }, "right rail"),
        el("button", { class: "small", title: "LEDs 6 to 11: the robot's left side", onclick: () => choose(LED_LEFT) }, "left rail"),
        el("button", { class: "small", onclick: () => choose([]) }, "none")),
      sel.length
        ? el("div", { class: "row" }, el("span", { class: "muted" }, sel.length === 1 ? `LED ${sel[0]}` : `${sel.length} LEDs`), pick, hexBox,
            el("button", { class: "small", title: "Put these out", onclick: () => { apply(LED_OFF); render(); } }, "off"))
        : el("div", { class: "muted tiny" }, "Click an LED to color it; Ctrl or Shift and click for several."),
      el("div", { class: "row" },
        el("button", { type: "button", class: "botAct small", title: "Light the rails on the robot as they are here, each LED its color",
          onclick: async () => { await send(pose_lights()); botSay("The rails are lit as drawn."); } }, "Light these"),
        el("button", { type: "button", class: "botAct small", title: "Put the rails out on the robot",
          onclick: async () => { await send(null); botSay("The rails are out."); } }, "Rails off")),
      el("div", { class: "muted tiny" }, "Looking down on the head, the screen at the top. Saved with the face. The robot shows a pose in one color for now (the most common one here), so Light these is how to see each LED."));
    queueMicrotask(botButtons);
  };
  render();
  return box;
  // read when it's drawn, not when this ran: the picker edits the pose after
  function pose_lights() { return (resolve().emotions[EMO] || {}).lights || null; }
}

let DEC_OPEN = false, DEC_SCROLL = 0;
const NEW_EMOTE = "@new";   // the first line of the emotion list: not a pose, a way to make one
function buildRight() { clearHome("right"); buildRightPanels(); buildInspector(); settle("right"); }
function buildRightPanels() {
  const R = $("#right");
  const F = resolve(), over = DOC.emotions || {};
  const pose = F.emotions[EMO] || F.emotions.neutral;
  // The pose being worked on, picked from one list: the stock emotions, then the face's own. A stock one
  // the face has changed carries a star.
  const names = Object.keys(F.emotions), stock = names.filter(n => n in HOME.defaults), own = names.filter(n => !(n in HOME.defaults));
  const emoOption = n => el("option", { value: n }, n + (over[n] && n in HOME.defaults ? " *" : ""));
  const emoSel = el("select", { id: "emoSel", title: "The pose being worked on. Up and down step through them.", onchange: ev => {
    const v = ev.target.value;
    if (v === NEW_EMOTE) {
      ev.target.value = EMO;
      const n = (prompt("New emotion name (your backend emits it, e.g. smug):") || "").trim();
      if (!n || n === NEW_EMOTE) return;
      if (!F.emotions[n]) { DOC.emotions = DOC.emotions || {}; DOC.emotions[n] = {}; dirty(); }   // a name it has is shown, not wiped
      EMO = n;
    } else EMO = v;
    LIVE.eyeOverride = null; buildRight();
    $("#emoSel").focus();                          // the list was rebuilt: keep the keys on it
  } },
    el("option", { value: NEW_EMOTE }, "New custom emote…"),
    el("optgroup", { label: "Default emotes" }, ...stock.map(emoOption)),
    ...(own.length ? [el("optgroup", { label: "Custom emotes" }, ...own.map(emoOption))] : []));
  emoSel.value = EMO;
  const o = () => { DOC.emotions = DOC.emotions || {}; DOC.emotions[EMO] = DOC.emotions[EMO] || {}; return DOC.emotions[EMO]; };
  // one picker per side; the same on both is stored as one name, different as {left, right}
  const sided = (label, field, keys, current) => {
    const row = el("label", {}, el("span", {}, label));
    const pickers = {};
    const save = () => {
      const l = pickers.left.value, r = pickers.right.value;
      o()[field] = l === r ? l : { left: l, right: r }; dirty(); buildRight();
    };
    for (const sd of SIDES) {
      const sel = el("select", { onchange: save, title: sd === "left" ? "screen left" : "screen right" }, ...keys.map(k => el("option", { value: k }, k)));
      sel.value = current[sd] || ""; pickers[sd] = sel;
      row.append(el("span", { class: "muted tiny" }, sd[0].toUpperCase()), sel);
    }
    return row;
  };
  const choice = (label, field, keys, none) => {
    const s = el("select", { onchange: ev => { o()[field] = ev.target.value; dirty(); buildRight(); } });
    if (none) s.append(el("option", { value: "" }, "(none)"));
    for (const k of keys) s.append(el("option", { value: k }, k));
    s.value = pose[field] || ""; return el("label", {}, el("span", {}, label), s);
  };
  const slider = (label, get, set, lo, hi) => {
    return el("label", {}, el("span", {}, label), el("input", { type: "range", min: lo, max: hi, value: get(),
      oninput: ev => { set(Number(ev.target.value)); dirty(); } }));
  };
  const custom = !(EMO in HOME.defaults);
  const poseButtons = custom ? el("span", { style: "display:flex;gap:4px" },
    el("button", { class: "small", onclick: () => {
      const typed = prompt(`Rename ${EMO} to:`, EMO);
      const name = typed && typed.trim();
      if (!name || name === EMO) return;
      if (F.emotions[name]) { alert(`There's already a pose called ${name}.`); return; }
      // rebuilt so it keeps its place in the list
      DOC.emotions = Object.fromEntries(Object.entries(DOC.emotions).map(([k, v]) => [k === EMO ? name : k, v]));
      EMO = name; dirty(); buildRight();
    } }, "rename"),
    el("button", { class: "small", onclick: () => {
      if (!confirm(`Delete the pose ${EMO}? Ctrl+Z brings it back.`)) return;
      delete DOC.emotions[EMO]; EMO = "neutral"; dirty(); buildRight();
    } }, "delete")) : (over[EMO] ? el("button", { class: "small", onclick: () => { delete DOC.emotions[EMO]; dirty(); buildRight(); } }, "reset to default") : "");
  // first, beside the face: an order is changed while looking at what it changes (buildInspector fills it)
  R.append(el("section", {}, el("h2", {}, "Layers"), el("div", { class: "tiny", id: "inspector" })));
  R.append(el("section", {}, el("h2", {}, "Pose"),
    el("div", { class: "row emoRow" }, el("span", { class: "muted" }, "Emotion"), emoSel, poseButtons),
    ...(stock.some(n => over[n]) ? [el("div", { class: "muted tiny" }, "* = changed from the default pose")] : []),
    el("hr"),
    sided("Upper lid", "upper", Object.keys(F.upper), pose.lid.upper), sided("Lower lid", "lower", Object.keys(F.lower), pose.lid.lower),
    choice("Mouth", "mouth", Object.keys(F.shapes)),
    ...(Object.keys(F.browShapes).length ? [sided("Brow shape", "brow_shape", Object.keys(F.browShapes), pose.browS)] : []),
    slider("Eye open", () => pose.eyeOpen, v => { o().eyeOpen = v; LIVE.eyeOverride = null; }, 0, 100),
    ...(F.lidMode === "swap" ? [el("div", { class: "muted tiny" }, "Swap lids: the pose's lids show as drawn. Eye open below 50 shows 'closed' (a blink is 25).")] : []),
    ...(() => {
      const linked = !pose.brow || Array.isArray(pose.brow);
      const together = el("label", {}, el("input", { type: "checkbox", checked: linked, onchange: ev => {
        const l = pairOf(pose.brow, "left");
        o().brow = ev.target.checked ? [...l] : { left: [...l], right: [...pairOf(pose.brow, "right")] };
        dirty(); buildRight();
      } }), "Brows move together");
      const note = el("div", { class: "muted tiny" }, "Tilt is tenths of a degree (140 = 14°), mirrored on the right brow, so the same number is the same expression.");
      if (linked) return [together,
        slider("Brow y", () => pairOf(pose.brow, "left")[0], v => { o().brow = [v, pairOf(pose.brow, "left")[1]]; pose.brow = o().brow; }, -30, 30),
        slider("Brow tilt", () => pairOf(pose.brow, "left")[1], v => { o().brow = [pairOf(pose.brow, "left")[0], v]; pose.brow = o().brow; }, -300, 300), note];
      const edit = (side, i, v) => { const b = { left: [...pairOf(pose.brow, "left")], right: [...pairOf(pose.brow, "right")] }; b[side][i] = v; o().brow = b; pose.brow = b; };
      const one = (side, name) => [
        slider(`${name} brow y`, () => pairOf(pose.brow, side)[0], v => edit(side, 0, v), -30, 30),
        slider(`${name} brow tilt`, () => pairOf(pose.brow, side)[1], v => edit(side, 1, v), -300, 300)];
      return [together, ...one("left", "Left"), ...one("right", "Right"), note];
    })(),
    (() => {
      // where this pose's eyes look, each its own if it wants; saved with the face
      const linked = !pose.look || Array.isArray(pose.look);
      const box = el("div", { class: "sub" });
      const set = v => { o().look = v; pose.look = v; };
      box.append(el("div", { class: "row" }, el("span", { class: "muted" }, "Eyes look"),
        el("button", { class: "small", title: "Each eye toward the middle", onclick: () => { set({ left: [70, 0], right: [-70, 0] }); dirty(); buildRight(); } }, "cross-eyed"),
        el("button", { class: "small", title: "Straight ahead", onclick: () => { delete o().look; dirty(); buildRight(); } }, "center")),
        el("label", {}, el("input", { type: "checkbox", checked: linked, onchange: ev => {
          const l = pairOf(pose.look, "left");
          set(ev.target.checked ? [...l] : { left: [...l], right: [...pairOf(pose.look, "right")] });
          dirty(); buildRight();
        } }), "Both eyes together"));
      if (linked) box.append(
        slider("Look x", () => pairOf(pose.look, "left")[0], v => set([v, pairOf(pose.look, "left")[1]]), -100, 100),
        slider("Look y", () => pairOf(pose.look, "left")[1], v => set([pairOf(pose.look, "left")[0], v]), -100, 100));
      else {
        const edit = (side, i, v) => { const b = { left: [...pairOf(pose.look, "left")], right: [...pairOf(pose.look, "right")] }; b[side][i] = v; set(b); };
        for (const [side, name] of [["left", "Left"], ["right", "Right"]]) box.append(
          slider(`${name} eye x`, () => pairOf(pose.look, side)[0], v => edit(side, 0, v), -100, 100),
          slider(`${name} eye y`, () => pairOf(pose.look, side)[1], v => edit(side, 1, v), -100, 100));
      }
      box.append(el("div", { class: "muted tiny" }, "Sides are screen sides. This adds to wherever the gaze already is."));
      return box;
    })(),
    (() => {
      // a whole-face swap (the clown): this pose's own backdrop, or the face's
      const sel = el("select", { onchange: ev => { if (ev.target.value) o().base = ev.target.value; else delete o().base; dirty(); buildRight(); } },
        el("option", { value: "" }, "(the face's base)"), ...FILES.filter(n => /base/i.test(n)).map(n => el("option", { value: n }, n)));
      sel.value = pose.base || "";
      return el("label", {}, el("span", {}, "Base"), sel);
    })(),
    (() => {
      // the hair over the face for this pose: the face's, another drawing, or none
      const sel = el("select", { onchange: ev => { const v = ev.target.value; if (v === "@face") delete o().overlay; else o().overlay = v === "@none" ? "" : v; dirty(); buildRight(); } },
        el("option", { value: "@face" }, "(the face's hair)"), el("option", { value: "@none" }, "(none)"),
        ...FILES.filter(n => /hair|overlay/i.test(n)).map(n => el("option", { value: n }, n)));
      sel.value = pose.overlay === undefined ? "@face" : (pose.overlay === "" ? "@none" : pose.overlay);
      return el("label", {}, el("span", {}, "Hair (over)"), sel);
    })(),
    (() => {
      // tick as many as the pose wants; one is stored as a name, several as a list
      const names = Object.keys(F.decorators), on = pose.decs || [];
      const list = el("div", { class: "list" });
      for (const k of names) {
        const img = F.decorators[k].image;
        list.append(el("label", {}, el("input", { type: "checkbox", checked: on.includes(k), onchange: ev => {
          const now = new Set(pose.decs || []); ev.target.checked ? now.add(k) : now.delete(k);
          const picked = names.filter(x => now.has(x));
          o().decorator = picked.length > 1 ? picked : (picked[0] || "");
          DEC_SCROLL = list.scrollTop; dirty(); buildRight();
        } }), ...(img && FILES.includes(img) ? [el("img", { class: "thumb", alt: "", src: url(img) })] : []), k));
      }
      // stays open across the rebuild each tick causes, so several can be ticked in a row
      const drop = el("details", { class: "multi", ontoggle: ev => { DEC_OPEN = ev.target.open; } },
        el("summary", { title: on.join(", ") || "none" }, on.length ? `${on.length}: ${on.join(", ")}` : (names.length ? "none" : "none drawn yet")), list);
      if (DEC_OPEN) drop.open = true;
      requestAnimationFrame(() => { list.scrollTop = DEC_SCROLL; });
      return el("div", { class: "row" }, el("span", { class: "muted", style: "min-width:84px" }, "Decorators"), drop);
    })(),
    pose.decoratorMissing ? el("div", { class: "w tiny" }, `wants decorator "${pose.decoratorMissing}", which this face has not drawn`) : "",
    (() => {
      // what this pose does while it holds; saved with the face
      const tw = pose.motion && pose.motion.twitch;
      const box = el("div", { class: "sub" });
      box.append(el("label", {}, el("input", { type: "checkbox", checked: !!tw, onchange: ev => {
        const m = { ...(o().motion || {}) };
        if (ev.target.checked) m.twitch = { eye: "right", lid: F.upper.closed ? "closed" : (Object.keys(F.upper)[0] || "closed"), every: [2500, 6000], flutters: 3 };
        else delete m.twitch;
        if (Object.keys(m).length) o().motion = m; else delete o().motion;
        dirty(); buildRight();
      } }), "Eye twitch while this pose holds"));
      if (tw) {
        const edit = fn => { const m = o(); m.motion = JSON.parse(JSON.stringify(pose.motion)); fn(m.motion.twitch); pose.motion = m.motion; dirty(); };
        const sel = (label, value, opts, set) => { const s = el("select", { onchange: ev => edit(t => set(t, ev.target.value)) }, ...opts.map(([v, txt]) => el("option", { value: v }, txt))); s.value = value; return el("label", {}, el("span", {}, label), s); };
        box.append(sel("Eye", tw.eye, [["right", "right"], ["left", "left"], ["both", "both"]], (t, v) => t.eye = v),
          sel("Flicks to", tw.lid, Object.keys(F.upper).map(k => [k, k]), (t, v) => t.lid = v),
          pair("Pause (ms)", () => tw.every, v => edit(t => t.every = v)),
          num("Flicks", () => tw.flutters, v => edit(t => t.flutters = clamp(v, 1, 10))),
          el("div", { class: "muted tiny" }, "Shortest and longest pause between twitches. Each flick lasts 70 ms."));
      }
      return box;
    })(),
    (() => {
      // a mouth otherwise only moves while talking: this is what lets a sleeping one breathe
      const cycle = pose.motion && pose.motion.mouth_cycle;
      const box = el("div", { class: "sub" });
      const save = v => {
        const m = { ...(o().motion || pose.motion || {}) };
        if (v) m.mouth_cycle = v; else delete m.mouth_cycle;
        if (Object.keys(m).length) o().motion = m; else delete o().motion;
        pose.motion = o().motion;
      };
      box.append(el("label", {}, el("input", { type: "checkbox", checked: !!cycle, onchange: ev => { save(ev.target.checked ? 3000 : 0); dirty(); buildRight(); } }),
        "Mouth keeps moving while this pose holds"));
      if (cycle) box.append(num("Open and close (ms)", () => cycle, v => save(clamp(Math.round(v) || 300, 300, 20000)), 100));
      return box;
    })(),
    (() => {
      // an eye roll, over the top, once as the pose starts
      const roll = pose.motion && pose.motion.roll;
      const box = el("div", { class: "sub" });
      const save = v => {
        const m = { ...(o().motion || pose.motion || {}) };
        if (v) m.roll = v; else delete m.roll;
        if (Object.keys(m).length) o().motion = m; else delete o().motion;
        pose.motion = o().motion;
      };
      box.append(el("div", { class: "row" }, el("label", {}, el("input", { type: "checkbox", checked: !!roll, onchange: ev => { save(ev.target.checked ? 1200 : 0); LIVE.rollT0 = performance.now(); dirty(); buildRight(); } }),
        "Roll the eyes when this pose starts"),
        ...(roll ? [el("button", { class: "small", onclick: () => { LIVE.rollT0 = performance.now(); } }, "again")] : [])));
      if (roll) box.append(num("Whole roll (ms)", () => roll, v => save(clamp(Math.round(v) || 300, 300, 5000)), 100));
      return box;
    })(),
    (() => {
      // this pose's color on the rails; saved with the face
      const L = pose.lights;
      const box = el("div", { class: "sub" });
      box.append(el("label", {}, el("input", { type: "checkbox", checked: !!L, onchange: ev => {
        if (ev.target.checked) o().lights = { color: "#ff4fa0", brightness: 40 };
        else delete o().lights;
        dirty(); buildRight();
      } }), "Rail lights while this pose holds"));
      if (L) {
        const edit = fn => { const m = o(); m.lights = { ...pose.lights }; fn(m.lights); pose.lights = m.lights; dirty(); };
        const bright = v => clamp(Math.round(v) || 0, 0, 100);
        const slide = el("input", { type: "range", min: 0, max: 100, value: L.brightness ?? 40, oninput: ev => edit(l => l.brightness = bright(ev.target.value)) });
        const pulsing = !!L.pulse;
        // each LED its own color, below: the one color a pose used to have is what they share most
        box.append(el("label", {}, el("span", {}, "Brightness"), slide),
          el("label", {}, el("input", { type: "checkbox", checked: pulsing, onchange: ev => {
            edit(l => { if (ev.target.checked) l.pulse = 2000; else delete l.pulse; });
            buildRight();
          } }), "Pulse"),
          ...(pulsing ? [num("One breath (ms)", () => L.pulse, v => edit(l => l.pulse = clamp(Math.round(v) || 300, 300, 10000)), 100)] : []),
          el("div", { class: "muted tiny" }, "LEDs mix color differently from a screen, so light them on the robot to judge it."),
          ledMap(L, edit));
      }
      return box;
    })()));

  const tog = (key, label) => el("label", {}, el("input", { type: "checkbox", checked: LIVE[key], onchange: ev => { LIVE[key] = ev.target.checked; LIVE.nextIdle = 0; buildRight(); } }), label);
  R.append(el("section", {}, el("h2", {}, "Motion preview"),
    el("div", { class: "muted tiny" }, "Only changes what you're watching here. None of this is saved with the face."),
    el("div", { class: "row" }, tog("blink", "blink"), tog("talk", "talk"), tog("breath", "breathe"), tog("idle", "glance"), tog("mouse", "eyes follow mouse"), tog("pulse", "pulse"), tog("twitchOn", "twitch")),
    el("div", { class: "muted tiny" }, "Blink closes to weight 25, not 0, for 200 ms every 5.2–5.7 s. Talk flips every 180 ms between 40–80 and 0–20."),
    el("label", {}, el("span", {}, "Hold eye open"), el("input", { type: "range", min: 0, max: 100, id: "eyeHold", value: LIVE.eyeOverride ?? pose.eyeOpen,
      oninput: ev => LIVE.eyeOverride = Number(ev.target.value) }), el("button", { class: "small", onclick: () => { LIVE.eyeOverride = null; buildRight(); } }, "pose")),
    el("label", {}, el("span", {}, "Mouth weight"), el("input", { type: "range", min: 0, max: 100, id: "mouthW", value: LIVE.mouthWeight,
      oninput: ev => { LIVE.talk = false; LIVE.mouthWeight = Number(ev.target.value); } })),
    el("label", {}, el("span", {}, "Gaze x"), el("input", { type: "range", min: -100, max: 100, value: LIVE.gaze[0], oninput: ev => { LIVE.idle = false; LIVE.gaze[0] = Number(ev.target.value); } })),
    el("label", {}, el("span", {}, "Gaze y"), el("input", { type: "range", min: -100, max: 100, value: LIVE.gaze[1], oninput: ev => { LIVE.idle = false; LIVE.gaze[1] = Number(ev.target.value); } })),
    el("div", { id: "liveInfo", class: "muted tiny" })));
  R.append(buildupsPanel(F));
  R.append(robotPanel(pose));
  // folded, the title still says how many: a problem isn't out of sight
  R.append(el("section", {}, el("h2", {}, "Checks", el("span", { id: "checksCount", class: "count" })), el("div", { id: "checks" })));
  refreshChecks();
}
function syncSliders() { const m = $("#mouthW"); if (m) m.value = LIVE.mouthWeight; }

// ----------------------------------------------------------------- checks
function refreshChecks() {
  const box = $("#checks"); if (!box || !DOC) return;
  const F = resolve(), out = [];
  const add = (cls, msg) => out.push([cls, msg]);
  const used = new Set();
  const chk = (name, what) => { if (!name) return; used.add(name); if (!FILES.includes(name)) add("b", `${what}: ${name} is missing`); };
  const chkS = (v, what) => { if (perSide(v)) { for (const sd of SIDES) v[sd] ? chk(v[sd], `${what} ${sd}`) : add("w", `${what}: no ${sd} image`); } else chk(v, what); };
  chk(F.base, "base"); chk(F.overlay, "hair (over)"); chkS(F.sclera, "eye white"); chkS(F.iris, "iris"); chk(F.browL, "left brow"); chk(F.browR, "right brow");
  for (const [k, v] of Object.entries(F.browShapes)) chkS(v, `brow ${k}`);
  for (const [k, v] of Object.entries(F.upper)) chkS(v, `upper lid ${k}`);
  for (const [k, v] of Object.entries(F.lower)) chkS(v, `lower lid ${k}`);
  if (F.lidMode === "swap" && !F.upper.closed) add("w", "swap lids but no upper lid called 'closed': a blink has nothing to show");
  for (const [k, fr] of Object.entries(F.shapes)) fr.forEach((v, i) => chk(v, `mouth ${k}[${i}]`));
  for (const [k, s] of Object.entries(F.decorators)) chk(s.image, `decorator ${k}`);
  for (const [name, s] of Object.entries(DOC.touch || {})) {
    const problem = spotProblem(s);
    if (problem) add("w", `touch spot ${name}: ${problem}`);
    if (!F.emotions[s.pose]) add("w", `touch spot ${name} shows "${s.pose}", which this face doesn't have`);
    if (s.mirror && s.rect && Math.abs(s.rect[0] + s.rect[2] / 2 - SW / 2) < s.rect[2] / 2) add("w", `touch spot ${name} is mirrored but crosses the middle, so its two sides overlap`);
  }
  for (const [n, q] of Object.entries(F.emotions)) {
    const tw = q.motion && q.motion.twitch;
    if (tw && !F.upper[tw.lid]) add("w", `${n}'s twitch wants upper lid "${tw.lid}", which isn't drawn: it won't twitch`);
  }
  for (const [n, q] of Object.entries(F.emotions)) if (q.base) chk(q.base, `${n}'s base`);
  const b = size(F.base); if (b && (b.w !== SW || b.h !== SH)) add("w", `base is ${b.w}x${b.h}; the screen is ${SW}x${SH}`);
  const [sw, sh] = F.socket;
  for (const [k, lid] of F.lidMode === "swap" ? [] : Object.entries(F.upper)) {
    const v = sideOf(lid, "right") || sideOf(lid, "left"), s = size(v); if (!s) continue;
    if (s.h !== sh) add("w", `upper lid ${k} is ${s.h} px tall, the socket ${sh}: it travels its own height, so it ${s.h < sh ? "cannot fully shut the eye" : "moves faster than the socket"}`);
    const top = opaqueTop(v); if (top !== null && top < 0.9) add("w", `upper lid ${k}: only ${Math.round(top * 100)}% of its top row is opaque; a lid is an occluder (opaque from the top down to its edge)`);
  }
  const sc = size(sideOf(F.sclera, "right") || sideOf(F.sclera, "left")), ir = size(sideOf(F.iris, "right") || sideOf(F.iris, "left"));
  if (sc && (sc.w > sw || sc.h > sh)) add("w", `eye white ${sc.w}x${sc.h} is bigger than the socket ${sw}x${sh}; the socket clips it`);
  if (ir && sc && F.travel[0] === 0 && F.travel[1] === 0) add("w", "iris travel is 0: the eyes can't look around (set Iris travel by hand)");
  if (ir && sc && F.irisMask !== "sclera" && (ir.w > sc.w || ir.h > sc.h)) add("w", "the iris is bigger than the eye white and nothing masks it: it shows past the white (set Iris masked by: the eye white)");
  for (const [k, fr] of Object.entries(F.shapes)) {
    const reach = new Set(); for (let w = 0; w <= 80; w++) if (w <= 20 || w >= 40) reach.add(Math.trunc((w * (fr.length - 1) + 50) / 100));
    const dead = fr.map((_, i) => i).filter(i => !reach.has(i));
    if (dead.length) add("w", `mouth ${k}: frame ${dead.join(", ")} never shows in lip sync (it stops at weight 80)`);
    if (!fr.length) add("w", `mouth ${k} has no frames`);
  }
  if (Array.isArray((DOC.face || {}).layers) && F.layers.join() !== layerOrder(null, F.browsAbove, F.decorators).join())
    add("muted", "the layers are in this face's own order: it's drawn that way here and in previews, and sent with the face. A robot whose firmware doesn't read the list yet draws the usual order (it knows only brows over or under the eyes)");
  for (const [n, p] of Object.entries(F.emotions)) if (p.decoratorMissing) add("muted", `${n} asks for decorator "${p.decoratorMissing}" (not drawn; shows none)`);
  for (const name of used) if (name.replace(/\.png$/, "").length + 8 > HOME.max_asset_name) add("w", `${name}: long name; with a build prefix it may pass the ${HOME.max_asset_name}-character asset limit`);
  box.innerHTML = "";
  const real = out.filter(x => x[0] !== "muted"), count = $("#checksCount");
  if (count) { count.textContent = real.length || ""; count.className = "count" + (real.some(x => x[0] === "b") ? " b" : real.length ? " w" : ""); }
  if (!out.some(x => x[0] !== "muted")) box.append(el("div", { class: "g" }, "Nothing wrong that I can see."));
  for (const [c, m] of out) box.append(el("div", { class: c }, "• " + m));
}
const TOPROW = {};
function opaqueTop(name) {
  if (name in TOPROW) return TOPROW[name];
  const r = load(name); if (!r) return null;
  const c = document.createElement("canvas"); c.width = r.img.width; c.height = 1;
  const x = c.getContext("2d"); x.drawImage(r.img, 0, 0);
  const d = x.getImageData(0, 0, c.width, 1).data; let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++;
  return TOPROW[name] = n / c.width;
}

// ----------------------------------------------------------------- contact sheet
// every file the face names, loaded (or found missing) before a one-shot render
function preload(F) {
  const names = [F.base, F.overlay, F.browL, F.browR, ...Object.values(F.shapes).flat(), ...Object.values(F.decorators).map(d => d.image),
                 ...Object.values(F.emotions).flatMap(q => [q.base, q.overlay]),
                 ...[F.sclera, F.iris, ...Object.values(F.upper), ...Object.values(F.lower), ...Object.values(F.browShapes)].flatMap(allNames)].filter(Boolean);
  return Promise.all(names.map(n => new Promise(done => {
    if (load(n) || IMG[n].missing) return done();
    IMG[n].img.addEventListener("load", done, { once: true }); IMG[n].img.addEventListener("error", done, { once: true });
  })));
}
$("#sheetBtn").onclick = async () => {
  const body = $("#sheetBody"); body.innerHTML = "loading…";
  let F = resolve(); await preload(F); F = resolve(); body.innerHTML = "";
  for (const n of Object.keys(F.emotions)) {
    const c = el("canvas", { width: SW, height: SH });
    render(c.getContext("2d"), F, { pose: F.emotions[n], eyeWeight: F.emotions[n].eyeOpen, mouthWeight: 0, eyePos: [0, 0], mouthPos: [0, 0], mouthRot: 0, decRot: 150 });
    body.append(el("figure", {}, c, el("figcaption", {}, n)));
  }
  $("#sheet").classList.add("on");
};
$("#sheet").onclick = () => $("#sheet").classList.remove("on");
// Every pose as a picture, for showing someone. Into <face>/export, which a build ignores.
$("#exportBtn").onclick = async () => {
  const b = $("#exportBtn"), label = b.textContent;
  b.disabled = true; b.textContent = "Exporting…";
  try {
    let F = resolve(); await preload(F); F = resolve();
    const names = Object.keys(F.emotions), COLS = 5, CAP = 18, SCALE = 2;
    const rows = Math.ceil(names.length / COLS);
    const sheet = el("canvas", { width: COLS * SW * SCALE, height: rows * (SH * SCALE + CAP) });
    const sx = sheet.getContext("2d");
    sx.fillStyle = "#17130f"; sx.fillRect(0, 0, sheet.width, sheet.height);
    sx.imageSmoothingEnabled = false; sx.font = "14px system-ui"; sx.textBaseline = "top";
    const send = (canvas, name) => new Promise((done, fail) => canvas.toBlob(blob =>
      api(`/api/studio/file?dir=${encodeURIComponent(DIR + "/export")}&name=${encodeURIComponent(name)}`, { method: "POST", body: blob }).then(done, fail), "image/png"));
    for (const [i, n] of names.entries()) {
      const c = el("canvas", { width: SW * SCALE, height: SH * SCALE });
      const x = c.getContext("2d"), one = el("canvas", { width: SW, height: SH });
      render(one.getContext("2d"), F, { pose: F.emotions[n], eyeWeight: F.emotions[n].eyeOpen, mouthWeight: 0, eyePos: [0, 0], mouthPos: [0, 0], mouthRot: 0, decRot: 150 });
      x.imageSmoothingEnabled = false; x.drawImage(one, 0, 0, c.width, c.height);
      await send(c, n.replace(/[^A-Za-z0-9_.-]/g, "_") + ".png");
      const cx = (i % COLS) * SW * SCALE, cy = Math.floor(i / COLS) * (SH * SCALE + CAP);
      sx.drawImage(c, cx, cy + CAP);
      sx.fillStyle = "#eadfd2"; sx.fillText(n, cx + 4, cy + 2);
    }
    await send(sheet, "_all_poses.png");
    log(`Exported ${names.length} poses and a sheet to ${DIR}/export.`);
    b.textContent = `Saved ${names.length} to export/`;
    setTimeout(() => { b.textContent = label; }, 3000);
  } catch (err) { b.textContent = label; throw err; }
  finally { b.disabled = false; }
};

// ----------------------------------------------------------------- .pxp import
let LAYERS = [];
const ROLES = ["skip", "base", "pose base", "hair", "pose hair", "sclera", "iris", "upper lid", "lower lid", "brow", "mouth", "decorator"];
function suggest(name, bb) {
  const n = name.toLowerCase();
  let m0;
  if ((m0 = n.match(/^base_(.+)$/)) || (m0 = n.match(/^(.+?)_?base$/))) return ["pose base", m0[1]];   // base_clown or clownBase
  if (/^(hair|overlay|fg)$/.test(n)) return ["hair", ""];
  if ((m0 = n.match(/^(?:hair|overlay)_(.+)$/)) || (m0 = n.match(/^(.+?)_?hair$/))) return ["pose hair", m0[1]];   // hair_clown or clownHair
  if (/^base/.test(n)) return ["base", ""];
  if (/eye_?white|sclera/.test(n)) return ["sclera", ""];
  if (/iris|pupil/.test(n)) return ["iris", ""];
  let m;
  if ((m = n.match(/^(?:lower|low)_(.+?)(?:_[lr])?$/))) return ["lower lid", m[1]];
  if ((m = n.match(/^lid_(.+?)(?:_[lr])?$/))) return ["upper lid", { sad: "angle_up", angry: "angle_down", openwide: "wide" }[m[1]] || m[1]];
  if ((m = n.match(/^brow(?:_(.+?))?(?:_[lr])?$/))) return ["brow", m[1] && !/^[lr]$/.test(m[1]) ? m[1] : "neutral"];
  if ((m = n.match(/^mouth_([a-z]+)_(\d+)$/))) return ["mouth", `${{ o: "open", f: "frown", n: "neutral", s: "smile", k: "kiss", sl: "sleep", l: "laugh" }[m[1]] || m[1]}/${m[2]}`];
  if ((m = n.match(/^dec_(.+?)(?:_[lr])?$/))) return ["decorator", { anger: "angry", exclamation: "exclaim", ques: "question" }[m[1]] || m[1]];
  return ["skip", ""];
}
// The log is in the Import layers panel; its last line is also said in the bar, where a folded panel can't hide it.
const log = msg => { $("#log").textContent += msg + "\n"; $("#log").scrollTop = 1e9; $("#studioSaid").textContent = $("#studioSaid").title = msg; };
let LAYERS_READ = 0;
$("#pxpLoad").onclick = async () => {
  const path = $("#pxpSel").value; if (!path) return;
  $("#pxpTable").textContent = "reading…";
  try { LAYERS = await api(`/api/studio/pxp?path=${encodeURIComponent(path)}&v=${Date.now()}`); LAYERS_READ = Date.now(); }
  catch (e) { $("#pxpTable").textContent = e.message; return; }
  const t = el("table");
  for (const L of LAYERS) {
    // the side comes from where the art sits on the screen, never the name
    L.side = L.bbox ? ((L.bbox[0] + L.bbox[2]) / 2 < SW / 2 ? "left" : "right") : "";
    const [role, target] = suggest(L.name, L.bbox);
    L.role = L.bbox ? role : "skip"; L.target = target;
    const rs = el("select", { onchange: ev => { L.role = ev.target.value; } }, ...ROLES.map(r => el("option", { value: r }, r))); rs.value = L.role;
    const tg = el("input", { type: "text", value: target, placeholder: "variant / shape/frame / name", onchange: ev => L.target = ev.target.value.trim() });
    const ck = el("input", { type: "checkbox", checked: L.role !== "skip" && !!L.bbox, onchange: ev => L.on = ev.target.checked }); L.on = ck.checked;
    t.append(el("tr", {}, el("td", {}, ck), el("td", {}, L.name), el("td", { class: "muted tiny" }, L.bbox ? `${L.bbox[2] - L.bbox[0]}x${L.bbox[3] - L.bbox[1]}, ${L.side}` : "empty"), el("td", {}, rs), el("td", {}, tg)));
  }
  // parts there is only one of: tick the first visible candidate, untick the rest
  for (const key of ["base", ...["sclera", "iris"].flatMap(r => SIDES.map(sd => r + "/" + sd))]) {
    const [role, side] = key.split("/");
    const c = LAYERS.filter(L => L.role === role && L.bbox && (!side || L.side === side));
    const keep = c.find(L => L.visible) || c[0];
    for (const L of c) if (L !== keep) { L.on = false; t.querySelectorAll("tr")[LAYERS.indexOf(L)].querySelector("input").checked = false; }
  }
  $("#pxpTable").innerHTML = ""; $("#pxpTable").append(t);
};
function layerData(L) {
  return new Promise((ok, bad) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement("canvas"); c.width = SW; c.height = SH; const x = c.getContext("2d"); x.drawImage(img, 0, 0); ok(x.getImageData(0, 0, SW, SH)); };
    // the read's stamp in the address: a browser keeps a picture by its address for as long as the page is
    // open, and the same path and index is another picture once the .pxp has been uploaded again
    img.onerror = bad; img.src = `/studio/pxp-layer?path=${encodeURIComponent($("#pxpSel").value)}&i=${L.i}&v=${LAYERS_READ}`;
  });
}
// smallest span [start, start+len) holding [a, b) that the firmware would centre on `centre`:
// start = outerStart + trunc((outerLen - len) / 2), the LVGL centring, solved for len
function centredSpan(a, b, outerStart, outerLen) {
  for (let len = Math.max(1, b - a); len < 2000; len++) {
    const s = outerStart + centred(outerLen, len);
    if (s <= a && s + len >= b) return [s, len];
  }
  return [a, b - a];
}
function crop(data, x, y, w, h) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const t = document.createElement("canvas"); t.width = SW; t.height = SH; t.getContext("2d").putImageData(data, 0, 0);
  c.getContext("2d").drawImage(t, -x, -y);
  return c;
}
async function upload(canvas, name) {
  const blob = await new Promise(ok => canvas.toBlob(ok, "image/png"));
  await api(`/api/studio/file?dir=${encodeURIComponent(DIR)}&name=${encodeURIComponent(name)}`, { method: "POST", body: blob });
  if (!FILES.includes(name)) FILES.push(name);
}
const fileName = L => L.name.toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "") + ".png";
$("#pxpImport").onclick = async () => {
  if (!DIR) return alert("Open or create a face folder first.");
  const order = ["base", "pose base", "hair", "pose hair", "sclera", "iris", "lower lid", "upper lid", "brow", "mouth", "decorator"];
  const todo = LAYERS.filter(L => L.on && L.role !== "skip" && L.bbox).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  if (!todo.length) return;
  $("#log").textContent = "";
  let F = resolve(), baseData = null;
  const f = DOC.face = DOC.face || {};
  const e = sect("eyes"), mo = sect("mouths"), br = sect("brows"), dec = sect("decorators");
  mo.shapes = mo.shapes || {};
  const U = (ls) => ls.reduce((a, L) => [Math.min(a[0], L.bbox[0]), Math.min(a[1], L.bbox[1]), Math.max(a[2], L.bbox[2]), Math.max(a[3], L.bbox[3])], [SW, SH, 0, 0]);
  const eyeRoles = ["sclera", "iris", "upper lid", "lower lid"];
  const eyeLayers = todo.filter(L => eyeRoles.includes(L.role));
  const sides = SIDES.filter(sd => eyeLayers.some(L => L.side === sd));
  const rig = sides.length === 2;                       // both eyes drawn: no mirroring
  const swap = $("#optSwap").checked && eyeLayers.some(L => L.role === "upper lid" && L.target === "closed");
  // each eye's anchor (its eye white's centre) and one socket that holds every eye layer of
  // either side, brows left out: a socket reaching the brows would carry them into a blink
  if (eyeLayers.length && $("#optEyePlace").checked) {
    let sw = 0, sh = 0;
    for (const sd of sides) {
      const mine = eyeLayers.filter(L => L.side === sd);
      const ref = (mine.find(L => L.role === "sclera") || mine[0]).bbox;
      const cx = Math.round((ref[0] + ref[2]) / 2) - SW / 2, cy = Math.round((ref[1] + ref[3]) / 2) - SH / 2;
      e[sd + "_pos"] = [cx, cy];
      const u = U(mine);
      sw = Math.max(sw, centredSpan(u[0], u[2], cx, SW)[1]); sh = Math.max(sh, centredSpan(u[1], u[3], cy, SH)[1]);
      log(`${sd} eye at [${cx}, ${cy}]`);
    }
    if (!rig) { f.drawn_eye = sides[0]; const o = sides[0] === "left" ? "right" : "left"; e[o + "_pos"] = [-e[sides[0] + "_pos"][0], e[sides[0] + "_pos"][1]]; }
    e.socket_size = [sw, sh];
    log(`socket ${sw}x${sh} holds every eye layer of either side`);
  }
  if (rig) { f.mirror_eyes = false; log("both eyes drawn: no mirroring"); }
  if (swap) { f.lid_mode = "swap"; log("lids swap per pose; a blink shows 'closed'"); }
  F = resolve();
  const sockRect = sd => { const [sw, sh] = F.socket, p = sd === "left" ? F.lpos : F.rpos; return [centred(SW, sw) + p[0], centred(SH, sh) + p[1], sw, sh]; };
  const put = (obj, key, sd, name) => rig ? setSide(obj, key, sd, name) : (obj[key] = name);
  // brows: each side's anchor from its neutral brow; every shape cropped around it, so it lands where drawn
  const browLayers = todo.filter(L => L.role === "brow");
  const browAnchor = {};
  for (const sd of SIDES) {
    const mine = browLayers.filter(L => L.side === sd);
    const ref = (mine.find(L => (L.target || "neutral") === "neutral") || mine[0]);
    if (ref) browAnchor[sd] = [Math.round((ref.bbox[0] + ref.bbox[2]) / 2) - SW / 2, Math.round((ref.bbox[1] + ref.bbox[3]) / 2) - SH / 2];
  }
  const shapesUsed = new Set(browLayers.map(L => L.target || "neutral"));
  const browShapes = shapesUsed.size > 1 || [...shapesUsed].some(x => x !== "neutral");
  if (browLayers.length) {
    for (const sd of SIDES) if (browAnchor[sd]) br[sd + "_pos"] = browAnchor[sd];
    const socks = sides.map(sockRect);
    if (browLayers.some(L => socks.some(([x, y, w, h]) => L.bbox[0] < x + w && L.bbox[2] > x && L.bbox[1] < y + h && L.bbox[3] > y))) {
      f.brows_above_eyes = true; log("a brow reaches into an eye socket: brows go above the eyes");
    }
  }
  const mouthLayers = todo.filter(L => L.role === "mouth");
  if (mouthLayers.length && $("#optMouthAnchor").checked && !Object.values(mo.shapes).some(fr => fr.length)) {
    const bb = U(mouthLayers);
    mo.pos = [Math.round((bb[0] + bb[2]) / 2) - SW / 2, Math.round((bb[1] + bb[3]) / 2) - SH / 2];
    log(`mouth anchor set from the art: [${mo.pos}]`);
  }
  let irisBig = false;
  for (const L of todo) {
    try {
      const data = await layerData(L), [x0, y0, x1, y1] = L.bbox, name = fileName(L);
      F = resolve();
      const sd = L.side;
      if (L.role === "base") {
        await upload(crop(data, 0, 0, SW, SH), name); f.base = name; baseData = data;
        log(`base ← ${L.name}`);
      } else if (L.role === "hair") {
        await upload(crop(data, 0, 0, SW, SH), name); f.overlay = name;
        log(`hair (over) ← ${L.name}: drawn above the rig, under the decorators`);
      } else if (L.role === "pose hair") {
        await upload(crop(data, 0, 0, SW, SH), name);
        log(`extra hair ${name} ← ${L.name}: pick it as a pose's Hair (over) in the pose editor`);
      } else if (L.role === "pose base") {
        await upload(crop(data, 0, 0, SW, SH), name);
        log(`extra base ${name} ← ${L.name}: pick it as a pose's Base in the pose editor`);
      } else if (L.role === "sclera") {
        // the whole socket: lands exactly where drawn, and is the iris's mask
        const [sx, sy, sw, sh] = sockRect(sd);
        await upload(crop(data, sx, sy, sw, sh), name); put(e, "sclera", sd, name);
        L.box = [x1 - x0, y1 - y0];
        log(`eye white ${sd} ← ${L.name}`);
      } else if (L.role === "iris") {
        const [sx, sy, sw, sh] = sockRect(sd);
        // just what's drawn: the rig rests it in the middle of the eye white, wherever it was drawn,
        // and works out how far it goes from the two drawings (Iris travel, unless set by hand)
        const w = x1 - x0, h = y1 - y0;
        await upload(crop(data, x0, y0, w, h), name); put(e, "iris", sd, name);
        const white = todo.find(o => o.role === "sclera" && o.side === sd);
        if (white && (x1 - x0 > white.bbox[2] - white.bbox[0] || y1 - y0 > white.bbox[3] - white.bbox[1])) irisBig = true;
        log(`iris ${sd} ← ${L.name}: ${w}x${h}, resting in the middle of the eye white`);
      } else if (L.role === "lower lid" || (L.role === "upper lid" && swap)) {
        // swap lids are cut to the whole socket: top- or bottom-aligned, either way exactly where drawn
        const [sx, sy, sw, sh] = sockRect(sd);
        if (L.role === "lower lid" && !swap) {
          const [cx, w] = centredSpan(x0, x1, sx, sw), top = Math.min(y0, sy + sh - 1);
          await upload(crop(data, cx, top, w, sy + sh - top), name);
        } else await upload(crop(data, sx, sy, sw, sh), name);
        const key = L.role === "lower lid" ? "lids_lower" : "lids_upper";
        e[key] = e[key] || {};
        put(e[key], L.target || (key === "lids_lower" ? "neutral" : "open"), sd, name);
        log(`${L.role} ${L.target} ${sd} ← ${L.name}`);
      } else if (L.role === "upper lid") {
        const [sx, sy, sw, sh] = sockRect(sd);
        let shift = 0;
        if ($("#optSlide").checked) shift = Math.max(0, (sy + sh) - y1);
        const c = crop(data, sx, sy - shift, sw, sh), x = c.getContext("2d");
        if ($("#optFill").checked) fillAbove(x, sw, sh, sx, sy - shift, baseData || await baseImageData());
        await upload(c, name);
        e.lids_upper = e.lids_upper || {};
        put(e.lids_upper, L.target || "open", sd, name);
        log(`upper lid ${L.target} ${sd} ← ${L.name}` + (shift ? `, slid down ${shift} px: as drawn at eyeOpen ${Math.round(shift / sh * 100)}` : ""));
      } else if (L.role === "brow") {
        const a = browAnchor[sd] || [Math.round((x0 + x1) / 2) - SW / 2, Math.round((y0 + y1) / 2) - SH / 2];
        const [cx, w] = centredSpan(x0, x1, a[0], SW), [cy, h] = centredSpan(y0, y1, a[1], SH);
        await upload(crop(data, cx, cy, w, h), name);
        const shape = L.target || "neutral";
        if (browShapes) { br.shapes = br.shapes || {}; br.shapes[shape] = br.shapes[shape] || {}; br.shapes[shape][sd] = name; }
        else br[sd] = name;
        log(`brow ${shape} ${sd} ← ${L.name}: ${w}x${h}`);
      } else if (L.role === "mouth") {
        const [shape, fr] = (L.target || "neutral/0").split("/");
        const mp = (resolve()).mpos;
        const [cx, w] = centredSpan(x0, x1, mp[0] + 0, SW), [cy, h] = centredSpan(y0, y1, mp[1] + 0, SH);
        await upload(crop(data, cx, cy, w, h), name);
        const list = mo.shapes[shape] = mo.shapes[shape] || [];
        list[Number(fr) || 0] = name;
        for (let i = 0; i < list.length; i++) if (!list[i]) list[i] = name;   // no holes in the frame list
        log(`mouth ${shape}[${fr}] ← ${L.name}: ${w}x${h}`);
      } else if (L.role === "decorator") {
        const w = x1 - x0, h = y1 - y0, key = L.target || L.name;
        await upload(crop(data, x0, y0, w, h), name);
        const spec = dec[key] = dec[key] || { anchor: "face" };
        spec.image = name;
        const a = decAnchor(resolve(), spec);
        spec.offset = [x0 - centred(SW, w) - a[0], y0 - centred(SH, h) - a[1]];
        log(`decorator ${key} ← ${L.name}: ${w}x${h}, offset [${spec.offset}] from ${spec.anchor}` + (spec.animate === "pulse" ? " (pulse tilts it 15–20°)" : ""));
      }
    } catch (err) { log(`${L.name}: failed: ${err.message || err}`); }
  }
  if ($("#optMask").checked && (irisBig || rig)) { f.iris_mask = "sclera"; log("the iris is masked by the eye white"); }
  STAMP = Date.now(); for (const k in IMG) delete IMG[k]; for (const k in TOPROW) delete TOPROW[k];
  FILES.sort(); dirty(); buildAll();
  log("Done. Check it in the Layers panel under the face, then Save.");
};
// mouth anchor is relative to the screen centre; centredSpan wants the outer box: a box of SW centred on the anchor
// (centred(SW, w) + anchor) is exactly how the firmware places a mouth frame of width w.
function fillAbove(x, w, h, ox, oy, base) {
  const img = x.getImageData(0, 0, w, h), d = img.data;
  for (let cx = 0; cx < w; cx++) {
    let edge = -1;
    for (let cy = 0; cy < h; cy++) if (d[(cy * w + cx) * 4 + 3] >= 128) { edge = cy; break; }
    for (let cy = 0; cy < edge; cy++) {
      const i = (cy * w + cx) * 4, sx = ox + cx, sy = oy + cy;
      if (base && sx >= 0 && sy >= 0 && sx < SW && sy < SH) {
        const j = (sy * SW + sx) * 4;
        d[i] = base.data[j]; d[i + 1] = base.data[j + 1]; d[i + 2] = base.data[j + 2]; d[i + 3] = 255;
      } else { const [r, g, b] = hexRGB(resolve().background); d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; }
    }
  }
  x.putImageData(img, 0, 0);
}
function hexRGB(h) { const c = h.replace("#", ""); return [0, 2, 4].map(i => parseInt(c.substr(i, 2), 16)); }
async function baseImageData() {
  const b = sprite(resolve().base); if (!b) return null;
  const c = document.createElement("canvas"); c.width = SW; c.height = SH; const x = c.getContext("2d");
  x.drawImage(b, centred(SW, b.width), centred(SH, b.height)); return x.getImageData(0, 0, SW, SH);
}

// ----------------------------------------------------------------- folders, save
function buildAll() { buildLeft(); buildRight(); settle("stage"); }
// The Layers panel is the face's order: the top of the list is drawn on top, and a row is dragged (or
// stepped with its arrows) to where it should sit. The tick beside a row only hides it here.
function setLayers(order) {
  const f = DOC.face = DOC.face || {};
  f.layers = order;
  // the one piece of the order every firmware already knows: kept saying the same thing as the list
  f.brows_above_eyes = order.indexOf("brows") > order.indexOf("eyes");
  dirty(); buildAll();
}
let LAYER_DRAG = null;
function buildInspector() {
  const box = $("#inspector"); if (!box) return;
  box.innerHTML = "";
  const tog = (obj, key, label) => el("label", {}, el("input", { type: "checkbox", checked: obj[key], onchange: ev => { obj[key] = ev.target.checked; } }), label);
  const F = DOC && resolve();
  if (F) {
    const top = [...F.layers].reverse();           // as listed: the top layer first
    const land = (moved, onto, after) => {         // `moved` dropped just above or below `onto`, in list terms
      const rest = top.filter(t => t !== moved);
      rest.splice(rest.indexOf(onto) + (after ? 1 : 0), 0, moved);
      setLayers(rest.reverse());
    };
    const step = (t, by) => { const i = top.indexOf(t) + by; if (i >= 0 && i < top.length) land(t, top[i], by > 0); };
    const SHOWN_BY = { brows: "brows", mouth: "mouth", hair: "hair", decorators: "decorator" };
    const alone = SIDES.filter(sd => F.layers.includes("brow:" + sd));
    const list = el("div", { class: "layerList" });
    for (const t of top) {
      const dn = t.startsWith("dec:") ? t.slice(4) : null, img = dn && F.decorators[dn].image;
      const row = el("div", { class: "layerRow", draggable: "true", title: "Drag to where it should sit" },
        el("span", { class: "grip" }, "⠿"),
        SHOWN_BY[t] ? el("input", { type: "checkbox", checked: SHOW[SHOWN_BY[t]], title: "Show it here (the face is saved the same either way)",
                                    onchange: ev => { SHOW[SHOWN_BY[t]] = ev.target.checked; } }) : el("span", { class: "noTick" }),
        ...(img && FILES.includes(img) ? [el("img", { class: "thumb", alt: "", src: url(img) })] : []),
        el("span", { class: "name" }, dn || LAYER_NAMES[t]),
        ...(t === "eyes" ? [el("span", { class: "inside" }, tog(SHOW, "sclera", "whites"), tog(SHOW, "iris", "iris"), tog(SHOW, "lower", "lower lid"), tog(SHOW, "upper", "upper lid"))] : []),
        ...(t === "decorators" && top.some(x => x.startsWith("dec:")) ? [el("span", { class: "muted", title: "The decorators that haven't been given a place of their own" }, "the rest")] : []),
        ...(dn ? [el("span", { class: "muted" }, "decorator")] : []),
        ...(t === "brows" && alone.length === 2 ? [el("span", { class: "muted", title: "Each brow has a place of its own, so nothing is drawn here" }, "both placed")] : []),
        el("span", { class: "spacer" }),
        // one brow over the hair, the other under: a brow is given its own place, just over the pair to start with
        ...(t === "brows" ? SIDES.filter(sd => !alone.includes(sd)).map(sd => el("button", { class: "small",
          title: `Give the ${sd} brow (screen ${sd}) a place of its own in the order`,
          onclick: () => { const o = [...F.layers]; o.splice(o.indexOf("brows") + 1, 0, "brow:" + sd); setLayers(o); } }, sd[0].toUpperCase() + " alone")) : []),
        ...(dn || t.startsWith("brow:") ? [el("button", { class: "small", title: dn ? "Back in with the other decorators" : "Back with the other brow",
          onclick: () => setLayers(F.layers.filter(x => x !== t)) }, "×")] : []),
        el("button", { class: "small", title: "Up: drawn over more", onclick: () => step(t, -1) }, "↑"),
        el("button", { class: "small", title: "Down: drawn under more", onclick: () => step(t, 1) }, "↓"));
      row.addEventListener("dragstart", ev => { LAYER_DRAG = t; ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", t); row.classList.add("dragging"); });
      row.addEventListener("dragend", () => { LAYER_DRAG = null; for (const r of list.children) r.classList.remove("dragging", "above", "below"); });
      row.addEventListener("dragover", ev => {
        if (!LAYER_DRAG || LAYER_DRAG === t) return;
        ev.preventDefault();
        const r = row.getBoundingClientRect(), after = ev.clientY > r.top + r.height / 2;
        row.classList.toggle("above", !after); row.classList.toggle("below", after);
      });
      row.addEventListener("dragleave", () => row.classList.remove("above", "below"));
      row.addEventListener("drop", ev => {
        if (!LAYER_DRAG || LAYER_DRAG === t) return;
        ev.preventDefault();
        const r = row.getBoundingClientRect();
        land(LAYER_DRAG, t, ev.clientY > r.top + r.height / 2);
      });
      list.append(row);
    }
    list.append(el("div", { class: "layerRow fixed" }, el("span", { class: "grip" }),
      el("input", { type: "checkbox", checked: SHOW.base, title: "Show it here", onchange: ev => { SHOW.base = ev.target.checked; } }),
      el("span", { class: "name" }, "base"), el("span", { class: "muted" }, "always underneath")));
    // a decorator is drawn with the others unless it's given a place of its own, just over them to start with
    const loose = Object.keys(F.decorators).filter(dn => !F.layers.includes("dec:" + dn));
    const place = el("select", { title: "Give one decorator its own place in the order: behind the hair, say",
      onchange: ev => { const o = [...F.layers]; o.splice(o.indexOf("decorators") + 1, 0, "dec:" + ev.target.value); setLayers(o); } },
      el("option", { value: "" }, "Place a decorator on its own…"), ...loose.map(dn => el("option", { value: dn }, dn)));
    box.append(list, el("div", { class: "row" },
      ...(loose.length ? [place] : []),
      ...(Array.isArray((DOC.face || {}).layers) ? [el("button", { class: "small", title: "Forget this order: back to the one every face starts with",
        onclick: () => { delete DOC.face.layers; dirty(); buildAll(); } }, "usual order")] : [])));
    box.append(el("div", { class: "muted" }, "The top of the list is drawn on top. The eyes are one layer: white, then iris" +
      (F.irisMask === "sclera" ? " (masked by the white)" : "") + ", lower lid, upper lid."));
  }
  box.append(el("div", { class: "row" }, tog(SHOW, "left", "left side"), tog(SHOW, "right", "right side"),
             el("span", { class: "muted" }, "|"), tog(INSPECT, "xray", "x-ray lids"), tog(INSPECT, "outlines", "outlines"),
             tog(INSPECT, "sweep", "sweep gaze to the edges")));
}
async function openFace(dir) {
  DIR = dir; localStorage.studioFace = dir;
  const r = await api(`/api/studio/face?dir=${encodeURIComponent(dir)}`);
  const fresh = !r.doc || !Object.keys(r.doc).length;
  DOC = fresh ? starterDoc(dir.split("/").pop()) : r.doc; FILES = r.files; SOUNDS = r.sounds || []; STAMP = Date.now(); FILE_STAMP = r.stamp || "";
  const own = HOME.pxps.find(p => p.startsWith(dir + "/") && !p.slice(dir.length + 1).includes("/"));
  if (own) $("#pxpSel").value = own;
  for (const k in IMG) delete IMG[k]; for (const k in TOPROW) delete TOPROW[k];
  $("#studioSaid").textContent = $("#studioSaid").title = "";
  if (fresh) setFolded("import layers", false);   // nothing drawn yet: the way to bring art in is open
  dirty(fresh); buildAll();
  historyStart(!fresh);
  if (fresh) log(`No face.yaml in ${dir} yet: started a new face. Import layers from the .pxp, then Save.`);
}
$("#faceSel").onchange = ev => { if (DIRTY && !confirm("Drop unsaved changes?")) { ev.target.value = DIR; return; } openFace(ev.target.value); };
$("#reload").onclick = () => { if (!DIRTY || confirm("Drop unsaved changes?")) openFace(DIR); };
// When the file was last read or written here, so a save can't quietly flatten someone else's edit.
let FILE_STAMP = "";
async function saveFace() {
  if (!DOC || !DIR) return false;
  const send = force => fetch(`/api/studio/save?dir=${encodeURIComponent(DIR)}&since=${FILE_STAMP}${force ? "&force=1" : ""}`, authed({ method: "POST", body: JSON.stringify(DOC) }));
  let r;
  try { r = await send(false); }
  catch (err) { banner("Can't reach Psycheion. Is it running?"); throw err; }
  if (r.status === 401) { NEEDS_TOKEN = true; banner(WANTS_TOKEN); return false; }
  if (r.status === 409 && (await r.clone().json()).changed) {
    if (!confirm("face.yaml changed on disk since this page opened it, and this page doesn't have those changes.\n\nOK saves this page over it (the file on disk is kept as a face.yaml.bak).\nCancel keeps both as they are, so you can copy what you want and press Reload.")) {
      log("Not saved: face.yaml changed on disk. Reload picks up the file, and drops what's unsaved on this page.");
      return false;
    }
    r = await send(true);
  }
  if (!r.ok) { const e = await r.json().catch(() => ({})); banner(`Psycheion said: ${e.detail || e.error || r.status}`); throw new Error(e.detail || e.error || r.status); }
  banner("");
  FILE_STAMP = (await r.json()).stamp || FILE_STAMP;
  HIST.now = JSON.stringify(DOC); HIST.saved = HIST.now;
  dirty(false); await refreshLists(); log("Saved face.yaml (the previous one is kept as face.yaml.bak-<time>).");
  const d = $("#dirty"); d.textContent = "saved"; setTimeout(() => { if (d.textContent === "saved") d.textContent = ""; }, 2000);
  return true;
}
$("#save").onclick = saveFace;
window.addEventListener("keydown", ev => {
  if (!shown()) return;                            // Ctrl+S on the console isn't a save here
  const ctrl = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
  // a box being typed in keeps its own undo for the text
  const typing = document.activeElement.matches("input[type=text], input[type=number]");
  if (ctrl && k === "s") { ev.preventDefault(); saveFace(); }
  else if (ctrl && !typing && k === "z") { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
  else if (ctrl && !typing && k === "y") { ev.preventDefault(); redo(); }
  else if (ev.key === "Escape") { $("#sheet").classList.remove("on"); closePicker(); }
});
async function newFace() {
  const rel = prompt("Name for the new face? It gets its own folder in Psycheion's faces.", "my-face");
  if (!rel) return;
  const dir = rel.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  // new=1: the server refuses a folder that already holds a face, so this can't blank one
  await api(`/api/studio/save?dir=${encodeURIComponent(dir)}&new=1`, { method: "POST", body: JSON.stringify(starterDoc(dir.split("/").pop())) });
  dirty(false);
  await home(dir);
  log(`Started ${dir}. Import layers from a .pxp below, then Save.`);
}
async function importZip() {
  if (DIRTY && !confirm("Drop unsaved changes?")) return;
  const pick = $("#pickZip");
  pick.value = "";
  pick.onchange = async () => {
    const f = pick.files[0]; if (!f) return;
    const guess = f.name.replace(/\.zip$/i, "").replace(/[^A-Za-z0-9_.\- ]+/g, "-");
    const dir = (prompt("Name for it here?", guess) || "").trim();
    if (!dir) return;
    await api(`/api/studio/import?dir=${encodeURIComponent(dir)}`, { method: "POST", body: f });
    dirty(false);
    await home(dir);
    log(`Imported ${f.name} as ${dir}.`);
  };
  pick.click();
}
async function exportFace() {
  if (!DIR) return;
  if (DIRTY && !(await saveFace())) return;
  const r = await fetch(`/api/studio/export?dir=${encodeURIComponent(DIR)}`, authed());
  if (!r.ok) { banner(`Psycheion said: ${r.status}`); return; }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await r.blob()),
    download: `${DIR.split("/").pop()}.zip` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function uploadFiles() {
  if (!DIR) return alert("Open or start a face first.");
  const pick = $("#pickFiles");
  pick.value = "";
  pick.onchange = async () => {
    const failed = [], done = [];
    for (const f of pick.files) {
      const name = f.name.replace(/[^A-Za-z0-9_.\-]+/g, "_");
      $("#studioSaid").textContent = `Uploading ${f.name} (${(f.size / 1048576).toFixed(1)} MB)…`;
      try {
        const j = await api(`/api/studio/file?dir=${encodeURIComponent(DIR)}&name=${encodeURIComponent(name)}`, { method: "POST", body: f });
        done.push(j.name);
      } catch (e) { failed.push(`${f.name}: ${e.message}`); }
    }
    const pxp = done.find(n => /\.pxp$/i.test(n));
    if (pxp) localStorage.studioPxp = `${DIR}/${pxp}`;            // what was just brought in is what's read next
    await refreshLists();
    await openFace(DIR);
    // said after the reload, which clears the bar and the line: an upload that failed has to stay readable
    for (const n of done) log(`Uploaded ${n}.`);
    for (const m of failed) log(`Not uploaded: ${m}`);
    if (failed.length) banner(`Not uploaded: ${failed.join(" · ")}`);
    // a new .pxp is read straight away, and the panel opened on it: uploading only brings the drawing in,
    // and the face's art changes when its layers are imported
    if (pxp) {
      setFolded("import layers", false); settle("stage");
      await $("#pxpLoad").onclick();
      log(`${pxp} is read: tick the layers to bring in and press Import checked, then Save.`);
    }
  };
  pick.click();
}
$("#newFace").onclick = newFace; $("#welcomeNew").onclick = newFace;
$("#openFolder").onclick = importZip; $("#welcomeOpen").onclick = importZip;
$("#exportFace").onclick = exportFace; $("#uploadFiles").onclick = uploadFiles;
$("#deleteFace").onclick = async () => {
  if (!DIR) return;
  const warn = DIRTY ? "\n\nIt has unsaved changes, which go with it." : "";
  if (!confirm(`Delete the face "${DIR}"?\n\nIts folder is moved into the faces folder's .trash on Psycheion's machine, not erased, so it can be put back from there. A face already sent to the robot stays on the robot.${warn}`)) return;
  const r = await api(`/api/studio/delete?dir=${encodeURIComponent(DIR)}`, { method: "POST", body: "{}" });
  const gone = DIR;
  dirty(false); DIR = ""; DOC = null;
  if (localStorage.studioFace === gone) delete localStorage.studioFace;
  if ((localStorage.studioPxp || "").startsWith(gone + "/")) delete localStorage.studioPxp;
  await home();
  log(`Deleted ${gone}: it's in ${r.trashed} if you want it back.`);
};
function setZoom(z) { ZOOM = z; screen.width = SW * z; screen.height = SH * z; $("#zoom").value = String(z); }
// The biggest whole zoom that fits the middle column and leaves the row under the screen in view. Whole
// only: it's pixel art.
function fitZoom() {
  const stage = $("#stage");
  return clamp(Math.floor(Math.min((stage.clientWidth - 40) / SW, (stage.clientHeight - 70) / SH)), 1, 4);   // 40: the rails
}
$("#zoom").onchange = ev => { setZoom(Number(ev.target.value)); localStorage.studioZoom = ev.target.value; };
window.addEventListener("beforeunload", ev => { if (DIRTY) { ev.preventDefault(); ev.returnValue = ""; } });

async function refreshLists() {
  HOME = await api("/api/studio/home");
  const fs = $("#faceSel"), keep = DIR; fs.innerHTML = "";
  for (const f of HOME.faces) fs.append(el("option", { value: f }, f));
  for (const f of HOME.waiting || []) fs.append(el("option", { value: f }, f + "  (new: has a .pxp, no face.yaml yet)"));
  if (keep) { if (![...fs.options].some(o => o.value === keep)) fs.append(el("option", { value: keep }, keep)); fs.value = keep; }
  // the .pxp list too: it was only ever filled once, so one uploaded since didn't show in Import layers
  const ps = $("#pxpSel"), was = ps.value; ps.innerHTML = "";
  for (const p of HOME.pxps) ps.append(el("option", { value: p }, p));
  ps.value = [localStorage.studioPxp, was].find(p => p && HOME.pxps.includes(p)) || HOME.pxps[0] || "";
}
async function home(open) {
  await refreshLists();
  BOT = await api("/api/studio/bot");
  if (BOT.job && BOT.job.running) watchBotJob();
  const fs = $("#faceSel");
  $("#pxpSel").onchange = () => localStorage.studioPxp = $("#pxpSel").value;   // refreshLists filled it
  const Q = new URLSearchParams(location.search);   // ?face=<folder>&sheet=1, for bookmarks
  const all = [...HOME.faces, ...(HOME.waiting || [])];
  const want = open || [Q.get("face"), localStorage.studioFace, all.find(f => /studio/.test(f)), all.find(f => /portrait/.test(f))].find(f => f && all.includes(f)) || all[0];
  $("#welcome").style.display = want ? "none" : "block";
  GRID.style.display = want ? "" : "none";
  $("#welcomeWhere").textContent = "No faces in Psycheion yet. Start one, or import one someone shared.";
  for (const id of ["#reload", "#save", "#exportFace", "#uploadFiles", "#deleteFace"]) $(id).disabled = !want;
  $("#faceSel").style.display = want ? "" : "none";
  if (want) setZoom(Number(localStorage.studioZoom) || fitZoom());
  if (want) { fs.value = want; await openFace(want); }
  if (!open && Q.get("sheet")) $("#sheetBtn").onclick();
}

// ----------------------------------------------------------------- in the viewer
// The studio fills the window under the shell's bar, so the bar's height is measured, not guessed.
const TOPBAR = $(".seren-topbar");
const underTheBar = () => VIEW.style.setProperty("--top", TOPBAR.offsetHeight + "px");
underTheBar();
new ResizeObserver(underTheBar).observe(TOPBAR);
window.addEventListener("resize", () => { if (shown() && DOC && !localStorage.studioZoom) setZoom(fitZoom()); });
// Nothing is asked of Psycheion until the tab is first looked at: the console doesn't pay for the studio.
let STARTED = false;
TAB_SHOWN.faces = () => {
  if (STARTED) { if (DOC && !localStorage.studioZoom) setZoom(fitZoom()); return; }
  STARTED = true;
  requestAnimationFrame(loop);
  session().then(() => home()).catch(() => { /* api() said why, in the banner */ });
};

// Every slider gets a number you can type, so nobody nudges one with the arrow keys forty times.
// It watches the page rather than each panel, so sliders built later are covered without touching
// the code that builds them. Typing fires the slider's own input event, so its handler does the work.
function pairSliders(root = VIEW) {                 // the studio's own: the console's sliders have their numbers
  for (const range of root.querySelectorAll('input[type=range]')) {
    if (range.dataset.paired) continue;
    range.dataset.paired = "1";
    const box = document.createElement("input");
    box.type = "number";
    box.className = "range-number";
    box.min = range.min; box.max = range.max; box.step = range.step || 1;
    box.value = range.value;
    box.oninput = () => {
      if (box.value === "") return;
      const n = Math.min(Number(range.max), Math.max(Number(range.min), Number(box.value)));
      range.value = n;
      range.dispatchEvent(new Event("input", { bubbles: true }));
    };
    box.onchange = () => { box.value = range.value; };   // an out-of-range entry snaps back on leaving
    range.after(box);
    pairedSliders.push([range, box]);
  }
}
const pairedSliders = [];
pairSliders();
new MutationObserver(() => pairSliders()).observe(VIEW, { childList: true, subtree: true });
// Some sliders are moved by code (the live preview), so the boxes follow unless being typed in.
setInterval(() => {
  for (let i = pairedSliders.length - 1; i >= 0; i--) {
    const [range, box] = pairedSliders[i];
    if (!range.isConnected) { box.remove(); pairedSliders.splice(i, 1); continue; }
    if (document.activeElement !== box && box.value !== range.value) box.value = range.value;
  }
}, 150);
})();
