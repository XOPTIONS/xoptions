// The payoff of an option, drawn as a stream of dots.
// One engine for every curve on the page: the hero, the ticket, the writing desk.
//
//   const c = curve(canvas, { put: false, side: "holder", bend: null });
//   c.set({ put: true, bend: 0.4 });   // the dots glide to the new shape
//   c.anchors()                        // where the strike and the flat part are, in CSS pixels
//
// Nothing here is decoration over a picture: the shape is computed, so it can follow the option.

const CORAL = "#FF5A3C";
const SLOPE = 1.3;
const POINTS = 360;
const still = new URLSearchParams(location.search).has("still");
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const softplus = (z) => (z > 30 ? z : Math.log1p(Math.exp(z)));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// a small, fixed random source: the same dots on every visit
function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function curve(canvas, options = {}) {
  const ctx = canvas.getContext("2d");
  const o = { put: false, side: "holder", bend: null, density: 1, intro: true, ...options };
  let W = 0, H = 0, dpr = 1;
  let line = null, from = null, mixAt = 0, mixing = false;
  let n = 0, S, D, SZ, A, SP, PH, OX, OY, X, Y, bucket = [[], [], []];
  let pointer = null, lastMove = 0, born = 0, raf = 0, last = 0, seen = true, bendIndex = 0, visible = !document.hidden;

  /** The curve for the current options, as POINTS positions with their normals and arc lengths. */
  function shape(opt) {
    const base = opt.side === "writer" ? H * 0.3 : H * 0.815;
    const dir = opt.side === "writer" ? 1 : -1; // writer: the line falls; holder: it rises
    const k = clamp(W * 0.027, 16, 42);
    const reach = Math.abs((opt.side === "writer" ? H * 0.96 : 0) - base) / SLOPE;
    // left alone, the rising arm leaves the frame through its far corner
    let auto = opt.put ? W * 0.012 + reach : W * 0.988 - reach;
    auto = opt.put ? Math.min(auto, W * 0.72) : Math.max(auto, W * 0.28);
    const xs = opt.bend == null ? auto : W * opt.bend;
    const xy = new Float32Array(POINTS * 2), nm = new Float32Array(POINTS * 2), len = new Float32Array(POINTS);
    const x0 = -W * 0.04, x1 = W * 1.04;
    for (let i = 0; i < POINTS; i++) {
      const x = x0 + ((x1 - x0) * i) / (POINTS - 1);
      // for a put the payoff grows as the price falls: the call, mirrored
      const rise = SLOPE * k * softplus(opt.put ? (xs - x) / k : (x - xs) / k);
      xy[2 * i] = x;
      xy[2 * i + 1] = base + dir * rise;
    }
    let total = 0;
    for (let i = 0; i < POINTS; i++) {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, POINTS - 1);
      const dx = xy[2 * b] - xy[2 * a], dy = xy[2 * b + 1] - xy[2 * a + 1];
      const l = Math.hypot(dx, dy) || 1;
      nm[2 * i] = -dy / l; nm[2 * i + 1] = dx / l;
      if (i) total += Math.hypot(xy[2 * i] - xy[2 * i - 2], xy[2 * i + 1] - xy[2 * i - 1]);
      len[i] = total;
    }
    // where the bend is, as an index into the points
    let bi = 0, best = Infinity;
    for (let i = 0; i < POINTS; i++) { const d = Math.abs(xy[2 * i] - xs); if (d < best) { best = d; bi = i; } }
    return { xy, nm, len, total, xs, base, k, bi };
  }

  /** Position on a shape at arc fraction s (0..1): [x, y, nx, ny]. */
  const at = new Float32Array(4);
  function locate(sh, s) {
    const target = s * sh.total;
    let lo = 0, hi = POINTS - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sh.len[mid] < target) lo = mid; else hi = mid; }
    const span = sh.len[hi] - sh.len[lo] || 1, f = (target - sh.len[lo]) / span;
    at[0] = sh.xy[2 * lo] + (sh.xy[2 * hi] - sh.xy[2 * lo]) * f;
    at[1] = sh.xy[2 * lo + 1] + (sh.xy[2 * hi + 1] - sh.xy[2 * lo + 1]) * f;
    at[2] = sh.nm[2 * lo] + (sh.nm[2 * hi] - sh.nm[2 * lo]) * f;
    at[3] = sh.nm[2 * lo + 1] + (sh.nm[2 * hi + 1] - sh.nm[2 * lo + 1]) * f;
    return at;
  }

  function seed() {
    const r = rng(20261231);
    const gauss = () => { let u = 0, v = 0; while (!u) u = r(); v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.2831853 * v); };
    n = Math.round(clamp(W * H * 0.03 * o.density, 2200, 24000));
    S = new Float32Array(n); D = new Float32Array(n); SZ = new Float32Array(n); A = new Uint8Array(n);
    SP = new Float32Array(n); PH = new Float32Array(n); OX = new Float32Array(n); OY = new Float32Array(n);
    X = new Float32Array(n); Y = new Float32Array(n);
    bucket = [[], [], []];
    const unit = clamp(H / 617, 0.42, 1.25);
    for (let i = 0; i < n; i++) {
      S[i] = r();
      const pick = r();
      // a bright core, a body around it, a thin haze
      const sigma = pick < 0.4 ? 5.2 : pick < 0.8 ? 15 : 34;
      D[i] = gauss() * sigma * unit;
      A[i] = pick < 0.4 ? 0 : pick < 0.8 ? 1 : 2;
      SZ[i] = (pick < 0.4 ? 1.5 : 1.25) * (0.8 + r() * 0.45);
      SP[i] = (0.0035 + r() * 0.008) * (r() < 0.5 ? 1 : 0.6);
      PH[i] = r() * 6.2831853;
      bucket[A[i]].push(i);
    }
  }

  function size() {
    const box = canvas.getBoundingClientRect();
    const w = Math.round(box.width), h = Math.round(box.height);
    if (!w || !h) return false;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    if (w === W && h === H && d === dpr) return true;
    W = w; H = h; dpr = d;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    line = shape(o); from = null; mixing = false; bendIndex = line.bi;
    seed();
    return true;
  }

  const ALPHA = [0.96, 0.66, 0.36];

  function draw(now) {
    const t = now / 1000;
    let mix = 1;
    if (mixing) { mix = ease(clamp((now - mixAt) / 720, 0, 1)); if (mix >= 1) { mixing = false; from = null; } }
    const intro = o.intro && !still && !calm ? clamp((now - born) / 1900, 0, 1) : 1;
    const front = ease(intro) * 1.12;
    const px = pointer ? pointer.x : -9999, py = pointer ? pointer.y : -9999;
    const R = clamp(W * 0.085, 60, 130), R2 = R * R;
    const hot = line.xs, hotY = line.base, HR = clamp(W * 0.052, 38, 86), HR2 = 2 * HR * HR;
    const taperFrom = o.side === "writer" ? 2 : 0.8;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    for (let i = 0; i < n; i++) {
      const s = S[i];
      let x, y, nx, ny;
      const p = locate(line, s);
      x = p[0]; y = p[1]; nx = p[2]; ny = p[3];
      if (from) { const q = locate(from, s); x = q[0] + (x - q[0]) * mix; y = q[1] + (y - q[1]) * mix; nx = q[2] + (nx - q[2]) * mix; ny = q[3] + (ny - q[3]) * mix; }
      // the stream thins toward the far end of the rising arm
      const along = o.put ? 1 - s : s;
      const taper = along > taperFrom ? 1 - 0.72 * ((along - taperFrom) / (1 - taperFrom)) : 1;
      let d = D[i] * taper * (1 + 0.1 * Math.sin(t * 0.7 + PH[i]));
      if (intro < 1) { const local = clamp((front - along) * 5, 0, 1); d *= 1 + 5 * (1 - local) * (1 - local); }
      x += nx * d; y += ny * d;
      // the pointer parts the stream; the dots close behind it
      const dx = x - px, dy = y - py, dd = dx * dx + dy * dy;
      let tx = 0, ty = 0;
      if (dd < R2) { const dist = Math.sqrt(dd) || 1, f = 1 - dist / R, u = (PH[i] % 1 + 1) % 1, push = f * f * (14 + 34 * u); tx = (dx / dist) * push; ty = (dy / dist) * push; }
      OX[i] += (tx - OX[i]) * 0.14; OY[i] += (ty - OY[i]) * 0.14;
      X[i] = x + OX[i]; Y[i] = y + OY[i];
    }

    ctx.fillStyle = "#FFFFFF";
    for (let b = 0; b < 3; b++) {
      const list = bucket[b];
      if (intro >= 1) {
        ctx.globalAlpha = ALPHA[b];
        for (let j = 0; j < list.length; j++) { const i = list[j]; ctx.fillRect(X[i], Y[i], SZ[i], SZ[i]); }
      } else {
        for (let j = 0; j < list.length; j++) {
          const i = list[j], along = o.put ? 1 - S[i] : S[i], a = clamp((front - along) * 7, 0, 1);
          if (a <= 0) continue;
          ctx.globalAlpha = ALPHA[b] * a; ctx.fillRect(X[i], Y[i], SZ[i], SZ[i]);
        }
      }
    }
    // the strike: the dots that pass the bend turn coral
    ctx.fillStyle = CORAL;
    const sBend = line.len[line.bi] / line.total, win = (HR * 3.2) / line.total;
    const reveal = intro >= 1 ? 1 : clamp((front - (o.put ? 1 - sBend : sBend)) * 6, 0, 1);
    if (reveal > 0) for (let i = 0; i < n; i++) {
      if (Math.abs(S[i] - sBend) > win) continue;
      const dx = X[i] - hot, dy = Y[i] - hotY, w = Math.exp(-(dx * dx + dy * dy) / HR2);
      if (w < 0.04) continue;
      ctx.globalAlpha = Math.min(1, w * 1.6) * (0.6 + 0.4 * ALPHA[A[i]]) * reveal;
      ctx.fillRect(X[i] - 0.15, Y[i] - 0.15, SZ[i] + 0.3, SZ[i] + 0.3);
    }
    ctx.globalAlpha = 1;
    return intro < 1 || mixing;
  }

  function frame(now) {
    raf = 0;
    if (!seen || !visible) return;
    if (!W && !size()) { raf = requestAnimationFrame(frame); return; }
    const dt = Math.min((now - last) / 1000, 0.05);
    const busy = mixing || now - born < 2000 || now - lastMove < 900;
    // at rest the stream moves slowly: forty frames a second are plenty
    if (!busy && now - last < 24) { raf = requestAnimationFrame(frame); return; }
    last = now;
    for (let i = 0; i < n; i++) { let s = S[i] + SP[i] * dt * (o.put ? -1 : 1); if (s > 1) s -= 1; else if (s < 0) s += 1; S[i] = s; }
    draw(now);
    raf = requestAnimationFrame(frame);
  }
  const wake = () => { if (!raf && seen && visible && !still && !calm) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  function paintOnce() { if (size()) { born = -1e9; draw(performance.now()); } }

  function set(next) {
    const changed = Object.keys(next).some((k) => next[k] !== o[k]);
    if (!changed) return;
    Object.assign(o, next);
    if (!W) return;
    const target = shape(o);
    if (still || calm) { line = target; bendIndex = target.bi; draw(performance.now()); return; }
    from = mixing && from ? from : line;
    line = target; bendIndex = target.bi; mixAt = performance.now(); mixing = true;
    wake();
  }

  /** Where things are, for the labels placed around the curve (CSS pixels inside the canvas). */
  function anchors() {
    if (!line) return null;
    const armS = clamp(line.len[line.bi] / line.total + (o.put ? -0.2 : 0.2), 0.02, 0.98);
    const arm = locate(line, armS);
    return { width: W, height: H, strike: { x: line.xs, y: line.base }, flatY: line.base, arm: { x: arm[0], y: arm[1] } };
  }

  canvas.addEventListener("pointermove", (e) => { const b = canvas.getBoundingClientRect(); pointer = { x: e.clientX - b.left, y: e.clientY - b.top }; lastMove = performance.now(); wake(); });
  canvas.addEventListener("pointerleave", () => { pointer = null; lastMove = performance.now(); });
  canvas.addEventListener("pointerdown", (e) => { const b = canvas.getBoundingClientRect(); pointer = { x: e.clientX - b.left, y: e.clientY - b.top }; lastMove = performance.now(); wake(); });
  canvas.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") { pointer = null; lastMove = performance.now(); } });

  const ro = new ResizeObserver(() => { const had = W; if (size() && (still || calm)) paintOnce(); if (!had && W) { born = performance.now(); } if (o.onresize) o.onresize(); wake(); });
  ro.observe(canvas);
  new IntersectionObserver((entries) => { seen = entries[0].isIntersecting; wake(); }, { rootMargin: "80px" }).observe(canvas);
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; wake(); });

  if (size()) born = performance.now();
  if (still || calm) paintOnce(); else wake();
  return { set, anchors, options: o };
}
