// The hosted function: the same API as api/serve.mjs, behind one serverless entry.
// The public address is written at deploy time into site.json: it is never taken from the request.
import fs from "node:fs";
import { XLAYER, DOLLARS } from "../core/network.mjs";
import { DEPLOYMENT } from "../core/deployment.mjs";
import { KEEPER } from "../core/keeper-deployment.mjs";
import { createRpc } from "./lib/rpc.mjs";
import { createMarket } from "./lib/market.mjs";
import { createBook } from "./lib/book.mjs";
import { createKeeper } from "./lib/keeper.mjs";
import { createApp } from "./lib/app.mjs";

const facts = JSON.parse(fs.readFileSync(new URL("./site.json", import.meta.url), "utf8"));
const rpc = createRpc({ urls: XLAYER.rpc });
const market = createMarket();
const book = DEPLOYMENT.address ? createBook({ rpc, address: DEPLOYMENT.address, dollarsList: DOLLARS }) : null;
const keeper = book && KEEPER.address ? createKeeper({ rpc, address: KEEPER.address, layer: DEPLOYMENT.address }) : null;
const handle = createApp({ site: facts.site, links: facts.links, chain: XLAYER, deployment: DEPLOYMENT, market, book, rpc, keeper, keeperFacts: KEEPER });

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, "http://x");
    let path = url.searchParams.get("__path");
    if (path === null) path = url.pathname.replace(/^\/api/, "");
    url.searchParams.delete("__path");
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
    const out = await handle({ method: req.method, path: "/" + String(path).replace(/^\/+/, ""), query: url.searchParams, ip });
    res.writeHead(out.status, out.headers);
    res.end(req.method === "HEAD" ? "" : out.body);
  } catch {
    res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: { code: "server", message: "The server failed on this request." } }));
  }
}
