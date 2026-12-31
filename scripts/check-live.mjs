// Checks a published site from the outside. It reads; it signs and sends nothing.
//
//   node scripts/check-live.mjs https://the-site
import fs from "node:fs";
import { XLAYER, DOLLARS } from "../core/network.mjs";
import { RUNTIME_BYTES } from "../core/abi.mjs";
import { CREATION } from "../core/bytecode.mjs";
import { encode } from "../core/codec.mjs";

const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!site) { console.error("Give the site:  node scripts/check-live.mjs https://the-site"); process.exit(1); }
let n = 0, failed = 0;
const check = (name, ok, extra = "") => { n++; if (!ok) failed++; console.log((ok ? "  ok    " : "  FAIL  ") + name + (extra ? "  " + extra : "")); };
const get = async (p, init) => { const r = await fetch(site + p, init); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } return { status: r.status, text, json, type: r.headers.get("content-type") || "" }; };
const chain = async (method, params) => { for (const url of XLAYER.rpc) { try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); const j = await r.json(); if (j.result !== undefined) return j.result; } catch { /* next */ } } return null; };
const noEmpty = (v) => v !== null && v !== "" && (typeof v !== "object" || Object.values(v).every(noEmpty));

// ---- pages
const home = await get("/");
check("the page answers", home.status === 200 && /The first options layer on X(&nbsp;| )Layer/.test(home.text));
check("the page names its own address", !home.text.includes("%%") && home.text.includes(site + "/assets/share.png"));
check("no status labels on the page", !/not live|coming soon|not launched/i.test(home.text));
for (const f of ["/style.css", "/app.js", "/chart.js", "/core/codec.mjs", "/core/pricing.mjs", "/core/abi.mjs", "/core/bytecode.mjs", "/core/swap.mjs", "/assets/icon.png", "/assets/logo.png", "/assets/share.png", "/docs.html", "/llms.txt", "/source/"]) { const r = await fetch(site + f); check("served: " + f, r.status === 200, String(r.status)); await r.arrayBuffer(); }
const cfg = await get("/config.json");
check("the page's settings name X Layer", cfg.json && cfg.json.chain.id === 196 && cfg.json.dollars.length === 2);
{
  // a wallet that only holds OKB: the swap the page would ask for is read on X Layer, nothing is sent
  const { ROUTE, quoteIn } = await import("../core/swap.mjs");
  const { encode, toAddress } = await import("../core/codec.mjs");
  const ask = async (tx) => { const r = await fetch("https://rpc.xlayer.tech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [tx, "latest"] }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };
  let cost = null, why = "";
  try { cost = await quoteIn(ask, ROUTE, ROUTE.wokb, 10000000n, 10n ** 18n); } catch (e) { why = e.message; }
  const okb = cost === null ? 0 : Number(cost) / 1e18;
  check("the page names the pool it swaps on", cfg.json && cfg.json.swap && cfg.json.swap.router === ROUTE.router);
  check("OKB can be swapped for 10 USD₮0 on that pool", okb > 0 && okb < 1, okb ? okb.toFixed(5) + " OKB" : why);
}
const sol = await get("/source/chain/contracts/OptionsLayer.sol.txt");
const local = fs.readFileSync(new URL("../chain/contracts/OptionsLayer.sol", import.meta.url), "utf8");
check("the published contract source is the tested one", sol.status === 200 && sol.text.replace(/\r/g, "") === local.replace(/\r/g, ""));
const llms = await get("/llms.txt");
check("llms.txt is filled in", llms.status === 200 && !llms.text.includes("%%") && llms.text.includes(site));

// ---- the API
const health = await get("/api/v1/health");
check("health answers", health.status === 200 && health.json && health.json.product === "XOPTIONS", health.json ? health.json.summary : health.text.slice(0, 80));
check("health carries no empty field", health.json && noEmpty(health.json));
check("health names this site, not the host it runs on", health.json && health.json.links.site === site);
const head = parseInt((await chain("eth_blockNumber", [])) || "0x0", 16);
check("the server reads X Layer's head", health.json && health.json.chain.id === 196 && Math.abs(health.json.chain.head - head) < 400, health.json ? health.json.chain.head + " vs " + head : "");
const market = await get("/api/v1/market");
let okx = 0; try { okx = Number((await (await fetch("https://www.okx.com/api/v5/market/ticker?instId=OKB-USDT")).json()).data[0].last); } catch { /* compared below only if it answered */ }
check("the OKB price is the market's", market.json && market.json.okb.usd > 0 && (!okx || Math.abs(market.json.okb.usd - okx) / okx < 0.01), market.json ? market.json.okb.usd + (okx ? " vs OKX " + okx : "") : "");
check("volatility comes from real closes", market.json && market.json.volatility30d > 0.05 && market.json.volatility30d < 5 && market.json.history.closes.length >= 20);
const q = await get("/api/v1/quote?type=call&strike=100&days=7");
check("a quote is priced", q.status === 200 && noEmpty(q.json), q.text.slice(0, 90));
const qp = await get("/api/v1/quote?type=put&strike=80&days=30&size=2");
check("a put quote is priced", qp.status === 200);
check("a bad quote is refused plainly", (await get("/api/v1/quote?type=x&strike=100&days=7")).status === 400 && (await get("/api/v1/quote?type=call&strike=abc&days=7")).json.error.code.length > 0);
check("an unknown route is a 404", (await get("/api/v1/nothing")).status === 404);
check("writing is refused", (await get("/api/v1/health", { method: "POST" })).status === 405);

// ---- the contract
const dry = await chain("eth_call", [{ data: CREATION + DOLLARS.map((d) => d.address.slice(2).toLowerCase().padStart(64, "0")).join("") }, "latest"]);
check("X Layer runs the published creation code (dry run)", dry && (dry.length - 2) / 2 === RUNTIME_BYTES, dry ? (dry.length - 2) / 2 + " bytes" : "no answer");
if (cfg.json && cfg.json.contract) {
  const address = cfg.json.contract;
  const code = await chain("eth_getCode", [address, "latest"]);
  check("the code at the address is byte for byte the published source", code && dry && code.toLowerCase() === dry.toLowerCase(), address);
  check("health shows the contract", health.json.contract && health.json.contract.address === address && health.json.contract.codeMatchesSource === true);
  const count = parseInt(await chain("eth_call", [{ to: address, data: encode("count") }, "latest"]), 16);
  const book = await get("/api/v1/options");
  check("the book is the contract's", book.status === 200 && Math.abs(book.json.total - count) <= 1, book.json ? book.json.total + " vs " + count : "");
  const cover = await get("/api/v1/cover");
  check("collateral covers every obligation", cover.status === 200 && cover.json.assets.every((a) => a.covered), cover.json ? cover.json.assets.map((a) => a.asset + " " + a.held + "/" + a.needed).join(", ") : "");
  check("a wallet can be read", (await get("/api/v1/wallet?address=" + address)).status === 200);
  check("a bad wallet is refused", (await get("/api/v1/wallet?address=0x12")).status === 400);
  // ---- the post-quantum keeper
  if (cfg.json.keeper) {
    const keeper = cfg.json.keeper;
    const { KCREATION } = await import("../core/keeper-bytecode.mjs");
    const { keeperCall, decodeBool } = await import("../core/keeper.mjs");
    const wots = await import("../core/wots.mjs");
    const { toHex } = await import("../core/sha256.mjs");
    const [kcode, kdry] = await Promise.all([chain("eth_getCode", [keeper, "latest"]), chain("eth_call", [{ data: KCREATION + address.slice(2).toLowerCase().padStart(64, "0") }, "latest"])]);
    check("the keeper's code is byte for byte the published source", kcode && kdry && kcode.toLowerCase() === kdry.toLowerCase(), keeper);
    const kr = await get("/api/v1/keeper");
    check("the API shows the keeper", kr.status === 200 && kr.json.address === keeper && kr.json.layer === address && kr.json.code.matchesSource === true && noEmpty({ ...kr.json, guarding: 1 }), kr.text.slice(0, 80));
    const seed = wots.newSeed(), key = wots.publicKey(seed, 0), message = toHex(crypto.getRandomValues(new Uint8Array(32))), sig = wots.sign(seed, 0, message);
    const good = await chain("eth_call", [{ to: keeper, data: keeperCall.verify(key, message, sig) }, "latest"]);
    const bent = sig.slice(); bent[3] = bent[4];
    const bad = await chain("eth_call", [{ to: keeper, data: keeperCall.verify(key, message, bent) }, "latest"]);
    check("X Layer accepts a signature made here, and refuses it once changed", good && bad && decodeBool(good) && !decodeBool(bad));
    const forged = await chain("eth_call", [{ to: keeper, data: keeperCall.release(0, "0x000000000000000000000000000000000000dEaD", key, sig) }, "latest"]);
    check("a release without the right key is refused", forged === null);
    check("health names the keeper and what it covers", health.json.postQuantum && health.json.postQuantum.keeper === keeper);
    check("the published keeper source is the tested one", (await get("/source/chain/contracts/QuantumKeeper.sol.txt")).text.replace(/\r/g, "") === fs.readFileSync(new URL("../chain/contracts/QuantumKeeper.sol", import.meta.url), "utf8").replace(/\r/g, ""));
    check("the docs explain the keeper", (await get("/docs.html")).text.includes(keeper));
  } else {
    check("no keeper is claimed", !health.json.postQuantum && (await get("/api/v1/keeper")).status === 404 && !(await get("/docs.html")).text.includes('id="keeper"'));
  }
} else {
  const book = await get("/api/v1/options");
  check("chain routes say there is no contract address yet", book.status === 404 && book.json.error.code === "no-contract");
  check("health claims no contract", !health.json.contract);
}

console.log(`\n${n - failed} of ${n} passed`);
process.exit(failed ? 1 : 0);
