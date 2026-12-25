/** One step back from a wallet: who filled it, and what anybody can say about them. */
import { type Address, type Hex, parseEther, toHex } from "viem";
import { expect, it, vi } from "vitest";
import { POOL, PP_USDT_ROUTER, USDT } from "../src/core/config.ts";
import { type Filled, oneStepBack } from "../src/see.ts";

const e = (n: number) => parseEther(String(n));
const SMALL: Address = "0x00000000000000000000000000000000000b0b01";
const [BIG, EXCHANGE, SWAP, AAVE] = ["a11ce", "b1a4c", "5a4a4", "aa7e0"].map((x) => `0x${x.padStart(40, "0")}` as Address) as [Address, Address, Address, Address];
const hash = (n: number) => toHex(n, { size: 32 });

/** `to`: whom each transaction called. */
const chain = (to: Record<Hex, Address> = {}) => ({
  readContract: async ({ address, args }: { address: Address; args: readonly [Address] }) => (args[0] === BIG ? (address === USDT ? e(8000) : e(155)) : 0n),
  getBalance: async () => e(0.4),
  getTransactionCount: async ({ address }: { address: Address }) => (address === EXCHANGE ? 4_000_000 : 803),
  getCode: async ({ address }: { address: Address }) => ([SWAP, AAVE].includes(address) ? "0x6080" : address === BIG ? `0xef0100${"11".repeat(20)}` : undefined) as Hex | undefined,
  getTransaction: async ({ hash }: { hash: Hex }) => ({ to: to[hash] ?? null }),
});
const said = (from: Address, n: number, coin = "USDT") => ({ from, coin, value: String(e(100)), time: 1000 - n, hash: hash(n) });
const look = (last: unknown[], to?: Record<Hex, Address>, complete = true) => oneStepBack(SMALL, chain(to) as never, async () => ({ last, complete }));

it("finds the big wallet behind a small one, with what lies there", async () => {
  const { filled, complete } = await look([said(BIG, 1)]);
  expect(complete).toBe(true);
  expect(filled).toEqual<Filled[]>([{ from: BIG, coin: "USDT", value: e(100), time: 999, hash: hash(1), kind: "wallet", dollars: e(8155), bnb: e(0.4), made: 803 }]);
});

it("tells a company by its number of payments, and the pool by the contract that was called", async () => {
  const { filled } = await look([said(EXCHANGE, 1), said(AAVE, 2), said(AAVE, 3), said(SWAP, 4)], { [hash(2)]: PP_USDT_ROUTER.toLowerCase() as Address, [hash(3)]: SWAP, [hash(4)]: POOL.relaySwaps });
  // Aave's own contract also pays out for people who never saw the pool.
  expect(filled.map((f) => f.kind)).toEqual(["company", "pool", "contract", "pool"]);
});

it("takes no odd answer for a clean one", async () => {
  await expect(look("nobody" as never)).rejects.toThrow("could not be read");
  await expect(look([{ ...said(BIG, 1), from: "0x1" }])).rejects.toThrow("could not be read");
  for (const time of [1e999, 1e300, -1, "1000", null]) await expect(look([{ ...said(BIG, 1), time }]), String(time)).rejects.toThrow("could not be read");
  await expect(look([{ ...said(BIG, 1), value: "9".repeat(78) }])).rejects.toThrow("could not be read");
  expect(await look([], {}, false)).toEqual({ filled: [], complete: false });
});

it("reads no more of a list than our server ever sends", async () => {
  const { filled } = await look(Array.from({ length: 400 }, (_, n) => said(BIG, n)));
  expect(filled).toHaveLength(5);
});

it("passes on what our server says when trying again in a minute does not help, and tells everybody else to try again", async () => {
  const answers = (status: number, error: string) => vi.stubGlobal("fetch", async () => Response.json({ error }, { status }));
  answers(501, "This server has no node key.");
  await expect(oneStepBack(SMALL, chain() as never)).rejects.toThrow(/^This server has no node key\.$/);
  answers(429, "Your network has asked BNB Chain too often today. Try again tomorrow.");
  await expect(oneStepBack(SMALL, chain() as never)).rejects.toThrow(/^Your network has asked BNB Chain too often today\. Try again tomorrow\.$/);
  // The host has a page of its own for it.
  vi.stubGlobal("fetch", async () => new Response("<html>", { status: 429 }));
  await expect(oneStepBack(SMALL, chain() as never)).rejects.toThrow("could not be read. Try again in a minute.");
  answers(502, "The history of this address could not be read.");
  await expect(oneStepBack(SMALL, chain() as never)).rejects.toThrow("could not be read. Try again in a minute.");
  vi.unstubAllGlobals();
});

it("does not wait for ever for a server that takes the question and never answers", async () => {
  const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("too late", "TimeoutError")));
  vi.stubGlobal("fetch", (_: string, i?: RequestInit) => new Promise((_, fail) => (i?.signal?.aborted ? fail(i.signal.reason) : setTimeout(() => fail(new Error("nobody ends this")), 50))));
  await expect(oneStepBack(SMALL, chain() as never)).rejects.toThrow("too late");
  expect(limit).toHaveBeenCalledWith(30_000);
  limit.mockRestore();
  vi.unstubAllGlobals();
});
