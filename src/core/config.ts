import type { Address } from "viem";
import { NAME } from "../name.ts";

export const CHAIN_ID = 56;

/**
 * Privacy Pools v2 on BNB Chain. Every address here was read in the docs
 * (docs.privacypools.com/deployments/bnb) and checked against the getters of
 * the contracts on chain. None is ever taken from a service.
 */
export const POOL = {
  poolVault: "0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed",
  entrypoint: "0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3",
  keystore: "0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71",
  aspRegistry: "0x259C0BEa1d783c202509BD3b2688d23b8AEf58B0",
  relaySwaps: "0xd0395c08DD8eA7671a7A65bDca8E473e8E8260a8",
  relay: "0x01a8Fa4dbb60187aD8d3c3d08E7Fb8C14198A461",
} as const satisfies Record<string, Address>;

/** The code behind those contracts that can be given new code, as of 2 January 2027. This is what we have tested. */
export const KNOWN_CODE: readonly (readonly [Address, Address])[] = [
  [POOL.poolVault, "0x5f89cd5c3610c2ad870b1b33126d209fecdb69c7"],
  [POOL.entrypoint, "0xce641ed02c54b074be5d04ce345d1cedeaaf39ed"],
  [POOL.keystore, "0x7b915008ffa267271e9e328430fe328ea02c5f04"],
  [POOL.aspRegistry, "0x046991310b099e86af239d3a4f3ab3e196f24ec7"],
];

export const ASP_URL = "https://api-v2.0xbow.io";
/** The account the relayer sends from. */
export const RELAYER_ADDRESS: Address = "0x9e2f1B234953F46c6091636290E9035618EA3C07";
export const RELAYER_URL = "https://relayer-v2-prod-149184580131.us-east1.run.app";
/** The key a deposit is encrypted to for the pool's screening, as published in the docs. */
export const ASP_PUBLIC_KEY = "0x3f651e2321b9b78c3690064b025b610942cbf755e28d44726378cf853cfd8f34";
/** The ASP indexes the BNB Chain pool from this block. */
export const POOL_START_BLOCK = 119614738n;
/** The pool's list of accounts is older than the pool. */
export const KEYSTORE_START_BLOCK = 119401440n;

export const USDT: Address = "0x55d398326f99059fF775485246999027B3197955";
/** Only to say what others can see in a wallet. */
export const USDC: Address = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d";
/** Aave-backed USDT share; the asset the pool holds for us. */
export const PP_USDT: Address = "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2";
/** The pool's own contract for USDT deposits: it takes the USDT and puts shares into the pool. */
export const PP_USDT_ROUTER: Address = "0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16";
/** Turns pool shares back into USDT, for money taken out in public. */
export const PP_USDT_ZAP: Address = "0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766";

/** What a refill brings, in USDT. */
export const REFILLS = [5, 10, 20, 50, 100] as const;
export type Refill = (typeof REFILLS)[number];
/**
 * What may be in the pool for one person, in USDT. The pool takes no less than 10 of
 * its shares, which cost a little more than 10 USDT. The upper limit is there because
 * the code is new. A lower one would hide less: whoever knows it leaves out everybody
 * who put in more. See docs/attack.md.
 */
export const LEAST_IN = 12;
export const MOST_IN = 1000;
/** The most while only invited people test it with real money: a fault in the pool, or in here, then costs nobody more than this. */
export const TEST_IN = 20;
/** Pool shares that a payment always leaves behind, a little more than 1 USDT. One that takes a deposit whole would name whoever made it. */
export const LEFT_IN = 10n ** 18n;
/** The most pool shares that one payment can take, the fee included. Two notes are never spent together: that would show on the chain that they belong to one person. */
export const mostOut = (ready: readonly { shares: bigint }[]): bigint => ready.reduce((most, n) => (n.shares - LEFT_IN > most ? n.shares - LEFT_IN : most), 0n);
/** What the relayer takes for a refill with BNB, in pool shares, as of December 2026. It moves by a few hundredths of a cent. */
export const FEE_SHARES = 47n * 10n ** 15n;
/** With room for the days when it takes a little more: nothing is offered that could not be paid in the end. */
const FEE_ROOM = 60n * 10n ** 15n;
/** The most that one payment home can bring, in whole USDT. Its fee is paid out of the same note. */
export const mostHome = (ready: readonly { shares: bigint }[], rate: bigint): number => Math.max(0, Number(((mostOut(ready) - FEE_ROOM) * rate) / 10n ** 36n));
/** The refill that is chosen before anybody has chosen one: 20 USDT, or the largest that there is money for. */
export const firstRefill = (notes: readonly { shares: bigint }[], rate: bigint): Refill => REFILLS.filter((r) => r <= Math.min(20, mostHome(notes, rate))).at(-1) ?? REFILLS[0];
/** A watcher makes a list of suspects for a refill and looks at the first few first. From this place on the refill hides, as far as we can tell. */
export const FAR = 4;
/** Why a refill stopped at a small wallet whose link is "unknown". The person may go on all the same. */
export const UNREAD = `${NAME} could not read the whole history of this small wallet, so it cannot tell whether it is tied to your other wallets. Nothing was sent.`;

/** How a refill ends that stopped at a small wallet which is tied to the person's other ones. */
export const LINKED = "Make a new small wallet and refill that one.";
/** Seconds after which a transaction that nobody has seen may be sent again. */
export const LOST_AFTER = 600;
/** Seconds since something was written down. When that time has not come yet, the clock was wrong then or is wrong now, so it counts as long ago. A minute is no matter. */
export const ago = (at: number, now: number) => (at - now > 60 ? Infinity : now - at);

/** Wei for one unit of gas. BNB Chain asked for 0.05 gwei in December 2026. Two hundred times that is no price but a mistake, or a lie. */
export const GAS_PRICE_MOST = 10n ** 10n;

/** Where the browser keeps the refill wallet. */
export const STORAGE_KEY = "refill-wallet";

/**
 * Free public nodes. They hear of the refill wallet, and only they. The first
 * one also answers questions about recent logs, which the others refuse.
 */
const env = (import.meta as { env?: Record<string, string | undefined> }).env;
export const PUBLIC_NODES: readonly string[] = env?.VITE_PUBLIC_NODES?.split(",") ?? ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.defibit.io"];

/**
 * Whether the page is on the test network, a copy of BNB Chain with test money. It
 * stands in the page's address, so a link leads there and no page ever changes sides
 * while it is open.
 */
export const onTestNet = (): boolean => /[?&]testnet(&|=|$)/.test(globalThis.location?.search ?? "");
/** Everything that is asked of the test network goes to our own server. `id`: which copy it is. */
export const copyAt = (origin: string, id: string) => {
  const at = `${origin}/api/test/${id}`;
  return { ours: `${at}/rpc`, nodes: [`${at}/node`], services: { asp: `${at}/asp`, relayer: `${at}/relayer`, home: `${at}/relayer` }, links: `${at}/links`, payouts: `${at}/payouts`, gift: `${at}/gift`, approve: `${at}/approve` };
};
/** Where the browser keeps the refill wallet of the test network, one for each copy. */
export const TEST_KEY = "test-wallet:";

/** Whether everyone may put money in. False until the whole way has been walked with our own. */
const OPEN = false;
/** We walk it first, on the page with #test at the end of its address. The way out never asks this. */
export const isOpen = (): boolean => OPEN || onTestNet() || !!env?.VITE_PUBLIC_NODES || globalThis.location?.hash === "#test";
/** What may be in the pool for one person right now, in USDT. Only the page knows, for a worker does not see the page's address. */
export const mostIn = (): number => (OPEN || onTestNet() || env?.VITE_PUBLIC_NODES ? MOST_IN : TEST_IN);
/**
 * Where the page asks the pool's index and relayer: through the server it came from,
 * so that 0xbow does not see this device's IP address. Only money that goes home is
 * handed over straight, because that server must not hear where home is.
 */
export const servicesAt = (origin: string) => ({ asp: `${origin}/api/asp`, relayer: `${origin}/api/relayer`, home: env?.VITE_RELAYER_URL ?? RELAYER_URL });

/** The wallets of the practice run. Nobody has their keys. The page calls them by their names and never offers them to be copied. */
export const PLAY = {
  refill: "0x1111111111111111111111111111111111111111",
  small: "0x2222222222222222222222222222222222222222",
  old: "0x3333333333333333333333333333333333333333",
  big: "0x4444444444444444444444444444444444444444",
  home: "0x5555555555555555555555555555555555555555",
} as const satisfies Record<string, Address>;
/** A small wallet has its refills, then the next one takes its place. Zeros keep the number apart from the twos before it. */
export const playSmall = (n: number): Address => (n ? `0x${n.toString(16).padStart(6, "0").padStart(40, "2")}` : PLAY.small);
