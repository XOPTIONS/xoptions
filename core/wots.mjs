// The post-quantum key of the keeper: Winternitz one-time signatures over SHA-256.
// The same file signs in the page, checks on the server, and mirrors what QuantumKeeper.sol verifies.
//
// One seed gives as many one-time keys as needed: key number k is used for the account's k-th
// signature, never twice. Signing two different messages with one key gives it away.
import { sha256, toHex, fromHex } from "./sha256.mjs";

export const CHAINS = 67, TOP = 15;
const CODE = "xoq1"; // how a recovery code starts
const text = (s) => new TextEncoder().encode(s);
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const bytes32 = (v) => { const b = typeof v === "string" ? fromHex(v) : v; if (b.length !== 32) throw new Error("not 32 bytes"); return b; };

/** One step of chain i, from position j to j + 1. */
const step = (i, j, x) => sha256(join(new Uint8Array([i, j]), x));
function walk(i, x, from, to) { for (let j = from; j < to; j++) x = step(i, j, x); return x; }

/** The 67 digits a message commits to: 64 of the message, 3 of its checksum. */
export function digits(message) {
  const m = bytes32(message), d = new Array(CHAINS);
  let sum = 0;
  for (let i = 0; i < 64; i++) { d[i] = i & 1 ? m[i >> 1] & 15 : m[i >> 1] >> 4; sum += TOP - d[i]; }
  for (let i = 64; i < CHAINS; i++) d[i] = (sum >> (4 * (66 - i))) & 15;
  return d;
}

/** A new seed: 32 random bytes. */
export function newSeed() { const s = new Uint8Array(32); crypto.getRandomValues(s); return s; }
/** The seed as the code a person keeps, and back. The last 8 characters catch a typing mistake. */
export function toCode(seed) { const s = bytes32(seed); return CODE + toHex(s).slice(2) + toHex(sha256(join(text(CODE), s))).slice(2, 10); }
export function fromCode(code) {
  const c = String(code).trim().toLowerCase();
  if (!c.startsWith(CODE) || c.length !== CODE.length + 72) throw new Error("This is not a recovery code.");
  let seed;
  try { seed = fromHex(c.slice(CODE.length, CODE.length + 64)); } catch { throw new Error("This is not a recovery code."); }
  if (toCode(seed) !== c) throw new Error("This recovery code has a mistake in it.");
  return seed;
}

const secret = (seed, number, i) => sha256(join(text("xoptions.keeper.key"), bytes32(seed), u32(number), new Uint8Array([i])));

/** The public key number `number` of a seed, as 0x… */
export function publicKey(seed, number) {
  const ends = new Uint8Array(CHAINS * 32);
  for (let i = 0; i < CHAINS; i++) ends.set(walk(i, secret(seed, number, i), 0, TOP), 32 * i);
  return toHex(sha256(ends));
}

/** Signs a 32-byte message with key number `number`: 67 values of 32 bytes. */
export function sign(seed, number, message) {
  const d = digits(message);
  return d.map((di, i) => toHex(walk(i, secret(seed, number, i), 0, di)));
}

/** Whether `signature` is the signature of `message` under the public key `key`. */
export function verify(key, message, signature) {
  if (!Array.isArray(signature) || signature.length !== CHAINS) return false;
  let d, ends;
  try {
    d = digits(message); ends = new Uint8Array(CHAINS * 32);
    for (let i = 0; i < CHAINS; i++) ends.set(walk(i, bytes32(signature[i]), d[i], TOP), 32 * i);
  } catch { return false; }
  return toHex(sha256(ends)) === String(key).toLowerCase();
}

const word = (v) => {
  if (typeof v === "string" && v.startsWith("0x") && v.length === 66) return fromHex(v);
  const n = typeof v === "string" && v.startsWith("0x") ? BigInt(v) : BigInt(v);
  return fromHex(n.toString(16).padStart(64, "0"));
};

/** What a release signs, exactly as the keeper computes it. */
export function releaseDigest({ domain, chainId, keeper, account, uses, option, to, next }) {
  return toHex(sha256(join(word(domain), word(chainId), word(BigInt(keeper)), word(account), word(uses), word(option), word(BigInt(to)), word(next))));
}
