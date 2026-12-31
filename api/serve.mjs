// The local server: the site and the API on one origin.
//
//   node api/serve.mjs            reads X Layer, at the address in core/deployment.mjs (none: prices only)
//   node api/serve.mjs --dev      reads the local test chain started by chain/scripts/dev.js
//   --port=8819
//
// It holds no key in either mode.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { XLAYER, DOLLARS } from "../core/network.mjs";
import { DEPLOYMENT } from "../core/deployment.mjs";
import { KEEPER } from "../core/keeper-deployment.mjs";
import { ROUTE } from "../core/swap.mjs";
import { createRpc } from "./lib/rpc.mjs";
import { createMarket } from "./lib/market.mjs";
import { createBook } from "./lib/book.mjs";
import { createKeeper } from "./lib/keeper.mjs";
import { createApp } from "./lib/app.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dev = args.includes("--dev");
const port = Number((args.find((a) => a.startsWith("--port=")) || "").slice(7)) || Number(process.env.PORT) || 8819;

let chain = XLAYER, deployment = DEPLOYMENT, dollars = DOLLARS, keeperAt = KEEPER;
if (dev) {
  let local;
  try { local = JSON.parse(fs.readFileSync(path.join(root, "chain", "dev.json"), "utf8")); }
  catch { console.error("No local chain found. Start it first:  cd chain && npx hardhat node --port 8547   then   npx hardhat run scripts/dev.js --network localhost"); process.exit(1); }
  chain = { ...XLAYER, id: local.chainId, hex: "0x" + local.chainId.toString(16), name: "Local test chain", rpc: [local.rpc], explorer: "http://localhost:" + port + "/#" };
  deployment = { address: local.address, block: local.block, deployer: local.deployer };
  dollars = local.dollars;
  keeperAt = local.keeper ? { address: local.keeper } : {};
}

const site = "http://localhost:" + port;
const rpc = createRpc({ urls: chain.rpc });
const market = createMarket();
const book = deployment.address ? createBook({ rpc, address: deployment.address, dollarsList: dollars }) : null;
const keeper = book && keeperAt.address ? createKeeper({ rpc, address: keeperAt.address, layer: deployment.address }) : null;
const handle = createApp({ site, chain, deployment, market, book, rpc, keeper, keeperFacts: keeperAt });
let links = {};
try { links = JSON.parse(fs.readFileSync(path.join(root, "site", "links.json"), "utf8")); } catch { /* none */ }

// what the page needs to know before it can talk to a wallet
const config = () => JSON.stringify({ chain: { id: chain.id, hex: chain.hex, name: chain.name, currency: chain.currency, rpc: chain.rpc, explorer: chain.explorer }, ...(deployment.address ? { contract: deployment.address } : {}), ...(keeper ? { keeper: keeperAt.address } : {}), dollars, links: Object.fromEntries(Object.entries(links).filter(([, v]) => v)), ...(fs.existsSync(path.join(root, "site", "assets", "sea-2160.mp4")) ? { film: true } : {}), ...(dev ? { test: true } : { swap: { name: ROUTE.name, router: ROUTE.router, pool: ROUTE.pool, dollar: ROUTE.dollar } }) });

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".ico": "image/x-icon", ".mp4": "video/mp4" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, site);
  if (url.pathname.startsWith("/api/")) {
    const out = await handle({ method: req.method, path: url.pathname.slice(4), query: url.searchParams, ip: req.socket.remoteAddress || "local" });
    res.writeHead(out.status, out.headers);
    return res.end(req.method === "HEAD" ? "" : out.body);
  }
  if (url.pathname === "/config.json") { res.writeHead(200, { "content-type": TYPES[".json"], "cache-control": "no-store" }); return res.end(config()); }
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const base = rel.startsWith("/core/") ? root : rel.startsWith("/local/") ? path.join(root, "chain") : path.join(root, "site");
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base) || /deployment-key|\.env/.test(file)) { res.writeHead(403); return res.end("no"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("not found"); }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(data);
  });
}).listen(port, () => console.log(`XOPTIONS on ${site}  (${dev ? "local test chain" : deployment.address ? "X Layer, contract " + deployment.address : "X Layer, no contract yet: prices only"})`));
