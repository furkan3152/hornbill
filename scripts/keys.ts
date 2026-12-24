/**
 * How many people in the pool have put the key to their payments on the chain?
 *
 *   npm run keys
 *
 * Every payment out of the pool leaves a note there, sealed to its owner's viewing
 * key. The public half of that key stands in the pool's keystore for whoever has set
 * it. A large quantum computer could work out the private half and read whose
 * payment it was. This asks BNB Chain for everybody who ever put money in, and
 * prints totals, never an address. A refill wallet of Hornbill's counts as well: it
 * shows a key too, only that no note is sealed to it, and nobody can see that here.
 */
import { type Address, createPublicClient, http } from "viem";
import { bsc } from "viem/chains";
import { PP_USDT } from "../src/core/config.ts";
import { type Registration, readRegistration } from "../src/core/pool.ts";
import { LIVE, fetchPublicRecord } from "../src/core/record.ts";

/** Of all wallets that put this token in, or any: how many are registered, and how many of these show a viewing key. */
export function doors(deposits: readonly { from: string; asset: string }[], chain: ReadonlyMap<string, Registration | null>, asset?: string) {
  const wallets = [...new Set(deposits.filter((d) => !asset || d.asset.toLowerCase() === asset.toLowerCase()).map((d) => d.from))];
  const registered = wallets.flatMap((w) => chain.get(w) ?? []);
  return { wallets: wallets.length, registered: registered.length, shown: registered.filter((r) => r.viewingKey !== 0n).length };
}

if (process.argv[1]?.endsWith("keys.ts")) {
  const { deposits } = await fetchPublicRecord(LIVE);
  const client = createPublicClient({ chain: bsc, transport: http("https://bsc-dataseed.bnbchain.org", { batch: { batchSize: 20 }, retryCount: 7 }), batch: { multicall: { wait: 20 } } });
  const block = await client.getBlock();
  const chain = new Map(await Promise.all([...new Set(deposits.map((d) => d.from))].map(async (w) => [w, await readRegistration(client, w as Address)] as const)));
  console.log(`BNB Chain, block ${block.number}, ${new Date(Number(block.timestamp) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC\n`);
  for (const [name, asset] of [["USDT", PP_USDT], ["anything", undefined]] as const) {
    const d = doors(deposits, chain, asset);
    console.log(`Wallets that ever put ${name} into the pool: ${d.wallets}\n  registered with it: ${d.registered}\n  of these, with a viewing key on the chain: ${d.shown}\n`);
  }
}
