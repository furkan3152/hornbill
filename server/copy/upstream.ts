/**
 * The chain that a copy reads from, whenever it needs something that it has not
 * seen yet. With BSC_RPC_URL that node is asked, and after it, or without it,
 * free public ones take turns: the quick ones forget old state after about a
 * minute, the others remember it but turn requests away when busy.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const FREE = ["https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.defibit.io", "https://public-bsc-mainnet.fastnode.io", "https://bsc-rpc.publicnode.com", "https://bsc-mainnet.public.blastapi.io"];

/** `most`: questions in a day that may go to the node that is paid for. The copy itself never sees that address, which holds a key. */
export async function upstream(port = 0, { paid = process.env.BSC_RPC_URL, most = Infinity } = {}) {
  let asked = 0;
  let day = 0;
  const nodes = () => {
    const today = Math.floor(Date.now() / 86_400_000);
    if (today !== day) [day, asked] = [today, 0];
    return paid && asked < most ? [paid, ...FREE] : FREE;
  };
  const ask = async (body: string) => {
    let last = '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"no node answered"}}';
    const line = nodes();
    for (let i = 0; i < line.length * 3; i++) {
      const node = line[i % line.length]!;
      // A node that is only busy answers a moment later, and most free ones no longer know what it was asked.
      if (i && i % line.length === 0) await new Promise((r) => setTimeout(r, 400 * (i / line.length)));
      if (node === paid) asked++;
      try {
        const r = await fetch(node, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(5000) });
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
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: () => asked, stop: () => void server.close() };
}
