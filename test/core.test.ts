import { describe, expect, it } from "vitest";
import { LANES, type LeafStore, RESTORE_SKIP, openSeed, parseVaultFile, sealSeed, takeLeaf } from "../src/core/backup.ts";
import { type PublicDeposit, moveChecks } from "../src/core/checks.ts";
import { LEAVES } from "../src/core/lms.ts";
import { POST as rpc } from "../api/rpc.ts";
import { POST as courier } from "../api/courier.ts";

const pub = { vault: "0x00000000000000000000000000000000000000A1", id: `0x${"11".repeat(16)}`, root: `0x${"22".repeat(32)}` } as const;
const seed = new Uint8Array(32).fill(7);

describe("vault file", () => {
  it("opens with its passphrase and with no other", async () => {
    const file = parseVaultFile(JSON.stringify(await sealSeed(seed, "correct horse battery", pub)));
    expect(await openSeed(file, "correct horse battery")).toEqual(seed);
    await expect(openSeed(file, "correct horse batterz")).rejects.toThrow("does not open");
  });
  it("does not open once its address is changed", async () => {
    const file = await sealSeed(seed, "correct horse battery", pub);
    await expect(openSeed({ ...file, vault: "0x00000000000000000000000000000000000000A2" }, "correct horse battery")).rejects.toThrow("does not open");
  });
  it("never holds the seed in the clear", async () => {
    expect(JSON.stringify(await sealSeed(seed, "correct horse battery", pub))).not.toContain("07".repeat(32));
  });
  it("refuses short passphrases and foreign files", async () => {
    await expect(sealSeed(seed, "short", pub)).rejects.toThrow("at least");
    for (const t of ["", "{}", '{"app":"hornbill","version":1}']) expect(() => parseVaultFile(t)).toThrow("not a Hornbill vault file");
  });
});

describe("one-time leaves", () => {
  const store = (start?: number): LeafStore => {
    let v = start ?? null;
    return { get: () => v, set: (_, l) => void (v = l) };
  };
  it("never gives a leaf twice, even when nothing reaches the chain", () => {
    const s = store(0);
    expect([takeLeaf(s, pub.vault, 0), takeLeaf(s, pub.vault, 0), takeLeaf(s, pub.vault, 0)]).toEqual([0, LANES, 2 * LANES]);
  });
  it("follows the chain when it is ahead", () => expect(takeLeaf(store(LANES), pub.vault, 9)).toBe(2 * LANES));
  it("skips ahead after a restore", () => {
    for (let i = 0; i < 50; i++) expect(takeLeaf(store(), pub.vault, 5)).toBeGreaterThanOrEqual(5 + RESTORE_SKIP);
  });
  it("keeps the first device and a restored one apart, however their failures fall", () => {
    const [a, b] = [store(0), store()];
    const used: number[] = [];
    let chain = 0;
    for (let i = 0; i < 60; i++) {
      const leaf = takeLeaf(i % 3 ? a : b, pub.vault, chain);
      used.push(leaf);
      if (i % 4 === 0) chain = leaf + 1;
    }
    expect(new Set(used).size).toBe(used.length);
  });
  it("stops at the last leaf", () => expect(() => takeLeaf(store(LEAVES), pub.vault, 0)).toThrow("all its signatures"));
});

describe("privacy checks", () => {
  const asset = "0xAA";
  const me = "0xME";
  const dep = (from: string, shares: number, time: number): PublicDeposit => ({ from, asset, shares: BigInt(shares), time });
  const usual = [25n, 50n];
  const run = (deposits: PublicDeposit[] | null, shares = 25) => Object.fromEntries(moveChecks({ deposits, me, asset, shares: BigInt(shares), usual }).map((c) => [c.id, c.verdict]));
  const crowd = Array.from({ length: 10 }, (_, i) => dep(`0x${i}`, 50, i < 7 ? 1 : 200));
  it("says unknown, never good, when it cannot read", () => expect(run(null)).toEqual({ crowd: "unknown", gap: "unknown", amount: "unknown" }));
  it("passes a small part of a deposit in a busy pool", () => expect(run([...crowd, dep(me, 50, 100)])).toEqual({ crowd: "good", gap: "good", amount: "good" }));
  it("counts wallets, not deposits", () => expect(run([...Array.from({ length: 50 }, () => dep("0x1", 50, 200)), dep(me, 50, 100)])).toMatchObject({ crowd: "weak", gap: "weak" }));
  it("flags moving out exactly what came in", () => expect(run([...crowd.map((d) => ({ ...d, shares: 60n })), dep(me, 50, 100)], 50).amount).toBe("weak"));
  it("flags an amount that marks you as a Hornbill user while few others are", () => expect(run([...crowd.map((d) => ({ ...d, shares: 61n })), dep(me, 50, 100)]).amount).toBe("weak"));
  it("does not vouch for a deposit it cannot see", () => expect(run(crowd)).toMatchObject({ gap: "unknown", amount: "unknown" }));
});

describe("server endpoints", () => {
  const post = (f: (r: Request) => Promise<Response>, body: unknown) => f(new Request("http://x/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  it("lets no transaction or key method through the RPC", async () => {
    for (const method of ["eth_sendRawTransaction", "eth_sign", "debug_traceCall", "eth_accounts"]) expect((await post(rpc, { method })).status).toBe(403);
    expect((await post(rpc, [{ method: "eth_chainId" }, { method: "eth_sendRawTransaction" }])).status).toBe(403);
    expect((await post(rpc, "nope")).status).toBe(400);
  });
  it("keeps the courier shut without a key", async () => expect((await post(courier, {})).status).toBe(503));
});
