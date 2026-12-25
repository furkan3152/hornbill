import { type Hex, keccak256, parseEther, parseTransaction } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Unconfirmed } from "../src/core/tx.ts";
import { readable } from "../src/readable.ts";
import { accountOf, makeWords, quiz, readWords, sender, wordsIn } from "../src/core/words.ts";

const KNOWN = "test test test test test test test test test test test junk";

describe("the twelve words", () => {
  it("open the first account that every wallet app opens with them", () => {
    expect(accountOf(KNOWN).address).toBe("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  });
  it("are new each time, and can be read back", () => {
    const [a, b] = [makeWords(), makeWords()];
    expect(a).not.toBe(b);
    expect(a.split(" ")).toHaveLength(12);
    expect(readWords(a)).toBe(a);
  });
  it("are understood however somebody types or pastes them", () => {
    expect(readWords(`  1. Test 2. test 3. TEST\n4) test, 5 test 6 test 7 test\ttest test test test   junk \n`)).toBe(KNOWN);
  });
  it("say what is wrong with them", () => {
    // Copied out of a note, a chat or a list, or typed on a Turkish keyboard.
    for (const typed of [KNOWN.replaceAll(" ", "\u200b "), KNOWN.replaceAll(" ", "\u200b"), `\ufeff${KNOWN.replaceAll("t", "t\u00ad")}`, KNOWN.replaceAll("test", "- test"), KNOWN.replaceAll("test", "• TEST"), KNOWN.replaceAll(" ", " / ")]) expect(readWords(typed)).toBe(KNOWN);
    const turkish = "legal winner thank year wave sausage worth useful legal winner thank yellow";
    for (const i of ["İ", "ı"]) expect(readWords(turkish.replaceAll("i", i))).toBe(turkish);
    // One by one, for the terminal: a letter of another alphabet stays in its word, so that the word keeps its place.
    expect(wordsIn("1. LEGAL w\u00adınner,\tthаnk")).toEqual(["legal", "winner", "thаnk"]);
    expect(() => readWords("test test junk")).toThrow("These are 3 words. There should be 12.");
    expect(() => readWords("")).toThrow("Type the 12 words.");
    expect(() => readWords(KNOWN.replace("junk", "junc"))).toThrow("“junc” is not one of the words that wallets use. Check its spelling.");
    expect(() => readWords(KNOWN.replace(/^test test/, "tset jnuk"))).toThrow("“tset” and “jnuk” are not");
    expect(() => readWords(KNOWN.replace("junk", "zebra"))).toThrow("do not belong together");
  });
  it("are asked for at three places, with the right word among the choices", () => {
    const words = makeWords();
    for (let i = 0; i < 30; i++) {
      const asked = quiz(words);
      expect(new Set(asked.map((q) => q.place)).size).toBe(3);
      expect(asked.map((q) => q.place)).toEqual(asked.map((q) => q.place).sort((a, b) => a - b));
      for (const { place, word, choices } of asked) {
        expect(word).toBe(words.split(" ")[place - 1]);
        expect(choices.filter((c) => c === word)).toHaveLength(1);
        expect(new Set(choices).size).toBe(choices.length);
        expect(choices.length).toBe(4);
      }
    }
  });
  it("can be asked for even if a word comes up twice", () => {
    for (let i = 0; i < 30; i++) for (const { choices, word } of quiz(KNOWN)) {
      expect(choices).toContain(word);
      expect(new Set(choices).size).toBe(4);
    }
  });
});

describe("what the refill wallet sends", () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const to = "0x00000000000000000000000000000000000b0b02";
  const PRICE = 50_000_000n;
  /** A chain that has or has not taken the last transaction. */
  function chain(o: { send?: (raw: Hex) => Promise<Hex>; receipt?: (n: number) => { status: string } | null } = {}) {
    let looks = 0;
    const raws: Hex[] = [];
    return {
      raws,
      estimateGas: vi.fn(async () => 100_000n),
      getTransactionCount: vi.fn(async () => 7),
      getGasPrice: vi.fn(async () => PRICE),
      sendRawTransaction: vi.fn(async ({ serializedTransaction }: { serializedTransaction: Hex }) => (raws.push(serializedTransaction), o.send ? o.send(serializedTransaction) : keccak256(serializedTransaction))),
      getTransactionReceipt: vi.fn(async () => {
        const r = (o.receipt ?? (() => ({ status: "success" })))(looks++);
        if (!r) throw new Error("not found");
        return r;
      }),
    };
  }
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
  afterEach(() => void vi.useRealTimers());
  const run = async <T>(p: Promise<T>) => {
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(200_000);
    return p;
  };

  it("looks like other people's transactions: the network's own price, no tip on top", async () => {
    const c = chain();
    await run(sender(account, c as never)({ to, data: "0x1234", value: 5n }));
    const tx = parseTransaction(c.raws[0]!);
    expect(tx).toMatchObject({ type: "legacy", chainId: 56, nonce: 7, to, data: "0x1234", value: 5n, gasPrice: PRICE, gas: 150_000n });
  });
  it("pays no price that BNB Chain never had, whoever names it", async () => {
    const c = chain();
    c.getGasPrice.mockResolvedValue(10_000_000_000n);
    await run(sender(account, c as never)({ to }));
    c.getGasPrice.mockResolvedValue(10_000_000_001n);
    await expect(run(sender(account, c as never)({ to }))).rejects.toThrow("BNB Chain's price for this step looks wrong, so nothing was sent. Try again in a minute.");
    expect(c.raws).toHaveLength(1);
  });
  it("is written down before it goes out, and does not go out if it cannot be", async () => {
    const c = chain();
    const seen: string[] = [];
    c.sendRawTransaction.mockImplementation(async ({ serializedTransaction }) => (seen.push("sent"), keccak256(serializedTransaction)));
    const hash = await run(sender(account, c as never)({ to }, (h, count) => void seen.push(`${h} ${count}`)));
    expect(seen).toEqual([`${hash} 7`, "sent"]);
    await expect(run(sender(account, c as never)({ to }, () => { throw new Error("This browser could not save"); }))).rejects.toThrow("could not save");
    expect(seen).toHaveLength(2);
    // However long that takes.
    await run(sender(account, c as never)({ to }, () => new Promise((r) => setTimeout(() => (seen.push("written"), r()), 2_000))));
    expect(seen.slice(2)).toEqual(["written", "sent"]);
  });
  it("believes a node that says it cannot be paid for only as long as the chain does not show it", async () => {
    const poor = () => { throw new Error("insufficient funds for gas * price + value"); };
    const c = chain({ send: poor, receipt: (n) => (n < 1 ? null : { status: "success" }) });
    expect(await run(sender(account, c as never)({ to }))).toBe(keccak256(c.raws[0]!));
    await expect(run(sender(account, chain({ send: poor, receipt: () => null }) as never)({ to }))).rejects.toThrow("too little BNB for the network fee");
  });
  it("waits until the chain has taken it", async () => {
    const c = chain({ receipt: (n) => (n < 5 ? null : { status: "success" }) });
    expect(await run(sender(account, c as never)({ to }))).toBe(keccak256(c.raws[0]!));
    expect(c.getTransactionReceipt.mock.calls.length).toBeGreaterThan(5);
  });
  it("takes the place of one that got stuck instead of queueing behind it, so that at most one of the two goes through", async () => {
    const c = chain({ receipt: () => null });
    // One waits at the node. Only what has landed counts.
    c.getTransactionCount.mockImplementation((async (o?: { blockTag?: string }) => (o?.blockTag === "pending" ? 8 : 7)) as never);
    const e = await run(sender(account, c as never)({ to })).catch((x) => x);
    expect(parseTransaction(c.raws[0]!).nonce).toBe(7);
    expect(e).toMatchObject({ count: 7, hash: keccak256(c.raws[0]!) });
  });
  it("says so when it failed on the chain", async () => {
    await expect(run(sender(account, chain({ receipt: () => ({ status: "reverted" }) }) as never)({ to }))).rejects.toThrow("failed on BNB Chain");
  });
  it("does not call it failed when only the answer got lost", async () => {
    const lost = async () => { throw new Error("The request timed out."); };
    expect(await run(sender(account, chain({ send: lost, receipt: (n) => (n < 3 ? null : { status: "success" }) }) as never)({ to }))).toMatch(/^0x/);
    const e = await run(sender(account, chain({ send: lost, receipt: () => null }) as never)({ to })).catch((x) => x);
    expect(e).toBeInstanceOf(Unconfirmed);
    expect(e.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });
  describe("while the line is broken", () => {
    const gone = () => { throw new TypeError("Failed to fetch"); };
    it("offers the same signed bytes again until a node has them", async () => {
      // The line comes back at the fourth try, and then the chain needs a moment.
      let [tries, landed] = [0, Infinity];
      const c = chain({ send: async (raw) => (++tries < 4 ? gone() : ((landed = c.getTransactionReceipt.mock.calls.length + 3), keccak256(raw))), receipt: (n) => (n < landed ? null : { status: "success" }) });
      expect(await run(sender(account, c as never)({ to }))).toBe(keccak256(c.raws[0]!));
      expect([c.raws.length, new Set(c.raws).size]).toEqual([4, 1]);
    });
    it("takes the word of a node that has it already, and does not offer it again", async () => {
      for (const word of ["already known", "Transaction already imported", "known transaction: 0x12", "AlreadyKnown"]) {
        const c = chain({ send: async () => { throw new Error(c.raws.length < 2 ? "timeout" : word); }, receipt: () => null });
        const e = await run(sender(account, c as never)({ to })).catch((x) => x);
        expect([word, c.raws.length, e.message]).toEqual([word, 2, "It was sent, but BNB Chain has not confirmed it yet. Look at the transaction before you try again."]);
      }
    });
    it("does not say that it was sent when a node only says that its number is used up: another one may have it, and it waits for its own as long as before", async () => {
      for (const word of ["nonce too low: next nonce 8, tx nonce 7", "nonce is too low"]) {
        for (const first of [word, "timeout"]) {
          const c = chain({ send: async () => { throw new Error(c.raws.length < 2 ? first : word); }, receipt: () => null });
          const e = await run(sender(account, c as never)({ to })).catch((x) => x);
          expect([c.raws.length, c.getTransactionReceipt.mock.calls.length]).toEqual([first === word ? 1 : 2, 90]);
          expect(e).toMatchObject({ count: 7, taken: false, message: "BNB Chain has not said that it took this step, so nobody knows whether it went out. Give it a few minutes before you try again." });
        }
        // It was its own number, and the chain shows it a moment later.
        const own = chain({ send: async () => { throw new Error(word); }, receipt: (n) => (n < 3 ? null : { status: "success" }) });
        expect([await run(sender(account, own as never)({ to })), own.raws.length]).toEqual([keccak256(own.raws[0]!), 1]);
      }
    });
    it("does not say that it was sent when no node ever took it", async () => {
      const c = chain({ send: async () => gone(), receipt: () => null });
      const e = await run(sender(account, c as never)({ to })).catch((x) => x);
      expect(e).toBeInstanceOf(Unconfirmed);
      expect(e).toMatchObject({ count: 7, hash: keccak256(c.raws[0]!), taken: false, message: "BNB Chain has not said that it took this step, so nobody knows whether it went out. Give it a few minutes before you try again." });
      expect(new Set(c.raws).size).toBe(1);
      expect(readable(e)).toBe(e.message);
    });
    it("hears also later that the wallet cannot pay", async () => {
      const c = chain({ send: async () => { throw new Error(c.raws.length < 3 ? "timeout" : "insufficient funds for gas * price + value"); }, receipt: () => null });
      await expect(run(sender(account, c as never)({ to }))).rejects.toThrow("too little BNB for the network fee");
      expect(c.raws).toHaveLength(3);
    });
  });
  it("says at once that it never went out when the chain refuses it", async () => {
    const poor = async () => { throw new Error("insufficient funds for gas * price + value: balance 0"); };
    const c = chain({ send: poor, receipt: () => null });
    const e = await run(sender(account, c as never)({ to, value: parseEther("1") })).catch((x) => x);
    expect(e).not.toBeInstanceOf(Unconfirmed);
    expect(e.message).toContain("too little BNB for the network fee. Send a little more to it from your savings wallet, never from a small one.");
  });
});
