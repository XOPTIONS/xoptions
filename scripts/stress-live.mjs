// Pushes on a published API from the outside: odd inputs, bursts, a stretch of steady reading.
// It reads only. Wait a minute between two runs: the API limits each address to 240 requests a minute.
//
//   node scripts/stress-live.mjs https://the-site
const site = (process.argv[2] || "").replace(/\/+$/, "");
if (!site) { console.error("Give the site:  node scripts/stress-live.mjs https://the-site"); process.exit(1); }
let n = 0, failed = 0;
const check = (name, ok, extra = "") => { n++; if (!ok) { failed++; console.log("  FAIL  " + name + (extra ? "  " + extra : "")); } };
const get = async (p, init) => { const t = Date.now(); const r = await fetch(site + "/api" + p, init); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } return { status: r.status, json, text, ms: Date.now() - t }; };
const plain = (r) => r.json && r.json.error && typeof r.json.error.code === "string" && r.json.error.message.length > 5;

const cfg = await (await fetch(site + "/config.json")).json();
const live = Boolean(cfg.contract);
console.log(`${site}  (${live ? "contract " + cfg.contract : "no contract address"})`);

// ---- questions that must be refused, plainly, never with a server error
const A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const bad = [
  ["/v1/quote?type=future&strike=100&days=7", 400], ["/v1/quote?type=call&strike=0&days=7", 400], ["/v1/quote?type=call&strike=-5&days=7", 400],
  ["/v1/quote?type=call&strike=abc&days=7", 400], ["/v1/quote?type=call&strike=1e999&days=7", 400], ["/v1/quote?type=call&strike=NaN&days=7", 400],
  ["/v1/quote?type=call&strike=100&days=0", 400], ["/v1/quote?type=call&strike=100&days=-3", 400], ["/v1/quote?type=call&strike=100&days=4000", 400],
  ["/v1/quote?type=call&strike=100&days=x", 400], ["/v1/quote?type=call&strike=100&expiry=5", 400], ["/v1/quote?type=call&strike=100&expiry=99999999999", 400],
  ["/v1/quote?type=call&strike=100&days=7&size=0", 400], ["/v1/quote?type=call&strike=100&days=7&size=-1", 400], ["/v1/quote?type=call&strike=100&days=7&size=zz", 400],
  ["/v1/quote?type=call&strike=100&days=7&vol=0", 400], ["/v1/quote?type=call&strike=100&days=7&vol=99", 400], ["/v1/quote?type=call&strike=100&days=7&vol=abc", 400],
  ["/v1/nothing", 404], ["/v2/health", 404], ["/v1/options/abc", 404], ["/v1/options/-1", 404], ["/v1/options/99999999999999", 404], ["/v1/health/extra", 404],
  ...(live ? [["/v1/options?state=dancing", 400], ["/v1/options?type=future", 400], ["/v1/options?writer=0x12", 400], ["/v1/options?holder=hello", 400], ["/v1/options/999999", 404], ["/v1/wallet", 400], ["/v1/wallet?address=0x12", 400], ["/v1/wallet?address=" + A + "ff", 400], ["/v1/wallet?address=%3Cscript%3E", 400]] : [["/v1/options", 404], ["/v1/cover", 404], ["/v1/contract", 404], ["/v1/wallet?address=" + A, 404]]),
];
for (const [p, want] of bad) { const r = await get(p); check("refused: " + p, r.status === want && plain(r), r.status + " " + r.text.slice(0, 90)); }
for (const m of ["POST", "PUT", "DELETE", "PATCH"]) { const r = await get("/v1/health", { method: m, body: m === "DELETE" ? undefined : "{}" }); check(m + " is refused", r.status === 405 && plain(r), String(r.status)); }
{ const r = await fetch(site + "/api/v1/health", { method: "OPTIONS" }); check("OPTIONS answers", r.status === 204 || r.status === 200, String(r.status)); }
{ const r = await fetch(site + "/api/v1/health", { method: "HEAD" }); check("HEAD answers without a body", r.status === 200 && (await r.text()) === "", String(r.status)); }
{ const r = await get("/v1/quote?type=call&strike=100&days=7&junk=" + "x".repeat(3000)); check("a long stray parameter does no harm", r.status === 200, String(r.status)); }

// ---- questions that must be answered, with nothing empty
const noEmpty = (v) => v !== null && v !== "" && (typeof v !== "object" || Object.values(v).every(noEmpty));
const good = ["/v1/health", "/v1", "/v1/market", "/v1/quote", "/v1/quote?type=put", "/v1/quote?type=CALL&strike=250&days=0.5", "/v1/quote?type=put&strike=1&days=365&size=1000000", "/v1/quote?type=call&strike=100&days=7&vol=0.5", ...(live ? ["/v1/options", "/v1/options?state=open", "/v1/options?type=put", "/v1/options?writer=" + A, "/v1/cover", "/v1/contract", "/v1/wallet?address=" + A, "/v1/options/0"] : [])];
for (const p of good) { const r = await get(p); check("answered: " + p, r.status === 200 && r.json && noEmpty(r.json), r.status + " " + r.text.slice(0, 120)); }

// ---- figures that must agree with each other
{
  const c = (await get("/v1/quote?type=call&strike=100&days=30&vol=0.8")).json, p = (await get("/v1/quote?type=put&strike=100&days=30&vol=0.8")).json;
  check("calls and puts agree (parity)", c && p && Math.abs(c.premiumPerOkb - p.premiumPerOkb - (c.okbUsd - 100)) < 0.02, c && p ? c.premiumPerOkb + " " + p.premiumPerOkb + " " + c.okbUsd : "");
  const big = (await get("/v1/quote?type=call&strike=100&days=30&vol=0.8&size=3")).json;
  check("the premium scales with the size", c && big && Math.abs(big.premium - 3 * c.premiumPerOkb) < 0.01);
  const far = (await get("/v1/quote?type=call&strike=100&days=90&vol=0.8")).json;
  check("more time costs more", c && far && far.premiumPerOkb > c.premiumPerOkb);
}
if (live) {
  const book = (await get("/v1/options")).json, cover = (await get("/v1/cover")).json;
  check("every option's collateral is what its terms say", book.options.every((o) => o.type === "call" ? o.collateral.amount === o.size : Math.abs(Number(o.collateral.amount) - Number(o.size) * Number(o.strike)) < 1e-6));
  check("collateral covers every obligation", cover.assets.every((a) => a.covered));
  const one = (await get("/v1/options/" + book.options[0].id)).json;
  check("one option is the same alone and in the list", one && one.id === book.options[0].id && one.premium === book.options[0].premium);
}

// ---- bursts
for (const [name, p, count] of [["40 health checks at once", "/v1/health", 40], ["40 quotes at once", "/v1/quote?type=call&strike=100&days=7", 40], ...(live ? [["30 readings of the book at once", "/v1/options", 30]] : [])]) {
  const t = Date.now(); const rs = await Promise.all(Array.from({ length: count }, () => get(p)));
  const ok = rs.filter((r) => r.status === 200).length, slow = Math.max(...rs.map((r) => r.ms));
  check(name, ok === count, `${ok}/${count} ok`);
  console.log(`  ${name}: ${ok}/${count} ok, slowest ${slow} ms, all in ${Date.now() - t} ms`);
}

// ---- a stretch of steady reading
{
  let ok = 0, total = 0, worst = 0; const until = Date.now() + 15000;
  while (Date.now() < until) { const r = await get(total % 2 ? "/v1/market" : "/v1/health"); total++; if (r.status === 200) ok++; worst = Math.max(worst, r.ms); await new Promise((s) => setTimeout(s, 450)); }
  check("15 seconds of steady reading", ok === total, `${ok}/${total}`);
  console.log(`  steady reading: ${ok}/${total} ok, slowest ${worst} ms`);
}

console.log(`\n${n - failed} of ${n} passed`);
process.exit(failed ? 1 : 0);
