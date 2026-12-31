// What a fair premium looks like. The contract never uses this: a writer asks whatever they want.
// It is here so that a writer has a starting point and a buyer something to compare a premium with.
// The same file runs in the page and on the server.

const SQRT2PI = Math.sqrt(2 * Math.PI);

/** Standard normal cumulative distribution (Abramowitz and Stegun 26.2.17, error below 1e-7). */
export function cdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = Math.exp(-x * x / 2) / SQRT2PI;
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

/**
 * Black-Scholes with no rate and no yield, per one OKB.
 * spot and strike in dollars, years to expiry, vol as a fraction per year (0.68 for 68 %).
 */
export function fair({ spot, strike, years, vol, put = false }) {
  if (!(spot > 0) || !(strike > 0)) throw new Error("spot and strike must be positive");
  const intrinsic = Math.max(put ? strike - spot : spot - strike, 0);
  if (!(years > 0) || !(vol > 0)) return { premium: intrinsic, delta: put ? (spot < strike ? -1 : 0) : (spot > strike ? 1 : 0), intrinsic, time: 0 };
  const s = vol * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (vol * vol / 2) * years) / s;
  const d2 = d1 - s;
  const premium = put ? strike * cdf(-d2) - spot * cdf(-d1) : spot * cdf(d1) - strike * cdf(d2);
  return { premium: Math.max(premium, intrinsic), delta: put ? cdf(d1) - 1 : cdf(d1), intrinsic, time: Math.max(premium - intrinsic, 0) };
}

/** Yearly volatility from a list of daily closes, oldest first. Needs at least eight closes. */
export function realized(closes) {
  const c = closes.filter((x) => x > 0);
  if (c.length < 8) return null;
  const r = [];
  for (let i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1]));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance * 365);
}

/** A round strike near `spot * (1 + away)`: steps of 1 under 20, 2.5 under 50, 5 above. */
export function roundStrike(spot, away = 0) {
  const target = spot * (1 + away);
  const step = target < 2 ? 0.05 : target < 20 ? 1 : target < 50 ? 2.5 : 5;
  const up = away >= 0;
  let k = (up ? Math.ceil(target / step) : Math.floor(target / step)) * step;
  if (k <= 0) k = step;
  return Math.round(k * 100) / 100;
}

/** The next `hour`:00 UTC that is at least `days` days away, in seconds. Options here expire at 08:00 UTC. */
export function expiryIn(days, now = Date.now(), hour = 8) {
  const d = new Date(now + days * 86400e3);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, 0, 0);
  return Math.floor((at < now + days * 86400e3 - 12 * 3600e3 ? at + 86400e3 : at) / 1000);
}

/** What the holder of one option gets at a given OKB price, per OKB, before the premium. */
export const payoff = (price, strike, put) => Math.max(put ? strike - price : price - strike, 0);

/** The OKB price at which the buyer of an option is even. */
export const breakeven = (strike, premiumPerOkb, put) => (put ? strike - premiumPerOkb : strike + premiumPerOkb);

/** The model's chance that an option ends in the money (the risk-neutral N(d2)), between 0 and 1. */
export function chance({ spot, strike, years, vol, put = false }) {
  if (!(spot > 0) || !(strike > 0)) return null;
  if (!(years > 0) || !(vol > 0)) return (put ? spot < strike : spot > strike) ? 1 : 0;
  const s = vol * Math.sqrt(years);
  const d2 = (Math.log(spot / strike) - (vol * vol / 2) * years) / s;
  return put ? cdf(-d2) : cdf(d2);
}
