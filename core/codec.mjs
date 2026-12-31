// Talking to the contract without a library: call data out, words back in.
// The same file runs in the page and on the server.
import { SEL, ERRORS } from "./abi.mjs";

export const ZERO = "0x0000000000000000000000000000000000000000";
export const STATES = ["none", "open", "sold", "exercised", "cancelled", "expired"];

const strip = (h) => String(h).replace(/^0x/, "");
export const isAddress = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

/** One 32-byte word: an address, a boolean, a bigint, or a whole number. */
export function word(v) {
  if (typeof v === "boolean") return (v ? "1" : "0").padStart(64, "0");
  if (typeof v === "string" && v.startsWith("0x")) {
    if (!isAddress(v)) throw new Error("not an address: " + v);
    return strip(v).toLowerCase().padStart(64, "0");
  }
  const n = BigInt(v);
  if (n < 0n || n >= 1n << 256n) throw new Error("out of range: " + v);
  return n.toString(16).padStart(64, "0");
}

/** Call data for a function of the contract (or of a token) whose arguments are all one word wide. */
export function encode(name, ...args) {
  if (!SEL[name]) throw new Error("unknown function: " + name);
  return "0x" + SEL[name] + args.map(word).join("");
}

const words = (hex) => {
  const h = strip(hex);
  const out = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push(h.slice(i, i + 64));
  return out;
};
export const toBig = (w) => BigInt("0x" + (strip(w) || "0"));
export const toAddress = (w) => "0x" + strip(w).slice(-40);

const FIELDS = 10;
function option(ws, at, id) {
  return {
    id,
    writer: toAddress(ws[at]),
    holder: toAddress(ws[at + 1]),
    quote: toAddress(ws[at + 2]),
    put: toBig(ws[at + 3]) === 1n,
    okb: toBig(ws[at + 4]) === 1n, // the premium is in OKB
    state: STATES[Number(toBig(ws[at + 5]))] || "none",
    expiry: Number(toBig(ws[at + 6])),
    size: toBig(ws[at + 7]),
    strike: toBig(ws[at + 8]),
    premium: toBig(ws[at + 9]),
  };
}

/** The answer of get(id). */
export function decodeOption(hex, id) {
  const ws = words(hex);
  if (ws.length < FIELDS) throw new Error("short answer");
  return option(ws, 0, id);
}

/** The answer of page(from, n). */
export function decodePage(hex, from) {
  const ws = words(hex);
  if (ws.length < 2) throw new Error("short answer");
  const n = Number(toBig(ws[1]));
  if (ws.length < 2 + n * FIELDS) throw new Error("short answer");
  const out = [];
  for (let i = 0; i < n; i++) out.push(option(ws, 2 + i * FIELDS, from + i));
  return out;
}

/** The answer of cover(asset): what is held, what is needed. */
export function decodePair(hex) {
  const ws = words(hex);
  if (ws.length < 2) throw new Error("short answer");
  return [toBig(ws[0]), toBig(ws[1])];
}

/** A string returned by a token (symbol). Old tokens answer with 32 raw bytes. */
export function decodeString(hex) {
  const h = strip(hex);
  const bytes = (s) => { let t = ""; for (let i = 0; i + 2 <= s.length; i += 2) { const c = parseInt(s.slice(i, i + 2), 16); if (c) t += String.fromCharCode(c); } return t; };
  if (h.length >= 128 && toBig(h.slice(0, 64)) === 32n) {
    const len = Number(toBig(h.slice(64, 128)));
    try { return decodeURIComponent(h.slice(128, 128 + len * 2).replace(/../g, "%$&")); } catch { return bytes(h.slice(128, 128 + len * 2)); }
  }
  return bytes(h.slice(0, 64));
}

const SAID = {
  NotAQuote: "This dollar token is not one the contract accepts.",
  NothingLocked: "There is nothing to lock or to withdraw.",
  BadStrike: "The strike is zero, or the size is too small for it.",
  BadPremium: "The premium must be more than zero.",
  BadExpiry: "The expiry must be in the future and within a year.",
  NoSuchOption: "No option has this number.",
  WrongState: "This option is no longer in the state this action needs. Somebody may have been faster.",
  TooLate: "This option has expired.",
  TooEarly: "The collateral can be taken back only after the expiry.",
  NotYours: "This wallet is not the one that can do this.",
  OwnOption: "A writer cannot hold the option they wrote.",
  WrongValue: "The OKB sent does not match what this action needs, to the last decimal.",
  TransferFailed: "A token transfer failed. Check the balance and the approval.",
  ShortTransfer: "The token delivered less than asked.",
  Reentered: "The contract is busy with another call.",
};

/** The reason a call was refused, in plain words, from the data of the revert. */
export function refusal(data) {
  const h = strip(data || "");
  const name = ERRORS[h.slice(0, 8)];
  return name ? { name, message: SAID[name] || name } : null;
}

/** "1.5" with 18 decimals -> 1500000000000000000n. Throws on anything that is not a plain positive number. */
export function toUnits(text, decimals) {
  const s = String(text).trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("not a number: " + text);
  const [a, b = ""] = s.split(".");
  if (b.length > decimals && /[1-9]/.test(b.slice(decimals))) throw new Error("too many decimals: " + text);
  return BigInt(a + b.slice(0, decimals).padEnd(decimals, "0"));
}

/** 1500000000000000000n with 18 decimals -> "1.5". `max` trims the fraction (cut, not rounded). */
export function fromUnits(value, decimals, max = decimals) {
  const v = BigInt(value);
  const s = v.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).slice(0, max).replace(/0+$/, "");
  return frac ? whole + "." + frac : whole;
}

/** Dollars for `size` OKB at `strike`, as the contract counts them. */
export const dollars = (size, strike) => (BigInt(size) * BigInt(strike)) / 10n ** 18n;
