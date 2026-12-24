/** A fork of BNB Chain with everybody on it: a big wallet full of USDT, and as many browsers as a test needs. */
import { type Address, encodeFunctionData, erc20Abi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { USDT } from "../../src/core/config.ts";
import { type Keeper, createKeeper } from "../../src/core/keeper.ts";
import { payees } from "../../src/core/payout.ts";
import type { Services } from "../../src/core/record.ts";
import { connect } from "../../src/core/tools.ts";
import type { Kept } from "../../src/store.ts";
import { mined, startAnvil } from "./anvil.ts";
import { ForkServices, localCircuits } from "./fork-pool.ts";
import { upstream } from "./upstream.ts";

/** One of the largest USDT holders on BNB Chain. */
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
/** A block every 20 seconds: with the last one an hour old, the app would call the device's clock wrong. */
const TICK = ["--mixed-mining", "--block-time", "20"];

export async function world(port: number) {
  const up = await upstream(port);
  const { client, stop } = await startAnvil(port + 1, ["--fork-url", up.url, "--no-rate-limit", ...TICK]);
  const fork = await ForkServices.start(client, port + 1, port + 2);
  const keepers: Keeper[] = [];

  const usdt = (of: Address) => client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [of] });
  const someone = () => privateKeyToAccount(generatePrivateKey());
  type Person = ReturnType<typeof someone>;
  const pay = async (from: Person, to: Address, amount: string) => mined(client, await client.sendTransaction({ account: from, to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, parseEther(amount)] }) } as never));
  const payBnb = async (from: Person, to: Address, amount: string) => mined(client, await client.sendTransaction({ account: from, to, value: parseEther(amount) } as never));

  await client.impersonateAccount({ address: WHALE });
  await client.setBalance({ address: WHALE, value: parseEther("1") });
  /** A new wallet with some BNB and this much USDT. */
  async function rich(amount: string) {
    const who = someone();
    await client.setBalance({ address: who.address, value: parseEther("0.05") });
    await mined(client, await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [who.address, parseEther(amount)] }));
    return who;
  }

  /** One browser. What it keeps goes through text, as in real storage. */
  function browser({ ours = fork.ours, services = fork.services, pause = async () => {} }: { ours?: string; services?: Services; pause?: () => Promise<void> } = {}) {
    let text: string | null = null;
    const k = createKeeper(
      connect({
        ours,
        nodes: [fork.node],
        services,
        circuits: localCircuits,
        store: { kept: () => (text ? (JSON.parse(text) as Kept) : null), keep: (n) => void (text = JSON.stringify(n)), forget: () => void (text = null), withLock: (_, work) => work() },
        pause,
        partners: async (of) => (await fetch(`${fork.ours}/links`, { method: "POST", body: JSON.stringify({ of }) })).json(),
        receivers: (hashes) => payees(hashes, `${fork.ours}/payouts`),
      }),
    );
    keepers.push(k);
    return k;
  }

  /** The words of a refill wallet that a big wallet has filled and whose money the pool has approved. */
  async function approved(k: Keeper, amount: string) {
    const big = await rich("5000");
    const words = k.make();
    if (!k.keep(words)) throw new Error("not kept");
    const { address } = k.view();
    await pay(big, address!, amount);
    await payBnb(big, address!, "0.001");
    await k.look();
    if (!(await k.start())) throw new Error(k.view().trouble ?? "not started");
    for (const n of k.view().pool!.waiting) await fork.approve(n.label);
    await k.look();
    return { big, words, address: address! };
  }

  return { client, fork, usdt, someone, rich, pay, payBnb, browser, approved, stop: () => (keepers.forEach((k) => k.stop()), stop(), fork.stop(), up.stop()) };
}
