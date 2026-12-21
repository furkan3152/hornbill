import type { Address } from "viem";

export const CHAIN_ID = 56;

/** Privacy Pools v2 on BNB Chain (docs: deployments/bnb). */
export const POOL = {
  poolVault: "0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed",
  entrypoint: "0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3",
  keystore: "0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71",
  aspRegistry: "0x259C0BEa1d783c202509BD3b2688d23b8AEf58B0",
  relaySwaps: "0xd0395c08DD8eA7671a7A65bDca8E473e8E8260a8",
} as const satisfies Record<string, Address>;

export const ASP_URL = "https://api-v2.0xbow.io";
export const RELAYER_URL = "https://relayer-v2-prod-149184580131.us-east1.run.app";
/** The ASP indexes the BNB Chain pool from this block. */
export const POOL_START_BLOCK = 119614738n;

export const USDT: Address = "0x55d398326f99059fF775485246999027B3197955";
/** Aave-backed USDT share; the asset the pool holds for us. */
export const PP_USDT: Address = "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2";
/** Turns pool shares back into USDT, for money taken out in public. */
export const PP_USDT_ZAP: Address = "0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766";
/** iShares 0-3 Month Treasury Bond ETF, tokenized by Ondo Global Markets. */
export const SGOV: Address = "0xc008c5F579ec1450F20099c39F587547e27c7523";
export const LIFI_DIAMOND: Address = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";

/** Every deposit is one of these, in pool shares. It hides you only among others who used the same one. */
export const BUCKETS = [25, 50, 100, 250] as const;
export type Bucket = (typeof BUCKETS)[number];

/** Hornbill's own contract. Not on mainnet yet; the fork test sets it. */
const FACTORY: Address | null = null;
const env = (import.meta as { env?: Record<string, string | undefined> }).env;
export function factory(): Address | null {
  return ((env?.VITE_VAULT_FACTORY ?? globalThis.process?.env?.VITE_VAULT_FACTORY) as Address | undefined) ?? FACTORY;
}
/** Only the fork test sets these. */
export const SERVICE_URLS = { asp: env?.VITE_ASP_URL ?? ASP_URL, relayer: env?.VITE_RELAYER_URL ?? RELAYER_URL };
