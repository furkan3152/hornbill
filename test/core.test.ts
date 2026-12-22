import { readFileSync } from "node:fs";
import { type Address, type Hex, parseEther } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type LeafStore, type NestFile, createNest, openNest, parseNestFile, takeLeaf } from "../src/core/backup.ts";
import { type Move, type PublicDeposit, linkedCrowd, moveChecks, sameAmount } from "../src/core/checks.ts";
import { PP_USDT } from "../src/core/config.ts";
import { HSS_LEAVES } from "../src/core/lms.ts";
import { nestKey } from "../src/core/nest.ts";
import { begin, newPlan, settle } from "../src/core/plan.ts";
import { parsePublicRecord } from "../src/core/record.ts";
import type { SignedOrder } from "../src/core/exit.ts";
import type { Attempt } from "../src/core/spend.ts";
import * as store from "../src/store.ts";
import { fakeStorage } from "./fixtures/storage.ts";

const FACTORY: Address = "0x00000000000000000000000000000000000000A1";
const PASS = "correct horse battery";

describe("vault file", () => {
  let file: NestFile;
  beforeAll(async () => void (file = parseNestFile(JSON.stringify(await createNest(FACTORY, PASS)))), 20_000);
  it("opens with its passphrase and with no other", async () => {
    expect(nestKey(await openNest(file, PASS))).toEqual({ id: file.id, root: file.root });
    await expect(openNest(file, "correct horse batterz")).rejects.toThrow("does not open");
  });
  it("does not open once its address, factory, key or secret is changed", async () => {
    const flip = (h: Hex) => `${h.slice(0, -1)}${h.endsWith("0") ? "1" : "0"}` as Hex;
    for (const k of ["nest", "factory", "root", "sealed"] as const) await expect(openNest({ ...file, [k]: flip(file[k]) }, PASS)).rejects.toThrow("does not open");
  });
  it("refuses short passphrases and foreign files", async () => {
    await expect(createNest(FACTORY, "short")).rejects.toThrow("at least");
    for (const t of ["", "null", "{}", '{"app":"hornbill","version":2}']) expect(() => parseNestFile(t)).toThrow("not a Hornbill vault file");
  });
});

describe("one-time leaves", () => {
  const store = (): LeafStore & { l: number[] } => ({ l: [], get() { return this.l; }, set(_, l) { this.l = l; } });
  it("never gives a leaf twice, and skips what the chain has seen", async () => {
    const s = store();
    let asked = 0;
    const got = [];
    for (let i = 0; i < 300; i++) got.push(await takeLeaf(s, FACTORY, async () => asked++ % 3 === 0));
    expect(new Set(got).size).toBe(300);
    expect(s.l).toEqual(got);
    expect(Math.max(...got)).toBeLessThan(HSS_LEAVES);
  });
  it("signs nothing if the chain cannot be asked", async () => {
    const s = store();
    await expect(takeLeaf(s, FACTORY, async () => { throw new Error("down"); })).rejects.toThrow("down");
    expect(s.l).toEqual([]);
  });
});

const record = () => JSON.parse(readFileSync(new URL("./fixtures/record.json", import.meta.url), "utf8")) as Record<string, any>;
const DAY = 86_400;
const e = (n: number) => parseEther(String(n));

describe("public record", () => {
  it("reads the live index: 104 deposits, 4 of them taken back, and what is left adds up", () => {
    const r = parsePublicRecord(record());
    expect([r.deposits.length, r.ragequits.length, r.spends.length]).toEqual([104, 4, 125]);
    expect(r.deposits.filter((d) => d.takenBack)).toHaveLength(4);
    const sum = (l: { shares: bigint }[]) => l.reduce((s, x) => s + x.shares, 0n);
    // The chain said 5,314 shares on the same day.
    expect((sum(r.deposits) - sum(r.ragequits) - sum(r.spends)) / 10n ** 18n).toBe(5314n);
    expect(r.stateLeaves.leaves).toHaveLength(3);
  });
  it("refuses anything missing or odd", () => {
    const bad = (f: (r: Record<string, any>) => void) => {
      const r = record();
      f(r);
      return () => parsePublicRecord(r);
    };
    for (const f of [
      (r) => delete r.ragequits, (r) => delete r.transacts, (r) => (r.deposits = {}), (r) => (r.deposits[0] = null), (r) => (r.deposits[0].depositedValue = "-1"), (r) => (r.deposits[0].depositedValue = 5),
      (r) => (r.deposits[0].blockTimestamp = "soon"), (r) => (r.deposits[0].depositAddress = "0x1"), (r) => (r.deposits[0].outputCommitment = undefined), (r) => (r.ragequits[0].commitment = ""), (r) => (r.snapshotBlockNumber = null), (r) => (r.leaves[0].leaf = "x"),
    ] as ((r: Record<string, any>) => void)[]) expect(bad(f)).toThrow("something unexpected");
    for (const f of [(r) => (r.hasMore = true), (r) => r.leaves.splice(1, 1), (r) => (r.leaves[1].leafIndex = "0"), (r) => (r.leaves[1].leafIndex = "9999999999")] as ((r: Record<string, any>) => void)[]) expect(bad(f)).toThrow("incomplete");
    for (const x of [null, "x", [], {}]) expect(() => parsePublicRecord(x)).toThrow("something unexpected");
  });
});

describe("privacy checks", () => {
  const asset = "0xAA";
  const me = "0xME";
  const now = 100 * DAY;
  const dep = (from: string, shares: number, day: number, o = {}): PublicDeposit => ({ from, asset, shares: BigInt(shares), time: day * DAY, ...o });
  const base: Move = { deposits: [], me, asset, shares: 25n, usual: [25n, 50n], poolShares: 10_000n, parts: 1, earlier: [], now };
  const run = (deposits: PublicDeposit[] | null, o: Partial<Move> = {}) => Object.fromEntries(moveChecks({ ...base, deposits, ...o }).map((c) => [c.id, c.verdict]));
  const text = (deposits: PublicDeposit[], o: Partial<Move> = {}) => Object.fromEntries(moveChecks({ ...base, deposits, ...o }).map((c) => [c.id, c.text]));
  const mine = dep(me, 50, 85);
  const crowd = Array.from({ length: 10 }, (_, i) => dep(`0x${i}`, 50, i < 7 ? 80 : 90));
  const allGood = { crowd: "good", gap: "good", amount: "good" };

  it("says unknown, never good, when it cannot read", () => {
    const unknown = { crowd: "unknown", gap: "unknown", amount: "unknown" };
    expect(run(null)).toEqual(unknown);
    expect(run([...crowd, mine], { poolShares: null })).toEqual(unknown);
    expect(run([...crowd, mine], { shares: 0n })).toEqual(unknown);
    expect(run(crowd)).toMatchObject({ gap: "unknown", amount: "unknown" });
  });
  it("passes a small part of a deposit in a busy pool", () => {
    expect(run([...crowd, mine])).toEqual(allGood);
    expect(text([...crowd, mine]).crowd).toBe("At most 10 other wallets could have paid for this. At most 10 of them put in a similar amount in the last 30 days.");
  });
  it("counts wallets, not deposits", () => expect(run([...Array.from({ length: 50 }, () => dep("0x1", 50, 90)), mine])).toMatchObject({ crowd: "weak", gap: "weak" }));
  it("never passes on old deposits alone", () => {
    const old = Array.from({ length: 60 }, (_, i) => dep(`0x${i}`, 50, 60));
    expect(run([...old, mine])).toEqual({ crowd: "weak", gap: "weak", amount: "weak" });
    expect(text([...old, mine]).crowd).toContain("At most 60 other wallets could have paid for this. None of them");
  });
  it("leaves out deposits that were taken back", () => {
    expect(run([...crowd.map((d) => ({ ...d, takenBack: true })), mine])).toEqual({ crowd: "weak", gap: "weak", amount: "weak" });
    expect(sameAmount([...crowd, dep("0xff", 50, 1, { takenBack: true })], me, asset, 50n)).toBe(10);
  });
  it("is bounded by what the pool still holds", () => {
    expect(run([...crowd, mine], { poolShares: 25n * 11n })).toEqual(allGood);
    expect(run([...crowd, mine], { poolShares: 25n * 11n - 1n }).crowd).toBe("weak");
    expect(run([...crowd, mine], { poolShares: 0n })).toEqual({ crowd: "weak", gap: "weak", amount: "weak" });
    expect(text([...crowd, mine], { poolShares: 60n }).crowd).toContain("At most 1 other wallet could");
  });
  it("does not take a much larger or smaller deposit for cover", () => {
    expect(run([...crowd.map((d) => ({ ...d, shares: 5000n })), mine]).crowd).toBe("weak");
    expect(run([...crowd.map((d) => ({ ...d, shares: 10n })), mine])).toEqual({ crowd: "weak", gap: "weak", amount: "weak" });
  });
  it("counts only wallets that could have paid for the earlier buys into this vault too", () => {
    const earlier = [{ time: 82 * DAY, shares: 25n }];
    expect(text([...crowd, mine], { earlier }).crowd).toContain("At most 7 other wallets could have paid for all your buys into this vault");
    expect(run([...crowd, mine], { earlier }).crowd).toBe("weak");
    expect(run([...crowd, mine], { earlier: [{ time: 95 * DAY, shares: 26n }] }).crowd).toBe("weak");
  });
  it("does not know the crowd when the earlier buys cannot be read", () => {
    expect(run([...crowd, mine], { earlier: null })).toEqual({ crowd: "unknown", gap: "good", amount: "unknown" });
    expect(run([...crowd.map((d) => ({ ...d, shares: 60n })), mine], { shares: 50n, earlier: null }).amount).toBe("weak");
  });
  it("two deposits spent at once need two deposits that cover them", () => {
    const two = { shares: 100n, parts: 2 };
    const more = [dep(me, 50, 86), mine];
    // One big deposit would have been spent alone, and a third one does not help.
    const others = [...Array.from({ length: 10 }, (_, i) => dep(`0xa${i}`, 500, 90)), dep("0xb", 40, 90), dep("0xb", 40, 90), dep("0xb", 40, 90)];
    expect(text([...others, ...more], two)).toMatchObject({ crowd: "This spends two deposits. No other wallet could have paid for this.", gap: expect.stringContaining("No other wallet") });
    const pairs = Array.from({ length: 10 }, (_, i) => [dep(`0xc${i}`, 50, 80), dep(`0xc${i}`, 50, 90)]).flat();
    expect(run([...pairs, ...more], two)).toEqual({ crowd: "good", gap: "good", amount: "good" });
    expect(text([...pairs, ...more], two).amount).toContain("put in this exact amount");
    // The same for an earlier buy that spent two.
    expect(linkedCrowd([...others, ...pairs], me, asset, [{ time: now, shares: 100n, parts: 2 }])).toBe(10);
    expect(linkedCrowd([...others, ...pairs], me, asset, [{ time: now, shares: 100n }])).toBe(21);
  });
  it("flags moving out exactly what came in, at once or in parts", () => {
    const odd = crowd.map((d) => ({ ...d, shares: 60n }));
    expect(run([...odd, mine], { shares: 50n }).amount).toBe("weak");
    expect(text([...odd, mine], { earlier: [{ time: 86 * DAY, shares: 25n }] }).amount).toContain("This matches what you put in");
  });
  it("flags an amount that marks you as a Hornbill user while few others are", () => expect(run([...crowd.map((d) => ({ ...d, shares: 61n })), mine]).amount).toBe("weak"));
  it("fits a small sheet", () => {
    for (const d of [[...crowd, mine], [mine], crowd, crowd.map((x) => ({ ...x, shares: 61n })).concat(mine)])
      for (const o of [{}, { shares: 50n }, { earlier: [{ time: 82 * DAY, shares: 25n }] }, { parts: 2, shares: 100n, earlier: [{ time: 82 * DAY, shares: 25n }] }]) for (const t of Object.values(text(d, o))) expect((t as string).length).toBeLessThan(165);
  });

  it("is sober about the real pool on 22 December 2026", () => {
    const { deposits } = parsePublicRecord(record());
    const at = Date.parse("2026-12-22T07:31:16Z") / 1000;
    const real = (shares: number, earlier: Move["earlier"] = []) => moveChecks({ deposits, me: "0x", asset: PP_USDT, shares: e(shares), usual: [25, 50, 100, 250].map(e), poolShares: e(5314), parts: 1, earlier, now: at });
    // 28 wallets ever put in 250; one took it back, and the pool has room for 20 besides you.
    expect(real(250)[0]!.text).toMatch(/^At most 20 other wallets/);
    // Nobody lately used one of Hornbill's amounts, so no purchase passes all three.
    const mine: PublicDeposit = { from: "0xme", asset: PP_USDT, shares: e(250), time: at - 14 * DAY };
    for (const b of [25, 50, 100, 250]) expect(moveChecks({ deposits: [...deposits, mine], me: "0xme", asset: PP_USDT, shares: e(b), usual: [25, 50, 100, 250].map(e), poolShares: e(5314), parts: 1, earlier: [], now: at })[2]!.verdict).toBe("weak");
    expect(real(25)[0]).toMatchObject({ verdict: "weak", text: "At most 39 other wallets could have paid for this. At most 6 of them put in a similar amount in the last 30 days." });
    expect(real(5000)[0]!.text).toBe("No other wallet could have paid for this.");
    const end = Math.max(...deposits.map((d) => d.time));
    const four = [0, 1, 2, 3].map((i) => ({ time: end - (28 - (i * 28) / 3) * DAY, shares: e(50) }));
    const [linked, lastAlone] = [linkedCrowd(deposits, "0x", PP_USDT, four), linkedCrowd(deposits, "0x", PP_USDT, four.slice(3))];
    expect(linked).toBe(10);
    expect(lastAlone).toBeGreaterThan(35);
  });
});

describe("this device's storage", () => {
  const vk = `0x${"ab".repeat(32)}` as Hex;
  const hash = `0x${"1f".repeat(32)}` as Hex;
  let box: ReturnType<typeof fakeStorage>;
  let file: NestFile;
  let other: NestFile;
  beforeAll(async () => void ([file, other] = [await createNest(FACTORY, PASS), await createNest(FACTORY, PASS)]), 20_000);
  beforeEach(() => void vi.stubGlobal("localStorage", (box = fakeStorage())));
  afterAll(() => void vi.unstubAllGlobals());
  const keys = () => Array.from({ length: box.length }, (_, i) => box.key(i)!);

  it("keeps every vault, and knows the one in use", () => {
    expect([store.nests(), store.activeNest()]).toEqual([[], null]);
    store.addNest(file);
    store.addNest(other);
    expect(store.nests()).toHaveLength(2);
    expect(store.activeNest()).toEqual(other);
    store.setActiveNest(file.nest);
    expect(store.activeNest()).toEqual(file);
    expect(store.damagedNests()).toEqual([]);
    expect(() => store.setActiveNest(FACTORY)).toThrow("not on this device");
  });
  it("a new vault does not hide a proven one until its own backup is proven", () => {
    store.addNest(file);
    store.markBackupProven(file);
    store.addNest(other);
    expect(store.activeNest()).toEqual(file);
    expect(store.nests()).toHaveLength(2);
    store.markBackupProven(other);
    expect(store.activeNest()).toEqual(other);
  });
  it("one damaged vault does not take the others along, and its backup brings it back", () => {
    store.addNest(file);
    store.markBackupProven(file);
    store.addNest(other);
    const [mine, theirs] = [file, other].map((f) => `hornbill:nest:${f.nest.toLowerCase()}`);
    box.setItem(theirs!, "junk");
    expect([store.nests(), store.damagedNests(), store.activeNest()]).toEqual([[file], [other.nest.toLowerCase()], file]);
    store.addNest(other);
    expect(store.damagedNests()).toEqual([]);

    // The nest in use is the damaged one. Another new nest does not quietly take its place.
    box.setItem(mine!, "junk");
    store.addNest(other);
    expect(store.activeNest).toThrow("not deleted");
    store.addNest(file);
    expect(store.activeNest()).toEqual(file);
  });
  it("never writes over a vault file, and says so when one is damaged", () => {
    store.addNest(file);
    const again = { ...file, salt: `0x${"00".repeat(16)}` as Hex };
    store.addNest(again);
    expect(store.nests()).toEqual([again]);
    const aside = keys().filter((k) => k.startsWith("hornbill:old-nest:"));
    expect(aside.map((k) => box.getItem(k))).toEqual([JSON.stringify(file)]);
    const key = keys().find((k) => k.startsWith("hornbill:nest:"))!;
    box.setItem(key, "{}");
    expect([store.nests(), store.damagedNests()]).toEqual([[], [file.nest.toLowerCase()]]);
    expect(store.activeNest).toThrow("not deleted");
    box.removeItem("hornbill:active");
    expect(store.activeNest).toThrow("not deleted");
    store.addNest(file);
    expect(store.nests()).toEqual([file]);
    expect(keys().filter((k) => k.startsWith("hornbill:old-nest:"))).toHaveLength(2);
    box.setItem(key, JSON.stringify(other));
    expect(store.nests()).toEqual([]);
    expect(store.activeNest).toThrow("damaged");
  });
  it("counts a backup as proven for exactly that file", () => {
    store.addNest(file);
    expect(store.backupProven(file)).toBe(false);
    store.markBackupProven(file);
    expect([store.backupProven(file), store.backupProven(other), store.backupProven({ ...file, sealed: "0x00" })]).toEqual([true, false, false]);
  });
  it("only ever adds used leaves, and refuses a list it cannot read", async () => {
    store.leaves.set(file.nest, [5]);
    store.leaves.set(file.nest, [7]);
    expect(store.leaves.get(file.nest)).toEqual([5, 7]);
    const leaf = await takeLeaf(store.leaves, file.nest, async () => false);
    expect(store.leaves.get(file.nest)).toEqual([5, 7, leaf]);
    for (const bad of ["", "null", "{}", "[1.5]", '["1"]', "[-1]", `[${HSS_LEAVES}]`]) {
      box.setItem(`hornbill:leaves:${file.nest.toLowerCase()}`, bad);
      await expect(takeLeaf(store.leaves, file.nest, async () => false)).rejects.toThrow("nothing was signed");
    }
  });
  it("stops when the browser cannot save", () => {
    box.full = true;
    expect(() => store.addNest(file)).toThrow("could not save");
    expect(() => store.leaves.set(file.nest, [1])).toThrow("could not save");
    expect(() => store.accountStore(vk).deposit.save({ hash, count: 3 })).toThrow("could not save");
  });
  it("seals what belongs to an account, and never takes unreadable for empty", () => {
    const a = store.accountStore(vk);
    const spend: Attempt = { kind: "send", asset: "usdt", to: FACTORY, shares: "5", inputs: ["0x01"], minimum: "4", at: 1 };
    expect([a.deposit.get(), a.attempt.get(), a.plan.get(), a.buysInto(FACTORY)]).toEqual([null, null, null, []]);
    a.deposit.save({ hash, count: 3 });
    a.attempt.save(spend);
    a.addBuy(FACTORY, { time: 3, shares: 9n });
    a.addBuy(FACTORY, { time: 3, shares: 9n });
    const b = store.accountStore(vk);
    expect([b.deposit.get(), b.attempt.get(), b.buysInto(FACTORY.toLowerCase() as Address), b.buysInto(PP_USDT)]).toEqual([{ hash, count: 3 }, spend, [{ time: 3, shares: 9n }], []]);
    expect(store.accountStore(hash).deposit.get()).toBeNull();
    const all = keys().map((k) => k + box.getItem(k)).join().toLowerCase();
    expect(all).not.toContain(FACTORY.slice(2).toLowerCase());
    expect(all).not.toContain(hash.slice(2));

    expect(() => a.attempt.save({ ...spend, inputs: ["0x02"] })).toThrow("still open");
    a.attempt.save({ ...spend, txHash: hash });
    expect(a.attempt.get()!.txHash).toBe(hash);
    a.attempt.save(null);
    expect(a.attempt.get()).toBeNull();
    expect(() => a.attempt.save({ ...spend, inputs: [] })).toThrow("could not be saved");

    a.attempt.save(spend);
    a.plan.save(newPlan({ shape: "careful", size: 50, every: "week", buys: 2, dip: false }, FACTORY, [e(200)], 1000));
    for (const k of keys()) box.setItem(k, "{}");
    for (const f of [a.deposit.get, a.attempt.get, a.plan.get, () => a.buysInto(FACTORY), () => a.attempt.save(spend)]) expect(f).toThrow();
    for (const slot of [a.deposit, a.attempt, a.plan]) {
      slot.forget();
      expect(slot.get()).toBeNull();
    }
  });
  it("forgets only what it cannot read", () => {
    const a = store.accountStore(vk);
    a.deposit.forget();
    a.deposit.save({ hash, count: 3 });
    expect(a.deposit.forget).toThrow("can be read");
    expect(a.deposit.get()).toEqual({ hash, count: 3 });
  });
  it("does not let go of a plan with an open buy, and can drop only an unreadable one", () => {
    const a = store.accountStore(vk);
    const plan = newPlan({ shape: "careful", size: 50, every: "week", buys: 2, dip: false }, FACTORY, [e(200)], 1000);
    const spend: Attempt = { kind: "buy", asset: "sgov", to: FACTORY, shares: String(e(50)), inputs: ["0x01"], minimum: "4", at: 1000 };
    a.plan.save(plan);
    const open = begin(plan, { kind: "ready", asset: "sgov", shares: 50, fall: 0 }, spend, 1000);
    a.plan.save(open);
    for (const p of [null, plan, { ...plan, made: 2000 }]) expect(() => a.plan.save(p)).toThrow("still open");
    a.dropUnreadablePlan();
    expect(a.plan.forget).toThrow("can be read");
    expect(a.plan.get()).toEqual(open);
    a.plan.save(settle(open, "done", 1000, 0));
    expect(() => a.plan.save(open)).toThrow("another tab");
    a.plan.save(null);
    expect(a.plan.get()).toBeNull();
    a.plan.save(plan);
    box.setItem(keys()[0]!, "?");
    expect(() => a.plan.save(plan)).toThrow("on hold");
    a.dropUnreadablePlan();
    expect(a.plan.get()).toBeNull();
  });
  it("keeps one open order per vault", () => {
    const slot = store.openOrder(FACTORY);
    const order: SignedOrder = { factory: FACTORY, nest: FACTORY, leaf: 3, since: "9", id: "0x01", root: "0x02", order: { calls: [{ to: FACTORY, value: "0", data: "0x" }], gains: [{ token: FACTORY, holder: FACTORY, least: "1" }], gas: "1", deadline: "2" }, sig: "0xaa" };
    expect(slot.get()).toBeNull();
    slot.save(order);
    slot.save({ ...order, txHash: hash });
    expect(store.openOrder(FACTORY).get()).toEqual({ ...order, txHash: hash });
    expect(() => slot.save({ ...order, sig: "0xbb" })).toThrow("still open");
    expect(slot.forget).toThrow("may still go through");
    slot.save(null);
    for (const bad of [{ ...order, sig: "aa" }, { ...order, nest: PP_USDT }, { ...order, leaf: -1 }, { ...order, order: { ...order.order, calls: [] } }, { ...order, order: { ...order.order, gas: 1 } }]) expect(() => slot.save(bad as SignedOrder)).toThrow("not sent");
    box.setItem(`hornbill:order:${FACTORY.toLowerCase()}`, "{}");
    expect(slot.get).toThrow("could not be read");
    slot.forget();
    expect(slot.get()).toBeNull();
  });
  it("lets one tab work at a time, and refuses without locks", async () => {
    const held = new Set<string>();
    const locks = {
      async request(name: string, _: object, fn: (l: object | null) => unknown) {
        if (held.has(name)) return fn(null);
        held.add(name);
        try {
          return await fn({ name });
        } finally {
          held.delete(name);
        }
      },
    };
    vi.stubGlobal("navigator", { locks });
    let free = () => {};
    const first = store.withLock("move", () => new Promise<string>((r) => (free = () => r("first"))));
    await expect(store.withLock("move", async () => "second")).rejects.toThrow("Hornbill is busy with another step, perhaps in another tab. Try again in a moment.");
    await expect(store.withLock("other", async () => "other")).resolves.toBe("other");
    free();
    await expect(first).resolves.toBe("first");
    await expect(store.withLock("move", async () => { throw new Error("down"); })).rejects.toThrow("down");
    await expect(store.withLock("move", async () => "third")).resolves.toBe("third");
    vi.stubGlobal("navigator", {});
    await expect(store.withLock("move", async () => 1)).rejects.toThrow("too old");
    expect(await store.keepStorage()).toBe(false);
    vi.stubGlobal("navigator", { storage: { persisted: async () => false, persist: async () => true } });
    expect(await store.keepStorage()).toBe(true);
  });
});
