// Writes the token's address into the site, after asking X Layer what is at that address.
//
//   node scripts/set-ca.mjs 0x…          checks, then writes site/links.json
//   node scripts/set-ca.mjs 0x… --dry    checks only
//   node scripts/set-ca.mjs --clear      removes it
import fs from "node:fs";
import { XLAYER } from "../core/network.mjs";
import { encode, decodeString, toBig, isAddress } from "../core/codec.mjs";

const file = new URL("../site/links.json", import.meta.url);
const links = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2), dry = args.includes("--dry");
if (args.includes("--clear")) { links.ca = ""; fs.writeFileSync(file, JSON.stringify(links, null, 2) + "\n"); console.log("Removed. Publish the site again."); process.exit(0); }
const address = args.find((a) => a.startsWith("0x"));
if (!isAddress(address || "")) { console.log("Give the token's address: 0x followed by 40 hex characters."); process.exit(1); }

async function chain(method, params) {
  for (const url of XLAYER.rpc) {
    try { const j = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (j.result !== undefined) return j.result; } catch { /* next */ }
  }
  return null;
}
const code = await chain("eth_getCode", [address, "latest"]);
if (!code || code === "0x") { console.log("There is no contract at this address on X Layer. Nothing was written."); process.exit(1); }
const call = (name) => chain("eth_call", [{ to: address, data: encode(name) }, "latest"]);
const [sym, dec, supply] = await Promise.all([call("symbol"), call("decimals"), chain("eth_call", [{ to: address, data: "0x18160ddd" }, "latest"])]);
if (!sym || !dec) { console.log("This contract does not answer like a token (no symbol or decimals). Nothing was written."); process.exit(1); }
const symbol = decodeString(sym), decimals = Number(toBig(dec));
console.log(`Token on X Layer: ${symbol}, ${decimals} decimals` + (supply ? `, supply ${(Number(toBig(supply)) / 10 ** decimals).toLocaleString("en-US")}` : ""));
if (!/xoptions/i.test(symbol) && !args.includes("--force")) { console.log(`Its symbol is ${symbol}, not XOPTIONS. Add --force if this is the right token. Nothing was written.`); process.exit(1); }
if (dry) { console.log("Checked. Nothing was written (--dry)."); process.exit(0); }
links.ca = address;
fs.writeFileSync(file, JSON.stringify(links, null, 2) + "\n");
console.log("Written to site/links.json. Next: node scripts/deploy.mjs, then publish.");
