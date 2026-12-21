/** What the vault can be told to do: send its T-bills, or sell them for USDT. */
import { type Address, type Hex, encodeFunctionData, erc20Abi } from "viem";
import { CHAIN_ID, LIFI_DIAMOND, SGOV, USDT } from "./config.ts";
import { type Call, type VaultKey, transferCall } from "./vault.ts";

export interface Exit {
  calls: Call[];
  /** At least this much arrives, in the token's smallest unit. */
  minimum: bigint;
}

export function sendBonds(to: Address, amount: bigint): Exit {
  return { calls: [transferCall(SGOV, to, amount)], minimum: amount };
}

export async function sellBonds(vault: Address, to: Address, amount: bigint): Promise<Exit> {
  const q = new URLSearchParams({ fromChain: String(CHAIN_ID), toChain: String(CHAIN_ID), fromToken: SGOV, toToken: USDT, fromAmount: String(amount), fromAddress: vault, toAddress: to, slippage: "0.005", integrator: "unlisted" });
  const res = await fetch(`https://li.quest/v1/quote?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error("No one is buying the T-bill token right now. It trades around US market hours. Try later, or send the token itself.");
  const { transactionRequest: tx, estimate } = (await res.json()) as { transactionRequest: { to: Address; data: Hex }; estimate: { approvalAddress: Address; toAmountMin: string } };
  if ([tx.to, estimate.approvalAddress].some((a) => a.toLowerCase() !== LIFI_DIAMOND.toLowerCase())) throw new Error("The swap service answered with an unexpected contract.");
  const approve = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, amount] });
  return { calls: [{ to: SGOV, value: 0n, data: approve }, { to: LIFI_DIAMOND, value: 0n, data: tx.data }], minimum: BigInt(estimate.toAmountMin) };
}

/** Hands a signed instruction to the courier. Returns the transaction hash. */
export async function sendByCourier(url: string, k: VaultKey, exit: Pick<Exit, "calls">, deadline: bigint, sig: Hex): Promise<Hex> {
  const body = JSON.stringify({ ...k, sig, deadline: String(deadline), calls: exit.calls.map((c) => ({ ...c, value: String(c.value) })) });
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  const out = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: string };
  if (!res.ok || !out.hash) throw new Error(out.error ?? "The courier did not answer.");
  return out.hash;
}
