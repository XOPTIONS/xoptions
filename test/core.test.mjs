import test from "node:test";
import assert from "node:assert/strict";
import { fair, cdf, realized, roundStrike, expiryIn, breakeven, payoff } from "../core/pricing.mjs";
import { encode, toUnits, fromUnits, dollars, refusal, word, isAddress, decodePair, toBig } from "../core/codec.mjs";
import { SEL, ERRORS, RUNTIME_BYTES } from "../core/abi.mjs";
import { CREATION } from "../core/bytecode.mjs";

test("the normal curve is the normal curve", () => {
  assert.ok(Math.abs(cdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(cdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(cdf(-1) + cdf(1) - 1) < 1e-7);
});

test("a known Black-Scholes price", () => {
  // spot 100, strike 100, one year, 20 % volatility, no rate: 7.9656
  const c = fair({ spot: 100, strike: 100, years: 1, vol: 0.2 });
  assert.ok(Math.abs(c.premium - 7.9656) < 0.002, String(c.premium));
  assert.ok(c.delta > 0.5 && c.delta < 0.6);
});

test("calls and puts agree with each other", () => {
  for (const [spot, strike, years, vol] of [[92, 100, 7 / 365, 0.9], [92, 80, 30 / 365, 1.2], [50, 50, 0.5, 0.4], [10, 30, 0.1, 0.7]]) {
    const c = fair({ spot, strike, years, vol }).premium, p = fair({ spot, strike, years, vol, put: true }).premium;
    assert.ok(Math.abs(c - p - (spot - strike)) < 1e-6, `${spot} ${strike}`);
    assert.ok(c >= Math.max(spot - strike, 0) - 1e-9 && p >= Math.max(strike - spot, 0) - 1e-9);
  }
});

test("an expired option is worth what it pays", () => {
  assert.equal(fair({ spot: 110, strike: 100, years: 0, vol: 0.9 }).premium, 10);
  assert.equal(fair({ spot: 90, strike: 100, years: 0, vol: 0.9 }).premium, 0);
  assert.equal(payoff(90, 100, true), 10);
  assert.equal(breakeven(100, 2, false), 102);
  assert.equal(breakeven(100, 2, true), 98);
});

test("volatility of a flat series is zero, of a moving one is not", () => {
  assert.equal(realized([5, 5, 5]), null);
  assert.equal(realized([5, 5, 5, 5, 5, 5, 5, 5, 5]), 0);
  const v = realized([100, 104, 99, 103, 97, 101, 105, 102, 106]);
  assert.ok(v > 0.5 && v < 2, String(v));
});

test("strikes are round and expiries land at 08:00 UTC", () => {
  assert.equal(roundStrike(92.05, 0.08), 100);
  assert.equal(roundStrike(92.05, 0) % 1, 0);
  const now = Date.UTC(2027, 0, 1, 12, 0, 0);
  const e = expiryIn(7, now);
  assert.equal(new Date(e * 1000).getUTCHours(), 8);
  assert.ok(e * 1000 > now + 6 * 86400000 && e * 1000 <= now + 8 * 86400000);
});

test("amounts survive the trip to units and back", () => {
  assert.equal(toUnits("1.5", 18), 1500000000000000000n);
  assert.equal(toUnits("0.000001", 6), 1n);
  assert.equal(fromUnits(1500000000000000000n, 18), "1.5");
  assert.equal(fromUnits(217500000n, 6), "217.5");
  assert.throws(() => toUnits("1.0000001", 6));
  assert.throws(() => toUnits("abc", 6));
  assert.throws(() => toUnits("-1", 6));
  assert.equal(dollars(2500000000000000000n, 110000000n), 275000000n);
});

test("calls are encoded the way the contract reads them", () => {
  const data = encode("buy", 7);
  assert.equal(data, "0x" + SEL.buy + word(7));
  assert.equal(encode("writeCall", "0x779Ded0c9e1022225f8E0630b35a9b54bE713736", 100000000n, 1800000000, 1500000n).length, 2 + 8 + 64 * 4);
  assert.ok(isAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736"));
  assert.ok(!isAddress("0x779D"));
  assert.deepEqual(decodePair("0x" + word(5) + word(9)), [5n, 9n]);
  assert.equal(toBig("0x" + word(12)), 12n);
});

test("every refusal of the contract has a sentence", () => {
  const names = Object.values(ERRORS);
  assert.equal(names.length, 15);
  for (const sel of Object.keys(ERRORS)) {
    const r = refusal("0x" + sel.replace(/^0x/, ""));
    assert.ok(r && r.message && r.message.length > 10, sel);
  }
  assert.equal(refusal("0xdeadbeef"), null);
  assert.equal(refusal(undefined), null);
});

test("the published creation code is the compiled contract", () => {
  assert.ok(CREATION.startsWith("0x60c0"));
  assert.ok((CREATION.length - 2) / 2 > RUNTIME_BYTES);
});
