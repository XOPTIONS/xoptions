// The keeper, read from the chain: which options it guards, and for which account.
import { keeperCall, decodeAccount, decodeGuard, decodeCount } from "../../core/keeper.mjs";
import { KRUNTIME_BYTES } from "../../core/keeper-abi.mjs";

export function createKeeper({ rpc, address, layer }) {
  let code = null;
  const away = () => Object.assign(new Error("The chain did not answer."), { away: true });

  /** How many accounts were opened. */
  async function count() { return decodeCount(await rpc.read(address, keeperCall.count())); }

  /** One account: its current key and how many keys it has used. */
  async function account(id) {
    try { return { account: id, ...decodeAccount(await rpc.read(address, keeperCall.account(id))) }; }
    catch (e) { if (e.rpc) throw Object.assign(new Error("The keeper has no account with this number."), { bad: "no-account" }); throw e; }
  }

  /** Among these options, the ones the keeper holds, with the account that guards each. */
  async function guarded(options) {
    const mine = options.filter((o) => o.holder.toLowerCase() === address.toLowerCase());
    if (!mine.length) return new Map();
    const res = await rpc.many(mine.map((o) => ["eth_call", [{ to: address, data: keeperCall.guard(o.id) }, "latest"]]));
    const out = new Map();
    mine.forEach((o, i) => { if (!res[i]) throw away(); const g = decodeGuard(res[i]); if (g.held) out.set(o.id, g.account); });
    return out;
  }

  /** The code at the keeper's address against what the published creation code produces on this chain. */
  async function bytecode() {
    if (code) return code;
    const hex = await rpc.call("eth_getCode", [address, "latest"]);
    const bytes = (hex.length - 2) / 2;
    let matches = null;
    if (bytes > 0) {
      const { KCREATION } = await import("../../core/keeper-bytecode.mjs");
      const built = await rpc.call("eth_call", [{ data: KCREATION + layer.slice(2).toLowerCase().padStart(64, "0") }, "latest"]).catch(() => null);
      if (built) matches = built.toLowerCase() === hex.toLowerCase();
    }
    const out = { bytes, expectedBytes: KRUNTIME_BYTES, ...(matches === null ? {} : { matches }) };
    if (bytes > 0 && matches !== null) code = out;
    return out;
  }

  /** Ask the chain to check a signature with the keeper's own code. */
  async function verify(key, message, signature) {
    const { decodeBool } = await import("../../core/keeper.mjs");
    return decodeBool(await rpc.read(address, keeperCall.verify(key, message, signature)));
  }

  return { address, layer, count, account, guarded, bytecode, verify };
}
