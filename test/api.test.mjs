import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../api/lib/app.mjs";
import { describe } from "../api/lib/book.mjs";
import { XLAYER } from "../core/network.mjs";

const market = { spot: async () => ({ usd: 92, source: "test" }), vol: async () => ({ yearly: 0.9, days: 30, closes: [], source: "test" }) };
const rpc = { call: async (m) => (m === "eth_blockNumber" ? "0x10" : null) };
const app = (extra = {}) => createApp({ site: "https://example.test", chain: XLAYER, market, rpc, book: null, ...extra });
const get = async (handle, path, query = "", method = "GET", ip = "1.1.1.1") => {
  const r = await handle({ method, path, query: new URLSearchParams(query), ip });
  return { status: r.status, headers: r.headers, json: r.body ? JSON.parse(r.body) : null };
};
const noEmpty = (v, at = "") => {
  if (v === null || v === undefined || v === "") throw new Error("empty value at " + at);
  if (Array.isArray(v)) v.forEach((x, i) => noEmpty(x, at + "[" + i + "]"));
  else if (typeof v === "object") for (const [k, x] of Object.entries(v)) noEmpty(x, at + "." + k);
};

test("health says what runs, and nothing empty", async () => {
  const r = await get(app(), "/v1/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.product, "XOPTIONS");
  assert.equal(r.json.chain.id, 196);
  assert.equal(r.json.market.okbUsd, 92);
  assert.match(r.json.custody.server, /no key/);
  assert.equal(r.json.contract, undefined);
  noEmpty(r.json);
});

test("a quote is a Black-Scholes price on the live figures", async () => {
  const r = await get(app(), "/v1/quote", "type=call&strike=100&days=7&size=2");
  assert.equal(r.status, 200);
  noEmpty(r.json);
  const text = JSON.stringify(r.json);
  assert.match(text, /premium/i);
  const p = await get(app(), "/v1/quote", "type=put&strike=100&days=7");
  assert.equal(p.status, 200);
});

test("bad questions get a plain refusal", async () => {
  const h = app();
  for (const q of ["type=x&strike=100&days=7", "type=call&strike=abc&days=7", "type=call&strike=-4&days=7", "type=call&strike=100&days=0", "type=call&strike=100&days=9999", "type=call&strike=100&days=7&size=0", "type=call&strike=100&days=7&vol=abc"]) {
    const r = await get(h, "/v1/quote", q);
    assert.equal(r.status, 400, q);
    assert.ok(r.json.error.code && r.json.error.message, q);
  }
});

test("chain routes say so while there is no contract", async () => {
  const h = app();
  for (const p of ["/v1/options", "/v1/options/0", "/v1/cover", "/v1/contract"]) {
    const r = await get(h, p);
    assert.equal(r.status, 404, p);
    assert.equal(r.json.error.code, "no-contract");
  }
  const w = await get(h, "/v1/wallet", "address=0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  assert.equal(w.status, 404);
});

test("unknown routes, other methods and floods are refused", async () => {
  const h = app();
  assert.equal((await get(h, "/v1/nothing")).status, 404);
  assert.equal((await get(h, "/v1/health", "", "POST")).status, 405);
  let last;
  for (let i = 0; i < 245; i++) last = await get(h, "/v1/market", "", "GET", "9.9.9.9");
  assert.equal(last.status, 429);
  assert.equal((await get(h, "/v1/market", "", "GET", "8.8.8.8")).status, 200);
});

test("when the price sources are silent, nothing is invented", async () => {
  const silent = { spot: async () => { throw new Error("down"); }, vol: async () => { throw new Error("down"); } };
  const h = app({ market: silent });
  const r = await get(h, "/v1/quote", "type=call&strike=100&days=7");
  assert.ok(r.status >= 500, String(r.status));
  assert.ok(r.json.error.code);
  const health = await get(h, "/v1/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.market, undefined);
});

test("an option is described in full", () => {
  const quote = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
  const o = { id: 3, writer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", holder: "0x0000000000000000000000000000000000000000", quote, put: false, state: "open", expiry: 1800000000, size: 2500000000000000000n, strike: 110000000n, premium: 3400000n };
  const d = describe(o, { quotes: [{ address: quote, symbol: "USD₮0", decimals: 6 }], spot: 92, vol: 0.9, nowMs: 1799000000000 });
  assert.equal(d.type, "call");
  assert.equal(d.size, "2.5");
  assert.equal(d.strike, "110");
  assert.equal(d.premium, "3.4");
  assert.equal(d.collateral.asset, "OKB");
  assert.equal(d.exercise.holderSends.amount, "275");
  assert.equal(d.exercise.holderReceives.asset, "OKB");
  assert.ok(d.market.model > 0);
  const late = describe(o, { quotes: [{ address: quote, symbol: "USD₮0", decimals: 6 }], spot: 92, vol: 0.9, nowMs: 1800000001000 });
  assert.equal(late.state, "lapsed");
});
