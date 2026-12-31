// OKB into dollars, for a wallet that only holds OKB.
//
// A put locks dollars and a call is exercised with dollars: the options contract takes no price feed, so it
// cannot take OKB in their place. This file writes the one swap that turns OKB into the exact dollars needed,
// on a public pool that has nothing to do with the options contract. The wallet signs it like any other step.
//
// The route is Uniswap v3 on X Layer. Read on the chain: SwapRouter02 names the factory below and WOKB as its
// wrapped coin, and the factory names the pool for WOKB and USD₮0 at 0.05 %.
import { word, toBig } from "./codec.mjs";

export const ROUTE = {
  name: "Uniswap v3",
  router: "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca",
  factory: "0x4b2ab38dbf28d31d467aa8993f6c2585981d6804",
  pool: "0xe3be6a0137f1b0602fc1a4841686f43b340a5082",
  wokb: "0xe538905cf8410324e03A5A23C1c177a474D59b2b",
  dollar: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
  fee: 500,
};

/** More than this above the OKB price and the page does not offer the swap. */
export const MAX_ABOVE_SPOT = 0.03;
/** Room left for the price to move between the reading and the transaction, in ten-thousandths. */
export const SLIPPAGE_BP = 50n;

const EXACT_OUTPUT_SINGLE = "0x5023b4df"; // exactOutputSingle((address,address,uint24,address,uint256,uint256,uint160))
const MULTICALL = "0x5ae401dc"; // multicall(uint256 deadline, bytes[] data)
const REFUND = "0x12210e8a"; // refundETH()

/** The swap alone: `out` of the dollar to `to`, for at most `maxIn` wei of OKB. Its answer is the OKB taken. */
export function exactOut(route, to, out, maxIn) {
  return EXACT_OUTPUT_SINGLE + word(route.wokb) + word(route.dollar) + word(route.fee) + word(to) + word(out) + word(maxIn) + word(0);
}

const bytes = (hex) => { const b = hex.replace(/^0x/, ""); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, "0"); };

/** The same swap as the wallet sends it: the swap, then the OKB that was not needed comes back, before `deadline`. */
export function swapCall(route, to, out, maxIn, deadline) {
  const parts = [bytes(exactOut(route, to, out, maxIn)), bytes(REFUND)];
  let offset = parts.length * 32;
  const heads = parts.map((p) => { const h = word(offset); offset += p.length / 2; return h; });
  return MULTICALL + word(deadline) + word(64) + word(parts.length) + heads.join("") + parts.join("");
}

/** What the swap would cost now, in wei of OKB. `call` is an eth_call; `budget` is the most the caller could send. */
export async function quoteIn(call, route, from, out, budget) {
  const answer = await call({ from, to: route.router, data: exactOut(route, from, out, budget), value: "0x" + BigInt(budget).toString(16) });
  return toBig(answer);
}

/** The most to send for a swap quoted at `amountIn`. */
export const withRoom = (amountIn) => amountIn + (amountIn * SLIPPAGE_BP) / 10000n + 1n;
