/**
 * The small wallet a person pays from. It hides the main wallet only while no
 * payment ever ran between the two, in either direction: one is enough, and it
 * stays on the chain for good.
 */
import { type Address, type PublicClient, getAddress, isAddress } from "viem";

/**
 * "new": never had a payment with anyone. "apart": it had some, none of them with
 * this person's own wallets. "linked": it had one with them. "unknown": its
 * history could not be read in full, which never counts as apart.
 */
export type Link = "new" | "apart" | "linked" | "unknown";
export interface Pocket {
  link: Link;
  /** The own wallet it is tied to. */
  by?: Address;
  /** Has too little BNB to pay for its next payments. */
  needsGas: boolean;
  /** Why the history cannot be read here, in words for the person, when trying again in a minute does not help. */
  never?: string;
}
/** The addresses one address had payments with. `complete`: these are all of them. */
export interface Partners {
  with: string[];
  complete: boolean;
}

/** Trying again in a minute does not help. */
class Never extends Error {}

/** An address as somebody pasted it. One with capital letters carries a check sum, so a typo shows. */
export function readAddress(typed: string): Address {
  // Apps put signs around it that nobody sees, and links name a chain in front of it or behind it. One that names none means whichever is in use.
  const [, name = "ethereum", hex = "", number = "56"] = /^(?:([a-z0-9-]+(?::\d+)?):(?:pay-)?)?0x([0-9a-f]{40})(?:@(\w+))?$/i.exec(typed.replace(/[\p{Cf}\s]/gu, "")) ?? [];
  // Without any small letter there is no check sum in it.
  const text = `0x${hex === hex.toUpperCase() ? hex.toLowerCase() : hex}`;
  if (!isAddress(text)) throw new Error("This is not an address. Copy it again from your wallet app.");
  if (!/^(ethereum|bnb|bsc|eip155:56)$/i.test(name) || !/^(56|0x38)$/i.test(number)) throw new Error("This address is for another network. Copy the one for BNB Chain from your wallet app.");
  return getAddress(text);
}

/** Nobody makes this many payments by hand. */
export const COMPANY = 10_000;
/** Code that starts like this belongs to an ordinary wallet that borrows a contract's abilities. */
export const isPersonal = (code: string | undefined) => !code || code === "0x" || code.startsWith("0xef0100");

export class IsContract extends Error {
  constructor() {
    super("There is a contract at this address, and perhaps nobody could take the money out again. Nothing was sent. Choose an ordinary wallet.");
  }
}
/** Stops before an address where a contract lives. Some of them are wallets too, but most would never give the money back. */
export async function assertPersonal(client: Pick<PublicClient, "getCode">, at: Address) {
  const personal = await client.getCode({ address: at }).then(isPersonal, () => null);
  if (personal === null) throw new Error("BNB Chain did not answer, so nothing was sent. Try again in a minute.");
  if (!personal) throw new IsContract();
}

/** What the relayer adds, enough for about eleven USDT payments. */
const ENOUGH_BNB = 3n * 10n ** 13n;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const TOO_MANY = "This wallet has had more payments than we can read, so we cannot tell whether it is tied to your other wallets. Take a new one.";
/** What a small wallet gives away. `ask` names that address only, never the wallets it is compared with. */
export async function readPocket(client: Pick<PublicClient, "getBalance" | "getCode">, at: Address, own: readonly Address[], ask: (of: Address) => Promise<Partners> = (of) => partners(of)): Promise<Pocket> {
  const [bnb, found] = await Promise.all([client.getBalance({ address: at }), ask(at).catch((e: unknown) => (e instanceof Never ? e : null)), assertPersonal(client, at)]);
  const needsGas = bnb < ENOUGH_BNB;
  const known = found instanceof Never ? null : found;
  const by = own.find((a) => same(a, at)) ?? (known && own.find((a) => known.with.some((w) => same(w, a))));
  if (by) return { link: "linked", by, needsGas };
  if (!known?.complete) return { link: "unknown", needsGas, ...(found && { never: found instanceof Never ? found.message : TOO_MANY }) };
  return { link: known.with.length ? "apart" : "new", needsGas };
}

export async function partners(of: Address, at = "/api/links"): Promise<Partners> {
  const res = await fetch(at, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ of }), signal: AbortSignal.timeout(30_000) });
  const said = (await res.json()) as Partial<Partners> & { error?: string };
  // Our own words: nobody has given this server a key, or it answers no more today.
  if ((res.status === 501 || res.status === 429) && said.error) throw new Never(said.error);
  if (!res.ok || !Array.isArray(said.with) || typeof said.complete !== "boolean") throw new Error("The history of this address could not be read.");
  return { with: said.with.map(String), complete: said.complete };
}
