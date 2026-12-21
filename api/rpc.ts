/**
 * Passes read calls to BNB Chain so the node key stays on the server. It sees
 * which public data a browser asks for, never keys, notes or proofs.
 */
const READS = new Set(["eth_chainId", "eth_blockNumber", "eth_call", "eth_getLogs", "eth_getBalance", "eth_getCode", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_getTransactionCount", "eth_estimateGas", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_feeHistory"]);
const PUBLIC_RPC = "https://bsc-dataseed.bnbchain.org";
/** Without a key of our own: the endpoint above refuses log queries, and this one answers only some. */
const PUBLIC_LOGS_RPC = "https://bsc.drpc.org";
const MAX_BODY = 100_000;
const MAX_BATCH = 50;

const fail = (status: number, message: string) => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status });

export async function POST(req: Request): Promise<Response> {
  const body = await req.text();
  if (body.length > MAX_BODY) return fail(413, "Request too large");
  let calls: { method?: unknown }[];
  try {
    const json = JSON.parse(body) as { method?: unknown } | { method?: unknown }[];
    calls = Array.isArray(json) ? json : [json];
  } catch {
    return fail(400, "Not JSON");
  }
  if (calls.length > MAX_BATCH || !calls.every((c) => typeof c?.method === "string" && READS.has(c.method))) return fail(403, "Only read calls pass here");
  const own = process.env.BSC_RPC_URL;
  const upstream = own || (calls.some((c) => c.method === "eth_getLogs") ? PUBLIC_LOGS_RPC : PUBLIC_RPC);
  try {
    const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(25_000) });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
  } catch {
    // The upstream URL holds the key, so the original error stays here.
    return fail(502, "BNB Chain did not answer");
  }
}
