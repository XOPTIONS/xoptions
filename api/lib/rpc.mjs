// JSON-RPC to the chain, over several public endpoints: one that fails or stalls is skipped.

export function createRpc({ urls, timeout = 9000, fetcher = fetch }) {
  if (!urls || !urls.length) throw new Error("no endpoint");
  let first = 0;

  async function ask(url, payload) {
    const res = await fetcher(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw Object.assign(new Error("endpoint answered " + res.status), { transport: true });
    let json;
    try { json = await res.json(); } catch { throw Object.assign(new Error("endpoint answered something that is not JSON"), { transport: true }); }
    return json;
  }

  /** One call. A revert comes back as an error carrying `data`; a dead endpoint is retried on the next. */
  async function call(method, params = []) {
    let last;
    for (let i = 0; i < urls.length; i++) {
      const at = (first + i) % urls.length;
      try {
        const json = await ask(urls[at], { jsonrpc: "2.0", id: 1, method, params });
        first = at;
        if (json.error) throw Object.assign(new Error(json.error.message || "refused"), { rpc: true, code: json.error.code, data: typeof json.error.data === "string" ? json.error.data : json.error.data && json.error.data.data });
        return json.result;
      } catch (e) {
        if (e.rpc) throw e;
        last = e;
      }
    }
    throw Object.assign(new Error("The chain did not answer: " + (last ? last.message : "no endpoint")), { away: true });
  }

  /** Several calls in one request. Answers come back in order; a refused one is `null`. */
  async function many(calls) {
    if (!calls.length) return [];
    let last;
    for (let i = 0; i < urls.length; i++) {
      const at = (first + i) % urls.length;
      try {
        const json = await ask(urls[at], calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params })));
        if (!Array.isArray(json)) throw Object.assign(new Error("no batch answer"), { transport: true });
        first = at;
        const out = new Array(calls.length).fill(null);
        for (const r of json) if (r && typeof r.id === "number" && !r.error) out[r.id] = r.result;
        return out;
      } catch (e) { last = e; }
    }
    throw Object.assign(new Error("The chain did not answer: " + (last ? last.message : "no endpoint")), { away: true });
  }

  const read = (to, data) => call("eth_call", [{ to, data }, "latest"]);
  return { call, many, read, urls };
}
