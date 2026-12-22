import type { Address } from "viem";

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
/** Aave-backed USDT share; the asset the pool holds for us. */
export const PP_USDT: Address = "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2";
/** The pool's own contract for USDT deposits: it takes the USDT and puts shares into the pool. */
export const PP_USDT_ROUTER: Address = "0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16";
/** Turns pool shares back into USDT, for money taken out in public. */
export const PP_USDT_ZAP: Address = "0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766";
export const SGOV: Address = "0xc008c5F579ec1450F20099c39F587547e27c7523";
export const LIFI_DIAMOND: Address = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";

/** Every deposit is one of these, in pool shares. It hides you only among others who used the same one. */
export const BUCKETS = [25, 50, 100, 250] as const;
export type Bucket = (typeof BUCKETS)[number];

/**
 * What a nest can hold. Fixed in code, so no service, text or file can name
 * another token. Each has a price that does not come from the swap service.
 */
export type AssetId = "sgov" | "xaut" | "btcb" | "wbnb";
export interface Asset {
  id: AssetId;
  /** What people call it, and what the token is called. */
  name: string;
  symbol: string;
  address: Address;
  decimals: number;
}
export const ASSETS: Record<AssetId, Asset> = {
  /** Follows a fund of US Treasury bills of 0 to 3 months. Issued by Ondo. */
  sgov: { id: "sgov", name: "T-bill token", symbol: "SGOVon", address: SGOV, decimals: 18 },
  xaut: { id: "xaut", name: "Gold", symbol: "XAUt", address: "0x21cAef8A43163Eea865baeE23b9C2E327696A3bf", decimals: 6 },
  btcb: { id: "btcb", name: "Bitcoin", symbol: "BTCB", address: "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", decimals: 18 },
  wbnb: { id: "wbnb", name: "BNB", symbol: "WBNB", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", decimals: 18 },
};
export const ASSET_IDS = Object.keys(ASSETS) as AssetId[];

/** Hornbill's own contract, on BNB Chain since 22 December 2026. The fork tests set another. */
const FACTORY: Address | null = "0xbCa5414F5A69efbdaf46482a6425105420fDDBd3";
/** Every factory ever used. A nest built with an old one can always be opened and emptied. */
const PAST_FACTORIES: readonly Address[] = [];
const env = (import.meta as { env?: Record<string, string | undefined> }).env;
export function factory(): Address | null {
  return ((env?.VITE_NEST_FACTORY ?? globalThis.process?.env?.VITE_NEST_FACTORY) as Address | undefined) ?? FACTORY;
}
/** Whether everyone may put money in. False until the whole way has been walked with our own. */
const OPEN = false;
/** We walk it first, on the page with #test at the end of its address. The way out never asks this. */
export const isOpen = (): boolean => factory() !== null && (OPEN || !!env?.VITE_NEST_FACTORY || globalThis.location?.hash === "#test");
export function knownFactory(a: string): boolean {
  return [factory(), ...PAST_FACTORIES].some((f) => f !== null && f.toLowerCase() === a.toLowerCase());
}
/** Only the fork test sets these. */
export const SERVICE_URLS = { asp: env?.VITE_ASP_URL ?? ASP_URL, relayer: env?.VITE_RELAYER_URL ?? RELAYER_URL };
