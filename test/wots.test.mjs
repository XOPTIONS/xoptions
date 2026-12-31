import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sha256, toHex, fromHex } from "../core/sha256.mjs";
import * as wots from "../core/wots.mjs";
import { keeperCall, decodeAccount, decodeGuard, keeperRefusal } from "../core/keeper.mjs";
import { KSEL, KERRORS, KDOMAIN } from "../core/keeper-abi.mjs";

test("sha256 agrees with the platform on every block boundary", () => {
  for (const n of [0, 1, 31, 32, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 4096]) {
    const b = crypto.randomBytes(n);
    assert.equal(toHex(sha256(b)), "0x" + crypto.createHash("sha256").update(b).digest("hex"), "length " + n);
  }
  assert.equal(toHex(sha256(new TextEncoder().encode("abc"))), "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("a signature holds for its message and its key, and for nothing else", () => {
  const seed = wots.newSeed(), key = wots.publicKey(seed, 0);
  const m = toHex(sha256(new Uint8Array([1]))), sig = wots.sign(seed, 0, m);
  assert.equal(sig.length, 67);
  assert.equal(wots.verify(key, m, sig), true);
  assert.equal(wots.verify(key, toHex(sha256(new Uint8Array([2]))), sig), false);
  assert.equal(wots.verify(wots.publicKey(seed, 1), m, sig), false);
  assert.equal(wots.verify(wots.publicKey(wots.newSeed(), 0), m, sig), false);
  for (const i of [0, 40, 66]) { const bad = sig.slice(); bad[i] = toHex(sha256(fromHex(bad[i]))); assert.equal(wots.verify(key, m, bad), false); }
  assert.equal(wots.verify(key, m, sig.slice(0, 66)), false);
  assert.equal(wots.verify(key, m, "nonsense"), false);
});

test("the same seed always gives the same keys, and each number a different one", () => {
  const seed = wots.newSeed();
  assert.equal(wots.publicKey(seed, 3), wots.publicKey(seed, 3));
  assert.notEqual(wots.publicKey(seed, 3), wots.publicKey(seed, 4));
  const m = toHex(sha256(new Uint8Array([7])));
  assert.deepEqual(wots.sign(seed, 2, m), wots.sign(seed, 2, m));
});

test("the checksum digits fall when message digits rise", () => {
  const low = wots.digits("0x" + "00".repeat(32)), high = wots.digits("0x" + "ff".repeat(32));
  assert.deepEqual(low.slice(64), [3, 12, 0]); // 64 * 15 = 960 = 0x3c0
  assert.deepEqual(high.slice(64), [0, 0, 0]);
  assert.equal(low.length, 67);
});

test("a recovery code comes back as its seed, and a mistyped one is refused", () => {
  const seed = wots.newSeed(), code = wots.toCode(seed);
  assert.match(code, /^xoq1[0-9a-f]{72}$/);
  assert.equal(toHex(wots.fromCode(code)), toHex(seed));
  assert.equal(toHex(wots.fromCode("  " + code.toUpperCase() + " ")), toHex(seed));
  const wrong = code.slice(0, 10) + (code[10] === "a" ? "b" : "a") + code.slice(11);
  assert.throws(() => wots.fromCode(wrong), /mistake/);
  assert.throws(() => wots.fromCode("hello"), /not a recovery code/);
  assert.throws(() => wots.fromCode(code.slice(0, -1)), /not a recovery code/);
});

test("the release digest is 8 words, bound to chain, keeper, account, key number, option, receiver and next key", () => {
  const base = { domain: KDOMAIN, chainId: 196, keeper: "0x" + "11".repeat(20), account: 2, uses: 5, option: 9, to: "0x" + "22".repeat(20), next: "0x" + "33".repeat(32) };
  const d = wots.releaseDigest(base);
  assert.match(d, /^0x[0-9a-f]{64}$/);
  for (const change of [{ chainId: 1 }, { keeper: "0x" + "12".repeat(20) }, { account: 3 }, { uses: 6 }, { option: 10 }, { to: "0x" + "23".repeat(20) }, { next: "0x" + "34".repeat(32) }]) assert.notEqual(wots.releaseDigest({ ...base, ...change }), d);
});

test("call data for the keeper has the right shape", () => {
  const sig = Array.from({ length: 67 }, (_, i) => "0x" + i.toString(16).padStart(64, "0"));
  const call = keeperCall.release(4, "0x" + "ab".repeat(20), "0x" + "cd".repeat(32), sig);
  assert.equal(call.length, 2 + 8 + 64 * 70);
  assert.ok(call.startsWith("0x" + KSEL.release));
  assert.equal(keeperCall.verify("0x" + "01".repeat(32), "0x" + "02".repeat(32), sig).length, 2 + 8 + 64 * 69);
  assert.throws(() => keeperCall.release(4, "0x" + "ab".repeat(20), "0x" + "cd".repeat(32), sig.slice(1)));
  assert.deepEqual(decodeAccount("0x" + "ee".repeat(32) + "5".padStart(64, "0")), { key: "0x" + "ee".repeat(32), uses: 5 });
  assert.deepEqual(decodeGuard("0x" + "1".padStart(64, "0") + "7".padStart(64, "0")), { held: true, account: 7 });
  const bad = Object.keys(KERRORS).find((k) => KERRORS[k] === "BadSignature");
  assert.equal(keeperRefusal("0x" + bad).name, "BadSignature");
  assert.equal(keeperRefusal("0x12345678"), null);
});
