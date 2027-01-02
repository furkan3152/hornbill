/** Puts the keeper together with BNB Chain, the pool and this device's storage. */
import { type Address, createPublicClient } from "viem";
import { bsc } from "viem/chains";
import { readHistory } from "./history.ts";
import type { Tools } from "./keeper.ts";
import { ways } from "./nodes.ts";
import { type PoolOptions, openPool } from "./pool.ts";
import type { Services } from "./record.ts";
import type { Send } from "./tx.ts";
import { type RefillWallet, sender } from "./words.ts";

export interface Places {
  /** Our own server, which hears of small wallets and never of a refill wallet. */
  ours: string;
  /** Public nodes, the other way round. */
  nodes: readonly string[];
  services: Services;
  circuits: PoolOptions["circuits"];
  store: Tools["store"];
  pause: Tools["pause"];
  partners?: Tools["partners"];
  receivers?: Tools["receivers"];
  most?: number;
}

export function connect({ ours, nodes, services, circuits, store, pause, partners, receivers, most }: Places): Tools {
  const sides = ways(ours, nodes);
  const client = createPublicClient({ chain: bsc, transport: sides.transport });
  let last: { address: Address; send: Send } | null = null;
  /** One for each account, because it remembers the number of its last transaction. */
  const send = (account: RefillWallet) => (last?.address === account.address ? last : (last = { address: account.address, send: sender(account, client) })).send;
  return {
    client,
    ways: sides,
    store,
    pause,
    partners,
    receivers,
    most,
    send,
    open: async (account, o) => openPool({ account, client: o?.exitOnly ? await readHistory(client) : client, ways: sides, send: send(account), circuits, services, ...o }),
  };
}
