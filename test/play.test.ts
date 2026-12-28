/** The worker without any money at stake: who is in the pool, who filled a wallet, the practice run and the attack on the seal. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLAY } from "../src/core/config.ts";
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
afterEach(() => {
  open.splice(0).forEach((p) => p.close());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("asks our own server for the number of people, and leaves the long record alone", async () => {
  const asked: string[] = [];
  let answer = () => Response.json({ people: 53 });
  vi.stubGlobal("location", { origin: "https://page.example" });
  vi.stubGlobal("fetch", async (u: string) => (asked.push(u), answer()));
  expect(await far.people()).toBe(53);
  expect(asked).toEqual(["https://page.example/api/people"]);
  for (const bad of [() => Response.json({ error: "The pool's public index did not answer." }, { status: 502 }), () => Response.json({ people: "many" }), () => new Response("<html>")]) {
    answer = bad;
    await expect(far.people()).rejects.toThrow(/did not answer/);
  }
  expect(read).not.toHaveBeenCalled();
});

it("reads the record once for everybody who practises, asks again when that went wrong, and says so in a sentence", async () => {
  read.mockRejectedValueOnce(new TypeError("fetch failed"));
  await expect(far.practise()).rejects.toThrow("A service did not answer. Check your connection and try again in a minute.");
  open.push(await far.practise(), await far.practise());
  expect(read).toHaveBeenCalledTimes(2);
});

it("hands over a refill wallet with play money, each time a new one", async () => {
  // On the day of the record: later on nobody in it is new any more.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 24, 12) });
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
