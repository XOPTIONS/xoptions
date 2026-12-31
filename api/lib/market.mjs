// The price of OKB and how much it moves. Read from public sources, without a key.
import { realized } from "../../core/pricing.mjs";

const OKX = "https://www.okx.com/api/v5/market";
const SECOND = "https://xeno.cash/api/stats";

export function createMarket({ fetcher = fetch, now = () => Date.now() } = {}) {
  const kept = {};
  async function cached(key, ms, make) {
    const k = kept[key];
    if (k && now() - k.at < ms) return k.value;
    if (k && k.pending) return k.pending;
    const pending = make().then((value) => { kept[key] = { at: now(), value }; return value; }, (e) => { if (kept[key]) delete kept[key].pending; if (k && k.value && now() - k.at < 20 * ms) return k.value; throw e; });
    kept[key] = { ...(k || { at: 0 }), pending };
    return pending;
  }
  const get = async (url) => {
    const res = await fetcher(url, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("source answered " + res.status);
    return res.json();
  };

  /** Spot OKB in dollars: the OKX order book first, a second public figure if OKX is away. */
  const spot = () => cached("spot", 5000, async () => {
    try {
      const j = await get(OKX + "/ticker?instId=OKB-USDT");
      const t = j && j.data && j.data[0];
      const last = Number(t && t.last);
      if (!(last > 0)) throw new Error("no price");
      return { usd: last, bid: Number(t.bidPx), ask: Number(t.askPx), open24h: Number(t.open24h), high24h: Number(t.high24h), low24h: Number(t.low24h), at: Number(t.ts), source: "OKX spot, OKB-USDT" };
    } catch (first) {
      const j = await get(SECOND).catch(() => null);
      const usd = Number(j && j.okbUsd);
      if (!(usd > 0)) throw Object.assign(new Error("No price source answered."), { away: true });
      return { usd, at: now(), source: "Xeno public figure (OKX did not answer)" };
    }
  });

  /** Daily closes of the last month and the yearly volatility they give. */
  const vol = () => cached("vol", 10 * 60e3, async () => {
    const j = await get(OKX + "/candles?instId=OKB-USDT&bar=1D&limit=31");
    const rows = (j && j.data) || [];
    // newest first; the first row is the day still running, so it is left out
    const closes = rows.slice(1).map((r) => Number(r[4])).reverse();
    const v = realized(closes);
    if (!v) throw Object.assign(new Error("Not enough history to measure volatility."), { away: true });
    return { yearly: v, days: closes.length, closes, source: "OKX daily closes, OKB-USDT" };
  });

  /** Candles of OKB in dollars, oldest first: [time in ms, open, high, low, close]. The last one is still running. */
  const BARS = { "1H": 168, "4H": 180, "1D": 120 };
  const candles = (bar) => cached("candles:" + bar, 45e3, async () => {
    const j = await get(OKX + "/candles?instId=OKB-USDT&bar=" + bar + "&limit=" + BARS[bar]);
    const rows = ((j && j.data) || []).map((r) => [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4])]).filter((r) => r.every((x) => x > 0)).reverse();
    if (rows.length < 8) throw Object.assign(new Error("The price history did not answer."), { away: true });
    return { bar, source: "OKX candles, OKB-USDT", candles: rows };
  });

  return { spot, vol, candles, bars: Object.keys(BARS) };
}
