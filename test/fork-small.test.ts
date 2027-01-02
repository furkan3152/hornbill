/**
 * What an invited tester does with real money, on a fork of BNB Chain: 15 USDT in,
 * one refill of 5, and the rest home the same day, in public. Contracts, proofs and
 * the relayer's terms are real. In this mode the page takes 20 USDT at most, and
 * nothing once the pool runs other code than we have tested.
 */
import { appendFileSync } from "node:fs";
import { formatEther, pad, parseEther } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POOL, TEST_IN } from "../src/core/config.ts";
import type { Keeper } from "../src/core/keeper.ts";
import { world } from "./support/world.ts";

const say = (line: string) => appendFileSync(process.env.SAY ?? "/dev/null", `${line}\n`);
const CODE_AT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => void (w = await world(8740)), 60_000);
afterAll(() => w?.stop());
const must = async (k: Keeper, done: Promise<boolean>) => expect(await done, k.view().trouble ?? "").toBe(true);

it("15 USDT go in, 5 to a small wallet, and all the rest comes home within the hour", async () => {
  const { client, fork, usdt } = w;
  const big = await w.rich("15");
  const start = await client.getBalance({ address: big.address });
  const k = w.browser({ most: TEST_IN });
  await k.keep(k.make());
  const D = k.view().address!;
  await w.pay(big, D, "15");
  await w.payBnb(big, D, "0.001");
  await k.look();

  // Other code behind the pool: nothing moves, not even the sign-up.
  const code = (await client.getStorageAt({ address: POOL.poolVault, slot: CODE_AT }))!;
  const sent = await client.getTransactionCount({ address: D });
  await client.setStorageAt({ address: POOL.poolVault, index: CODE_AT, value: pad("0x01", { size: 32 }) });
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("has changed since we tested it");
  await client.setStorageAt({ address: POOL.poolVault, index: CODE_AT, value: pad(code, { size: 32 }) });
  expect(await client.getTransactionCount({ address: D })).toBe(sent);
  expect(await usdt(D)).toBe(parseEther("15"));

  await must(k, k.start());
  for (const n of k.view().pool!.waiting) await fork.approve(n.label);
  await k.look();
  const S = w.someone().address;
  expect(await k.use(S)).toBe(true);
  await must(k, k.refill(5));
  await fork.settle();
  await k.look();
  await must(k, k.exit("all"));
  await k.look();
  expect(k.view().pool).toMatchObject({ ready: [], waiting: [], refused: [] });
  await must(k, k.back(big.address));

  const [home, small] = [await usdt(big.address), await usdt(S)];
  const lost = Number(formatEther(parseEther("15") - home - small));
  say(`home ${formatEther(home)}, small ${formatEther(small)}, lost ${lost} USDT and ${formatEther(start - (await client.getBalance({ address: big.address })))} BNB`);
  expect(await usdt(D)).toBe(0n);
  expect(lost).toBeLessThan(0.1);
}, 300_000);
