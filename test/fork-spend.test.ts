/**
 * Refills when something goes wrong on the way, on a fork of BNB Chain with real
 * proofs and the relayer's signed quotes. Lies are refused, and a lost answer
 * never becomes a second payment.
 */
import { formatEther, parseEther } from "viem";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { PP_USDT_ROUTER } from "../src/core/config.ts";
import type { Keeper } from "../src/core/keeper.ts";
import { mined } from "./support/anvil.ts";
import { world } from "./support/world.ts";

const THIEF = "0x00000000000000000000000000000000000000Bd";
let w: Awaited<ReturnType<typeof world>>;
let k: Keeper;
let words: string;
beforeAll(async () => {
  w = await world(8690);
  k = w.browser();
  ({ words } = await w.approved(k, "250"));
}, 120_000);
afterAll(() => w?.stop());
afterEach(() => void ([w.fork.relays, w.fork.lie, w.fork.aside.length] = ["well", null, 0]));

/** A wallet that never did anything, and what it has got so far. */
const wallet = () => {
  const { address } = w.someone();
  return { address, got: async () => Number(formatEther(await w.usdt(address))).toFixed(3) };
};
const left = () => k.view().pool!.ready.reduce((s, n) => s + n.shares, 0n);

it("does not open when the relayer names another router", async () => {
  w.fork.lie = (path, said) => (path.endsWith("/v1/details") ? JSON.parse(JSON.stringify(said).replaceAll(PP_USDT_ROUTER, THIEF).replaceAll(PP_USDT_ROUTER.toLowerCase(), THIEF)) : said);
  const other = w.browser();
  await other.keep(words);
  await other.look();
  expect(other.view()).toMatchObject({ pool: null, trouble: expect.stringContaining("other contracts") });
});

it("refuses a relayer that takes 20 shares for itself, whether it hides that or not", async () => {
  const fee = parseEther("20");
  const small = wallet();
  await k.use(small.address);
  const before = left();
  for (const open of [false, true]) {
    w.fork.lie = (path, said) => {
      const c = said.feeCommitment;
      if (!path.includes("quote") || !c) return said;
      const data = c.data.slice(0, 2 + 128) + fee.toString(16).padStart(64, "0") + c.data.slice(2 + 192);
      return { ...said, feeAmount: String(fee), feeCommitment: { ...c, data, feeAmount: String(fee), ...(open && { amountSent: String(BigInt(c.amountReceived) + fee) }) } };
    };
    expect(await k.refill(10)).toBe(false);
    expect(k.view().trouble).toMatch(open ? /fee of 20\.\d\d USDT, which is too much/ : /another amount than the one asked for/);
  }
  expect([await small.got(), left(), k.view().open]).toEqual(["0.000", before, null]);
}, 60_000);

it("proves a payment once more when the pool gets a new list of approved deposits meanwhile", async () => {
  for (const when of ["before it looks", "before it sends"] as const) {
    const small = wallet();
    await k.use(small.address);
    w.fork.newList = when;
    expect(await k.refill(10), k.view().trouble ?? "").toBe(true);
    expect([w.fork.newList, k.view().open, await small.got()]).toEqual([null, null, "10.000"]);
  }
}, 120_000);

it("a lost answer from the relayer pays exactly once", async () => {
  const small = wallet();
  await k.use(small.address);
  w.fork.relays = "without a word";
  expect(await k.refill(10), k.view().trouble ?? "").toBe(true);
  expect(k.view().open).toBeNull();
  expect(await small.got()).toBe("10.000");
  expect(k.view().payments!.filter((p) => p.to === small.address)).toHaveLength(1);
}, 60_000);

it("while the relayer is silent the payment stays open, and the same money pays for the next try", async () => {
  const small = wallet();
  await k.use(small.address);
  const before = left();
  w.fork.relays = "not at all";
  expect(await k.refill(10)).toBe(false);
  expect(k.view().trouble).toContain("do not pay again");
  expect(k.view().open).toMatchObject({ to: small.address, usdt: String(parseEther("10")), outputs: [expect.any(String)] });

  w.fork.relays = "well";
  // Nothing else goes out before this one is settled, and the words stay.
  expect(await k.refill(20)).toBe(false);
  expect(k.view().trouble).toContain("not the same one");
  expect(await k.forget()).toBe(false);
  expect(await k.refill(10), k.view().trouble ?? "").toBe(true);
  expect(k.view().open).toBeNull();
  expect(await small.got()).toBe("10.000");

  // Now the relayer finds the first proof after all. The pool takes no note twice.
  expect((await mined(w.client, await w.fork.relay(w.fork.aside[0]))).status).toBe("reverted");
  await k.look();
  expect(await small.got()).toBe("10.000");
  expect(Number(formatEther(before - left()))).toBeCloseTo(10 / 1.006 + 0.047, 1);
}, 120_000);

it("two devices: neither spends what the other has spent, nor takes the other's payment for its own", async () => {
  const small = wallet();
  const other = w.browser();
  await k.use(wallet().address);
  expect(await k.refill(10), k.view().trouble ?? "").toBe(true);
  // For some seconds this payment is on no public list. The other device asks nobody about it, and does not call the pool empty.
  await other.keep(words);
  await other.look();
  expect(other.view()).toMatchObject({ pool: null, trouble: expect.stringContaining("not on the pool's public list yet") });
  await w.fork.settle();
  await other.look();
  expect(other.view()).toMatchObject({ pool: { ready: [{ shares: left() }] }, trouble: null });

  for (const d of [k, other]) await d.use(small.address);
  // Its proof is made, and never reaches the relayer.
  w.fork.relays = "not at all";
  expect(await other.refill(10)).toBe(false);
  expect(other.view().trouble).toContain("do not pay again");
  w.fork.relays = "well";
  expect(await k.refill(10), k.view().trouble ?? "").toBe(true);

  // The same amount reached the same wallet, paid with the same note, and still it was not this payment.
  await other.look();
  expect(other.view().open).not.toBeNull();
  // A minute later by the chain's clock, which must not run a minute ahead of this machine's.
  await w.client.increaseTime({ seconds: 45 });
  await new Promise((r) => setTimeout(r, 16_000));
  await w.fork.settle();
  await other.look();
  expect(other.view().open).toBeNull();
  expect(await small.got()).toBe("10.000");
  expect(await other.refill(10), other.view().trouble ?? "").toBe(true);
  expect(await small.got()).toBe("20.000");
}, 170_000);
