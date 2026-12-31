// The options as the contract holds them, read from the chain and nothing else.
import { encode, decodePage, decodePair, decodeString, toBig, toAddress, fromUnits, dollars, isAddress, ZERO } from "../../core/codec.mjs";
import { fair, breakeven } from "../../core/pricing.mjs";

const PAGE = 150;

export function createBook({ rpc, address, dollarsList, now = () => Date.now() }) {
  let kept = null, pending = null, tokens = null, code = null;

  /** The two dollars the contract was given, with the symbol and decimals each token reports. */
  async function quotes() {
    if (tokens) return tokens;
    const [a, b] = await rpc.many([["eth_call", [{ to: address, data: encode("quoteA") }, "latest"]], ["eth_call", [{ to: address, data: encode("quoteB") }, "latest"]]]);
    const list = [a, b].filter(Boolean).map(toAddress).filter((x) => x !== ZERO);
    if (!list.length) throw Object.assign(new Error("The contract did not answer."), { away: true });
    const facts = await rpc.many(list.flatMap((t) => [["eth_call", [{ to: t, data: encode("symbol") }, "latest"]], ["eth_call", [{ to: t, data: encode("decimals") }, "latest"]]]));
    tokens = list.map((t, i) => {
      const known = dollarsList.find((d) => d.address.toLowerCase() === t.toLowerCase());
      const symbol = facts[2 * i] ? decodeString(facts[2 * i]) : known ? known.symbol : "USD";
      const decimals = facts[2 * i + 1] ? Number(toBig(facts[2 * i + 1])) : known ? known.decimals : 6;
      return { address: known ? known.address : t, symbol: symbol || (known && known.symbol) || "USD", decimals };
    });
    return tokens;
  }

  async function load() {
    const total = Number(toBig(await rpc.read(address, encode("count"))));
    const out = [];
    for (let from = 0; from < total; from += PAGE) out.push(...decodePage(await rpc.read(address, encode("page", from, PAGE)), from));
    return { at: now(), total, options: out };
  }

  /** Every option, at most three seconds old. If the chain goes quiet the last reading is served. */
  async function all() {
    if (kept && now() - kept.at < 2000) return kept;
    if (!pending) pending = load().then((v) => (kept = v), (e) => { if (kept && now() - kept.at < 120e3) return kept; throw e; }).finally(() => { pending = null; });
    return pending;
  }
  const fresh = () => { kept = null; };

  /** What the contract holds and what it must hold, per asset. */
  async function cover() {
    const qs = await quotes();
    const assets = [{ address: ZERO, symbol: "OKB", decimals: 18 }, ...qs];
    const res = await rpc.many(assets.map((a) => ["eth_call", [{ to: address, data: encode("cover", a.address) }, "latest"]]));
    return assets.map((a, i) => {
      if (!res[i]) throw Object.assign(new Error("The contract did not answer."), { away: true });
      const [held, needed] = decodePair(res[i]);
      return { asset: a.symbol, ...(a.address === ZERO ? {} : { token: a.address }), held: fromUnits(held, a.decimals), needed: fromUnits(needed, a.decimals), covered: held >= needed };
    });
  }

  /**
   * The code at the contract's address, compared with what the published creation code produces.
   * The chain is asked to run that creation code, with the contract's own two dollars, in a call
   * that sends nothing: what comes back is the exact code a deployment would leave behind.
   */
  async function bytecode() {
    if (code) return code;
    const [hex, a, b] = await rpc.many([["eth_getCode", [address, "latest"]], ["eth_call", [{ to: address, data: encode("quoteA") }, "latest"]], ["eth_call", [{ to: address, data: encode("quoteB") }, "latest"]]]);
    if (!hex) throw Object.assign(new Error("The chain did not answer."), { away: true });
    const bytes = (hex.length - 2) / 2;
    let matches = null;
    if (bytes > 0 && a && b) {
      const { CREATION } = await import("../../core/bytecode.mjs");
      const built = await rpc.call("eth_call", [{ data: CREATION + a.slice(2) + b.slice(2) }, "latest"]).catch(() => null);
      if (built) matches = built.toLowerCase() === hex.toLowerCase();
    }
    const out = { bytes, ...(matches === null ? {} : { matches }) };
    if (bytes > 0 && matches !== null) code = out;
    return out;
  }

  /** Balances, approvals and pending payments of one wallet. */
  async function wallet(who) {
    if (!isAddress(who)) throw Object.assign(new Error("Give a wallet address: 0x followed by 40 hex characters."), { bad: "bad-address" });
    const qs = await quotes();
    const calls = [["eth_getBalance", [who, "latest"]], ["eth_call", [{ to: address, data: encode("owed", ZERO, who) }, "latest"]]];
    for (const q of qs) calls.push(["eth_call", [{ to: q.address, data: encode("balanceOf", who) }, "latest"]], ["eth_call", [{ to: q.address, data: encode("allowance", who, address) }, "latest"]], ["eth_call", [{ to: address, data: encode("owed", q.address, who) }, "latest"]]);
    const r = await rpc.many(calls);
    if (r.some((x) => x === null)) throw Object.assign(new Error("The chain did not answer."), { away: true });
    return {
      okb: fromUnits(toBig(r[0]), 18),
      waitingOkb: fromUnits(toBig(r[1]), 18),
      dollars: qs.map((q, i) => ({ symbol: q.symbol, token: q.address, balance: fromUnits(toBig(r[2 + 3 * i]), q.decimals), approved: fromUnits(toBig(r[3 + 3 * i]), q.decimals), waiting: fromUnits(toBig(r[4 + 3 * i]), q.decimals) })),
    };
  }

  return { all, fresh, quotes, cover, bytecode, wallet, address };
}

/** One option as the API shows it: plain decimal strings, and what the market says about it. */
export function describe(o, { quotes, spot, vol, nowMs }) {
  const q = quotes.find((x) => x.address.toLowerCase() === o.quote.toLowerCase()) || { address: o.quote, symbol: "USD", decimals: 6 };
  const size = Number(fromUnits(o.size, 18));
  const strike = Number(fromUnits(o.strike, q.decimals));
  const inOkb = Boolean(o.okb);
  const premium = Number(fromUnits(o.premium, inOkb ? 18 : q.decimals));
  const left = o.expiry - Math.floor(nowMs / 1000);
  // the premium for one OKB of size, in dollars: a premium named in OKB is worth what OKB is worth now
  const perOkb = size > 0 ? (inOkb ? (spot > 0 ? (premium * spot) / size : NaN) : premium / size) : 0;
  const out = {
    id: o.id,
    type: o.put ? "put" : "call",
    state: o.state === "open" && left < 0 ? "lapsed" : o.state,
    writer: o.writer,
    ...(o.holder !== ZERO ? { holder: o.holder } : {}),
    dollar: { symbol: q.symbol, token: q.address, decimals: q.decimals },
    size: fromUnits(o.size, 18),
    strike: fromUnits(o.strike, q.decimals),
    premium: fromUnits(o.premium, inOkb ? 18 : q.decimals),
    premiumAsset: inOkb ? "OKB" : q.symbol,
    ...(Number.isNaN(perOkb) ? {} : { premiumUsdPerOkb: round(perOkb, 6) }),
    collateral: o.put ? { asset: q.symbol, amount: fromUnits(dollars(o.size, o.strike), q.decimals) } : { asset: "OKB", amount: fromUnits(o.size, 18) },
    exercise: o.put
      ? { holderSends: { asset: "OKB", amount: fromUnits(o.size, 18) }, holderReceives: { asset: q.symbol, amount: fromUnits(dollars(o.size, o.strike), q.decimals) } }
      : { holderSends: { asset: q.symbol, amount: fromUnits(dollars(o.size, o.strike), q.decimals) }, holderReceives: { asset: "OKB", amount: fromUnits(o.size, 18) } },
    expiry: o.expiry,
    expiresAt: new Date(o.expiry * 1000).toISOString(),
    secondsLeft: Math.max(left, 0),
    ...(Number.isNaN(perOkb) ? {} : { breakeven: round(breakeven(strike, perOkb, o.put), 4) }),
    raw: { size: o.size.toString(), strike: o.strike.toString(), premium: o.premium.toString() },
  };
  if (spot > 0) {
    const inMoney = o.put ? spot < strike : spot > strike;
    out.market = { okb: spot, ...(inOkb ? { premiumUsd: round(premium * spot, 4) } : {}), moneyness: Math.abs(spot - strike) / spot < 0.005 ? "at the money" : inMoney ? "in the money" : "out of the money", intrinsicPerOkb: round(Math.max(o.put ? strike - spot : spot - strike, 0), 4) };
    if (vol > 0 && left > 0) {
      const f = fair({ spot, strike, years: left / (365 * 86400), vol, put: o.put });
      out.market.modelPerOkb = round(f.premium, 4);
      // in the asset the premium is named in, so the two can be compared
      out.market.model = inOkb ? round((f.premium * size) / spot, 6) : round(f.premium * size, 4);
      out.market.modelUsd = round(f.premium * size, 4);
      out.market.delta = round(f.delta, 3);
    }
  }
  return out;
}

export const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
