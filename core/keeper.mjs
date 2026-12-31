// Talking to the keeper without a library. The same file runs in the page and on the server.
import { KSEL, KERRORS } from "./keeper-abi.mjs";

const strip = (h) => String(h).replace(/^0x/, "");
const num = (v) => BigInt(v).toString(16).padStart(64, "0");
const addr = (a) => strip(a).toLowerCase().padStart(64, "0");
const b32 = (h) => { const s = strip(h).toLowerCase(); if (s.length !== 64) throw new Error("not 32 bytes"); return s; };
const sigWords = (sig) => { if (!Array.isArray(sig) || sig.length !== 67) throw new Error("a signature is 67 values"); return sig.map(b32).join(""); };

export const keeperCall = {
  count: () => "0x" + KSEL.count,
  account: (id) => "0x" + KSEL.account + num(id),
  guard: (option) => "0x" + KSEL.guard + num(option),
  open: (key) => "0x" + KSEL.open + b32(key),
  expect: (option, account) => "0x" + KSEL.expect + num(option) + num(account),
  release: (option, to, next, sig) => "0x" + KSEL.release + num(option) + addr(to) + b32(next) + sigWords(sig),
  verify: (key, message, sig) => "0x" + KSEL.verify + b32(key) + b32(message) + sigWords(sig),
  digest: (account, uses, option, to, next) => "0x" + KSEL.digest + num(account) + num(uses) + num(option) + addr(to) + b32(next),
};

const words = (hex) => { const h = strip(hex), out = []; for (let i = 0; i + 64 <= h.length; i += 64) out.push(h.slice(i, i + 64)); return out; };
/** account(id) -> { key, uses } */
export function decodeAccount(hex) { const w = words(hex); if (w.length < 2) throw new Error("short answer"); return { key: "0x" + w[0], uses: Number(BigInt("0x" + w[1])) }; }
/** guard(option) -> { held, account } */
export function decodeGuard(hex) { const w = words(hex); if (w.length < 2) throw new Error("short answer"); return { held: BigInt("0x" + w[0]) === 1n, account: Number(BigInt("0x" + w[1])) }; }
export const decodeBool = (hex) => BigInt("0x" + (strip(hex) || "0")) === 1n;
export const decodeCount = (hex) => Number(BigInt("0x" + (strip(hex) || "0")));

const SAID = {
  BadSignature: "The keeper refused the signature: it is not the one this account's current key makes for this request.",
  EmptyKey: "A key cannot be empty.",
  NoSuchAccount: "The keeper has no account with this number.",
  NotGuarded: "The keeper does not guard this option.",
  NotHeld: "Only an option somebody holds can be guarded.",
  NotTheHolder: "Only the wallet that holds this option can put it under guard.",
};
/** The reason the keeper refused a call, in plain words. */
export function keeperRefusal(data) {
  const name = KERRORS[strip(data || "").slice(0, 8)];
  return name ? { name, message: SAID[name] || name } : null;
}
