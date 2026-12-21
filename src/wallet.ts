import { type Address, type Hex, createPublicClient, erc20Abi, http } from "viem";
import { bsc } from "viem/chains";
import { type TxRequest, Unconfirmed, withGasMargin } from "./core/flows.ts";

export const RPC_URL = `${location.origin}/api/rpc`;
export const chain = createPublicClient({ chain: bsc, transport: http(RPC_URL, { timeout: 30_000 }), batch: { multicall: true } });

/** Reads about the nest go out in requests of their own, never in one call with the wallet's. */
export const nestChain = createPublicClient({ chain: bsc, transport: http(RPC_URL, { timeout: 30_000 }) });

export interface Provider {
  request(a: { method: string; params?: readonly unknown[] | object }): Promise<any>;
  on?(event: string, f: (...a: any[]) => void): void;
}
export interface Wallet {
  name: string;
  icon?: string;
  provider: Provider;
}

/** Wallets announce themselves (EIP-6963); in a wallet's own browser there may only be window.ethereum. */
export function findWallets(found: (w: Wallet[]) => void) {
  const list = new Map<string, Wallet>();
  const add = (e: Event) => {
    const { info, provider } = (e as CustomEvent<{ info: { uuid: string; name: string; icon: string }; provider: Provider }>).detail;
    list.set(info.uuid, { name: info.name, icon: info.icon, provider });
    found([...list.values()]);
  };
  window.addEventListener("eip6963:announceProvider", add);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  const own = (window as { ethereum?: Provider }).ethereum;
  if (own) setTimeout(() => list.size === 0 && found([{ name: "Browser wallet", provider: own }]), 300);
  return () => window.removeEventListener("eip6963:announceProvider", add);
}

export async function connect({ provider }: Wallet): Promise<Address> {
  const [address] = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  if (!address) throw new Error("The wallet shared no account.");
  const chainId = "0x38";
  if ((await provider.request({ method: "eth_chainId" })) !== chainId) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw e;
      await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: "BNB Smart Chain", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: ["https://bsc-dataseed.bnbchain.org"], blockExplorerUrls: ["https://bscscan.com"] }] });
    }
  }
  return address;
}

export function signTyped(provider: Provider, address: Address, payload: { types: object; domain: object }) {
  const EIP712Domain = [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "verifyingContract", type: "address" }, { name: "salt", type: "bytes32" }];
  return provider.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify({ ...payload, types: { EIP712Domain, ...payload.types } })] }) as Promise<Hex>;
}

/** Waits for a transaction that is already out. Any trouble while waiting is not a failure of the transaction. */
export async function confirmed(hash: Hex, failed: string): Promise<Hex> {
  const receipt = await chain.waitForTransactionReceipt({ hash, pollingInterval: 1000 }).catch((e) => {
    console.error(e);
    throw new Unconfirmed(hash);
  });
  if (receipt.status !== "success") throw new Error(failed);
  return hash;
}

/** Sends one transaction and waits until it has succeeded. */
export function sender(provider: Provider, from: Address) {
  return async (tx: TxRequest): Promise<Hex> => {
    const call = { to: tx.to as Address, data: tx.data as Hex, value: BigInt(tx.value ?? 0) };
    const gas = withGasMargin(await chain.estimateGas({ account: from, ...call }));
    const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to: call.to, data: call.data, value: `0x${call.value.toString(16)}`, gas: `0x${gas.toString(16)}` }] })) as Hex;
    return confirmed(hash, "This transaction failed on BNB Chain.");
  };
}

export const tokenBalance = (token: Address, owner: Address, from = chain as Pick<typeof chain, "readContract">) => from.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });

export function readable(e: unknown): string {
  const x = e as { code?: number; shortMessage?: string; message?: string; cause?: unknown };
  if (x?.code === 4001 || /user (rejected|denied)/i.test(x?.message ?? "")) return "You cancelled this step in your wallet.";
  if (/insufficient funds/i.test(x?.message ?? "")) return "Your wallet has too little BNB to pay the network fee.";
  return (x?.shortMessage ?? x?.message ?? "Something went wrong.").split("\n")[0]!.slice(0, 260);
}
