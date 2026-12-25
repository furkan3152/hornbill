/**
 * How often does one step back lead from a paying wallet to somebody's savings?
 *
 *   npm run measure            500 wallets, about five minutes
 *   npm run measure -- 2000    the full run, about ten minutes
 *
 * Takes random USDT payments of 5 to 500 USD from the last 24 hours on BNB Chain and
 * looks up who filled each paying wallet last. Prints totals, never an address.
 *
 * BNB Chain's own public node is asked for blocks and balances. It does not search
 * past transfers. Those come from NodeReal, with the key it publishes for everybody
 * to share. It allows 40 such questions a minute, and that is where the time goes.
 * When that key is used up for the month, set NODEREAL_URL to an address with your own.
 *
 * Exchanges and payment companies give every customer a deposit address and empty
 * all of them into one collecting wallet. That is no person paying. So a payment is
 * dropped if its receiver got USDT from four or more wallets within six random
 * stretches of four and a half minutes. Dropped as well: wallets on two public
 * lists of exchange wallets, read from GitHub on every run, and wallets that have
 * sent 10,000 transactions or more. docs/problem.md says how well that works.
 */
import { type Address, BaseError, type ContractFunctionParameters, HttpRequestError, createPublicClient, erc20Abi, http, multicall3Abi, pad, parseAbi, toEventHash, toHex } from "viem";
import { bsc } from "viem/chains";

const WANTED = Number(process.argv[2]) || 500;
/** In blocks. There is one every 0.45 seconds. */
const DAY = 192_000;
const BUSY = 10_000;

const USDT = "0x55d398326f99059ff775485246999027b3197955";
const USDC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
/** Chainlink's prices in USD, read from the chain. */
const PRICES = { bnb: "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE", btc: "0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf", eth: "0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e" } as const;
/** What counts as money in a wallet, besides BNB itself. Whatever else it holds is left out, so it can own more than this. */
const COINS = [
  [USDT, "usd"],
  [USDC, "usd"],
  ["0xc5f0f7b66764f6ec8c8dff7ba683102295e16409", "usd"], // FDUSD
  ["0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d", "usd"], // USD1
  ["0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c", "btc"], // BTCB
  ["0x2170ed0880ac9a755fd29b2688956bd959f933f8", "eth"], // ETH
  ["0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", "bnb"], // WBNB
] as const;
const EXCHANGE_LISTS = [
  "https://raw.githubusercontent.com/DefiLlama/DefiLlama-Adapters/main/projects/helper/cex.js",
  "https://raw.githubusercontent.com/duneanalytics/spellbook/main/dbt_subprojects/hourly_spellbook/models/_sector/cex/addresses/chains/cex_evms_addresses.sql",
];

const chain = createPublicClient({ chain: bsc, transport: http("https://bsc-dataseed.bnbchain.org", { batch: { batchSize: 20 }, retryCount: 7, retryDelay: 500, timeout: 30_000 }) });
/** The shared key stands in https://docs.nodereal.io/reference/getting-started-with-your-api. When it says no, this waits longer each time. */
const NODEREAL = process.env.NODEREAL_URL || "https://bsc-mainnet.nodereal.io/v1/64a9df0874fb4a93b9d0a3849de012d3";
const past = createPublicClient({ chain: bsc, transport: http(NODEREAL, { retryCount: 6, retryDelay: 2_000, timeout: 60_000 }) });

// A failed request repeats the wallets it was about, so only the short form of an error or the node's own words may reach the screen.
process.on("uncaughtException", (e: Error & { shortMessage?: string }) => {
  const limit = e instanceof BaseError && e.walk((x) => x instanceof HttpRequestError && x.status === 429 && x.url === NODEREAL);
  if (limit instanceof HttpRequestError) {
    console.error(`NodeReal says no: ${/"message":"([^"]*)"/.exec(limit.details)?.[1] ?? limit.details}`);
    console.error(process.env.NODEREAL_URL ? "The key in NODEREAL_URL is at its limit." : "Everybody shares this key. A free one of your own from https://nodereal.io should do:\nNODEREAL_URL=https://bsc-mainnet.nodereal.io/v1/YOUR_KEY npm run measure\nIn PowerShell on Windows:\n$env:NODEREAL_URL=\"https://bsc-mainnet.nodereal.io/v1/YOUR_KEY\"; npm run measure");
  } else console.error(`${e.shortMessage ?? e.message} The free nodes may be busy. Please try again in a few minutes.`);
  process.exit(1);
});

interface Transfer {
  from: Address;
  to: Address;
  amount: number;
  block: number;
  coin: Address;
}
interface Payer {
  wallet: Address;
  to: Address;
  amount: number;
  block: number;
  /** The last USDT before the payment that was enough for it, from somebody else, within eight days. */
  last?: { from: Address; block: number };
  /** How often each wallet sent it USDT or USDC in 30 days. */
  times: Map<Address, number>;
}

const low = (a: string) => a.toLowerCase() as Address;
const random = (below: number) => Math.floor(Math.random() * below);
const cut = <T>(l: readonly T[], size: number) => Array.from({ length: Math.ceil(l.length / size) }, (_, i) => l.slice(i * size, (i + 1) * size));

/** Four at a time, so that no node gets everything at once. */
async function each<T>(jobs: readonly T[], work: (job: T) => Promise<void>) {
  const left = jobs.values();
  const lane = async () => {
    for (const job of left) await work(job);
  };
  await Promise.all([lane(), lane(), lane(), lane()]);
}

const TRANSFER = toEventHash("Transfer(address,address,uint256)");
let turn: Promise<unknown> = Promise.resolve();
/** Every transfer of these coins to these wallets, or out of them, within these stretches of blocks. */
async function transfers(side: "to" | "from", who: readonly Address[], coins: Address[], stretches: [first: number, last: number][], seen: (t: Transfer) => void) {
  const questions = stretches.flatMap(([first, last]) => cut(who, 1_000).map((some) => ({ first, last, some: some.map((a) => pad(a)) })));
  console.log(`${questions.length} questions about past transfers, ${Math.ceil(questions.length / 38)} min`);
  await each(questions, async ({ first, last, some }) => {
    await (turn = turn.then(() => new Promise((r) => setTimeout(r, 1_550))));
    const topics = side === "to" ? [TRANSFER, null, some] : [TRANSFER, some];
    const logs = await past.request({ method: "eth_getLogs", params: [{ address: coins, topics, fromBlock: toHex(first), toBlock: toHex(last) }] });
    for (const l of logs) seen({ from: `0x${l.topics[1]!.slice(26)}`, to: `0x${l.topics[2]!.slice(26)}`, amount: Number(l.data) / 1e18, block: Number(l.blockNumber), coin: low(l.address) });
  });
}

// 1. Random blocks of the last day, and the plain USDT payments in them.
const lists = await Promise.all(EXCHANGE_LISTS.map((url) => fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${r.status} for ${url}`))))));
const exchanges = new Set(lists.flatMap((text) => text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) ?? []).map(low));
const tip = Number(await chain.getBlockNumber()) - 50;
const blocks = new Set<number>();
while (blocks.size < WANTED) blocks.add(tip - random(DAY));
console.log(`${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Reading ${WANTED} random blocks of the last 24 hours`);

const payments: (Payer & { sent: number })[] = [];
await each([...blocks], async (n) => {
  const { transactions } = await chain.getBlock({ blockNumber: BigInt(n), includeTransactions: true });
  for (const t of transactions) {
    if (!t.to || low(t.to) !== USDT || !t.input.startsWith("0xa9059cbb") || t.input.length < 138) continue; // transfer(address,uint256)
    const amount = Number(BigInt(`0x${t.input.slice(74, 138)}`)) / 1e18;
    if (amount >= 5 && amount <= 500) payments.push({ wallet: low(t.from), to: low(`0x${t.input.slice(34, 74)}`), amount, block: n, sent: t.nonce, times: new Map() });
  }
});

// 2. Leave out what is no person paying.
const senders = new Map<Address, Set<Address>>(payments.map((p) => [p.to, new Set()]));
const stretches = Array.from({ length: 6 }, () => tip - 600 - random(DAY - 600)).map((from): [number, number] => [from, from + 599]);
await transfers("to", [...senders.keys()], [USDT], stretches, (t) => senders.get(t.to)!.add(t.from));
const collects = (a: Address) => senders.get(a)!.size >= 4 || exchanges.has(a);

const payers = new Map<Address, Payer>();
for (const p of payments) if (!collects(p.to) && !exchanges.has(p.wallet) && p.sent < BUSY && !payers.has(p.wallet)) payers.set(p.wallet, p);
const sample = [...payers.values()].map((p) => ({ p, at: Math.random() })).sort((a, b) => a.at - b.at).slice(0, WANTED).map(({ p }) => p);

// 3. Who filled them last, and how often.
/** The last days in stretches of 50,000 blocks, the most NodeReal answers at once. */
const lately = (days: number) => Array.from({ length: Math.ceil((days * DAY) / 50_000) }, (_, i): [number, number] => [tip - (i + 1) * 50_000 + 1, tip - i * 50_000]);
await transfers("to", sample.map((p) => p.wallet), [USDT, USDC], lately(30), (t) => {
  const p = payers.get(t.to)!;
  if (t.from === t.to) return;
  p.times.set(t.from, (p.times.get(t.from) ?? 0) + 1);
  if (t.coin === USDT && t.amount >= p.amount * 0.999 && t.block < p.block && t.block >= Math.max(tip - 8 * DAY, p.last?.block ?? 0)) p.last = { from: t.from, block: t.block };
});

// 4. What everybody can see of them now.
/** Fillers that look like somebody's own wallet: no exchange, no contract, not too busy. With the number of transactions they have sent. */
const personal = new Map<Address, number>();
await each(cut([...new Set(sample.flatMap((p) => p.last?.from ?? []))], 10), async (some) => {
  await Promise.all(
    some.map(async (address) => {
      const [sent, code = "0x"] = await Promise.all([chain.getTransactionCount({ address }), chain.getCode({ address })]);
      // 0xef0100 is an ordinary wallet that borrows a contract's code.
      if (!exchanges.has(address) && sent < BUSY && (code === "0x" || code.startsWith("0xef0100"))) personal.set(address, sent);
    }),
  );
});
const price = async (address: Address) => Number(await chain.readContract({ address, abi: parseAbi(["function latestAnswer() view returns (int256)"]), functionName: "latestAnswer" })) / 1e8;
const usd = { usd: 1, bnb: await price(PRICES.bnb), btc: await price(PRICES.btc), eth: await price(PRICES.eth) };
const worth = new Map<Address, number>();
await each(cut([...new Set([...sample.map((p) => p.wallet), ...personal.keys()])], 60), async (some) => {
  const contracts = some.flatMap((a): ContractFunctionParameters[] => [
    ...COINS.map(([address]) => ({ address, abi: erc20Abi, functionName: "balanceOf", args: [a] })),
    { address: bsc.contracts.multicall3.address, abi: multicall3Abi, functionName: "getEthBalance", args: [a] },
  ]);
  const held = await chain.multicall({ contracts, allowFailure: false, batchSize: 0 });
  const prices = [...COINS.map(([, k]) => usd[k]), usd.bnb];
  cut(held, prices.length).forEach((of, i) => worth.set(some[i]!, of.reduce<number>((sum, x, k) => sum + (Number(x) / 1e18) * prices[k]!, 0)));
});

const large = (a: Address | undefined, than: number) => a !== undefined && worth.get(a)! > 1_000 && worth.get(a)! >= 10 * than;
const filler = (p: Payer) => (p.last && personal.has(p.last.from) ? p.last.from : undefined);
const filled = (p: Payer) => filler(p) !== undefined;
const again = (p: Payer) => filled(p) && p.times.get(filler(p)!)! >= 2;
const behind = (p: Payer) => large(filler(p), Math.max(p.amount, worth.get(p.wallet)!));
const straight = (p: Payer) => large(p.wallet, p.amount);

// 5. Whether such a large wallet lives like savings or like a business that pays many.
const paid = new Map<Address, Set<Address>>(sample.filter(behind).map((p) => [filler(p)!, new Set()]));
// Transfers of nothing can be written in anybody's name, so they do not count.
await transfers("from", [...paid.keys()], [USDT], lately(8), (t) => t.amount >= 1 && t.from !== t.to && paid.get(t.from)!.add(t.to));

// 6. A wallet that pays ten times a day is drawn ten times as easily as one that pays once. Weighed against that, the shares are about those of all wallets that paid that day.
const often = new Map<Address, number>();
await transfers("from", sample.map((p) => p.wallet), [USDT], lately(1), (t) => t.amount >= 5 && t.amount <= 500 && often.set(t.from, (often.get(t.from) ?? 0) + 1));
const weight = (of: Payer[]) => of.reduce((sum, p) => sum + 1 / (often.get(p.wallet) ?? 1), 0);
const once = (hit: (p: Payer) => boolean) => percent(weight(sample.filter(hit)), weight(sample));

// 7. Count.

/**
 * A share, and how far chance alone can move it (19 times out of 20). Wallets that
 * were filled by the same one count as one draw, because a single busy wallet fills dozens.
 */
function share(of: Payer[], hit: (p: Payer) => boolean) {
  const part = of.filter(hit).length / of.length;
  const off = new Map<Address, number>();
  for (const p of of) off.set(p.last?.from ?? p.wallet, (off.get(p.last?.from ?? p.wallet) ?? 0) + Number(hit(p)) - part);
  return `${(100 * part).toFixed(1).padStart(5)}%  ± ${((196 * Math.hypot(...off.values())) / of.length).toFixed(1)}`;
}
const percent = (part: number, all: number) => `${((100 * part) / all).toFixed(1)}%`;
const middle = (l: number[]) => Math.round(l.sort((a, b) => a - b)[l.length >> 1] ?? 0).toLocaleString("en");

const all = new Set(payments.map((p) => p.wallet)).size;
const found = sample.filter(behind).map((p) => filler(p)!);
console.log(`
${payments.length} payments of 5 to 500 USDT by ${all} wallets. ${percent(payments.filter((p) => collects(p.to)).length, payments.length)} of them went into collecting wallets.
${percent(all - payers.size, all)} of the wallets were left out as company addresses, exchanges or too busy. ${sample.length} of the others were drawn.

${share(sample, filled)}  were last filled from another personal wallet
${share(sample.filter(filled), again)}  of those were filled by the same wallet at least twice in 30 days
${share(sample, behind)}  lead in one step to a wallet that holds over 1,000 USD, ten times the payment and ten times the small wallet
${share(sample, (p) => behind(p) && again(p))}  are filled by such a wallet again and again, at least twice in 30 days
${share(sample, straight)}  pay straight out of a wallet that holds over 1,000 USD and ten times the payment
Wallets that pay often are drawn more easily. Among all that paid that day it would be about ${once(filled)} for the first line, ${once(behind)} for the third and ${once(straight)} for the last.

In the middle, the wallet one step back holds ${middle(found.map((a) => worth.get(a)!))} USD, has sent ${middle(found.map((a) => personal.get(a)!))} transactions and paid ${middle(found.map((a) => paid.get(a)!.size))} others in eight days (${found.length} cases).
Whoever pays many others is more likely a business than somebody's savings. Counting only large wallets that paid fewer than ten others:

${share(sample, (p) => behind(p) && paid.get(filler(p)!)!.size < 10)}  lead to one in one step`);
