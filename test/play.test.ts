/** The worker without any money at stake: who is in the pool, who filled a wallet, the practice run and the attack on the seal. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLAY, PP_USDT } from "../src/core/config.ts";
import type { Practice } from "../src/core/practice.ts";
import { type PublicRecord, parsePublicRecord } from "../src/core/record.ts";
import { type Play, run } from "../src/threads/play.ts";
import { type Far, reach, reachKeeper } from "../src/threads/wire.ts";
import snapshot from "./fixtures/record.json";

const record = parsePublicRecord(snapshot);
const open: MessagePort[] = [];
let read: ReturnType<typeof vi.fn<() => Promise<PublicRecord>>>;
let far: Far<Play>;
beforeEach(async () => {
  read = vi.fn(async () => record);
  const { port1, port2 } = new MessageChannel();
  open.push(port1, port2);
  const up = new Promise((r) => port2.addEventListener("message", (e) => r(e.data), { once: true }));
  far = reach<Play>(port2);
  run(port1, { read, wait: async () => {} });
  expect(await up).toBe("up");
});
afterEach(() => open.splice(0).forEach((p) => p.close()));

it("counts the wallets that have paid into the pool, and reads the record once for everything", async () => {
  const people = new Set(record.deposits.filter((d) => d.asset === PP_USDT.toLowerCase()).map((d) => d.from)).size;
  expect(people).toBeGreaterThan(40);
  expect(await far.people()).toBe(people);
  open.push(await far.practise());
  expect(read).toHaveBeenCalledTimes(1);
});

it("asks again when the record could not be read, and says so in a sentence", async () => {
  read.mockRejectedValueOnce(new TypeError("fetch failed"));
  await expect(far.people()).rejects.toThrow("A service did not answer. Check your connection and try again in a minute.");
  expect(await far.people()).toBeGreaterThan(40);
});

it("hands over a refill wallet with play money, each time a new one", async () => {
  const [one, two] = [await far.practise(), await far.practise()];
  open.push(one, two);
  const play = await reachKeeper<Practice>(one);
  expect(play.view()).toMatchObject({ address: null, pool: null });
  await play.keep(await play.make());
  await play.use(PLAY.small);
  await play.give();
  expect(await play.start()).toBe(true);
  await vi.waitFor(() => expect(play.view().pool!.ready).toHaveLength(1));
  await play.skip(5);
  expect(play.view().counts![20].place).toBeGreaterThan(3);
  expect(await play.refill(20)).toBe(true);
  expect(play.view().payments).toMatchObject([{ to: PLAY.small, usdt: 20n * 10n ** 18n }]);
  expect((await reachKeeper(two)).view().address).toBeNull();
});

it("looks behind a wallet only when it was given an address", async () => {
  await expect(far.behind("my wallet")).rejects.toThrow(/address/);
});

it("breaks every usual account and no sealed one, and says how many are left over", async () => {
  await far.rehearse(2);
  const { by, left, usual } = await far.crack(2);
  expect(by).toEqual(["signature", "viewing key", "throwaway key"].map((name) => ({ by: name, usual, sealed: 0 })));
  expect(usual).toBeGreaterThan(5);
  expect(left).toBe(2);
});
