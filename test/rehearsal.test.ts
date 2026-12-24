/** The attack that anybody can run in the browser: made-up people, the pool's own SDK, and every key handed over. */
import { expect, it } from "vitest";
import { breakOpen } from "../src/core/codebreaker.ts";
import { rehearse } from "../src/core/rehearsal.ts";

it("opens everybody who made the keys the usual way, and nobody who sealed them", async () => {
  const { logs, loot, people } = await rehearse(3, 2);
  const [usual, sealed] = [people.filter((p) => !p.sealed), people.filter((p) => p.sealed)];
  expect([usual.length, sealed.length]).toEqual([3, 2]);
  const { opened, traces, left } = await breakOpen(logs, loot);
  // What a deposit tells the pool's screening opens for all of them. It names no payment.
  expect(opened).toHaveLength(5);
  const key = (t: { owner: string; by: string; deposit: string; payment: string }) => `${t.owner} ${t.by} ${t.deposit} ${t.payment}`;
  const all = usual.flatMap((p) => (["signature", "viewing key", "throwaway key"] as const).map((by) => key({ owner: p.address, by, deposit: p.deposit, payment: p.payment })));
  expect(traces.map(key).sort()).toEqual(all.sort());
  // Crossed out, they leave the sealed ones behind, and nobody else.
  expect([left.deposits.sort(), left.payments.sort()]).toEqual([sealed.map((p) => p.deposit).sort(), sealed.map((p) => p.payment).sort()]);
});

it("reads every deposit with the key of the pool's screening alone, and finds no payment with it", async () => {
  const { logs, loot } = await rehearse(2, 1);
  const { opened, traces, left } = await breakOpen(logs, { ...loot, wallets: [], viewing: [], throwaway: [] });
  expect([opened.length, traces.length, left.deposits.length, left.payments.length]).toEqual([3, 0, 3, 3]);
});

it("hides something that is there: with their own keys the sealed payments open too", async () => {
  const { logs, loot, people } = await rehearse(1, 1);
  const me = people.find((p) => p.sealed)!;
  const { traces } = await breakOpen(logs, { ...loot, wallets: [], viewing: [{ owner: me.address, publicKey: me.keys.viewingPublicKey, privateKey: me.keys.viewingPrivateKey }] });
  expect(traces).toContainEqual({ owner: me.address, by: "viewing key", deposit: me.deposit, payment: me.payment });
});

it("hands over the private key behind every public key that is there to see", async () => {
  const { loot, people, logs } = await rehearse(2, 1);
  expect(loot.wallets.map((w) => w.address).sort()).toEqual(people.map((p) => p.address).sort());
  // One is published for each account. The one of a sealed account opens none of its notes.
  expect(loot.viewing.map((v) => v.publicKey).sort()).toEqual(people.map((p) => p.shown).sort());
  for (const p of people) expect(p.shown === p.keys.viewingPublicKey).toBe(!p.sealed);
  // Each deposit seals one message, each payment another.
  expect(loot.throwaway).toHaveLength(6);
  expect(new Set(logs.map((l) => l.transactionHash)).size).toBe(6);
});
