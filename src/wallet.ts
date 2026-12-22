import { type Address, BaseError, type Hex, HttpRequestError, TimeoutError, createPublicClient, erc20Abi, http, numberToHex } from "viem";
import { bsc } from "viem/chains";
import { CHAIN_ID } from "./core/config.ts";
import type { OnSent } from "./core/pool.ts";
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
  const chainId = numberToHex(CHAIN_ID);
  if (Number(await provider.request({ method: "eth_chainId" })) !== CHAIN_ID) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (e) {
      if ((e as { code?: number }).code === 4001) throw e;
      // Some wallets do not know the chain yet, and not all of them say so with the right code.
      await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: "BNB Smart Chain", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: ["https://bsc-dataseed.bnbchain.org"], blockExplorerUrls: ["https://bscscan.com"] }] }).catch((x) => { throw (x as { code?: number }).code === 4001 ? x : new Error("Switch your wallet to BNB Chain, then press again."); });
    }
  }
  // Some wallets answer the switch and stay where they are.
  await assertReady(provider, address);
  return address;
}

export function signTyped(provider: Provider, address: Address, payload: { types: object; domain: object }) {
  const EIP712Domain = [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "verifyingContract", type: "address" }, { name: "salt", type: "bytes32" }];
  return provider.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify({ ...payload, types: { EIP712Domain, ...payload.types } })] }) as Promise<Hex>;
}

/**
 * Waits for a transaction that is already out and returns the hash that was
 * mined: a wallet may have sent it again with a higher fee. Any trouble while
 * waiting is not a failure of the transaction.
 */
export async function confirmed(hash: Hex, failed: string): Promise<Hex> {
  let instead: "cancelled" | "replaced" | null = null;
  const receipt = await chain
    .waitForTransactionReceipt({ hash, pollingInterval: 1000, onReplaced: ({ reason }) => { if (reason !== "repriced") instead = reason; } })
    .catch((e) => {
      console.error(e);
      throw new Unconfirmed(hash);
    });
  if (instead === "cancelled") throw new Error("This transaction was cancelled in your wallet, so it did nothing.");
  if (instead) throw new Error("Your wallet sent another transaction in place of this one, so this step did not happen.");
  if (receipt.status !== "success") throw new Error(failed);
  return receipt.transactionHash;
}

/** The wallet can change its network or account at any time, and an address means something else on another chain. */
async function assertReady(provider: Provider, from: Address) {
  const accounts = (await provider.request({ method: "eth_accounts" })) as Address[];
  if (!accounts.some((a) => a.toLowerCase() === from.toLowerCase())) throw new Error("Your wallet is on another account now. Switch back to the one you opened here, then try again. Nothing was sent.");
  if (Number(await provider.request({ method: "eth_chainId" })) !== CHAIN_ID) throw new Error("Your wallet is on another network. Switch it to BNB Chain, then try again. Nothing was sent.");
}

/** Transactions that wait for an answer. The page must not reload itself under them. */
let waiting = 0;
export const nothingWaits = () => waiting === 0;
/** Keeps the page as it is while the user changes the wallet's account on purpose. Returns what ends that. */
export function stayOpen() {
  waiting++;
  // A moment to read the outcome.
  return () => void setTimeout(() => waiting--, 8000);
}

/** Sends one transaction and waits until it has succeeded. `onSent` hears its hash before the wait begins. */
export function sender(provider: Provider, from: Address) {
  return async (tx: TxRequest, onSent?: OnSent): Promise<Hex> => {
    const call = { to: tx.to as Address, data: tx.data as Hex, value: BigInt(tx.value ?? 0) };
    const gas = withGasMargin(await chain.estimateGas({ account: from, ...call }));
    const count = onSent ? await chain.getTransactionCount({ address: from, blockTag: "pending" }) : 0;
    await assertReady(provider, from);
    waiting++;
    try {
      const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to: call.to, data: call.data, value: `0x${call.value.toString(16)}`, gas: `0x${gas.toString(16)}`, chainId: numberToHex(CHAIN_ID) }] })) as Hex;
      onSent?.(hash, count);
      return await confirmed(hash, "This transaction failed on BNB Chain.");
    } finally {
      waiting--;
    }
  };
}

export const tokenBalance = (token: Address, owner: Address, from = chain as Pick<typeof chain, "readContract">) => from.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });

/** What to tell the user. Only our own sentences pass as they are; a library's words say nothing useful to a saver. */
export function readable(e: unknown): string {
  const x = (e ?? {}) as { code?: number; name?: string; message?: string };
  const text = x.message ?? "";
  if (x.code === 4001 || /user (rejected|denied)/i.test(text)) return "You cancelled this step in your wallet.";
  if (x.code === -32002) return "Your wallet already has a request open. Open the wallet and finish it.";
  if (/insufficient funds/i.test(text)) return "Your wallet has too little BNB to pay the network fee.";
  if (e instanceof BaseError) {
    if (e.walk((c) => c instanceof HttpRequestError || c instanceof TimeoutError)) return "BNB Chain did not answer. Try again in a minute.";
    return "BNB Chain would not accept this step. Look at your balances, then try again.";
  }
  if (e instanceof TypeError || x.name === "AbortError" || x.name === "TimeoutError") return "A service did not answer. Check your connection and try again in a minute.";
  if (e instanceof Error && x.code === undefined && text) return text.split("\n")[0]!.slice(0, 320);
  return "Something went wrong. Look at your balances, then try again.";
}
