// Assembles the folder that is sent to the host. It sends nothing itself.
//
//   node scripts/deploy.mjs [https://the-site]      (the address is remembered in data/site.txt)
//
// It stops if any file to publish contains a word of data/never-publish.txt.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { XLAYER, DOLLARS } from "../core/network.mjs";
import { DEPLOYMENT } from "../core/deployment.mjs";
import { KEEPER } from "../core/keeper-deployment.mjs";
import { ROUTE } from "../core/swap.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "..", "online", "options-layer");
const at = (...p) => path.join(root, ...p);
const read = (...p) => fs.readFileSync(at(...p), "utf8");

let site = (process.argv[2] || "").replace(/\/+$/, "");
const siteFile = at("data", "site.txt");
if (site) fs.writeFileSync(siteFile, site + "\n");
else if (fs.existsSync(siteFile)) site = fs.readFileSync(siteFile, "utf8").trim();
if (!/^https:\/\/[a-z0-9.-]+$/.test(site)) { console.error("Give the public address once:  node scripts/deploy.mjs https://the-site"); process.exit(1); }

const links = Object.fromEntries(Object.entries(JSON.parse(read("site", "links.json"))).filter(([, v]) => v));
if (!links.github) links.source = site + "/source/";

// ---- start from an empty folder, keeping the host's own link
for (const name of fs.existsSync(out) ? fs.readdirSync(out) : []) if (name !== ".vercel") fs.rmSync(path.join(out, name), { recursive: true, force: true });
const put = (rel, data) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const copy = (from, rel) => put(rel, fs.readFileSync(at(...from.split("/"))));

// ---- the site
const fill = (s) => s.split("%%SITE%%").join(site);
put("public/index.html", fill(read("site", "index.html")));
const keeperDocs = (s) => (KEEPER.address && DEPLOYMENT.address ? s.split("<!--KEEPER-->").join("").split("<!--/KEEPER-->").join("").split('<code class="keeper-at"></code>').join("<code>" + KEEPER.address + "</code>") : s.replace(/<!--KEEPER-->[\s\S]*?<!--\/KEEPER-->\n?/g, ""));
put("public/docs.html", keeperDocs(fill(read("site", "docs.html"))));
for (const f of ["style.css", "app.js", "chart.js"]) copy("site/" + f, "public/" + f);
for (const f of fs.readdirSync(at("site", "assets"))) copy("site/assets/" + f, "public/assets/" + f);
for (const f of ["abi.mjs", "bytecode.mjs", "codec.mjs", "pricing.mjs", "sha256.mjs", "wots.mjs", "keeper.mjs", "keeper-abi.mjs", "keeper-bytecode.mjs", "swap.mjs"]) copy("core/" + f, "public/core/" + f);
put("public/config.json", JSON.stringify({ chain: { id: XLAYER.id, hex: XLAYER.hex, name: XLAYER.name, currency: XLAYER.currency, rpc: XLAYER.rpc, explorer: XLAYER.explorer }, ...(fs.existsSync(at("site", "assets", "sea-2160.mp4")) ? { film: true } : {}), swap: { name: ROUTE.name, router: ROUTE.router, pool: ROUTE.pool, dollar: ROUTE.dollar }, ...(DEPLOYMENT.address ? { contract: DEPLOYMENT.address } : {}), ...(DEPLOYMENT.address && KEEPER.address ? { keeper: KEEPER.address } : {}), dollars: DOLLARS, links }));
const linkLines = [links.x && "X: " + links.x, links.github && "GitHub: " + links.github].filter(Boolean).join("\n");
const contractLines = [DEPLOYMENT.address && "\n## Contract\n\nX Layer (chain 196): " + DEPLOYMENT.address, KEEPER.address && "\n## Post-quantum keeper\n\nX Layer (chain 196): " + KEEPER.address + "\nIt holds options behind a Winternitz one-time key (SHA-256), checked on the chain. It protects who may take a guarded option out. It does not change the chain's own signatures, the gas payer or the writer's side.", links.ca && "\n## Token\n\n$XOPTIONS on X Layer: " + links.ca].filter(Boolean).join("\n");
put("public/llms.txt", fill(read("site", "llms.txt")).replace("%%LINKS%%\n", linkLines ? linkLines + "\n" : "").replace("%%CONTRACT%%\n", contractLines ? contractLines + "\n" : ""));

// ---- the sources, readable in a browser
const SOURCES = [
  "chain/contracts/OptionsLayer.sol", "chain/contracts/QuantumKeeper.sol", "chain/contracts/test/Mocks.sol", "chain/test/options.test.js", "chain/test/keeper.test.js", "chain/scripts/deploy-keeper.mjs", "chain/hardhat.config.js", "chain/package.json", "chain/scripts/export.js", "chain/scripts/dev.js", "chain/scripts/deploy-xlayer.mjs",
  "core/abi.mjs", "core/codec.mjs", "core/pricing.mjs", "core/network.mjs", "core/deployment.mjs", "core/bytecode.mjs", "core/sha256.mjs", "core/wots.mjs", "core/keeper.mjs", "core/swap.mjs", "core/keeper-abi.mjs", "core/keeper-deployment.mjs",
  "api/lib/app.mjs", "api/lib/book.mjs", "api/lib/keeper.mjs", "api/lib/market.mjs", "api/lib/rpc.mjs", "api/serve.mjs", "api/hosted.mjs",
  "site/app.js", "site/chart.js", "test/core.test.mjs", "test/api.test.mjs", "test/wots.test.mjs", "scripts/check-live.mjs", "scripts/stress-live.mjs", "scripts/set-ca.mjs",
].filter((f) => fs.existsSync(at(...f.split("/"))));
for (const f of SOURCES) copy(f, "public/source/" + f + ".txt");
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const groups = {};
for (const f of SOURCES) (groups[f.split("/")[0]] ||= []).push(f);
const TITLES = { chain: "The contract, its tests and its tools", core: "Shared by the page and the server", api: "The server", site: "The page", test: "Tests of the server and the pricing", scripts: "Checks" };
put("public/source/index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>XOPTIONS · Source</title><link rel="icon" href="../assets/icon.png" type="image/png"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Albert+Sans:wght@200;300;400;500&family=Martian+Mono:wght@300;400;500&display=swap" rel="stylesheet"><link rel="stylesheet" href="../style.css"></head><body><header class="nav down"><a class="brand" href="../">XOPTIONS</a><nav class="links"><a href="../docs.html">Docs</a></nav><a class="bt s" href="../">Open the app</a></header><main class="doc"><h1>Source</h1><p>Everything that runs, as it runs. The contract is compiled with solc 0.8.26, optimizer on, 800 runs, EVM paris. Its tests: <code>cd chain &amp;&amp; npm install &amp;&amp; npx hardhat test</code>. The server's tests: <code>node --test test/</code>.</p>${Object.entries(groups).map(([g, files]) => `<h2>${esc(TITLES[g] || g)}</h2><ul>${files.map((f) => `<li><a href="${f}.txt">${esc(f)}</a></li>`).join("")}</ul>`).join("")}</main></body></html>`);

// ---- the function
for (const f of ["app.mjs", "book.mjs", "keeper.mjs", "market.mjs", "rpc.mjs"]) copy("api/lib/" + f, "src/api/lib/" + f);
copy("api/hosted.mjs", "src/api/hosted.mjs");
for (const f of ["abi.mjs", "bytecode.mjs", "codec.mjs", "pricing.mjs", "network.mjs", "deployment.mjs", "sha256.mjs", "wots.mjs", "keeper.mjs", "keeper-abi.mjs", "keeper-bytecode.mjs", "keeper-deployment.mjs"]) copy("core/" + f, "src/core/" + f);
put("src/api/site.json", JSON.stringify({ site, links }));
put("api/index.mjs", `export { default } from "../src/api/hosted.mjs";\n`);
put("package.json", JSON.stringify({ name: "options-layer", private: true, type: "module", engines: { node: ">=20" } }, null, 2) + "\n");
put("vercel.json", JSON.stringify({
  outputDirectory: "public",
  functions: { "api/index.mjs": { maxDuration: 20, includeFiles: "src/**" } },
  rewrites: [{ source: "/api/:path*", destination: "/api/index?__path=:path*" }],
  headers: [
    { source: "/(.*)", headers: [{ key: "x-content-type-options", value: "nosniff" }, { key: "referrer-policy", value: "strict-origin-when-cross-origin" }] },
    { source: "/source/(.*).txt", headers: [{ key: "content-type", value: "text/plain; charset=utf-8" }] },
    { source: "/config.json", headers: [{ key: "cache-control", value: "no-store" }] },
  ],
}, null, 2) + "\n");

// ---- nothing private leaves
const banned = fs.readFileSync(at("data", "never-publish.txt"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".vercel") continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { walk(f); continue; }
    if (/\.(png|jpg|jpeg|webp|ico|mp4|woff2?)$/i.test(e.name)) continue;
    const text = fs.readFileSync(f, "utf8"), low = text.toLowerCase();
    for (const w of banned) if (low.includes(w.toLowerCase())) bad.push(path.relative(out, f) + "  contains  " + w);
    if (/PRIVATE KEY|BEGIN [A-Z ]*KEY/.test(text)) bad.push(path.relative(out, f) + "  looks like it holds a key");
  }
})(out);
if (bad.length) { console.error("Not publishable:\n  " + bad.join("\n  ")); fs.rmSync(path.join(out, "public"), { recursive: true, force: true }); process.exit(1); }

let count = 0; (function n(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.name === ".vercel") continue; e.isDirectory() ? n(path.join(dir, e.name)) : count++; } })(out);
console.log(`ready: ${count} files in ${path.relative(path.join(root, ".."), out)} for ${site}  (${DEPLOYMENT.address ? "contract " + DEPLOYMENT.address : "no contract address yet"})`);
