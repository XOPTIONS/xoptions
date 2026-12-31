// The chart of an option. Nothing on it is decoration:
//   Price   the OKB candles as OKX printed them, the strike, the price at which the buyer is even,
//           and, from now to the expiry, the range that the last month's volatility gives.
//   Payoff  what the option pays or costs at expiry for every OKB price, premium included.
// It draws when something changes and when the pointer moves over it, never on a timer.

const INK = "#F3F0EA", HOT = "#FF5A3C", DIM = "#8D8A83", DOWN = "#67645E", GRID = "rgba(243,240,234,.07)";
const MONO = '"Martian Mono", ui-monospace, Menlo, monospace';
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (ms) => { const d = new Date(ms); return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()]; };
const hour = (ms) => { const d = new Date(ms); return day(ms) + ", " + String(d.getUTCHours()).padStart(2, "0") + ":00 UTC"; };
const px = (n) => (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n.toFixed(n < 10 ? 3 : 2));
const usd = (v) => (v < 0 ? "−" : "+") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Round steps for an axis: 1, 2 or 5 times a power of ten. */
function steps(lo, hi, want) {
  const raw = (hi - lo) / Math.max(want, 1);
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  return { step, out, digits: step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3 };
}

export function chart(canvas, opts = {}) {
  const ctx = canvas.getContext("2d");
  const s = { mode: "price", side: opts.side || "buyer", candles: [], bar: "4H", spot: 0, strike: 0, put: false, expiry: 0, even: null, vol: 0, premiumUsd: 0, size: 1, hover: null };
  let W = 0, H = 0, geo = null, queued = false;

  function fit() {
    const r = canvas.getBoundingClientRect();
    const d = Math.min(window.devicePixelRatio || 1, 3);
    W = r.width; H = r.height;
    const w = Math.round(W * d), h = Math.round(H * d);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }
  const ask = () => { if (queued) return; queued = true; Promise.resolve().then(() => { queued = false; draw(); }); };

  function draw() {
    fit();
    if (W < 60 || H < 60) return;
    ctx.clearRect(0, 0, W, H);
    ctx.lineJoin = "round";
    geo = s.mode === "payoff" ? payoffView() : priceView();
    if (opts.onread) opts.onread(read());
  }

  const line = (x1, y1, x2, y2, color, width = 1, dash = []) => {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.restore();
  };
  const text = (t, x, y, color = DIM, align = "left", size = 10, weight = 300) => {
    ctx.font = weight + " " + size + "px " + MONO; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "middle"; ctx.fillText(t, x, y);
  };
  /** A value pinned on the right axis. kind: "full" (filled), "line" (outlined) or "soft". */
  function pill(t, x, y, color, kind) {
    ctx.font = "400 10px " + MONO;
    const w = Math.ceil(ctx.measureText(t).width) + 10, h = 16;
    ctx.beginPath(); ctx.roundRect(x, y - h / 2, w, h, 4);
    if (kind === "full") { ctx.fillStyle = color; ctx.fill(); }
    else { ctx.fillStyle = "#0A0A0A"; ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.fillStyle = kind === "full" ? "#000" : color; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(t, x + 5, y + 0.5);
  }
  /** Keeps pills on one axis from sitting on each other. */
  function spread(items, top, bottom, gap = 18) {
    const list = items.filter((i) => Number.isFinite(i.y)).sort((a, b) => a.y - b.y);
    for (const i of list) i.y = Math.min(Math.max(i.y, top + 8), bottom - 8);
    for (let k = 1; k < list.length; k++) if (list[k].y - list[k - 1].y < gap) list[k].y = list[k - 1].y + gap;
    for (let k = list.length - 1; k >= 0; k--) { if (list[k].y > bottom - 8) list[k].y = bottom - 8; if (k < list.length - 1 && list[k + 1].y - list[k].y < gap) list[k].y = list[k + 1].y - gap; }
    return list;
  }

  // ---------------------------------------------------------------- price
  function priceView() {
    const narrow = W < 430;
    const L = 10, R = narrow ? 58 : 66, T = 14, B = 26;
    const pw = W - L - R, ph = H - T - B;
    const now = Date.now() / 1000;
    const term = Math.max(s.expiry - now, 0);
    const future = term > 0 && s.spot > 0;
    const hw = future ? Math.round(pw * (narrow ? 0.56 : 0.63)) : pw, fw = pw - hw;
    const cs = s.candles.slice(-Math.max(12, Math.floor(hw / (narrow ? 6 : 7))));
    const years = term / (365 * 86400);
    const sig = future && s.vol > 0 ? s.vol * Math.sqrt(years) : 0;
    const top = (f) => s.spot * Math.exp(s.vol * Math.sqrt(f * years)), low = (f) => s.spot * Math.exp(-s.vol * Math.sqrt(f * years));

    let lo = Infinity, hi = -Infinity;
    for (const c of cs) { if (c[3] < lo) lo = c[3]; if (c[2] > hi) hi = c[2]; }
    for (const v of [s.spot, s.strike, s.even, sig ? top(1) : 0, sig ? low(1) : 0]) if (v > 0) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!(hi > lo)) { const m = s.spot || s.strike || 1; lo = m * 0.9; hi = m * 1.1; }
    const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
    const Y = (p) => T + ((hi - p) / (hi - lo)) * ph;
    const xNow = L + hw, xEnd = L + pw, bottom = T + ph;
    const step = cs.length ? hw / cs.length : hw;

    // grid and the price axis
    const g = steps(lo, hi, Math.max(3, Math.floor(ph / 44)));
    for (const v of g.out) line(L, Math.round(Y(v)) + 0.5, xEnd, Math.round(Y(v)) + 0.5, GRID);

    if (future) {
      ctx.fillStyle = "rgba(243,240,234,.028)"; ctx.fillRect(xNow, T, fw, ph);
      // where the holder would use the option
      if (s.strike > 0) {
        const ys = Math.min(Math.max(Y(s.strike), T), bottom);
        ctx.fillStyle = "rgba(255,90,60,.09)";
        if (s.put) ctx.fillRect(xNow, ys, fw, bottom - ys); else ctx.fillRect(xNow, T, fw, ys - T);
      }
      // the range one standard deviation wide, from the last month's volatility
      if (sig) {
        const N = 28;
        ctx.beginPath();
        for (let i = 0; i <= N; i++) { const f = i / N; ctx[i ? "lineTo" : "moveTo"](xNow + f * fw, Y(top(f))); }
        for (let i = N; i >= 0; i--) { const f = i / N; ctx.lineTo(xNow + f * fw, Y(low(f))); }
        ctx.closePath(); ctx.fillStyle = "rgba(243,240,234,.07)"; ctx.fill();
        ctx.save(); ctx.strokeStyle = "rgba(243,240,234,.42)"; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
        for (const fn of [top, low]) { ctx.beginPath(); for (let i = 0; i <= N; i++) { const f = i / N; ctx[i ? "lineTo" : "moveTo"](xNow + f * fw, Y(fn(f))); } ctx.stroke(); }
        ctx.restore();
      }
    }

    // candles
    const bw = Math.max(1, Math.min(9, Math.floor(step * 0.62)));
    cs.forEach((c, i) => {
      const x = Math.round(L + (i + 0.5) * step), up = c[4] >= c[1], color = up ? INK : DOWN;
      line(x + 0.5, Y(c[2]), x + 0.5, Y(c[3]), color);
      const y1 = Y(Math.max(c[1], c[4])), y2 = Y(Math.min(c[1], c[4]));
      ctx.fillStyle = color; ctx.fillRect(x - Math.floor(bw / 2), Math.round(y1), bw, Math.max(1, Math.round(y2 - y1)));
    });

    if (future) {
      line(xNow + 0.5, T, xNow + 0.5, bottom, "rgba(243,240,234,.34)", 1, [2, 3]);
      line(xEnd + 0.5, T, xEnd + 0.5, bottom, "rgba(243,240,234,.22)");
    }
    // the strike across the whole chart, the buyer's break-even from now on
    const inside = [];
    if (s.strike > 0) { const y = Math.round(Y(s.strike)) + 0.5; line(L, y, xEnd, y, HOT, 1.25); inside.push({ t: "STRIKE", y, color: HOT, above: !(s.even > s.strike) }); }
    if (future && s.even > 0) { const y = Math.round(Y(s.even)) + 0.5; line(xNow, y, xEnd, y, INK, 1, [5, 4]); inside.push({ t: "BUYER EVEN", y, color: INK, above: s.even > s.strike }); }
    if (future) for (const l of inside) text(l.t, xEnd - 6, l.y + (l.above ? -9 : 10), l.color, "right", 9, 400);
    if (future && s.spot > 0) { ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(xNow + 0.5, Y(s.spot), 3, 0, 6.3); ctx.fill(); }

    const pills = spread([
      ...(s.spot > 0 ? [{ t: px(s.spot), y: Y(s.spot), color: INK, kind: "full" }] : []),
      ...(s.strike > 0 ? [{ t: px(s.strike), y: Y(s.strike), color: HOT, kind: "full" }] : []),
      ...(future && s.even > 0 ? [{ t: px(s.even), y: Y(s.even), color: INK, kind: "line" }] : []),
    ], T, bottom);
    // the axis figures, except where a pinned value already sits
    for (const v of g.out) { const y = Math.round(Y(v)) + 0.5; if (!pills.some((p) => Math.abs(p.y - y) < 13)) text(v.toFixed(g.digits), xEnd + 8, y, DIM); }
    for (const p of pills) pill(p.t, xEnd + 4, p.y, p.color, p.kind);

    // the time axis
    const yt = bottom + 14;
    if (cs.length) {
      const marks = narrow ? 2 : 3;
      for (let k = 0; k < marks; k++) { const i = Math.round(((k + 0.15) / marks) * (cs.length - 1)); text(day(cs[i][0]), L + (i + 0.5) * step, yt, DIM, k === 0 ? "left" : "center"); }
    } else text("The price history did not answer.", L + 4, T + 14, DIM);
    if (future) { text("now", xNow, yt, INK, "center"); text(day(s.expiry * 1000) + " · expiry", xEnd, yt, INK, "right"); }

    // the pointer
    const h = s.hover;
    if (h && h.x >= L && h.x <= xEnd && h.y >= T && h.y <= bottom) {
      line(L, Math.round(h.y) + 0.5, xEnd, Math.round(h.y) + 0.5, "rgba(243,240,234,.3)", 1, [2, 3]);
      line(Math.round(h.x) + 0.5, T, Math.round(h.x) + 0.5, bottom, "rgba(243,240,234,.3)", 1, [2, 3]);
      pill(px(hi - ((h.y - T) / ph) * (hi - lo)), xEnd + 4, h.y, DIM, "line");
    }
    return { L, T, pw, ph, hw, fw, cs, step, lo, hi, xNow, xEnd, bottom, term, now, years, future, sig };
  }

  // ---------------------------------------------------------------- payoff
  const payout = (p) => Math.max(s.put ? s.strike - p : p - s.strike, 0) * (s.size || 1);
  const result = (p) => (s.side === "writer" ? (s.premiumUsd || 0) - payout(p) : payout(p) - (s.premiumUsd || 0));

  function payoffView() {
    const narrow = W < 430;
    const L = 10, R = narrow ? 62 : 70, T = 26, B = 26;
    const pw = W - L - R, ph = H - T - B, bottom = T + ph, xEnd = L + pw;
    const K = s.strike;
    if (!(K > 0)) { text("Give a strike to see the payoff.", L + 4, T + 14, DIM); return null; }
    const now = Date.now() / 1000, years = Math.max(s.expiry - now, 0) / (365 * 86400);
    const r = Math.max(0.14, 2.2 * (s.vol || 0) * Math.sqrt(years));
    const base = s.spot > 0 ? s.spot : K;
    let lo = Math.min(base * (1 - r), K * 0.9, s.even > 0 ? s.even * 0.94 : K), hi = Math.max(base * (1 + r), K * 1.1, s.even > 0 ? s.even * 1.06 : K);
    lo = Math.max(lo, base * 0.05);
    const X = (p) => L + ((p - lo) / (hi - lo)) * pw;
    const vals = [result(lo), result(K), result(hi), 0];
    let vlo = Math.min(...vals), vhi = Math.max(...vals);
    if (!(vhi > vlo)) { vlo = -1; vhi = 1; }
    const pad = (vhi - vlo) * 0.16; vlo -= pad; vhi += pad;
    const Y = (v) => T + ((vhi - v) / (vhi - vlo)) * ph;
    const y0 = Math.round(Y(0)) + 0.5;

    const g = steps(vlo, vhi, Math.max(3, Math.floor(ph / 46)));
    const flat = result(s.put ? hi : lo), pinned = s.premiumUsd > 0 ? spread([{ t: usd(flat), y: Y(flat), color: flat >= 0 ? INK : HOT, kind: "full" }], T, bottom) : [];
    for (const v of g.out) { const y = Math.round(Y(v)) + 0.5; line(L, y, xEnd, y, GRID); if (!pinned.some((p) => Math.abs(p.y - y) < 13)) text(v === 0 ? "0" : (v < 0 ? "−" : "+") + Math.abs(v).toFixed(g.digits), xEnd + 8, y, DIM); }
    const gx = steps(lo, hi, narrow ? 3 : 5);
    for (const v of gx.out) { const x = X(v); if (x < L + 14 || x > xEnd - 14) continue; line(Math.round(x) + 0.5, bottom, Math.round(x) + 0.5, bottom + 4, "rgba(243,240,234,.3)"); text(v.toFixed(gx.digits), x, bottom + 14, DIM, "center"); }

    // profit above the zero line, loss below
    const pts = [[lo, result(lo)], [K, result(K)], [hi, result(hi)]];
    const path = () => { ctx.beginPath(); ctx.moveTo(X(lo), y0); for (const [p, v] of pts) ctx.lineTo(X(p), Y(v)); ctx.lineTo(X(hi), y0); ctx.closePath(); };
    ctx.save(); ctx.beginPath(); ctx.rect(L, T, pw, y0 - T); ctx.clip(); path(); ctx.fillStyle = "rgba(243,240,234,.1)"; ctx.fill(); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(L, y0, pw, bottom - y0); ctx.clip(); path(); ctx.fillStyle = "rgba(255,90,60,.14)"; ctx.fill(); ctx.restore();
    line(L, y0, xEnd, y0, "rgba(243,240,234,.4)");

    // the three prices that matter
    const marks = [];
    if (s.spot > lo && s.spot < hi) { line(Math.round(X(s.spot)) + 0.5, T, Math.round(X(s.spot)) + 0.5, bottom, "rgba(243,240,234,.34)", 1, [2, 3]); marks.push({ t: "OKB NOW " + px(s.spot), x: X(s.spot), color: INK }); }
    line(Math.round(X(K)) + 0.5, T, Math.round(X(K)) + 0.5, bottom, HOT, 1.25); marks.push({ t: "STRIKE " + px(K), x: X(K), color: HOT });
    if (s.even > lo && s.even < hi) { line(Math.round(X(s.even)) + 0.5, T, Math.round(X(s.even)) + 0.5, bottom, INK, 1, [5, 4]); marks.push({ t: "EVEN " + px(s.even), x: X(s.even), color: INK }); }
    // their names above the plot, pushed apart when two prices are close
    ctx.font = "400 9px " + MONO;
    marks.sort((a, b) => a.x - b.x);
    let edge = L;
    for (const m of marks) { const w = ctx.measureText(m.t).width; m.left = Math.max(edge, Math.min(m.x - w / 2, xEnd - w)); edge = m.left + w + 10; }
    let over = edge - 10 - xEnd;
    for (let k = marks.length - 1; k >= 0 && over > 0; k--) { marks[k].left -= over; if (k) over = Math.max(0, marks[k - 1].left + ctx.measureText(marks[k - 1].t).width + 10 - marks[k].left); }
    for (const m of marks) text(m.t, m.left, T - 12, m.color, "left", 9, 400);

    ctx.save(); ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.beginPath(); pts.forEach(([p, v], i) => ctx[i ? "lineTo" : "moveTo"](X(p), Y(v))); ctx.stroke(); ctx.restore();

    // the flat side: the premium kept by the writer, or lost by the buyer
    for (const p of pinned) pill(p.t, xEnd + 4, p.y, p.color, p.kind);

    const h = s.hover;
    if (h && h.x >= L && h.x <= xEnd) {
      const p = lo + ((h.x - L) / pw) * (hi - lo), v = result(p);
      line(Math.round(h.x) + 0.5, T, Math.round(h.x) + 0.5, bottom, "rgba(243,240,234,.3)", 1, [2, 3]);
      ctx.fillStyle = v >= 0 ? INK : HOT; ctx.beginPath(); ctx.arc(h.x, Y(v), 4, 0, 6.3); ctx.fill();
      ctx.strokeStyle = "#000"; ctx.lineWidth = 1.5; ctx.stroke();
    }
    return { L, T, pw, ph, lo, hi, xEnd, bottom, payoff: true };
  }

  // ---------------------------------------------------------------- what the pointer is on, in words
  function read() {
    const h = s.hover;
    if (!geo) return "";
    if (geo.payoff) {
      const who = s.side === "writer" ? "the writer" : "the buyer";
      if (!h || h.x < geo.L || h.x > geo.xEnd) return "Result for " + who + " at expiry, in dollars, premium included";
      const p = geo.lo + ((h.x - geo.L) / geo.pw) * (geo.hi - geo.lo);
      return "OKB at " + px(p) + " at expiry: " + usd(result(p)) + " for " + who;
    }
    if (!h || h.x < geo.L || h.x > geo.xEnd || h.y < geo.T || h.y > geo.bottom) return "OKB in dollars · " + s.bar + " candles · OKX";
    if (h.x <= geo.xNow && geo.cs.length) {
      const c = geo.cs[Math.min(geo.cs.length - 1, Math.max(0, Math.floor((h.x - geo.L) / geo.step)))];
      return (s.bar === "1D" ? day(c[0]) : hour(c[0])) + " · open " + px(c[1]) + " · high " + px(c[2]) + " · low " + px(c[3]) + " · close " + px(c[4]);
    }
    if (geo.future) {
      const f = Math.min(1, Math.max(0, (h.x - geo.xNow) / geo.fw));
      const at = (geo.now + f * geo.term) * 1000;
      if (!geo.sig) return hour(at);
      const w = s.vol * Math.sqrt(f * geo.years);
      return hour(at) + " · one-sigma range " + px(s.spot * Math.exp(-w)) + " to " + px(s.spot * Math.exp(w));
    }
    return "";
  }

  const move = (e) => { const r = canvas.getBoundingClientRect(); s.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; ask(); };
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerdown", move);
  canvas.addEventListener("pointerleave", () => { s.hover = null; ask(); });
  if (window.ResizeObserver) new ResizeObserver(ask).observe(canvas); else addEventListener("resize", ask);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(ask);

  return {
    state: s,
    set(patch) { let changed = false; for (const k in patch) if (s[k] !== patch[k]) { s[k] = patch[k]; changed = true; } if (changed) ask(); },
    draw,
  };
}

/** The chart with its two views, its reading line and its legend, built inside `box`. */
export function panel(box, opts = {}) {
  box.classList.add("ch");
  box.innerHTML = `<div class="ch-top"><div class="ch-tabs" role="tablist" aria-label="Chart"><button type="button" role="tab" aria-selected="true" data-m="price">Price</button><button type="button" role="tab" aria-selected="false" data-m="payoff">Payoff at expiry</button></div><p class="ch-read"></p></div>
<canvas class="ch-canvas" role="img" aria-label="Chart of the option"></canvas>
<p class="ch-legend"><span><i class="k-strike"></i>Strike</span><span><i class="k-even"></i>Buyer is even</span><span><i class="k-zone"></i>Holder exercises</span><span><i class="k-cone"></i>One-sigma range, 30-day volatility</span></p>`;
  const reader = box.querySelector(".ch-read"), legend = box.querySelector(".ch-legend");
  const c = chart(box.querySelector("canvas"), { ...opts, onread: (t) => { if (reader.textContent !== t) reader.textContent = t; } });
  for (const b of box.querySelectorAll(".ch-tabs button")) b.onclick = () => {
    for (const x of box.querySelectorAll(".ch-tabs button")) x.setAttribute("aria-selected", String(x === b));
    legend.hidden = b.dataset.m === "payoff";
    c.set({ mode: b.dataset.m, hover: null });
  };
  return c;
}
