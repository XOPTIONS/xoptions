// The routes. Everything here is read: prices from public sources, options from the contract.
// The server holds no key and sends no transaction: a wallet signs in the browser and sends it itself.
import { fair, breakeven, roundStrike, expiryIn } from "../../core/pricing.mjs";
import { RUNTIME_BYTES, SEL } from "../../core/abi.mjs";
import { isAddress } from "../../core/codec.mjs";
import { describe as plain, round } from "./book.mjs";

const NAME = "XOPTIONS";
const JSON_HEAD = { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" };
const send = (status, data, extra = {}) => ({ status, headers: { ...JSON_HEAD, "cache-control": "no-store", ...extra }, body: JSON.stringify(data) });
const fail = (status, code, message, extra) => send(status, { error: { code, message } }, extra);

const ROUTES = [
  ["GET", "/v1/health", "What runs, read at this instant: chain head, contract, price, book."],
  ["GET", "/v1/market", "OKB spot, its last month of daily closes and the yearly volatility they give."],
  ["GET", "/v1/candles", "OKB price candles from OKX, oldest first. Query: bar (1H, 4H or 1D)."],
  ["GET", "/v1/quote", "A model premium. Query: type (call or put), strike, days or expiry, size, vol (optional)."],
  ["GET", "/v1/options", "Every option in the contract. Query: state, type, writer, holder."],
  ["GET", "/v1/options/{id}", "One option."],
  ["GET", "/v1/cover", "What the contract holds and what it must hold, per asset."],
  ["GET", "/v1/wallet", "Balances, approvals and pending payments of one wallet. Query: address."],
  ["GET", "/v1/contract", "Where the contract is, what code is there, how to call it."],
  ["GET", "/v1/keeper", "The post-quantum keeper: where it is, its code, the options it guards."],
  ["GET", "/v1/keeper/account", "One keeper account: its current one-time key and how many it has used. Query: id."],
];

export function createApp({ site, links = {}, chain, deployment = {}, market, book, rpc, keeper = null, keeperFacts = {}, now = () => Date.now() }) {
  const hits = new Map();
  function limited(ip) {
    const minute = Math.floor(now() / 60000);
    const k = ip + ":" + minute;
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (hits.size > 5000) for (const key of hits.keys()) if (!key.endsWith(":" + minute)) hits.delete(key);
    return n > 240;
  }
  const live = Boolean(book);

  async function prices() {
    const [s, v] = await Promise.all([market.spot().catch(() => null), market.vol().catch(() => null)]);
    return { spot: s, vol: v };
  }

  function contractFacts() {
    return {
      address: deployment.address,
      ...(deployment.block ? { block: deployment.block } : {}),
      ...(deployment.tx ? { transaction: deployment.tx } : {}),
      ...(deployment.deployer ? { deployer: deployment.deployer } : {}),
      explorer: chain.explorer + "/address/" + deployment.address,
    };
  }

  async function health() {
    const [head, p] = await Promise.all([rpc.call("eth_blockNumber").then((h) => parseInt(h, 16)).catch(() => null), prices()]);
    const out = {
      product: NAME,
      summary: "",
      chain: { name: chain.name, id: chain.id, ...(head ? { head } : {}), rpc: chain.rpc[0] },
    };
    if (live) {
      const [all, cover, code, quotes] = await Promise.all([book.all().catch(() => null), book.cover().catch(() => null), book.bytecode().catch(() => null), book.quotes().catch(() => null)]);
      out.contract = { ...contractFacts(), ...(code ? { codeBytes: code.bytes, codeMatchesSource: code.matches === undefined ? code.bytes === RUNTIME_BYTES : code.matches } : {}), owner: "none", fee: "none", upgradeable: false, priceFeed: "none: settled by delivery at the strike", premium: "in OKB or in dollars, as the writer names it", ...(quotes ? { dollars: quotes.map((q) => ({ symbol: q.symbol, token: q.address })) } : {}) };
      if (all) {
        const count = (s) => all.options.filter((o) => o.state === s).length;
        out.book = { options: all.total, onOffer: all.options.filter((o) => o.state === "open" && o.expiry * 1000 > now()).length, held: count("sold"), exercised: count("exercised") };
      }
      if (cover) out.cover = cover;
      if (keeper) out.postQuantum = { keeper: keeper.address, signature: "Winternitz one-time, SHA-256, checked on the chain", protects: "who may take a guarded option out of the keeper", notCovered: "the chain's own signatures, the gas payer, the writer's side" };
    }
    if (p.spot) out.market = { okbUsd: p.spot.usd, source: p.spot.source, ...(p.vol ? { volatility30d: round(p.vol.yearly, 4) } : {}) };
    out.summary = live
      ? `XOPTIONS settles calls and puts on OKB on X Layer. ${out.book ? out.book.options + " option" + (out.book.options === 1 ? "" : "s") + " written, " + out.book.onOffer + " on offer. " : ""}Every option is backed in full by collateral locked in the contract; the server holds no key.`
      : "XOPTIONS prices calls and puts on OKB from live market data. The server holds no key.";
    out.custody = { server: "holds no key and sends no transaction", collateral: live ? "locked in the contract until exercise, cancellation or expiry" : "none" };
    out.links = { site, docs: site + "/docs.html", source: site + "/source/", ...links };
    out.routes = ROUTES.filter((r) => (live || !/options|cover|wallet|contract/.test(r[1])) && (keeper || !/keeper/.test(r[1]))).map(([method, path, what]) => ({ method, path: "/api" + path, what }));
    return send(200, out);
  }

  async function quote(q) {
    const type = (q.get("type") || "call").toLowerCase();
    if (type !== "call" && type !== "put") return fail(400, "bad-type", "type must be call or put.");
    const p = await prices();
    if (!p.spot) return fail(502, "no-price", "No price source answered. Nothing is quoted from an old price.");
    const num = (name, fallback) => { const raw = q.get(name); if (raw === null || raw === "") return fallback; const n = Number(raw); return Number.isFinite(n) ? n : NaN; };
    const strike = num("strike", roundStrike(p.spot.usd, type === "put" ? -0.08 : 0.08));
    const size = num("size", 1);
    let expiry = num("expiry", NaN), days = num("days", 7);
    if (Number.isNaN(strike) || !(strike > 0) || strike > 1e9) return fail(400, "bad-strike", "strike must be a positive number of dollars.");
    if (Number.isNaN(size) || !(size > 0) || size > 1e9) return fail(400, "bad-size", "size must be a positive number of OKB.");
    const nowS = Math.floor(now() / 1000);
    if (q.get("expiry")) { if (!(expiry > nowS) || expiry > nowS + 365 * 86400) return fail(400, "bad-expiry", "expiry must be a time in the future, in seconds, within a year."); days = (expiry - nowS) / 86400; }
    else { if (!(days > 0) || days > 365) return fail(400, "bad-days", "days must be between 0 and 365."); expiry = expiryIn(days, now()); }
    let vol = num("vol", NaN);
    if (q.get("vol")) { if (!(vol > 0) || vol > 10) return fail(400, "bad-vol", "vol is a fraction per year, for example 0.68."); }
    else { if (!p.vol) return fail(502, "no-history", "The price history did not answer, so no volatility could be measured. Pass vol yourself."); vol = p.vol.yearly; }
    const years = (expiry - nowS) / (365 * 86400);
    const f = fair({ spot: p.spot.usd, strike, years, vol, put: type === "put" });
    return send(200, {
      type, size, strike, expiry, expiresAt: new Date(expiry * 1000).toISOString(), days: round((expiry - nowS) / 86400, 3),
      okbUsd: p.spot.usd, volatility: round(vol, 4), volatilitySource: q.get("vol") ? "given" : p.vol.source,
      premiumPerOkb: round(f.premium, 4), premium: round(f.premium * size, 4), premiumInOkb: round((f.premium * size) / p.spot.usd, 6), delta: round(f.delta, 3),
      intrinsicPerOkb: round(f.intrinsic, 4), timeValuePerOkb: round(f.time, 4), breakeven: round(breakeven(strike, f.premium, type === "put"), 4),
      writerLocks: type === "put" ? { asset: "dollars", amount: round(size * strike, 6) } : { asset: "OKB", amount: size },
      model: "Black-Scholes, no rate, no yield. A starting point: the contract lets a writer ask any premium.",
    }, { "cache-control": "public, max-age=2" });
  }

  async function options(q, one) {
    const [all, quotes, p] = await Promise.all([book.all(), book.quotes(), prices()]);
    const ctx = { quotes, spot: p.spot ? p.spot.usd : 0, vol: p.vol ? p.vol.yearly : 0, nowMs: now() };
    const under = keeper ? await keeper.guarded(all.options) : new Map();
    const describe = (o, c) => { const d = plain(o, c); return under.has(o.id) ? { ...d, guarded: { keeper: keeper.address, account: under.get(o.id) } } : d; };
    if (one !== undefined) {
      const o = all.options[one];
      if (!o) return fail(404, "no-option", "No option has this number.");
      return send(200, describe(o, ctx));
    }
    let list = all.options.map((o) => describe(o, ctx));
    const state = q.get("state"), type = q.get("type"), writer = q.get("writer"), holder = q.get("holder");
    if (state && !["open", "sold", "exercised", "cancelled", "expired", "lapsed"].includes(state)) return fail(400, "bad-state", "state is one of open, sold, exercised, cancelled, expired, lapsed.");
    if (type && type !== "call" && type !== "put") return fail(400, "bad-type", "type must be call or put.");
    for (const [name, v] of [["writer", writer], ["holder", holder]]) if (v && !isAddress(v)) return fail(400, "bad-address", name + " must be a wallet address.");
    if (state) list = list.filter((o) => o.state === state);
    if (type) list = list.filter((o) => o.type === type);
    if (writer) list = list.filter((o) => o.writer.toLowerCase() === writer.toLowerCase());
    if (holder) list = list.filter((o) => (o.holder || "").toLowerCase() === holder.toLowerCase());
    return send(200, { total: all.total, shown: list.length, readAt: new Date(all.at).toISOString(), ...(ctx.spot ? { okbUsd: ctx.spot } : {}), options: list.reverse() });
  }

  async function contract() {
    const [code, quotes] = await Promise.all([book.bytecode(), book.quotes()]);
    return send(200, {
      ...contractFacts(), chain: { name: chain.name, id: chain.id },
      code: { bytes: code.bytes, expectedBytes: RUNTIME_BYTES, matchesSource: code.matches === undefined ? code.bytes === RUNTIME_BYTES : code.matches, how: "the chain runs the published creation code in a call that sends nothing, and the result is compared byte for byte with the code at the address", source: site + "/source/chain/contracts/OptionsLayer.sol.txt" },
      owner: "none", fee: "none", upgradeable: false, audited: false,
      dollars: quotes.map((q) => ({ symbol: q.symbol, token: q.address, decimals: q.decimals })),
      functions: ["writeCall", "writePut", "buy", "exercise", "cancel", "reclaim", "hand", "withdraw", "count", "get", "page", "cover", "owed", "cost"].map((n) => ({ name: n, selector: "0x" + SEL[n] })),
    });
  }

  async function keeperRoute() {
    const [all, code, accounts] = await Promise.all([book.all(), keeper.bytecode(), keeper.count()]);
    const under = await keeper.guarded(all.options);
    return send(200, {
      address: keeper.address, layer: keeper.layer, chain: { name: chain.name, id: chain.id },
      ...(keeperFacts.block ? { block: keeperFacts.block } : {}), ...(keeperFacts.tx ? { transaction: keeperFacts.tx } : {}),
      explorer: chain.explorer + "/address/" + keeper.address,
      code: { bytes: code.bytes, expectedBytes: code.expectedBytes, matchesSource: code.matches === undefined ? code.bytes === code.expectedBytes : code.matches, source: site + "/source/chain/contracts/QuantumKeeper.sol.txt" },
      signature: { scheme: "Winternitz one-time signature", hash: "SHA-256", chains: 67, stepsPerChain: 16, signatureBytes: 67 * 32, publicKeyBytes: 32, verifiedBy: "the keeper contract, on " + chain.name },
      accounts, guarding: [...under].map(([option, account]) => ({ option, account })),
      owner: "none", fee: "none", upgradeable: false, audited: false,
      protects: "who may take a guarded option out of the keeper",
      doesNotProtect: "the chain itself, the wallet that pays the gas, the writer's side of an option and the collateral: those still rely on the chain's usual signatures",
    });
  }

  return async function handle({ method, path, query, ip = "unknown" }) {
    if (method === "OPTIONS") return { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" }, body: "" };
    if (method !== "GET" && method !== "HEAD") return fail(405, "method", "This API only reads. Use GET.", { allow: "GET, HEAD, OPTIONS" });
    if (limited(ip)) return fail(429, "slow-down", "Too many requests from this address. Wait a minute.", { "retry-after": "60" });
    const route = path.replace(/\/+$/, "") || "/";
    try {
      if (route === "/v1/health" || route === "/v1" || route === "/") return await health();
      if (route === "/v1/market") {
        const p = await prices();
        if (!p.spot) return fail(502, "no-price", "No price source answered.");
        return send(200, { okb: p.spot, ...(p.vol ? { volatility30d: round(p.vol.yearly, 4), history: { days: p.vol.days, closes: p.vol.closes, source: p.vol.source } } : {}) }, { "cache-control": "public, max-age=2" });
      }
      if (route === "/v1/candles") {
        const bar = (query.get("bar") || "4H").toUpperCase();
        if (!market.bars.includes(bar)) return fail(400, "bad-bar", "bar is one of " + market.bars.join(", ") + ".");
        const c = await market.candles(bar).catch(() => null);
        if (!c) return fail(502, "no-history", "The price history did not answer.");
        return send(200, c, { "cache-control": "public, max-age=20" });
      }
      if (route === "/v1/quote") return await quote(query);
      const needs = /^\/v1\/(options|cover|wallet|contract|keeper)(\/|$)/.test(route);
      if (needs && !live) return fail(404, "no-contract", "The contract is not on X Layer yet, so there is nothing to read here.");
      if (route === "/v1/options") return await options(query);
      const m = route.match(/^\/v1\/options\/(\d{1,9})$/);
      if (m) return await options(query, Number(m[1]));
      if (route === "/v1/cover") return send(200, { assets: await book.cover() });
      if (route === "/v1/wallet") return send(200, { address: query.get("address"), ...(await book.wallet(query.get("address") || "")) });
      if (route === "/v1/contract") return await contract();
      if (route === "/v1/keeper" || route === "/v1/keeper/account") {
        if (!keeper) return fail(404, "no-keeper", "There is no keeper to read here.");
        if (route === "/v1/keeper") return await keeperRoute();
        const raw = query.get("id");
        if (!/^\d{1,9}$/.test(raw || "")) return fail(400, "bad-id", "id is the number of a keeper account.");
        return send(200, await keeper.account(Number(raw)));
      }
      return fail(404, "no-route", "No such route. GET /api/v1/health lists them.");
    } catch (e) {
      if (e && e.bad) return fail(400, e.bad, e.message);
      if (e && e.away) return fail(502, "chain-away", e.message);
      return fail(500, "server", "The server failed on this request. Try again.");
    }
  };
}
