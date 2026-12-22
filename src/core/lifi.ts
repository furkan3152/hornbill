/**
 * The only code that talks to LI.FI. Its answers are not trusted: the call is
 * taken apart, and anything that is not exactly the swap we asked for is refused.
 * LI.FI publishes swaps by the name of the app, so Hornbill sends none.
 */
import { type Address, type Hex, decodeFunctionData, encodeFunctionData, isAddressEqual, parseAbi } from "viem";
import { CHAIN_ID, LIFI_DIAMOND } from "./config.ts";

const QUOTE_URL = "https://li.quest/v1/quote";
/** The part the price may move between the quote and the swap. */
export const SLIPPAGE = 0.005;
/**
 * "fly" often delivers less than it quotes. Quotes of "bitget" for the T-bill token
 * died after 20 seconds on chain, and a proof and a look at the offer take longer.
 * "lifiIntentsDex" answers with a call that decodeSwap does not know.
 */
export const DENIED = ["fly", "bitget", "lifiIntentsDex"];
const MAX_IMPACT = 0.01;
const TRIES = 3;
/** Live swaps ask for 0.5 to 1.4 million. */
const MAX_GAS = 2_000_000n;

/**
 * The same-chain swaps from one ERC-20 to another, as in LI.FI's published
 * source and in the diamond on BNB Chain. The contract takes `fromAmount` for each
 * step marked `requiresDeposit`, and pays everything it gets in the last token to `receiver`.
 */
export const swapAbi = parseAbi([
  "struct Step { address callTo; address approveTo; address sendingAssetId; address receivingAssetId; uint256 fromAmount; bytes callData; bool requiresDeposit; }",
  "function swapTokensSingleV3ERC20ToERC20(bytes32 id, string integrator, string referrer, address receiver, uint256 minimum, Step step)",
  "function swapTokensMultipleV3ERC20ToERC20(bytes32 id, string integrator, string referrer, address receiver, uint256 minimum, Step[] steps)",
]);

/** A swap function we cannot read. Another route may do. */
export class UnknownRoute extends Error {
  constructor() {
    super("The swap service answered with a kind of swap Hornbill does not know, so it was refused. Your money has not moved. Try again in a minute.");
  }
}
const refuse = (what: string) => new Error(`The swap service answered with ${what}, so Hornbill refused it. Your money has not moved.`);

export interface Wanted {
  from: Address;
  into: Address;
  receiver: Address;
}
/** Reads the swap out of the call data and refuses any other tokens or receiver. */
export function decodeSwap(data: Hex, want: Wanted): { amount: bigint; minimum: bigint } {
  let call;
  try {
    call = decodeFunctionData({ abi: swapAbi, data });
  } catch {
    throw new UnknownRoute();
  }
  const [, , , receiver, minimum] = call.args;
  const steps = call.functionName === "swapTokensSingleV3ERC20ToERC20" ? [call.args[5]] : call.args[5];
  // Extra bytes at the end would be signed unseen.
  if (encodeFunctionData({ abi: swapAbi, ...call } as Parameters<typeof encodeFunctionData>[0]).length !== data.length) throw new UnknownRoute();
  if (!isAddressEqual(receiver, want.receiver)) throw refuse("another receiver than yours");
  const paid = steps.filter((s) => s.requiresDeposit);
  if (paid.length === 0 || paid.some((s) => !isAddressEqual(s.sendingAssetId, want.from))) throw refuse("another token to sell than the one asked for");
  if (!isAddressEqual(steps.at(-1)!.receivingAssetId, want.into)) throw refuse("another token to buy than the one asked for");
  if (minimum === 0n) throw refuse("no lower limit on what arrives");
  return { amount: paid.reduce((sum, s) => sum + s.fromAmount, 0n), minimum };
}

/** The minimum may be at most the agreed slippage below the estimate. One unit is lost to rounding. */
export function assertTight(expected: bigint, minimum: bigint) {
  if (minimum > expected || (minimum + 1n) * 1000n < expected * 995n) throw refuse("a lower limit that is too loose");
}

export interface Swap {
  data: Hex;
  expected: bigint;
  minimum: bigint;
  gas: bigint;
}
interface Answer {
  tool?: string;
  estimate?: { toAmount?: string; toAmountMin?: string; approvalAddress?: string };
  transactionRequest?: { to?: string; data?: string; value?: string; gasLimit?: string; chainId?: number };
}

async function ask(params: Record<string, string>): Promise<Answer> {
  let res: Response;
  try {
    res = await fetch(`${QUOTE_URL}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("The swap service did not answer. Your money has not moved. Try again in a minute.");
  }
  if (res.status === 404) throw new Error("Nobody offers a fair price for this swap right now. Your money has not moved. Try again later.");
  if (!res.ok) throw new Error(`The swap service is busy or down (${res.status}). Your money has not moved. Try again in a minute.`);
  return (await res.json()) as Answer;
}

/** A swap that `holder` calls on the LI.FI diamond, for exactly `amount`, paid out to `receiver`. */
export async function quoteSwap(o: Wanted & { holder: Address; amount: bigint }): Promise<Swap> {
  const denied = [...DENIED];
  for (let tries = 1; ; tries++) {
    const q = await ask({
      fromChain: String(CHAIN_ID),
      toChain: String(CHAIN_ID),
      fromToken: o.from,
      toToken: o.into,
      fromAmount: String(o.amount),
      fromAddress: o.holder,
      toAddress: o.receiver,
      slippage: String(SLIPPAGE),
      maxPriceImpact: String(MAX_IMPACT),
      denyExchanges: denied.join(),
    });
    try {
      return check(q, o);
    } catch (e) {
      if (!(e instanceof UnknownRoute) || tries === TRIES || !q.tool || denied.includes(q.tool)) throw e;
      denied.push(q.tool);
    }
  }
}

const number = (v: unknown): bigint => {
  if (typeof v !== "string" || !/^(\d{1,78}|0x[0-9a-fA-F]{1,64})$/.test(v)) throw refuse("an incomplete offer");
  return BigInt(v);
};

function check({ estimate, transactionRequest: tx }: Answer, o: Wanted & { amount: bigint }): Swap {
  if (!estimate || !tx || !/^0x([0-9a-fA-F]{2})+$/.test(tx.data ?? "")) throw refuse("an incomplete offer");
  const isDiamond = (a: string | undefined) => a?.toLowerCase() === LIFI_DIAMOND.toLowerCase();
  if (!isDiamond(tx.to) || !isDiamond(estimate.approvalAddress) || (tx.chainId !== undefined && tx.chainId !== CHAIN_ID)) throw refuse("another contract than its own");
  if (tx.value !== undefined && number(tx.value) !== 0n) throw refuse("a request for BNB");
  const { amount, minimum } = decodeSwap(tx.data as Hex, o);
  if (amount !== o.amount) throw refuse("another amount to sell than the one asked for");
  const expected = number(estimate.toAmount);
  if (minimum !== number(estimate.toAmountMin)) throw refuse("a lower limit that differs from its own offer");
  assertTight(expected, minimum);
  const gas = number(tx.gasLimit);
  if (gas === 0n || gas > MAX_GAS) throw refuse("a swap that needs too much gas");
  return { data: tx.data as Hex, expected, minimum, gas };
}
