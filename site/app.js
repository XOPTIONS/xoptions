// The page. It reads prices and the book from the API, reads the chain itself for the checks,
// and hands every transaction to the visitor's wallet. Nothing is signed or sent from a server.
import { panel } from "./chart.js";
import { encode, refusal, toUnits, fromUnits, dollars as costOf, decodePair, toBig, ZERO } from "./core/codec.mjs";
import { fair, roundStrike, expiryIn, breakeven, chance } from "./core/pricing.mjs";
import { RUNTIME_BYTES } from "./core/abi.mjs";
import { keeperCall, decodeAccount, decodeBool, decodeCount, keeperRefusal } from "./core/keeper.mjs";
import { KDOMAIN, KTOPICS, KRUNTIME_BYTES } from "./core/keeper-abi.mjs";
import { toHex } from "./core/sha256.mjs";
import * as wots from "./core/wots.mjs";
import { ROUTE, MAX_ABOVE_SPOT, quoteIn, swapCall, withRoom } from "./core/swap.mjs";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const put = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
const html = (el, h) => { if (el && el.__h !== h) { el.innerHTML = h; el.__h = h; } };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const same = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

const money = (n, max = 2) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, max) });
const amount = (n, max = 4) => Number(n).toLocaleString("en-US", { maximumFractionDigits: max });
const okbOf = (n) => { const v = Number(n); return v.toLocaleString("en-US", { maximumFractionDigits: v < 1 ? 5 : 4 }); };
/** A premium, in the asset its writer named. */
const prem = (o) => (o.premiumAsset === "OKB" ? okbOf(o.premium) + " OKB" : money(o.premium) + " " + o.premiumAsset);
const premNum = (o, n) => (o.premiumAsset === "OKB" ? okbOf(n) : money(n));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (unix) => { const d = new Date(unix * 1000); return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()]; };
const clock = (unix) => { const d = new Date(unix * 1000); return day(unix) + " " + d.getUTCFullYear() + ", " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") + " UTC"; };
function left(seconds) {
  if (seconds <= 0) return "expired";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? d + "d " + h + "h" : h ? h + "h " + m + "m" : Math.max(m, 1) + "m";
}

const st = { cfg: null, spot: 0, vol: 0, spotSource: "", candles: {}, candlesAt: {}, options: [], total: 0, filter: "all", picked: null, account: null, provider: null, chainOk: false, wallet: null, seen: new Set(), first: true };
const form = { put: false, days: 7, edited: false };

let toastTimer = 0;
function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 3200); }
function say(el, text, kind = "") { el.className = "status" + (kind ? " " + kind : ""); if (typeof text === "string") el.textContent = text; else { el.textContent = ""; el.append(...text); } }

const api = async (path) => {
  const res = await fetch("api/v1" + path, { cache: "no-store" });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new Error((json && json.error && json.error.message) || "The server did not answer.");
  return json;
};

// ---------------------------------------------------------------- the chain, read from this browser
async function rpc(method, params = []) {
  let last;
  for (const url of st.cfg.chain.rpc) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const json = await res.json();
      if (json.error) { const e = new Error(json.error.message || "refused"); e.data = typeof json.error.data === "string" ? json.error.data : json.error.data && json.error.data.data; e.refused = true; throw e; }
      return json.result;
    } catch (e) { if (e.refused) throw e; last = e; }
  }
  throw last || new Error("The chain did not answer.");
}
const read = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);

// ---------------------------------------------------------------- wallet
const found = new Map();
window.addEventListener("eip6963:announceProvider", (e) => { if (e.detail && e.detail.info && e.detail.provider) found.set(e.detail.info.uuid, e.detail); });
window.dispatchEvent(new Event("eip6963:requestProvider"));
const PHONE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

function wallets() {
  const list = [...found.values()];
  if (!list.length) {
    if (window.okxwallet) list.push({ info: { name: "OKX Wallet", rdns: "com.okex.wallet" }, provider: window.okxwallet });
    if (window.ethereum && window.ethereum !== window.okxwallet) list.push({ info: { name: window.ethereum.isMetaMask ? "MetaMask" : "Browser wallet", rdns: "injected" }, provider: window.ethereum });
  }
  return list;
}

function pickWallet() {
  return new Promise((resolve) => {
    const list = wallets();
    const dlg = $("pick"), box = $("pick-list");
    box.textContent = "";
    if (list.length === 1) return resolve(list[0]);
    if (!list.length) {
      const here = location.href, bare = here.replace(/^https?:\/\//, "");
      const p = document.createElement("p");
      p.textContent = PHONE ? "A phone browser has no wallet of its own. Open this page inside your wallet:" : "No wallet was found in this browser. Install one, then come back:";
      box.append(p);
      const links = PHONE
        ? [["OKX Wallet", "https://www.okx.com/download?deeplink=" + encodeURIComponent("okx://wallet/dapp/url?dappUrl=" + encodeURIComponent(here))], ["MetaMask", "https://metamask.app.link/dapp/" + bare]]
        : [["OKX Wallet", "https://www.okx.com/web3"], ["MetaMask", "https://metamask.io/download/"]];
      for (const [name, href] of links) { const a = document.createElement("a"); a.className = "bt s"; a.href = href; a.target = "_blank"; a.rel = "noopener"; a.textContent = name; box.append(a); }
    } else {
      for (const w of list) {
        const b = document.createElement("button"); b.type = "button";
        if (w.info.icon && /^data:image\//.test(w.info.icon)) { const i = document.createElement("img"); i.src = w.info.icon; i.alt = ""; b.append(i); }
        b.append(w.info.name || "Wallet");
        b.onclick = () => { dlg.close(); resolve(w); };
        box.append(b);
      }
    }
    $("pick-close").onclick = () => { dlg.close(); resolve(null); };
    dlg.addEventListener("cancel", () => resolve(null), { once: true });
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
  });
}

async function useWallet(w, quiet) {
  const p = w.provider;
  const accounts = await p.request({ method: quiet ? "eth_accounts" : "eth_requestAccounts" });
  if (!accounts || !accounts.length) return false;
  st.provider = p; st.account = accounts[0];
  try { localStorage.setItem("ol.wallet", w.info.rdns || w.info.name || ""); } catch { /* private mode */ }
  if (!p.__ol) {
    p.__ol = true;
    if (p.on) {
      p.on("accountsChanged", (a) => { st.account = a && a[0] ? a[0] : null; if (!st.account) st.provider = null; walletChanged(); });
      p.on("chainChanged", () => checkChain().then(paintWallet));
    }
  }
  await checkChain();
  walletChanged();
  return true;
}

async function checkChain() {
  if (!st.provider) { st.chainOk = false; return false; }
  try { const id = await st.provider.request({ method: "eth_chainId" }); st.chainOk = parseInt(id, 16) === st.cfg.chain.id; } catch { st.chainOk = false; }
  return st.chainOk;
}

async function toChain() {
  if (await checkChain()) return true;
  const c = st.cfg.chain;
  try { await st.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: c.hex }] }); }
  catch (e) {
    if (e && (e.code === 4902 || /unrecognized|not added|unknown chain/i.test(e.message || ""))) {
      await st.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: c.hex, chainName: c.name, nativeCurrency: c.currency, rpcUrls: c.rpc, blockExplorerUrls: [c.explorer] }] });
    } else throw e;
  }
  await checkChain();
  paintWallet();
  return st.chainOk;
}

/**
 * Asks the wallet which account this site may use, right before something is signed. A wallet that was
 * switched to another account, or that only remembered the site, answers here instead of refusing the transaction.
 */
async function authorize(ask) {
  if (!st.provider) return false;
  if (ask) { try { await st.provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }); } catch (e) { if (e && e.code === 4001) return false; } }
  let a = null;
  try { a = await st.provider.request({ method: "eth_requestAccounts" }); } catch { return false; }
  if (!a || !a[0]) return false;
  if (!st.account || a[0].toLowerCase() !== st.account.toLowerCase()) { st.account = a[0]; walletChanged(); }
  return true;
}
const unauthorized = (e) => Boolean(e) && (e.code === 4100 || /not been authorized|unauthorized/i.test(e.message || ""));

async function connect() {
  if (st.account) return true;
  const w = await pickWallet();
  if (!w) return false;
  try { return await useWallet(w, false); }
  catch (e) { toast(e && e.code === 4001 ? "The wallet refused the connection." : "The wallet did not connect."); return false; }
}

function paintWallet() {
  const b = $("wallet");
  b.classList.toggle("on", Boolean(st.account) && st.chainOk);
  b.classList.toggle("warn", Boolean(st.account) && !st.chainOk);
  put(b, !st.account ? "Connect wallet" : st.chainOk ? short(st.account) : "Switch to " + st.cfg.chain.name);
}

function walletChanged() {
  paintWallet();
  st.wallet = null;
  loadWallet();
  paintPositions();
  paintForm();
  paintTicket();
}

async function loadWallet() {
  if (!st.account || !st.cfg.contract) return;
  try { st.wallet = await api("/wallet?address=" + st.account); } catch { /* keep the last reading */ }
  paintForm(); paintPositions();
}

// ---------------------------------------------------------------- transactions
const hex = (n) => "0x" + BigInt(n).toString(16);

async function waitFor(hash) {
  const until = Date.now() + 150000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1300));
    const rcpt = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
    if (rcpt) return rcpt;
  }
  return null;
}

/** Runs steps one after the other. Each is tried on the chain first, so a refusal is explained before the wallet opens. */
async function transact(statusEl, button, steps) {
  if (!st.cfg.contract) { say(statusEl, "The contract is not on X Layer yet. The figures on this page are live; the wallet has nothing to sign."); return false; }
  if (!(await connect())) return false;
  const idle = button.textContent;
  button.disabled = true;
  say(statusEl, "Preparing…");
  try {
    if (!(await authorize(false))) { say(statusEl, "The wallet did not let this site use an account. Open the wallet, connect this site, and try again.", "bad"); return false; }
    if (!(await toChain())) { say(statusEl, "Switch your wallet to " + st.cfg.chain.name + " and try again.", "bad"); return false; }
    const list = typeof steps === "function" ? await steps() : steps;
    let last = null;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const tx = { from: st.account, to: s.to, data: s.data, ...(s.value ? { value: hex(s.value) } : {}) };
      say(statusEl, (list.length > 1 ? "Step " + (i + 1) + " of " + list.length + ": " : "") + s.label + ". Checking with the chain…");
      try { await rpc("eth_call", [tx, "latest"]); }
      catch (e) {
        const why = refusal(e.data) || keeperRefusal(e.data);
        say(statusEl, why ? why.message : /insufficient funds/i.test(e.message || "") ? "This wallet does not hold enough OKB for this." : "The chain refused this: " + (e.message || "no reason given") + ".", "bad");
        return false;
      }
      say(statusEl, (list.length > 1 ? "Step " + (i + 1) + " of " + list.length + ": " : "") + s.label + ". Confirm in your wallet…");
      let hash;
      const send = () => st.provider.request({ method: "eth_sendTransaction", params: [tx] });
      try { hash = await send(); }
      catch (first) {
        let e = first;
        if (unauthorized(e)) {
          // the wallet does not let this site use that account: ask it again, then send once more
          say(statusEl, "Your wallet has not connected this account to the site. Approve the connection in the wallet…");
          const was = tx.from;
          if (!(await authorize(true))) { say(statusEl, "The wallet did not connect an account. Nothing was sent.", "bad"); return false; }
          if (st.account.toLowerCase() !== was.toLowerCase()) { say(statusEl, "The wallet is on " + short(st.account) + " now. Press the button again to continue with it.", "bad"); return false; }
          try { hash = await send(); e = null; } catch (again) { e = again; }
        }
        if (e) { say(statusEl, e.code === 4001 ? "You declined in the wallet. Nothing was sent." : unauthorized(e) ? "The wallet still refuses this account. In the wallet, open its connected sites, connect " + location.host + " with the account you want, and try again." : "The wallet did not send it: " + (e.message || "no reason given") + ".", "bad"); return false; }
      }
      say(statusEl, s.label + ": sent. Waiting for " + st.cfg.chain.name + "…");
      const rcpt = await waitFor(hash);
      if (!rcpt) { say(statusEl, "Sent, but the chain has not confirmed it yet. Look again in a minute.", "bad"); return false; }
      if (rcpt.status !== "0x1") { say(statusEl, "The chain reverted this transaction. Nothing changed.", "bad"); return false; }
      last = hash;
    }
    return last || true;
  } catch (e) {
    say(statusEl, e && e.plain ? e.message : "Something failed: " + ((e && e.message) || "unknown") + ".", "bad");
    return false;
  } finally { button.disabled = false; put(button, idle); refresh(); loadWallet(); setTimeout(() => { refresh(); loadWallet(); }, 2400); }
}

function done(statusEl, text, hash) {
  const a = document.createElement("a");
  a.href = st.cfg.chain.explorer + "/tx/" + hash; a.target = "_blank"; a.rel = "noopener"; a.textContent = "see the transaction";
  say(statusEl, st.cfg.test || typeof hash !== "string" ? text : [text + " ", a], "good");
}

/** The approval a step needs, if the token does not already allow it. */
async function allow(token, symbol, needed) {
  const has = toBig(await read(token, encode("allowance", st.account, st.cfg.contract)));
  if (has >= needed) return [];
  const out = [];
  // some dollars refuse to change a standing approval: it is cleared first
  if (has > 0n) { try { await rpc("eth_call", [{ from: st.account, to: token, data: encode("approve", st.cfg.contract, needed) }, "latest"]); } catch { out.push({ to: token, data: encode("approve", st.cfg.contract, 0), label: "Clear the old " + symbol + " approval" }); } }
  out.push({ to: token, data: encode("approve", st.cfg.contract, needed), label: "Approve " + symbol });
  return out;
}

/** OKB kept aside for the gas of the steps that follow a swap. */
const GAS_ASIDE = 2n * 10n ** 15n;
const stop = (message) => Object.assign(new Error(message), { plain: true });
const canSwapFor = (token) => Boolean(st.cfg.swap) && same(token, ROUTE.dollar);

/**
 * The swap a step needs first, when the wallet holds OKB but not enough of the dollar. A put locks dollars and
 * a call is exercised with dollars; the contract cannot take OKB in their place, so the page buys exactly the
 * missing dollars on a public pool, and the wallet signs that like any other step.
 */
async function fund(token, symbol, needed) {
  const has = toBig(await read(token, encode("balanceOf", st.account)));
  if (has >= needed) return [];
  const short = needed - has, shortN = Number(short) / 1e6;
  if (!canSwapFor(token)) throw stop("This needs " + money(shortN) + " " + symbol + " more than the wallet holds." + (st.cfg.swap ? " With USD₮0 as the dollar, the page swaps OKB for it." : ""));
  const okb = BigInt(await rpc("eth_getBalance", [st.account, "latest"]));
  const room = okb > GAS_ASIDE ? okb - GAS_ASIDE : 0n;
  const guess = st.spot ? BigInt(Math.ceil((shortN / st.spot) * 1.5 * 1e9)) * 10n ** 9n : room;
  const budget = guess < room ? guess : room;
  const about = st.spot ? ", about " + okbOf(shortN / st.spot) + " OKB at the price now" : "";
  const poor = () => stop("This needs " + money(shortN) + " " + symbol + about + ". This wallet holds " + okbOf(Number(okb) / 1e18) + " OKB.");
  if (budget <= 0n) throw poor();
  let cost;
  try { cost = await quoteIn((tx) => rpc("eth_call", [tx, "latest"]), ROUTE, st.account, short, budget); }
  catch { throw budget < guess ? poor() : stop("The " + ROUTE.name + " pool did not quote " + money(shortN) + " " + symbol + ". Try a smaller size, or bring " + symbol + "."); }
  const costN = Number(cost) / 1e18;
  if (st.spot && costN * st.spot > shortN * (1 + MAX_ABOVE_SPOT)) throw stop("For this size the pool asks " + okbOf(costN) + " OKB, more than " + Math.round(MAX_ABOVE_SPOT * 100) + " % above the OKB price. Write a smaller size, or bring " + symbol + ".");
  const most = withRoom(cost);
  if (most > room) throw poor();
  return [{ to: ROUTE.router, data: swapCall(ROUTE, st.account, short, most, Math.floor(Date.now() / 1000) + 1200), value: most, label: "Swap " + okbOf(costN) + " OKB for " + money(shortN) + " " + symbol + " on " + ROUTE.name }];
}

// ---------------------------------------------------------------- hero
let ticketChart, writeChart;

function paintHero() {}

/**
 * The sea behind the title moves: the same shot as the photograph, as a slow loop.
 * The photograph stays until the film can play through, and for good when the visitor asked for less
 * motion or less data. The film stops while the title is off screen or the tab is hidden.
 */
function heroFilm() {
  const v = $("hero-vid");
  if (!v || /[?&]still\b/.test(location.search)) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || (navigator.connection && navigator.connection.saveData)) return;
  // 4K at 60 frames a second on a computer screen; a phone or a small tablet gets the 1080p film, which is more than it displays
  v.src = "assets/sea-" + (Math.min(innerWidth, innerHeight) >= 600 && innerWidth >= 1100 ? "2160" : "1080") + ".mp4";
  let seen = true;
  const run = () => { if (seen && !document.hidden) v.play().catch(() => {}); else v.pause(); };
  v.addEventListener("canplaythrough", () => { v.classList.add("on"); run(); }, { once: true });
  v.addEventListener("error", () => v.remove(), { once: true });
  new IntersectionObserver((es) => { seen = es[0].isIntersecting; run(); }, { threshold: 0.02 }).observe(v);
  document.addEventListener("visibilitychange", run);
  v.load();
}

// ---------------------------------------------------------------- the price history behind the charts
const barFor = (days) => (days <= 2 ? "1H" : days <= 21 ? "4H" : "1D");
/** The candles of a bar, asked once a minute at most. The last one follows the live price. */
function candles(bar) {
  const at = st.candlesAt[bar] || 0;
  if (Date.now() - at > 60000) {
    st.candlesAt[bar] = Date.now();
    api("/candles?bar=" + bar).then((j) => { st.candles[bar] = j.candles; paintForm(); paintTicket(); }).catch(() => { st.candlesAt[bar] = Date.now() - 45000; });
  }
  const rows = st.candles[bar];
  if (!rows || !rows.length || !st.spot) return rows || [];
  const last = rows[rows.length - 1];
  return [...rows.slice(0, -1), [last[0], last[1], Math.max(last[2], st.spot), Math.min(last[3], st.spot), st.spot]];
}

// ---------------------------------------------------------------- markets
const view = (o) => ({ ...o, sizeN: Number(o.size), strikeN: Number(o.strike), premiumN: Number(o.premium) });

function paintFigs() {
  if (st.spot) { put($("f-spot"), "$" + money(st.spot)); put($("f-spot-src"), st.spotSource); }
  if (st.vol) put($("f-vol"), Math.round(st.vol * 100) + " %");
  const open = st.options.filter((o) => o.state === "open");
  const held = st.options.filter((o) => o.state === "sold" && o.secondsLeft > 0).length;
  put($("f-open"), String(open.length));
  put($("f-held"), held + " held, " + st.total + " written in all");
  if (st.cover) {
    const okb = st.cover.find((c) => c.asset === "OKB");
    const usd = st.cover.filter((c) => c.asset !== "OKB").reduce((a, c) => a + Number(c.held), 0);
    put($("f-locked"), amount(okb ? okb.held : 0) + " OKB");
    put($("f-locked2"), "and $" + money(usd) + " in dollars");
  }
}

function paintRows() {
  const list = st.options.filter((o) => o.state === "open" && (st.filter === "all" || o.type === st.filter));
  $("rows-empty").hidden = list.length > 0;
  const box = $("rows");
  const sig = list.map((o) => o.id + ":" + (st.picked === o.id) + ":" + Math.floor(o.secondsLeft / 60) + ":" + (o.market && o.market.modelPerOkb)).join("|");
  if (box.__sig === sig) return;
  box.__sig = sig;
  box.textContent = "";
  for (const o of list) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tr" + (!st.first && !st.seen.has(o.id) ? " new" : ""); b.setAttribute("role", "row");
    b.setAttribute("aria-pressed", String(st.picked === o.id));
    const model = o.market && o.market.model;
    const diff = model ? (Number(o.premium) - model) / model : null;
    b.innerHTML = `<span><span class="kind ${o.type}">${o.type === "put" ? "Put" : "Call"}</span><small>no. ${o.id}</small></span>`
      + `<span>${amount(o.size)} OKB</span><span>${money(o.strike)}</span>`
      + `<span>${day(o.expiry)}<small>${left(o.secondsLeft)}</small></span>`
      + `<span>${premNum(o, o.premium)}<small>${esc(o.premiumAsset)}</small></span>`
      + `<span>${model ? premNum(o, model) : "·"}${diff === null ? "" : `<small class="${diff <= 0 ? "up" : "dn"}">${diff <= 0 ? "" : "+"}${Math.round(diff * 100)} %</small>`}</span>`;
    b.onclick = () => { st.picked = o.id; paintRows(); paintTicket(); };
    box.append(b);
    st.seen.add(o.id);
  }
  st.first = false;
}

function paintTicket() {
  const body = $("ticket-body");
  const o = st.options.find((x) => x.id === st.picked);
  if (!o || !st.cfg.contract) {
    html(body, `<p class="hint">Pick an option on the left.</p>`);
    if (ticketChart) ticketChart.set({ strike: 0, even: null, expiry: 0, premiumUsd: 0, spot: st.spot, vol: st.vol, bar: "4H", candles: candles("4H") });
    return;
  }
  const v = view(o), sym = esc(o.dollar.symbol), mine = same(o.writer, st.account), gone = o.state !== "open";
  const inOkb = o.premiumAsset === "OKB", worth = inOkb ? (o.market && o.market.premiumUsd) || 0 : v.premiumN;
  if (ticketChart) { const bar = barFor(o.secondsLeft / 86400); ticketChart.set({ put: o.type === "put", strike: v.strikeN, expiry: o.expiry, even: o.breakeven || null, size: v.sizeN, premiumUsd: worth, spot: st.spot, vol: st.vol, bar, candles: candles(bar) }); }
  const model = o.market && o.market.model;
  const useAt = o.type === "put" ? "below" : "above";
  html(body, `<h3>OKB ${o.type} at ${money(o.strike)}</h3>
<p class="when">no. ${o.id} · until ${clock(o.expiry)} · ${left(o.secondsLeft)}</p>
<dl>
<div><dt>Size</dt><dd>${amount(o.size)} OKB</dd></div>
<div><dt>You pay now</dt><dd>${esc(prem(o))}${inOkb && worth ? ` <small>≈ $${money(worth)}</small>` : ""}</dd></div>
<div><dt>To exercise, you send</dt><dd>${amount(o.exercise.holderSends.amount)} ${esc(o.exercise.holderSends.asset)}</dd></div>
<div><dt>and you receive</dt><dd>${amount(o.exercise.holderReceives.amount)} ${esc(o.exercise.holderReceives.asset)}</dd></div>
${o.breakeven ? `<div><dt>Even at</dt><dd>OKB ${money(o.breakeven)}</dd></div>` : ""}
${model ? `<div><dt>Model premium</dt><dd>${premNum(o, model)} ${esc(o.premiumAsset)}</dd></div>` : ""}
</dl>
<p class="say">Worth using if OKB is ${useAt} ${money(o.strike)} before it expires. If not, you let it expire and you are out the premium, nothing else.</p>
<button class="bt p wide" id="buy-go" type="button" ${mine || gone ? "disabled" : ""}>${gone ? "No longer on offer" : mine ? "You wrote this one" : "Buy for " + esc(prem(o))}</button>
<p class="status" id="buy-status" role="status"></p>`);
  const go = $("buy-go");
  if (go && !go.onclick) go.onclick = async () => {
    const stat = $("buy-status");
    // a premium in OKB travels with the call itself; a premium in dollars needs the token's approval first
    const ok = await transact(stat, go, async () => (inOkb
      ? [{ to: st.cfg.contract, data: encode("buy", o.id), value: BigInt(o.raw.premium), label: "Buy option no. " + o.id }]
      : [...(await fund(o.dollar.token, o.dollar.symbol, BigInt(o.raw.premium))), ...(await allow(o.dollar.token, o.dollar.symbol, BigInt(o.raw.premium))), { to: st.cfg.contract, data: encode("buy", o.id), label: "Buy option no. " + o.id }]));
    if (ok) { body.__h = ""; done($("buy-status") || stat, "Bought. It is in your options below.", ok); toast("Option no. " + o.id + " is yours."); }
  };
}

// ---------------------------------------------------------------- the writing desk
const dollarOf = () => st.cfg.dollars.find((d) => d.address === $("dollar").value) || st.cfg.dollars[0];

function setKind(isPut) {
  form.put = isPut; form.edited = false;
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-checked", String((b.dataset.kind === "put") === isPut));
  if (st.spot) $("strike").value = String(roundStrike(st.spot, isPut ? -0.08 : 0.08));
  paintChips(); paintForm();
}

function paintChips() {
  if (!st.spot) return;
  const box = $("strike-chips");
  const steps = form.put ? [0, -0.05, -0.1, -0.2] : [0, 0.05, 0.1, 0.2];
  const ks = [...new Set(steps.map((s) => roundStrike(st.spot, s)))];
  const sig = ks.join(",") + form.put;
  if (box.__sig === sig) return;
  box.__sig = sig; box.textContent = "";
  for (const k of ks) { const b = document.createElement("button"); b.type = "button"; b.textContent = money(k); b.dataset.k = String(k); b.onclick = () => { $("strike").value = String(k); form.edited = false; paintForm(); }; box.append(b); }
}

function readForm() {
  const d = dollarOf();
  const out = { put: form.put, days: form.days, dollar: d, payOkb: $("pay").value === "okb", errors: {} };
  const num = (id, name, decimals) => {
    const raw = $(id).value.trim().replace(",", ".");
    if (!raw) { out.errors[id] = "Give " + name + "."; return NaN; }
    try { const units = toUnits(raw, decimals); if (units <= 0n) throw 0; out[id + "Units"] = units; return Number(raw); }
    catch { out.errors[id] = name[0].toUpperCase() + name.slice(1) + " must be a number above zero" + (decimals < 18 ? ", with at most " + decimals + " decimals." : "."); return NaN; }
  };
  out.size = num("size", "a size", 18);
  out.strike = num("strike", "a strike", d.decimals);
  out.expiry = expiryIn(form.days);
  return out;
}

function paintForm() {
  const f = readForm();
  const sym = f.dollar.symbol;
  const okInputs = !Number.isNaN(f.size) && !Number.isNaN(f.strike);
  let model = 0;
  if (okInputs && st.spot && st.vol) {
    const years = (f.expiry - Date.now() / 1000) / (365 * 86400);
    model = fair({ spot: st.spot, strike: f.strike, years, vol: st.vol, put: f.put }).premium * f.size;
  }
  // the premium is asked in OKB or in the strike's dollar; `worth` is its value in dollars either way
  const pin = $("premium"), inOkb = f.payOkb, unit = inOkb ? "OKB" : sym, places = inOkb ? 18 : f.dollar.decimals;
  put($("pay").options[1], sym);
  put($("dollar-what"), f.put ? "The dollars you lock, and the strike, are in" : "If exercised, the strike is paid to you in");
  if (!form.edited && model > 0 && document.activeElement !== pin && (!inOkb || st.spot)) pin.value = inOkb ? Math.max(model / st.spot, 0.0001).toFixed(4) : Math.max(model, 0.01).toFixed(2);
  let premium = NaN, worth = NaN;
  const raw = pin.value.trim().replace(",", ".");
  if (raw) { try { const u = toUnits(raw, places); if (u <= 0n) throw 0; f.premiumUnits = u; premium = Number(raw); worth = inOkb ? (st.spot ? premium * st.spot : NaN) : premium; } catch { f.errors.premium = "The premium must be a number above zero" + (inOkb ? "." : ", with at most " + places + " decimals."); } }
  else if (form.edited) f.errors.premium = "Give a premium.";
  put($("premium-note"), Number.isNaN(premium) || !st.spot ? "" : inOkb ? "≈ $" + money(worth) + " at the OKB price now" : "≈ " + okbOf(premium / st.spot) + " OKB at the OKB price now");

  // what the wallet holds, when one is connected
  let note = "";
  if (st.wallet && okInputs) {
    if (!f.put && f.size > Number(st.wallet.okb)) f.errors.size = "This wallet holds " + amount(st.wallet.okb) + " OKB.";
    const w = st.wallet.dollars.find((x) => same(x.token, f.dollar.address));
    const total = f.size * f.strike;
    if (f.put && w && total > Number(w.balance)) {
      // a put locks dollars: a wallet that only holds OKB swaps for them in the first step
      const short = total - Number(w.balance), okbNeed = st.spot ? short / st.spot : NaN, held = Number(st.wallet.okb);
      if (canSwapFor(f.dollar.address) && okbNeed * 1.01 + 0.002 <= held) note = "A put locks " + money(total) + " " + sym + ". This wallet holds " + money(w.balance) + ", so the first step swaps about " + okbOf(okbNeed) + " OKB for " + money(short) + " " + sym + " on " + ROUTE.name + ".";
      else if (canSwapFor(f.dollar.address) && st.spot) f.errors.size = "A put this size locks " + money(total) + " " + sym + ", about " + okbOf(okbNeed) + " OKB at the price now. This wallet holds " + okbOf(held) + " OKB.";
      else f.errors.size = "A put this size locks " + money(total) + " " + sym + ". This wallet holds " + money(w.balance) + "." + (st.cfg.swap ? " With USD₮0 as the dollar, the page swaps OKB for it." : "");
    }
  }
  put($("size-note"), f.errors.size ? "" : note);
  for (const id of ["size", "strike", "premium"]) {
    const show = form.touched && form.touched[id] ? f.errors[id] || "" : (id === "size" && st.wallet ? f.errors[id] || "" : "");
    put($(id + "-err"), show);
    $(id).closest(".fld").classList.toggle("bad", Boolean(show));
  }
  put($("size-bal"), st.wallet ? amount(st.wallet.okb) + " OKB" + (f.put ? " · " + money((st.wallet.dollars.find((x) => same(x.token, f.dollar.address)) || {}).balance || 0) + " " + sym : "") + " in the wallet" : "");
  put($("expiry-note"), clock(f.expiry));
  if (st.spot && okInputs) { const away = f.strike / st.spot - 1; put($("strike-note"), Math.abs(away) < 0.005 ? "at the OKB price" : Math.abs(Math.round(away * 100)) + " % " + (away > 0 ? "above" : "below") + " OKB at " + money(st.spot)); }
  for (const b of document.querySelectorAll("#strike-chips button")) b.classList.toggle("on", Number(b.dataset.k) === f.strike);
  for (const b of document.querySelectorAll("#expiry-chips button")) b.setAttribute("aria-checked", String(Number(b.dataset.days) === form.days));

  const go = $("write-go");
  if (!go.disabled) put(go, !st.cfg.contract || st.account ? "Write this " + (f.put ? "put" : "call") : "Connect wallet to write");
  if (!okInputs) return f;

  const lockText = f.put ? money(f.size * f.strike) + " " + sym : amount(f.size) + " OKB";
  const years = Math.max(f.expiry - Date.now() / 1000, 0) / (365 * 86400);
  put($("w-lock"), lockText);
  put($("w-model"), !model ? "·" : inOkb && st.spot ? okbOf(model / st.spot) + " OKB" : money(model) + " " + sym);
  put($("w-model-note"), model ? "Black-Scholes, " + Math.round(st.vol * 100) + " % volatility" : "");
  put($("w-premium"), Number.isNaN(premium) ? "·" : (inOkb ? okbOf(premium) : money(premium)) + " " + unit);
  put($("w-premium-usd"), Number.isNaN(worth) ? "" : inOkb ? "≈ $" + money(worth) + ", paid when it is bought" : "paid when it is bought");
  let even = null;
  if (!Number.isNaN(worth)) {
    const per = worth / f.size, base = f.put ? f.size * f.strike : f.size * (st.spot || f.strike);
    const pct = worth / base, days = Math.max((f.expiry - Date.now() / 1000) / 86400, 0.02);
    even = breakeven(f.strike, per, f.put);
    put($("w-even"), "$" + money(even));
    put($("w-even-note"), st.spot ? (Math.abs(even / st.spot - 1) * 100).toFixed(1) + " % " + (even > st.spot ? "above" : "below") + " OKB now" : "");
    put($("w-yield"), (pct * 100).toFixed(pct < 0.1 ? 2 : 1) + " %");
    put($("w-yield-year"), Math.round(pct * (365 / days) * 100).toLocaleString("en-US") + " % a year at this pace");
  } else { for (const id of ["w-even", "w-yield"]) put($(id), "·"); for (const id of ["w-even-note", "w-yield-year"]) put($(id), ""); }
  const odds = st.spot && st.vol ? chance({ spot: st.spot, strike: f.strike, years, vol: st.vol, put: f.put }) : null;
  put($("w-chance"), odds === null ? "·" : odds < 0.01 ? "under 1 %" : Math.round(odds * 100) + " %");
  const K = money(f.strike), total = money(f.size * f.strike), sz = amount(f.size);
  html($("w-out-a"), f.put
    ? `If OKB trades <b>below ${K}</b>, the holder may deliver ${sz} OKB and take your ${total} ${esc(sym)}. You end up holding OKB bought at ${K}.`
    : `If OKB trades <b>above ${K}</b>, the holder may pay you ${total} ${esc(sym)} and take your ${sz} OKB. You sold at ${K}.`);
  html($("w-out-b"), f.put
    ? `If it stays <b>above</b> until ${day(f.expiry)}, you take your ${esc(sym)} back. The premium is yours either way.`
    : `If it stays <b>below</b> until ${day(f.expiry)}, you take your OKB back. The premium is yours either way.`);
  if (writeChart) { const bar = barFor(form.days); writeChart.set({ put: f.put, strike: f.strike, expiry: f.expiry, even, size: f.size, premiumUsd: Number.isNaN(worth) ? 0 : worth, spot: st.spot, vol: st.vol, bar, candles: candles(bar) }); }
  return f;
}

async function submitWrite(e) {
  e.preventDefault();
  form.touched = { size: true, strike: true, premium: true };
  const f = paintForm();
  const stat = $("write-status"), go = $("write-go");
  if (!f || Object.keys(f.errors).length || !f.premiumUnits) { say(stat, "Check the fields above.", "bad"); return; }
  const c = st.cfg.contract, d = f.dollar;
  const ok = await transact(stat, go, async () => {
    if (f.put) {
      const need = costOf(f.sizeUnits, f.strikeUnits);
      return [...(await fund(d.address, d.symbol, need)), ...(await allow(d.address, d.symbol, need)), { to: c, data: encode("writePut", d.address, f.sizeUnits, f.strikeUnits, f.expiry, f.premiumUnits, f.payOkb), label: "Write the put" }];
    }
    return [{ to: c, data: encode("writeCall", d.address, f.strikeUnits, f.expiry, f.premiumUnits, f.payOkb), value: f.sizeUnits, label: "Write the call" }];
  });
  if (ok) { done(stat, "Written. It is on offer now, and in your options below.", ok); toast("Your " + (f.put ? "put" : "call") + " is on offer."); form.edited = false; }
}

// ---------------------------------------------------------------- positions
function card(o, role) {
  const sym = esc(o.dollar.symbol), kind = o.type === "put" ? "Put" : "Call";
  let state = "", text = "", action = "";
  const sends = `${amount(o.exercise.holderSends.amount)} ${esc(o.exercise.holderSends.asset)}`, gets = `${amount(o.exercise.holderReceives.amount)} ${esc(o.exercise.holderReceives.asset)}`;
  if (role === "held") {
    if (o.state === "sold" && o.secondsLeft > 0) {
      state = left(o.secondsLeft) + " left";
      const worth = o.market && o.market.intrinsicPerOkb > 0;
      text = `Send ${sends}, receive ${gets}. ${o.market ? (worth ? "In the money: OKB is " + money(o.market.okb) + "." : "Out of the money: OKB is " + money(o.market.okb) + ".") : ""}`;
      action = `<button class="bt ${worth ? "p" : "s"}" data-act="exercise" data-id="${o.id}" type="button">Exercise</button>`;
      if (st.cfg.keeper) action = `<div class="two">${action}<button class="bt s" data-act="guard" data-id="${o.id}" type="button">Guard with a post-quantum key</button></div>`;
    } else if (o.state === "exercised") { state = "exercised"; text = `You sent ${sends} and received ${gets}.`; }
    else { state = "expired"; text = "It expired without being used."; }
  } else {
    const lock = `${amount(o.collateral.amount)} ${esc(o.collateral.asset)}`;
    if (o.state === "open") { state = "on offer"; text = `${lock} locked. Asking ${esc(prem(o))}.`; action = `<button class="bt s" data-act="cancel" data-id="${o.id}" type="button">Take it off the market</button>`; }
    else if (o.state === "lapsed") { state = "not sold"; text = `Nobody bought it. ${lock} is waiting for you.`; action = `<button class="bt p" data-act="cancel" data-id="${o.id}" type="button">Take the collateral back</button>`; }
    else if (o.state === "sold" && o.secondsLeft > 0) { state = "held · " + left(o.secondsLeft) + " left"; text = `You were paid ${esc(prem(o))}. ${lock} stays locked until ${day(o.expiry)} unless the holder exercises.`; }
    else if (o.state === "sold") { state = "expired unused"; text = `You kept the premium. ${lock} is waiting for you.`; action = `<button class="bt p" data-act="reclaim" data-id="${o.id}" type="button">Take the collateral back</button>`; }
    else if (o.state === "exercised") { state = "exercised"; text = `The holder used it: you received ${sends} for your ${gets}, and kept the premium.`; }
    else if (o.state === "cancelled") { state = "withdrawn"; text = "You took it off the market. The collateral came back."; }
    else { state = "closed"; text = "It expired and the collateral came back to you."; }
  }
  return `<article class="card"><header><b>${kind} at ${money(o.strike)}</b><span>${esc(state)}</span></header><p>${amount(o.size)} OKB · no. ${o.id} · ${day(o.expiry)}</p><p>${text}</p>${action}</article>`;
}

function paintPositions() {
  if (!st.cfg || !st.cfg.contract) return;
  $("pos-gate").hidden = Boolean(st.account);
  $("pos").hidden = !st.account;
  if (!st.account) return;
  const rank = (o) => (o.state === "sold" && o.secondsLeft > 0 ? 0 : o.state === "open" ? 1 : o.state === "lapsed" || o.state === "sold" ? 0 : 3);
  const held = st.options.filter((o) => same(o.holder, st.account)).sort((a, b) => rank(a) - rank(b)).slice(0, 12);
  const written = st.options.filter((o) => same(o.writer, st.account)).sort((a, b) => rank(a) - rank(b)).slice(0, 18);
  html($("held"), held.length ? held.map((o) => card(o, "held")).join("") : `<p class="none">This wallet holds no option. <a class="lnk" href="#markets">See what is on offer.</a></p>`);
  if (st.cfg.keeper) {
    const mine = pqAccounts(), under = st.options.filter((o) => o.guarded && mine.includes(o.guarded.account));
    html($("guarded"), under.length ? under.map(guardCard).join("") : `<p class="none">Nothing rests under a post-quantum key from this browser.</p>`);
  }
  html($("written"), written.length ? written.map((o) => card(o, "written")).join("") : `<p class="none">This wallet wrote no option. <a class="lnk" href="#write">Write one.</a></p>`);
  const w = st.wallet, box = $("waiting");
  const due = w ? [...(Number(w.waitingOkb) > 0 ? [{ asset: ZERO, text: amount(w.waitingOkb) + " OKB" }] : []), ...w.dollars.filter((d) => Number(d.waiting) > 0).map((d) => ({ asset: d.token, text: money(d.waiting) + " " + d.symbol }))] : [];
  box.hidden = !due.length;
  html(box, due.map((d) => `<span>${esc(d.text)} is kept for you in the contract.</span><button class="bt p" data-act="withdraw" data-asset="${d.asset}" type="button">Withdraw</button>`).join(""));
}

async function positionAction(e) {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const stat = $("pos-status"), act = b.dataset.act, c = st.cfg.contract;
  if (act === "withdraw") { const ok = await transact(stat, b, [{ to: c, data: encode("withdraw", b.dataset.asset), label: "Withdraw" }]); if (ok) done(stat, "Withdrawn to your wallet.", ok); return; }
  const o = st.options.find((x) => x.id === Number(b.dataset.id));
  if (!o) return;
  if (act === "guard") return pqGuard(o, b, stat);
  if (act === "release") return pqRelease(o, b, stat);
  if (act === "cancel" || act === "reclaim") { const ok = await transact(stat, b, [{ to: c, data: encode(act, o.id), label: "Take the collateral back" }]); if (ok) done(stat, "The collateral is back in your wallet.", ok); return; }
  if (act === "exercise") {
    const ok = await transact(stat, b, async () => o.type === "put"
      ? [{ to: c, data: encode("exercise", o.id), value: BigInt(o.raw.size), label: "Exercise the put" }]
      : [...(await fund(o.dollar.token, o.dollar.symbol, costOf(BigInt(o.raw.size), BigInt(o.raw.strike)))), ...(await allow(o.dollar.token, o.dollar.symbol, costOf(BigInt(o.raw.size), BigInt(o.raw.strike)))), { to: c, data: encode("exercise", o.id), label: "Exercise the call" }]);
    if (ok) { done(stat, "Exercised: " + amount(o.exercise.holderReceives.amount) + " " + o.exercise.holderReceives.asset + " is in your wallet.", ok); toast("Option no. " + o.id + " exercised."); }
  }
}

// ---------------------------------------------------------------- post-quantum keys
// The keeper holds an option behind a hash-based key. The key is made here, kept in this browser,
// and signs here: nothing about it ever reaches a server.
const pqKey = () => "xoptions.pq." + st.cfg.keeper.toLowerCase();
function pqLoad() { try { const v = JSON.parse(localStorage.getItem(pqKey())); return Array.isArray(v) ? v : []; } catch { return []; } }
function pqSave(keys) { localStorage.setItem(pqKey(), JSON.stringify(keys)); }
const pqAccounts = () => pqLoad().flatMap((k) => k.accounts);

/** Shows a recovery code. Resolves true once the person says it is saved (or simply closes, when asked to look). */
function pqShow(code, look = false) {
  return new Promise((resolve) => {
    const dlg = $("pqd"), saved = $("pqd-saved"), go = $("pqd-go");
    put($("pqd-code"), code);
    saved.checked = look; go.disabled = !look; put(go, look ? "Done" : "Continue");
    saved.parentElement.hidden = look; $("pqd-cancel").hidden = look;
    saved.onchange = () => { go.disabled = !saved.checked; };
    $("pqd-copy").onclick = () => navigator.clipboard.writeText(code).then(() => toast("Recovery code copied."), () => toast("Select the code and copy it by hand."));
    const end = (v) => { dlg.close(); put($("pqd-code"), ""); resolve(v); };
    go.onclick = () => end(true);
    $("pqd-cancel").onclick = () => end(false);
    dlg.addEventListener("cancel", () => { put($("pqd-code"), ""); resolve(false); }, { once: true });
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
  });
}

/** The key this browser guards with, and its keeper account: both are made on first use. */
async function pqEnsure(stat, button) {
  let keys = pqLoad();
  if (!keys.length) {
    const code = wots.toCode(wots.newSeed());
    if (!(await pqShow(code))) { say(stat, "Nothing was done: the code has to be saved first."); return null; }
    keys = [{ code, accounts: [], signed: {} }]; pqSave(keys);
    paintQuantum();
  }
  const k = keys[0];
  if (!k.accounts.length) {
    const hash = await transact(stat, button, [{ to: st.cfg.keeper, data: keeperCall.open(wots.publicKey(wots.fromCode(k.code), 0)), label: "Open your keeper account" }]);
    if (typeof hash !== "string") return null;
    const rcpt = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
    const log = rcpt && (rcpt.logs || []).find((l) => same(l.address, st.cfg.keeper) && l.topics[0] === KTOPICS.Opened);
    if (!log) { say(stat, "The account was opened, but its number could not be read. Reload the page and paste your recovery code below.", "bad"); return null; }
    k.accounts.push(Number(BigInt(log.topics[1]))); pqSave(keys);
  }
  return k;
}

async function pqGuard(o, b, stat) {
  const k = await pqEnsure(stat, b);
  if (!k) return;
  const acc = k.accounts[0];
  const ok = await transact(stat, b, [
    { to: st.cfg.keeper, data: keeperCall.expect(o.id, acc), label: "Name the key that guards it" },
    { to: st.cfg.contract, data: encode("hand", o.id, st.cfg.keeper), label: "Hand the option to the keeper" },
  ]);
  if (ok) { done(stat, "Option no. " + o.id + " now rests behind your post-quantum key (keeper account " + acc + ").", ok); toast("Option no. " + o.id + " is under guard."); }
}

async function pqRelease(o, b, stat) {
  const keys = pqLoad(), k = keys.find((x) => x.accounts.includes(o.guarded.account));
  if (!k) { say(stat, "This browser does not hold the key of keeper account " + o.guarded.account + ". Paste its recovery code in the Post-quantum section.", "bad"); return; }
  if (!(await connect())) return;
  const to = st.account, acc = o.guarded.account, keeper = st.cfg.keeper;
  if (same(to, o.writer)) { say(stat, "The writer of an option cannot hold it. Connect another wallet to receive it.", "bad"); return; }
  let a;
  try { a = decodeAccount(await read(keeper, keeperCall.account(acc))); } catch { say(stat, "The keeper did not answer. Try again.", "bad"); return; }
  const seed = wots.fromCode(k.code);
  if (wots.publicKey(seed, a.uses) !== a.key) { say(stat, "The code in this browser is not the current key of keeper account " + acc + ".", "bad"); return; }
  // a one-time key signs one request, ever: what it signed is written down before it signs
  const tag = acc + ":" + a.uses, before = k.signed && k.signed[tag];
  if (before && (before.option !== o.id || !same(before.to, to))) { say(stat, "This key has already signed the release of option no. " + before.option + " to " + short(before.to) + ". A one-time key signs a single request: finish that release first, from that wallet.", "bad"); return; }
  k.signed = { ...(k.signed || {}), [tag]: { option: o.id, to } }; pqSave(keys);
  const next = wots.publicKey(seed, a.uses + 1);
  const message = wots.releaseDigest({ domain: KDOMAIN, chainId: st.cfg.chain.id, keeper, account: acc, uses: a.uses, option: o.id, to, next });
  const sig = wots.sign(seed, a.uses, message);
  const ok = await transact(stat, b, [{ to: keeper, data: keeperCall.release(o.id, to, next, sig), label: "Release the option" }]);
  if (ok) { done(stat, "Released: option no. " + o.id + " is in your wallet again, and your next key is in place.", ok); toast("Option no. " + o.id + " released."); }
}

function guardCard(o) {
  const alive = o.state === "sold" && o.secondsLeft > 0, worth = o.market && o.market.intrinsicPerOkb > 0;
  const text = alive
    ? "Keeper account " + o.guarded.account + " guards it. Your wallet's key cannot move it; the code kept in this browser can." + (o.market ? (worth ? " It is in the money: release it to exercise." : " Out of the money: OKB is " + money(o.market.okb) + ".") : "")
    : "It expired under guard.";
  const action = alive ? '<button class="bt ' + (worth ? "p" : "s") + '" data-act="release" data-id="' + o.id + '" type="button">Release to my wallet</button>' : "";
  return '<article class="card guard"><header><b>' + (o.type === "put" ? "Put" : "Call") + " at " + money(o.strike) + "</b><span>" + esc(alive ? left(o.secondsLeft) + " left" : "expired") + "</span></header><p>" + amount(o.size) + " OKB · no. " + o.id + " · " + day(o.expiry) + "</p><p>" + esc(text) + "</p>" + action + "</article>";
}

function paintQuantum() {
  if (!st.cfg || !st.cfg.keeper) return;
  put($("pq-count"), String(st.options.filter((o) => o.guarded).length));
  $("pq-show").hidden = !pqLoad().length;
}

async function pqTry() {
  const stat = $("pq-try-status"), b = $("pq-try"), keeper = st.cfg.keeper;
  b.disabled = true;
  try {
    const t0 = performance.now(), seed = wots.newSeed(), key = wots.publicKey(seed, 0);
    const message = toHex(crypto.getRandomValues(new Uint8Array(32))), sig = wots.sign(seed, 0, message);
    const ms = Math.max(1, Math.round(performance.now() - t0));
    say(stat, "Signed in this tab in " + ms + " ms. Asking " + st.cfg.chain.name + "…");
    const bent = sig.slice(); bent[7] = bent[8];
    const [good, bad] = await Promise.all([read(keeper, keeperCall.verify(key, message, sig)), read(keeper, keeperCall.verify(key, message, bent))]);
    if (decodeBool(good) && !decodeBool(bad)) say(stat, "Signed in this tab in " + ms + " ms: 67 values, 2,144 bytes. " + st.cfg.chain.name + " ran the keeper's code and accepted it, then refused the same signature with one value changed.", "good");
    else say(stat, st.cfg.chain.name + " did not answer as expected. Nothing here should be trusted until it does.", "bad");
  } catch { say(stat, st.cfg.chain.name + " did not answer. Try again.", "bad"); }
  finally { b.disabled = false; }
}

/** Takes a recovery code made elsewhere and finds the keeper accounts it guards. */
async function pqUseCode(e) {
  e.preventDefault();
  const stat = $("pq-code-status"), input = $("pq-code-in"), b = $("pq-code-use");
  let seed, code;
  try { seed = wots.fromCode(input.value); code = wots.toCode(seed); } catch (err) { say(stat, err.message, "bad"); return; }
  b.disabled = true; say(stat, "Looking for the accounts this key guards…");
  try {
    const total = decodeCount(await read(st.cfg.keeper, keeperCall.count())), mine = [];
    for (let i = Math.max(0, total - 400); i < total; i++) {
      const a = decodeAccount(await read(st.cfg.keeper, keeperCall.account(i)));
      if (wots.publicKey(seed, a.uses) === a.key) mine.push(i);
    }
    const keys = pqLoad().filter((k) => k.code !== code);
    keys.push({ code, accounts: mine, signed: {} }); pqSave(keys);
    input.value = "";
    say(stat, mine.length ? "This browser now holds the key of keeper account" + (mine.length > 1 ? "s " : " ") + mine.join(", ") + "." : "The code is right, but no keeper account uses it yet.", mine.length ? "good" : "");
    paintQuantum(); paintPositions();
  } catch { say(stat, "The keeper did not answer. Try again.", "bad"); }
  finally { b.disabled = false; }
}

// ---------------------------------------------------------------- checks
function checkRow(id, name) {
  const r = document.createElement("div"); r.className = "ck busy"; r.id = "ck-" + id;
  r.innerHTML = `<i class="dot"></i><b>${esc(name)}</b><span>Reading…</span><em></em>`;
  return r;
}
function checkSet(id, ok, text, link) {
  const r = $("ck-" + id); if (!r) return;
  r.className = "ck " + (ok === null ? "" : ok ? "ok" : "no");
  r.children[2].innerHTML = text;
  r.children[3].innerHTML = link ? `<a href="${esc(link[1])}" target="_blank" rel="noopener">${esc(link[0])}</a>` : "";
}

async function runChecks() {
  const c = st.cfg, box = $("check-rows");
  const rows = [["chain", "The chain"], ["price", "The OKB price"], ...(c.contract ? [["code", "The contract"], ["cover", "The collateral"], ["book", "The book"]] : [["dry", "The contract"]]), ...(c.keeper ? [["keeper", "The keeper"]] : []), ["server", "The server"]];
  box.textContent = ""; for (const [id, name] of rows) box.append(checkRow(id, name));

  rpc("eth_blockNumber").then(async (h) => {
    const id = parseInt(await rpc("eth_chainId"), 16);
    checkSet("chain", id === c.chain.id, `${esc(c.chain.name)}, chain ${id}, block ${parseInt(h, 16).toLocaleString("en-US")}, asked from this browser at <code>${esc(new URL(c.chain.rpc[0]).host)}</code>.`, c.test ? null : ["explorer", c.chain.explorer]);
  }).catch(() => checkSet("chain", false, "The chain did not answer this browser."));

  fetch("https://www.okx.com/api/v5/market/ticker?instId=OKB-USDT").then((r) => r.json()).then((j) => {
    const theirs = Number(j.data[0].last), gap = st.spot ? Math.abs(theirs - st.spot) / theirs : 1;
    checkSet("price", gap < 0.01, `OKX answers ${money(theirs)} to this browser. This page shows ${st.spot ? money(st.spot) : "nothing yet"}${st.spot ? ", " + (gap * 100).toFixed(2) + " % apart" : ""}.`, ["OKX market", "https://www.okx.com/trade-spot/okb-usdt"]);
  }).catch(() => checkSet("price", null, "OKX did not answer this browser directly. This page shows " + (st.spot ? money(st.spot) : "nothing yet") + "."));

  if (c.contract) {
    Promise.all([rpc("eth_getCode", [c.contract, "latest"]), read(c.contract, encode("quoteA")), read(c.contract, encode("quoteB")), import("./core/bytecode.mjs")]).then(async ([code, a, b, { CREATION }]) => {
      const bytes = (code.length - 2) / 2;
      // the chain runs the published creation code in a call that sends nothing: the result is what a deployment leaves behind
      const built = await rpc("eth_call", [{ data: CREATION + a.slice(2) + b.slice(2) }, "latest"]).catch(() => null);
      const sameCode = built ? built.toLowerCase() === code.toLowerCase() : bytes === RUNTIME_BYTES;
      checkSet("code", sameCode, `${bytes.toLocaleString("en-US")} bytes of code at <code>${esc(c.contract)}</code>${sameCode ? (built ? ", byte for byte what the published source produces when this chain runs it." : ", the size the published source compiles to.") + " No owner, no fee, no upgrade." : ". It is not what the published source produces."}`, ["source", "source/"]);
    }).catch(() => checkSet("code", false, "The contract's code could not be read."));

    Promise.all([{ address: ZERO, symbol: "OKB", decimals: 18 }, ...c.dollars].map(async (a) => { const [held, needed] = decodePair(await read(c.contract, encode("cover", a.address))); return { a, held, needed }; })).then((list) => {
      const live = list.filter((x) => x.needed > 0n || x.held > 0n);
      checkSet("cover", list.every((x) => x.held >= x.needed), live.length ? live.map((x) => `${amount(fromUnits(x.held, x.a.decimals))} ${esc(x.a.symbol)} held for ${amount(fromUnits(x.needed, x.a.decimals))} owed`).join(" · ") + ". Read from the contract by this browser." : "Nothing is locked right now, and nothing is owed.");
    }).catch(() => checkSet("cover", false, "The collateral could not be read."));

    read(c.contract, encode("count")).then((n) => {
      const chain = Number(toBig(n));
      checkSet("book", chain === st.total, `The contract counts ${chain} option${chain === 1 ? "" : "s"}. This page lists ${st.total}.`);
    }).catch(() => checkSet("book", false, "The book could not be read."));
  } else {
    import("./core/bytecode.mjs").then(async ({ CREATION }) => {
      const data = CREATION + c.dollars.slice(0, 2).map((d) => d.address.slice(2).toLowerCase().padStart(64, "0")).join("");
      const [code, gas] = await Promise.all([rpc("eth_call", [{ data }, "latest"]), rpc("eth_estimateGas", [{ data }]).catch(() => null)]);
      const bytes = (code.length - 2) / 2;
      checkSet("dry", bytes === RUNTIME_BYTES, `${esc(c.chain.name)} ran the contract's constructor in a dry run and returned ${bytes.toLocaleString("en-US")} bytes of code${gas ? ", for " + parseInt(gas, 16).toLocaleString("en-US") + " gas" : ""}. Nothing was sent.`, ["source", "source/"]);
    }).catch(() => checkSet("dry", null, "The dry run did not answer."));
  }
  if (c.keeper) {
    Promise.all([rpc("eth_getCode", [c.keeper, "latest"]), import("./core/keeper-bytecode.mjs")]).then(async ([code, { KCREATION }]) => {
      const bytes = (code.length - 2) / 2;
      const built = await rpc("eth_call", [{ data: KCREATION + c.contract.slice(2).toLowerCase().padStart(64, "0") }, "latest"]).catch(() => null);
      const sameCode = built ? built.toLowerCase() === code.toLowerCase() : bytes === KRUNTIME_BYTES;
      checkSet("keeper", sameCode, `${bytes.toLocaleString("en-US")} bytes of code at <code>${esc(c.keeper)}</code>${sameCode ? ", byte for byte what the published source produces. It checks Winternitz signatures over SHA-256 on the chain. No owner, no fee, no upgrade." : ". It is not what the published source produces."}`, ["source", "source/"]);
    }).catch(() => checkSet("keeper", false, "The keeper's code could not be read."));
  }
  checkSet("server", true, "It reads prices and the chain. It holds no key and sends no transaction: every transaction is signed and sent by your own wallet.", ["its code", "source/"]);
}

// ---------------------------------------------------------------- loops
async function loadMarket() {
  try {
    const m = await api("/market");
    st.spot = m.okb.usd; st.spotSource = m.okb.source; if (m.volatility30d) st.vol = m.volatility30d;
    paintHero(); paintFigs(); paintChips();
    if (!$("strike").value) $("strike").value = String(roundStrike(st.spot, form.put ? -0.08 : 0.08));
    paintForm(); paintTicket();
  } catch { /* the last figures stay */ }
}

async function refresh() {
  if (!st.cfg.contract) return;
  try {
    const [book, cover] = await Promise.all([api("/options"), api("/cover").catch(() => null)]);
    st.options = book.options; st.total = book.total; if (cover) st.cover = cover.assets;
    paintFigs(); paintRows(); paintPositions(); paintQuantum();
    if (st.picked !== null) paintTicket();
  } catch { /* the last reading stays */ }
}

function reveal() {
  const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { e.target.classList.add("seen"); io.unobserve(e.target); } }, { threshold: 0.08 });
  for (const el of document.querySelectorAll(".head,.figs,.desk,.steps,.checks,.faq,.gate")) { el.classList.add("rv"); io.observe(el); }
}

async function start() {
  st.cfg = await (await fetch("config.json", { cache: "no-store" })).json();
  const c = st.cfg;
  if (c.contract) { root.dataset.chain = "1"; $("cta-buy").href = "#markets"; $("nav-options").href = "#markets"; const f = $("contract-foot"); f.hidden = false; f.href = c.chain.explorer + "/address/" + c.contract; f.target = "_blank"; f.rel = "noopener"; }
  if (c.contract && c.keeper) {
    root.dataset.keeper = "1";
    const a = $("pq-address"); a.href = c.chain.explorer + "/address/" + c.keeper; put(a, c.keeper);
    $("pq-try").onclick = pqTry; $("pq-code-form").onsubmit = pqUseCode;
    $("pq-show").onclick = () => { const k = pqLoad()[0]; if (k) pqShow(k.code, true); };
    paintQuantum();
  }
  const L = c.links || {};
  if (L.x) { for (const id of ["x-link", "x-foot"]) { const a = $(id); a.href = L.x; a.target = "_blank"; a.rel = "noopener"; a.hidden = false; } }
  if (L.github) { for (const id of ["gh-link", "gh-foot"]) { const a = $(id); a.href = L.github; a.target = "_blank"; a.rel = "noopener"; a.hidden = false; } }
  if (L.ca) { const b = $("ca"); b.hidden = false; put($("ca-short"), L.ca.slice(0, 6) + "…" + L.ca.slice(-4)); b.onclick = () => navigator.clipboard.writeText(L.ca).then(() => toast("Token address copied.")); }
  const sel = $("dollar");
  for (const d of c.dollars) { const o = document.createElement("option"); o.value = d.address; o.textContent = d.symbol; sel.append(o); }

  if (c.contract) ticketChart = panel($("ticket-chart"), { side: "buyer" });
  writeChart = panel($("write-chart"), { side: "writer" });

  if (st.cfg.film) heroFilm();
  const scrolled = () => document.querySelector(".nav").classList.toggle("down", scrollY > 24);
  addEventListener("scroll", scrolled, { passive: true }); scrolled();
  reveal();

  $("wallet").onclick = async () => { if (!st.account) return connect(); if (!st.chainOk) { try { await toChain(); } catch { toast("The wallet did not switch."); } return; } $("positions").scrollIntoView(); };
  $("pos-connect").onclick = connect;
  $("pos").addEventListener("click", positionAction);
  for (const b of document.querySelectorAll(".seg button")) b.onclick = () => setKind(b.dataset.kind === "put");
  for (const a of document.querySelectorAll("[data-nav-kind]")) a.addEventListener("click", () => { const wantPut = a.dataset.navKind === "put"; if (form.put !== wantPut) setKind(wantPut); });
  for (const b of document.querySelectorAll("#expiry-chips button")) b.onclick = () => { form.days = Number(b.dataset.days); form.edited = false; paintForm(); };
  for (const b of document.querySelectorAll(".tabs button")) b.onclick = () => { st.filter = b.dataset.filter; for (const x of document.querySelectorAll(".tabs button")) x.setAttribute("aria-selected", String(x === b)); paintRows(); };
  for (const id of ["size", "strike"]) $(id).addEventListener("input", () => { form.touched = { ...(form.touched || {}), [id]: true }; form.edited = false; paintForm(); });
  $("premium").addEventListener("input", () => { form.edited = true; form.touched = { ...(form.touched || {}), premium: true }; paintForm(); });
  $("premium-reset").onclick = () => { form.edited = false; paintForm(); };
  $("dollar").onchange = () => paintForm();
  $("pay").onchange = () => { form.edited = false; paintForm(); };
  $("form").addEventListener("submit", submitWrite);
  $("check-again").onclick = runChecks;

  await loadMarket();
  await refresh();
  runChecks();
  setInterval(() => { if (!document.hidden) loadMarket(); }, 6000);
  setInterval(() => { if (!document.hidden) refresh(); }, 7000);
  setInterval(() => { if (!document.hidden && st.account) loadWallet(); }, 15000);

  // come back to the wallet used last time, without opening it
  let lastUsed = ""; try { lastUsed = localStorage.getItem("ol.wallet") || ""; } catch { /* private mode */ }
  if (lastUsed) setTimeout(() => { const w = wallets().find((x) => (x.info.rdns || x.info.name) === lastUsed); if (w) useWallet(w, true).catch(() => {}); }, 400);
}

start().catch(() => { const st = document.querySelector(".stage"); if (st) st.classList.add("nogl"); toast("The page could not start. Reload it."); });
