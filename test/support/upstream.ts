/**
 * The chain a fork reads from. Set BSC_RPC_URL to use one endpoint. Without it,
 * free public nodes take turns: the quick ones forget old state after about a
 * minute, the others remember it but turn requests away when busy.
 */
import { createServer } from "node:http";

const NODES = ["https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.defibit.io", "https://public-bsc-mainnet.fastnode.io", "https://bsc-rpc.publicnode.com", "https://bsc-mainnet.public.blastapi.io"];

export async function upstream(port: number): Promise<{ url: string; stop: () => void }> {
  if (process.env.BSC_RPC_URL) return { url: process.env.BSC_RPC_URL, stop: () => {} };
  const ask = async (body: string) => {
    let last = '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"no public node answered"}}';
    for (let i = 0; i < NODES.length * 2; i++) {
      try {
        const r = await fetch(NODES[i % NODES.length]!, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(5000) });
        const text = await r.text();
        const parsed = JSON.parse(text) as { error?: unknown };
        last = text;
        if (r.ok && !parsed.error) return text;
      } catch {
        // The next node is asked.
      }
    }
    return last;
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    res.setHeader("content-type", "application/json");
    res.end(await ask(body));
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${port}`, stop: () => server.close() };
}
