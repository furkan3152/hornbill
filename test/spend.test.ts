/** A payment out of the pool: what is refused before any money moves, and what is made of an answer that never came. No network. */
import { CircuitArtifactLoadFailed, PAYOUT_ROUTING_ABI, type RelayerInfo } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, HttpRequestError, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, parseEther, toHex, zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { LEFT_IN, POOL, PP_USDT, PP_USDT_ROUTER, RELAYER_ADDRESS, USDT, mostOut } from "../src/core/config.ts";
import type { Payee } from "../src/core/payout.ts";
import { insides } from "../src/core/pool.ts";
import type { PublicSpend } from "../src/core/record.ts";
import { type Attempt, type PoolReader, assertReceiver, bearsOut, checkPayout, payOut, payments, pickNote, settleAttempt } from "../src/core/spend.ts";
import { unloaded } from "../src/readable.ts";

const SMALL = getAddress("0x00000000000000000000000000000000000b0b02");
const THIEF = getAddress("0x00000000000000000000000000000000000badbd");
const AAVE: Address = "0x00000000000000000000000000000000000000a5";
const e = (n: number) => parseEther(String(n));
/** A share is worth 1.006 USDT here. */
const worth = (shares: bigint) => (shares * 1006n) / 1000n;
const sharesOf = (usdt: bigint) => (usdt * 1000n) / 1006n;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const FEE = e(0.046);
const NOTE = toHex(7, { size: 32 });
const TX = toHex(99, { size: 32 });
/** What the proof makes, and the number that shows NOTE as spent. */
const MADE = toHex(555, { size: 32 });
const nullifierOf = (c: Hex) => BigInt(c) + 1000n;

/** A chain that answers from a list. */
type Answers = Partial<{ previewDeposit(n: bigint): bigint; previewRedeem(n: bigint): bigint; receipt(hash: Hex): unknown; time(): bigint; paused(): boolean }>;
function chain(o: Answers = {}): PoolReader {
  const rate = { previewDeposit: o.previewDeposit ?? sharesOf, previewRedeem: o.previewRedeem ?? worth } as Record<string, (n: bigint) => bigint>;
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: [bigint] }) => (functionName === "paused" ? (o.paused?.() ?? false) : rate[functionName]!(args[0])),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (!o.receipt) throw new Error("not found");
      return o.receipt(hash);
    },
    getBlock: async () => ({ timestamp: o.time?.() ?? now() }),
  } as never;
}

/** The pool's public list of payments, everybody's. */
let listed: PublicSpend[];
const row = (hash: Hex, spent: Hex, made: Hex, o: Partial<PublicSpend> = {}): PublicSpend => ({ asset: PP_USDT, shares: sharesOf(e(20)) + FEE, time: 1234, outputs: [String(BigInt(made))], hash, nullifiers: [String(nullifierOf(spent))], ...o });

const relayer: RelayerInfo = { url: "http://relayer", name: "x", status: "active", chainId: 56, chainType: "evm", address: RELAYER_ADDRESS, processorAddress: POOL.relay };
interface Terms { to?: Address; fee?: bigint; gas?: bigint; expires?: number; sent?: bigint; refused?: number }
/** The relayer's side: its terms for what it is asked, and what it does with a payment it is handed. */
let asked: { at: string; path: string; body: any }[];
let terms: Terms[];
let relay: () => Promise<Response>;
beforeEach(() => {
  asked = [];
  listed = [];
  terms = [{}];
  relay = async () => Response.json({ txHash: TX });
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
    const { origin, pathname } = new URL(url);
    const body = JSON.parse(String(i.body));
    asked.push({ at: origin, path: pathname, body });
    if (pathname.startsWith("/v1/relay/")) return relay();
    const t = terms.length > 1 ? terms.shift()! : terms[0]!;
    if (t.refused) return Response.json({ error: "Too many requests. Wait a minute." }, { status: t.refused });
    const fee = t.fee ?? FEE;
    const routing = { recipient: t.to ?? body.recipient, feeRecipient: RELAYER_ADDRESS, feeAmount: fee, nativeGas: t.gas ?? (body.extraGas ? 3n * 10n ** 13n : 0n) };
    const sent = String(t.sent ?? BigInt(body.amount) + fee);
    const feeCommitment = { data: encodeAbiParameters(PAYOUT_ROUTING_ABI, [routing] as never), asset: PP_USDT, amountSent: sent, amountReceived: body.amount, recipient: body.recipient, extraGas: body.extraGas, feeAmount: String(fee), expiration: t.expires ?? Date.now() + 120_000, signedRelayerCommitment: "0x00" };
    return Response.json({ txCost: "1", gasPrice: "1", feeAmount: String(fee), amountSent: sent, amountReceived: body.amount, feeCommitment });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const quotes = () => asked.filter((a) => a.path === "/v1/quote/evm/56/receive");
const handed = () => asked.filter((a) => a.path === "/v1/relay/evm/56/withdrawal");

const FLOOR = toHex(123456n);
/** An account with one note of 50 shares. `spend` changes it once the proof has been made. */
function account(o: { spend?: (n: any) => void; pays?: bigint; prove?: () => void; makes?: () => Hex } = {}) {
  const note = { commitment: NOTE, label: "0x9" as Hex, txHash: "0x00" as Hex, tokenId: PP_USDT, value: String(e(50)), status: "ACTIVE", createdAtBlock: "0x1" as Hex, spentAtBlock: null as Hex | null };
  const notes = [note];
  const prepareYieldWithdrawRelay = vi.fn(async ({ signedFeeCommitment }: any) => {
    o.prove?.();
    o.spend?.(note);
    const proof = { proof: { pi_a: ["0x1", "0x2", "0x3"], pi_b: [["0x1", "0x2"], ["0x1", "0x2"], ["0x1", "0x2"]], pi_c: ["0x1", "0x2", "0x3"], protocol: "groth16", curve: "bn128" }, publicSignals: ["0x3ef", o.makes?.() ?? MADE, "0x1"] };
    return { quotedUnderlyingOut: o.pays ?? worth(BigInt(signedFeeCommitment.amountReceived)), relayParams: { proof, noteData: [], signedFeeCommitment, inputNullifierNumber: 1, outputCommitmentNumber: 1, processorAddress: PP_USDT_ROUTER, minUnderlyingOut: FLOOR } };
  });
  const session = { exportAccount: async () => ({ notes }), discoverNotes: vi.fn(async (): Promise<unknown> => []), yieldFor: () => ({ withdraw: { prepareYieldWithdrawRelay } }) };
  insides.set(session, { nullifierOf, latest: () => ({ spends: listed }) as never });
  return { note, notes, session: session as never, spies: { ...session, prepareYieldWithdrawRelay } };
}

const receipt = (got: bigint, to = SMALL, made = MADE, blockNumber = 5n, spent = NOTE) => ({
  status: "success",
  blockNumber,
  logs: [
    { address: POOL.poolVault, topics: encodeEventTopics({ abi: poolAbi, eventName: "Transacted", args: { asset: PP_USDT, caller: THIEF } }), data: encodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }, { type: "uint256" }], [[BigInt(made)], [nullifierOf(spent)], sharesOf(e(20)) + FEE]) },
    { address: USDT, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: AAVE, to } }), data: toHex(got, { size: 32 }) },
  ],
});

let saved: (Attempt | null)[];
const save = (a: Attempt | null) => void saved.push(a);
beforeEach(() => void (saved = []));
/** Runs it to its end, with all its waiting. */
const settled = async <T>(p: Promise<T>) => {
  p.catch(() => {});
  await vi.advanceTimersByTimeAsync(60_000);
  return p;
};
const pay = (session: never, client = chain(), more: object = {}) => settled(payOut({ session, client, relayer, to: SMALL, usdt: e(20), gas: false, save, ...more }));

describe("a payment", () => {
  it("whose proof could not be made says why when a proof file did not come, and that the money is where it was", async () => {
    /** The SDK hands on nothing but the words. */
    const says = async ({ message }: Error) => {
      const prove = () => {
        throw new CircuitArtifactLoadFailed(`Failed to load artifacts for circuit "transact_1x1": ${message}`);
      };
      return (await pay(account({ prove }).session).catch((e) => e)).message;
    };
    const STAYS = "Nothing was sent. Your money is still in the pool.";
    expect(await says(unloaded("A proof file did not load. Try again."))).toBe(`A proof file did not load. Try again. ${STAYS}`);
    expect(await says(unloaded("A proof file is a wrong one. Nothing was sent."))).toBe(`A proof file is a wrong one. ${STAYS}`);
    // Not one of ours.
    expect(await says(new Error("The tree is not ready."))).toBe("The proof could not be made, so nothing was sent. Your money is still in the pool.");
    expect(handed()).toEqual([]);
  });
  it("is done when its note is spent and the USDT arrived", async () => {
    const { session, spies } = account({ spend: (n) => (n.status = "SPENT") });
    const stages: string[] = [];
    expect(await pay(session, chain({ receipt: () => receipt(e(20)) }), { onStage: (s: string) => stages.push(s) })).toEqual({ state: "done", txHash: TX, received: e(20) });
    expect(stages).toEqual(["quote", "prove", "send", "wait"]);
    const shares = String(sharesOf(e(20)) + FEE);
    expect(saved[0]).toEqual({ to: SMALL, usdt: String(e(20)), shares, input: NOTE, at: expect.any(Number) });
    // What tells this payment from every other is written down before the relayer has it.
    expect(saved[1]).toEqual({ ...saved[0], outputs: [MADE] });
    expect(JSON.parse(JSON.stringify(saved[1]))).toEqual(saved[1]);
    expect(saved.at(-1)).toBeNull();
    expect(spies.prepareYieldWithdrawRelay).toHaveBeenCalledOnce();
    expect(quotes()[0]!.body).toMatchObject({ asset: PP_USDT, amount: String(sharesOf(e(20))), recipient: SMALL, extraGas: false, commit: true });
  });
  it("asks the relayer it was given for the terms, and hands the payment to that one alone", async () => {
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    await pay(session, chain({ receipt: () => receipt(e(20)) }), { relayer: { ...relayer, url: "http://straight" } });
    expect(asked.map((a) => `${a.at}${a.path}`)).toEqual(["http://straight/v1/quote/evm/56/receive", "http://straight/v1/relay/evm/56/withdrawal"]);
  });
  it("hands over the SDK's own lower limit, so that it looks like every other payment", async () => {
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    await pay(session, chain({ receipt: () => receipt(e(20)) }));
    expect(handed()).toHaveLength(1);
    expect(handed()[0]!.body.minUnderlyingOut).toBe(FLOOR);
  });
  it("brings BNB along when asked to", async () => {
    const { session, spies } = account({ spend: (n) => (n.status = "SPENT") });
    await pay(session, chain({ receipt: () => receipt(e(20)) }), { gas: true });
    expect(quotes()[0]!.body.extraGas).toBe(true);
    expect(spies.prepareYieldWithdrawRelay.mock.calls[0]![0]).toMatchObject({ extraGas: true, recipient: SMALL, inputCommitments: [NOTE] });
    expect(saved[0]).toMatchObject({ gas: true });
  });
  it("is refused with a greedy fee, a wrong price or too little coming out", async () => {
    terms = [{ fee: e(0.2) }];
    await expect(pay(account().session)).rejects.toThrow("fee of 0.20 USDT, which is too much");
    terms = [{}];
    for (const o of [{ previewRedeem: (n: bigint) => n * 2n }, { previewDeposit: (n: bigint) => n / 2n }, { previewDeposit: (n: bigint) => n * 2n }]) await expect(pay(account().session, chain(o))).rejects.toThrow(/price for one share looks wrong|not enough/i);
    await expect(pay(account({ pays: e(19.99) }).session)).rejects.toThrow("less USDT than agreed, so nothing was sent");
    expect(handed()).toEqual([]);
    expect(saved.at(-1) ?? null).toBeNull();
  });
  it("is refused when the fee is called worth less than it is, by a node that belongs to whoever would get it", async () => {
    for (const fee of [e(29), e(0.12)]) {
      for (const said of [0n, fee / 2n, fee - 1n, fee * 2n]) {
        terms = [{ fee }];
        const { session, spies } = account();
        // It is honest about everything else.
        // Whoever calls it only a little less gets no further than the highest fee.
        await expect(pay(session, chain({ previewRedeem: (n) => (n === fee ? said : worth(n)) }))).rejects.toThrow(/price for one share looks wrong|which is too much for this amount/);
        expect(spies.prepareYieldWithdrawRelay).not.toHaveBeenCalled();
      }
    }
    expect([handed(), saved]).toEqual([[], []]);
  });
  it("is refused when the relayer changes who gets it", async () => {
    terms = [{ to: THIEF }];
    await expect(pay(account().session)).rejects.toThrow("another receiver than yours");
    await expect(pay(account().session, chain(), { to: USDT })).rejects.toThrow("Nothing was sent. Choose another address.");
    expect(handed()).toEqual([]);
  });
});

describe("when something goes wrong on the way", () => {
  const lost = () => (relay = async () => new Response("timeout", { status: 504 }));

  it("a lost answer is looked up by the note, not paid again", async () => {
    lost();
    listed = [row(toHex(3, { size: 32 }), toHex(4, { size: 32 }), toHex(5, { size: 32 })), row(TX, NOTE, MADE)];
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    const client = chain({ receipt: (hash) => (hash === TX ? receipt(e(20)) : null) });
    expect(await pay(session, client)).toEqual({ state: "done", txHash: TX, received: e(20) });
    expect(handed()).toHaveLength(1);
    await expect(pay(session, client, { repeats: saved[1] })).rejects.toThrow("may have gone through");
  });
  it("stays open while nothing is certain, and can be tried again", async () => {
    lost();
    const { session, note, spies } = account();
    expect((await pay(session)).state).toBe("open");
    const attempt = saved.at(-1)!;
    expect(attempt).toMatchObject({ outputs: [MADE] });
    const state = (client: PoolReader, a = attempt) => settleAttempt({ session, client, attempt: a });
    expect(await state(chain())).toBe("unspent");
    note.status = "SPENT";
    expect(await state(chain())).toBe("open");
    const known = { ...attempt, txHash: TX };
    expect(await state(chain({ receipt: () => receipt(e(20)) }), known)).toBe("done");
    // Nothing arrived, and it is on the public list, so nothing will.
    const elsewhere = chain({ receipt: () => receipt(e(20), THIEF) });
    expect(await state(elsewhere, known)).toBe("open");
    listed = [row(TX, NOTE, MADE)];
    expect(await state(elsewhere, known)).toBe("lost");
    expect(await state(chain(), known)).toBe("open");
    // Taken out in public instead, so it never can happen.
    note.status = "EXITED";
    expect(await state(chain())).toBe("lost");
    spies.discoverNotes.mockRejectedValueOnce(new Error("down"));
    expect(await state(chain())).toBe("open");

    note.status = "ACTIVE";
    const before = asked.length;
    expect((await pay(session, chain(), { repeats: attempt })).state).toBe("open");
    expect(asked.length).toBe(before + 2);
    // The first try may still land, and that would be this one landing too.
    expect(saved.at(-1)!.outputs).toEqual([MADE, MADE]);
  });
  it("another payment can take its place, but only with the same note, so that at most one of the two goes through", async () => {
    lost();
    let makes = MADE;
    const { session, note, notes, spies } = account({ makes: () => makes });
    expect((await pay(session)).state).toBe("open");
    const first = saved.at(-1)!;
    // Smaller, so it would be the first choice.
    notes.push({ ...note, commitment: toHex(8, { size: 32 }), value: String(e(30)) });
    makes = toHex(556, { size: 32 });
    expect((await pay(session, chain(), { repeats: first, to: THIEF, usdt: e(10) })).state).toBe("open");
    expect(spies.prepareYieldWithdrawRelay.mock.calls.map(([x]) => x.inputCommitments)).toEqual([[NOTE], [NOTE]]);
    const second = saved.at(-1)!;
    // When the first one lands after all, the second does not count as arrived.
    expect(second).toMatchObject({ to: THIEF, input: NOTE, outputs: [makes] });
    [note.status, listed] = ["SPENT", [row(TX, NOTE, MADE)]];
    const client = chain({ receipt: () => receipt(e(20)) });
    // The list can write a number into any row. In the right one the sums add up.
    expect(await settleAttempt({ session, client, attempt: second })).toBe("open");
    notes.push({ ...note, commitment: MADE, value: String(e(50) - listed[0]!.shares), status: "ACTIVE" });
    expect(await settleAttempt({ session, client, attempt: second })).toBe("lost");
    expect(await settleAttempt({ session, client, attempt: first })).toBe("done");
  });
  it("one that nothing came of leaves the earlier one written down, which may still go through", async () => {
    lost();
    const { session } = account();
    await pay(session);
    const first = saved.at(-1)!;
    const other = { repeats: first, to: THIEF };
    // Turned away, turned down by the pool three times, and never handed over.
    relay = async () => Response.json({ error: "Too many requests. Wait a minute." }, { status: 429 });
    await expect(pay(session, chain(), other)).rejects.toThrow("turned away");
    expect(saved.at(-1)).toEqual(first);
    relay = async () => new Response("reverted with 0xbc158616", { status: 400 });
    await expect(pay(session, chain(), other)).rejects.toThrow("turned away");
    expect(saved.at(-1)).toEqual(first);
    terms = [{ expires: -1 }];
    await expect(pay(session, chain(), other)).rejects.toThrow("nothing was sent");
    expect(saved.at(-1)).toEqual(first);
  });
  it("says nothing about a payment that was refused only after its first try got no answer, for that one may have gone through", async () => {
    const answers = [
      () => Response.json({ error: "Too many requests. Wait a minute." }, { status: 429 }),
      () => new Response("reverted with 0xbc158616", { status: 400 }),
      // By then the offer has run out, and the SDK sends nothing more.
      () => (terms[0]!.expires = -1, vi.setSystemTime(Date.now() + 180_000), Promise.reject(new TypeError("fetch failed"))),
    ];
    for (const second of answers) {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
      terms = [{}];
      let tries = 0;
      relay = async () => (++tries === 1 ? Promise.reject(new TypeError("fetch failed")) : second());
      const { session, note } = account();
      const paid = await pay(session);
      expect(paid).toMatchObject({ state: "open", attempt: { outputs: [MADE] } });
      expect(saved.at(-1)).toMatchObject({ outputs: [MADE] });
      expect(saved.at(-1)!.turnedAway).toBeUndefined();
      expect(tries).toBe(2);
      // It went through, and the page finds it.
      note.status = "SPENT";
      listed = [row(TX, NOTE, MADE)];
      expect(await settleAttempt({ session, client: chain({ receipt: () => receipt(e(20)) }), attempt: saved.at(-1)! })).toBe("done");
      listed = [];
    }
  });
  it("sends the same proof up to four times while the line is broken, and takes the first answer", async () => {
    let tries = 0;
    relay = async () => (++tries < 4 ? Promise.reject(new TypeError("fetch failed")) : Response.json({ txHash: TX }));
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    expect(await pay(session, chain({ receipt: () => receipt(e(20)) }))).toMatchObject({ state: "done", txHash: TX });
    expect(new Set(handed().map((h) => JSON.stringify(h.body))).size).toBe(1);
    expect(tries).toBe(4);
    relay = async () => (tries++, Promise.reject(new TypeError("fetch failed")));
    tries = 0;
    expect((await pay(account().session)).state).toBe("open");
    expect(tries).toBe(4);
  });
  it("names the most that can go next, when the part that the last try spends is too small for this one", async () => {
    lost();
    const { session, notes, note } = account();
    await pay(session);
    notes.push({ ...note, commitment: toHex(8, { size: 32 }), value: String(e(400)) });
    // 50 shares are 50.3 USDT. One share stays behind, and the fee comes out of the rest.
    const most = "only the part of your money that it was to use can leave the pool next. That is enough for 49 USDT at most, so nothing was sent.";
    await expect(pay(session, chain(), { usdt: e(50), repeats: saved.at(-1)! })).rejects.toThrow(most);
    expect((await pay(session, chain(), { usdt: e(49), repeats: saved.at(-1)! })).state).toBe("open");
  });
  it("can be tried again when the fee has risen, although less than usual stays behind", async () => {
    lost();
    const { session } = account();
    const usdt = worth(e(48.9));
    await pay(session, chain(), { usdt });
    terms = [{ fee: e(0.2) }];
    expect((await pay(session, chain(), { usdt, repeats: saved.at(-1)! })).state).toBe("open");
    expect(handed()).toHaveLength(2);
  });
  describe("is proven once more, with the same note, when the pool's list of approved deposits has changed under it", () => {
    /** The pool takes the second proof. By then a smaller note is there, which would do as well. */
    function twice() {
      let proofs = 0;
      const all = account({ spend: (n) => (++proofs === 2 ? (n.status = "SPENT") : all.notes.push({ ...all.note, commitment: toHex(8, { size: 32 }), value: String(e(30)) })) });
      return { ...all, proofs: () => proofs };
    }
    const check = async ({ session, spies }: ReturnType<typeof twice>, client: PoolReader) => {
      expect(await pay(session, client)).toEqual({ state: "done", txHash: TX, received: e(20) });
      expect(spies.prepareYieldWithdrawRelay.mock.calls.map(([x]) => x.inputCommitments)).toEqual([[NOTE], [NOTE]]);
      // Whichever of the two lands, it is known again.
      expect(saved.findLast((a) => a?.outputs)!.outputs).toEqual([MADE, MADE]);
      expect(saved.at(-1)).toBeNull();
    };
    it("the relayer turns it down", async () => {
      const it = twice();
      relay = async () => (it.proofs() > 1 ? Response.json({ txHash: TX }) : Response.json({ message: 'PoolVault transact failed: The contract function "transact" reverted (PoolVault_InvalidASPRoot).', error: "Bad Request", statusCode: 400 }, { status: 400 }));
      await check(it, chain({ receipt: () => receipt(e(20)) }));
    });
    it("the pool itself turns it down", async () => {
      const it = twice();
      const first = toHex(98, { size: 32 });
      relay = async () => Response.json({ txHash: it.proofs() > 1 ? TX : first });
      await check(it, chain({ receipt: (hash) => (hash === first ? { status: "reverted", logs: [] } : receipt(e(20))) }));
    });
    it("the pool turns it down every time: it stays written down, for the relayer still has the proof, with a mark that it has failed", async () => {
      const { session, note, spies } = account();
      const client = chain({ receipt: () => ({ status: "reverted", logs: [] }) });
      const paid = await pay(session, client);
      expect(spies.prepareYieldWithdrawRelay).toHaveBeenCalledTimes(3);
      const failed = { to: SMALL, input: NOTE, outputs: [MADE, MADE, MADE], txHash: TX, failed: true };
      expect(paid).toMatchObject({ state: "open", attempt: failed });
      expect(saved.at(-1)).toMatchObject(failed);
      // The next try is a new one, and is under way as long as nobody has seen it fail as well. When it never leaves this device, the old one stands there as before.
      const repeats = saved.at(-1)!;
      await expect(pay(account({ prove: () => { throw new Error("out of memory"); } }).session, client, { repeats })).rejects.toThrow("out of memory");
      expect(saved.at(-1)).toEqual(repeats);
      const next = await pay(session, chain(), { repeats });
      expect(next).toMatchObject({ state: "open", attempt: { input: NOTE, outputs: [MADE, MADE, MADE, MADE] } });
      expect(saved.at(-1)).not.toHaveProperty("failed");
      // It arrives after all.
      [note.status, listed] = ["SPENT", [row(TX, NOTE, MADE)]];
      expect(await settleAttempt({ session, client: chain({ receipt: () => receipt(e(20)) }), attempt: repeats })).toBe("done");
    });
    it("nobody can say yet whether the last one has failed: then it has no such mark", async () => {
      let rounds = 0;
      relay = async () => (rounds++, Response.json({ txHash: toHex(90 + rounds, { size: 32 }) }));
      const client = chain({ receipt: (hash) => (hash === toHex(93, { size: 32 }) ? null : { status: "reverted", logs: [] }) });
      expect(await pay(account().session, client)).toMatchObject({ state: "open", attempt: { txHash: toHex(93, { size: 32 }) } });
      expect(rounds).toBe(3);
      expect(saved.at(-1)).not.toHaveProperty("failed");
    });
    it.each(["REJECTED", "PENDING"])("and its deposit is no longer approved (%s): the money has gone nowhere", async (status) => {
      const { note, session } = account();
      relay = async () => {
        note.status = status;
        return new Response("reverted with 0xbc158616", { status: 400 });
      };
      await expect(pay(session)).rejects.toThrow("0xbow no longer approves the deposit that your last try was to come from, so it was turned away and nothing was sent. Your money is still in the pool.");
      expect(saved.at(-1)).toMatchObject({ turnedAway: true });
    });
    it("but not for ever", async () => {
      const { session, spies } = account();
      relay = async () => new Response("reverted with 0xbc158616", { status: 400 });
      await expect(pay(session)).rejects.toThrow("turned away, so nothing was sent");
      expect(spies.prepareYieldWithdrawRelay).toHaveBeenCalledTimes(3);
      expect(saved.at(-1)).toMatchObject({ outputs: [MADE, MADE, MADE], turnedAway: true });
    });
  });
  describe("a payment that somebody turns away unread, like our own server when too many ask at once", () => {
    const AWAY = "The payment was turned away, so nothing was sent. Your money is still in the pool. Try again in a minute.";
    const away = (status: number, error = "Too many requests. Wait a minute.") => (relay = async () => Response.json({ error }, { status }));
    const OTHER = toHex(8, { size: 32 });

    it("is called that at once, and stays written down, because its proof has left the device", async () => {
      for (const status of [403, 413, 429]) {
        away(status);
        const { session } = account();
        // Without any waiting: the clock of this test stands still.
        await expect(payOut({ session, client: chain(), relayer, to: SMALL, usdt: e(20), gas: false, save })).rejects.toThrow(AWAY);
        expect(saved.at(-1)).toMatchObject({ to: SMALL, input: NOTE, outputs: [MADE], turnedAway: true });
      }
      // Nobody can say what became of one that was read. Here it is the relayer that was turned away, by somebody else.
      for (const status of [400, 500, 502]) {
        away(status, "HTTP 429: Too Many Requests");
        expect((await pay(account().session)).state).toBe("open");
        expect(saved.at(-1)).not.toHaveProperty("turnedAway");
      }
    });
    it("says so once that is written down, or when it cannot be: the next one has to know which note to spend", async () => {
      away(429);
      const slowly = async (a: Attempt | null) => {
        await new Promise((r) => setTimeout(r, 2_000));
        saved.push(a);
      };
      await expect(pay(account().session, chain(), { save: slowly })).rejects.toThrow(AWAY);
      expect(saved.at(-1)).toMatchObject({ outputs: [MADE], turnedAway: true });
      const full = async (a: Attempt | null) => {
        if (a?.turnedAway) throw new Error("This browser could not save");
        saved.push(a);
      };
      await expect(pay(account().session, chain(), { save: full })).rejects.toThrow(AWAY);
      expect(saved.at(-1)).not.toHaveProperty("turnedAway");
    });
    it("lets any other payment go next, but only with the same note, so that at most one of the two goes through", async () => {
      away(429);
      const { session, note, notes, spies } = account({ spend: (n) => spies.prepareYieldWithdrawRelay.mock.calls.length > 1 && (n.status = "SPENT") });
      await expect(pay(session)).rejects.toThrow(AWAY);
      const repeats = saved.at(-1)!;
      relay = async () => Response.json({ txHash: TX });
      // Smaller, so it would be the first choice. The larger one would be the only choice.
      notes.push({ ...note, commitment: OTHER, value: String(e(30)) }, { ...note, commitment: toHex(9, { size: 32 }), value: String(e(500)) });
      // The note has 50 shares. Whoever takes nearly all of them names the owner, so the second sum is too much as well.
      for (const usdt of [e(100), worth(e(49.5))]) await expect(pay(session, chain(), { repeats, to: THIEF, usdt })).rejects.toThrow("USDT at most, so nothing was sent");
      expect(await pay(session, chain({ receipt: () => receipt(e(10), THIEF) }), { repeats, to: THIEF, usdt: e(10), home: true })).toEqual({ state: "done", txHash: TX, received: e(10) });
      expect(spies.prepareYieldWithdrawRelay.mock.calls.map(([x]) => x.inputCommitments)).toEqual([[NOTE], [NOTE]]);
      // What the first one would have made belongs to another side than this one.
      expect(saved.at(-2)).toMatchObject({ to: THIEF, home: true, outputs: [MADE] });
      expect(saved.at(-2)).not.toHaveProperty("turnedAway");
    });
    it("settles nothing about an earlier one that is still open", async () => {
      lost();
      const { session } = account();
      await pay(session);
      away(429);
      await expect(pay(session, chain(), { repeats: saved.at(-1)! })).rejects.toThrow(AWAY);
      expect(saved.at(-1)).toMatchObject({ outputs: [MADE, MADE] });
      expect(saved.at(-1)).not.toHaveProperty("turnedAway");
    });
    it("and terms that are turned away are no word of the relayer", async () => {
      terms = [{ refused: 429 }];
      await expect(pay(account().session)).rejects.toThrow(AWAY);
      terms = [{ refused: 500 }];
      await expect(pay(account().session)).rejects.toThrow("The relayer made no offer.");
      expect(saved).toEqual([]);
      // The pool never takes the first proof any more, and there are no terms for a second.
      terms = [{}, { refused: 429 }];
      relay = async () => new Response("reverted with 0xbc158616", { status: 400 });
      await expect(pay(account().session)).rejects.toThrow(AWAY);
      expect(saved.at(-1)).toMatchObject({ outputs: [MADE], turnedAway: true });
    });
  });
  it("one that never left this device binds nobody: any other payment may go next", async () => {
    const { session, spies } = account({ spend: (n) => (n.status = "SPENT") });
    const never: Attempt = { to: SMALL, usdt: String(e(20)), shares: String(e(20)), input: toHex(44, { size: 32 }), at: 1 };
    relay = async () => Response.json({ txHash: TX });
    expect(await pay(session, chain({ receipt: () => receipt(e(10), THIEF) }), { repeats: never, to: THIEF, usdt: e(10) })).toMatchObject({ state: "done" });
    // Nor does its note.
    expect(spies.prepareYieldWithdrawRelay.mock.calls.map(([x]) => x.inputCommitments)).toEqual([[NOTE]]);
    // It is taken off the shelf first: a payment with another note is not written over it.
    expect(saved.slice(0, 2)).toEqual([null, expect.objectContaining({ to: THIEF, input: NOTE })]);
  });
  it("nor is it an earlier try, when the same one is turned away after it", async () => {
    const never: Attempt = { to: SMALL, usdt: String(e(20)), shares: String(e(20)), input: NOTE, at: 1 };
    relay = async () => Response.json({ error: "Too many requests. Wait a minute." }, { status: 429 });
    await expect(pay(account().session, chain(), { repeats: never })).rejects.toThrow("The payment was turned away, so nothing was sent.");
    expect(saved.at(-1)).toMatchObject({ outputs: [MADE], turnedAway: true });
  });
  it("an error before the hand-over leaves nothing open, but keeps an older open try", async () => {
    const { session } = account({ prove: () => { throw new Error("out of memory"); } });
    await expect(pay(session)).rejects.toThrow("out of memory");
    expect(saved.at(-1)).toBeNull();
    const older: Attempt = { ...saved[0]!, outputs: [toHex(44, { size: 32 })] };
    await expect(pay(session, chain(), { repeats: older })).rejects.toThrow("out of memory");
    expect(saved.at(-1)).toBe(older);
    expect(handed()).toEqual([]);
  });
  it("is not made when the screen it was pressed on is out of date, which shows in the newest list only", async () => {
    let refreshed = 0;
    const { session } = account();
    const s = session as { discoverNotes: () => Promise<unknown> };
    const discover = s.discoverNotes.bind(s);
    s.discoverNotes = () => (refreshed++, discover());
    const still = vi.fn(async () => {
      expect(refreshed).toBe(1);
      throw new Error("Look at your balances.");
    });
    await expect(pay(session, chain(), { still })).rejects.toThrow("Look at your balances.");
    expect([saved, handed()]).toEqual([[], []]);
    // The same note as before can pay only once, so that one may always be tried again.
    const older: Attempt = { to: SMALL, usdt: String(e(20)), shares: String(sharesOf(e(20)) + FEE), input: NOTE, at: 1, outputs: [toHex(44, { size: 32 })] };
    still.mockClear();
    await pay(session, chain(), { still, repeats: older });
    expect(still).not.toHaveBeenCalled();
  });
  it("is not made on such a screen either when the last try was turned away: another device may have paid the same sum from another deposit", async () => {
    const { session } = account();
    const turned: Attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [toHex(44, { size: 32 })], turnedAway: true };
    const still = vi.fn(async () => Promise.reject(new Error("Look at your balances.")));
    await expect(pay(session, chain(), { still, repeats: turned })).rejects.toThrow("Look at your balances.");
    expect([saved, handed()]).toEqual([[], []]);
  });
  it("is not handed over while the pool is paused, and says what still works", async () => {
    const { session, spies } = account();
    const said = "The pool is paused: until those who run it open it again, it takes no money and makes no payment. Only the way out in public still works. Nothing was sent. Your money is still in the pool.";
    await expect(pay(session, chain({ paused: () => true }))).rejects.toThrow(said);
    // An open one stays written down.
    const older: Attempt = { to: SMALL, usdt: String(e(20)), shares: "1", input: NOTE, at: 1, outputs: [MADE] };
    await expect(pay(session, chain({ paused: () => true }), { repeats: older })).rejects.toThrow(said);
    expect([spies.prepareYieldWithdrawRelay.mock.calls, asked, saved]).toEqual([[], [], []]);
    // Whoever cannot say so stops nobody.
    await pay(session, chain({ paused: () => { throw new Error("no answer"); } }));
    expect(handed()).toHaveLength(1);
  });
  it("still works after a loss at Aave, when a share is worth a little less than 1 USDT", async () => {
    const [lost, sharesFor] = [(n: bigint) => (n * 989n) / 1000n, (n: bigint) => (n * 1000n) / 989n];
    const { session } = account({ pays: e(20), spend: (n) => (n.status = "SPENT") });
    expect(await pay(session, chain({ previewRedeem: lost, previewDeposit: sharesFor, receipt: () => receipt(e(20)) }))).toMatchObject({ state: "done" });
    // Far below that somebody is lying, or the fee could be a multiple of what it is called.
    await expect(pay(account().session, chain({ previewRedeem: (n) => (n * 80n) / 100n, previewDeposit: (n) => (n * 100n) / 80n }))).rejects.toThrow("price for one share looks wrong");
  });
  it("an open one stays written down until the one that takes its place is on its way, even when nothing more can be saved", async () => {
    lost();
    const { session } = account();
    await pay(session);
    const older = saved.at(-1)!;
    let room = 1;
    const kept: (Attempt | null)[] = [older];
    const full = async (a: Attempt | null) => {
      if (room-- <= 0) throw new Error("This browser could not save");
      kept.push(a);
    };
    // The page may close at any moment, or the disk may be full from here on.
    const other = { repeats: older, to: THIEF, usdt: e(10) };
    await expect(pay(account({ prove: () => { throw new Error("out of memory"); } }).session, chain(), { ...other, save: full })).rejects.toThrow("out of memory");
    for (const a of kept) expect(a).toBe(older);
    room = 0;
    await expect(pay(account().session, chain(), { ...other, save: full })).rejects.toThrow("could not save");
    expect(kept.at(-1)).toBe(older);
    expect(handed()).toHaveLength(1);
  });
  it("takes new terms when the old ones ran out during the proof", async () => {
    let slow = 1;
    const { session } = account({ spend: (n) => slow < 0 && (n.status = "SPENT"), prove: () => void (slow-- > 0 && vi.setSystemTime(Date.now() + 130_000)) });
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    expect(await pay(session, chain({ receipt: () => receipt(e(20)) }))).toMatchObject({ state: "done" });
    expect(quotes()).toHaveLength(2);
    expect(handed()).toHaveLength(1);
  });
  it.each([["a refill", {}], ["money home", { home: true }]])("asks nothing more of its own while the relayer's terms run, so that a slow connection does not use them up: %s", async (_, more) => {
    lost();
    const events: string[] = [];
    const { session, spies } = account({ prove: () => void events.push("proof") });
    spies.discoverNotes.mockImplementation(async () => void events.push("list"));
    const client = chain();
    for (const name of ["readContract", "getBlock", "getTransactionReceipt"] as const) {
      const ask = client[name] as (...a: any[]) => any;
      client[name] = ((...a: any[]) => (events.push(name), ask(...a))) as never;
    }
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, i: RequestInit) => {
      const said = await answer(url, i);
      if (url.includes("/quote/")) events.push("terms");
      return said;
    });
    const still = async () => void events.push("still");
    await pay(session, client, { still, ...more });
    // The same payment once more, and one that takes its place.
    for (const o of [{}, { usdt: e(10) }]) await pay(session, client, { still, ...more, ...o, repeats: saved.findLast((a) => a?.outputs)! });
    const terms = events.flatMap((what, i) => (what === "terms" ? [i] : []));
    expect(terms.map((i) => events[i + 1])).toEqual(["proof", "proof", "proof"]);
    expect(events.slice(0, terms[0])).toEqual(expect.arrayContaining(["getBlock", "list", "still", "readContract"]));
    expect(events.slice(0, terms[0]).indexOf("still")).toBeGreaterThan(events.indexOf("list"));
  });
  it("gives up after three rounds, and names the clock only when the terms were short from the beginning", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const { session } = account({ prove: () => void vi.setSystemTime(Date.now() + 130_000) });
    await expect(pay(session)).rejects.toThrow("The proof took longer than the relayer waits, so nothing was sent. Your money is still in the pool. Your connection or your device may be too slow for it. Try again, or use a faster one.");
    expect(quotes()).toHaveLength(3);
    terms = [{ expires: Date.now() - 1 }];
    await expect(pay(account().session)).rejects.toThrow("The relayer's offer ran out before the proof was ready, so nothing was sent. Your money is still in the pool. Your connection may be too slow, or your device's clock may be wrong. Check both, then try again.");
    expect(handed()).toEqual([]);
    expect(saved.at(-1)).toBeNull();
  });
  it("is lost when another device spent the money for something else, and nobody is asked for what", async () => {
    lost();
    const { session, note, notes } = account();
    await pay(session);
    const attempt = saved.at(-1)!;
    note.status = "SPENT";
    notes.push({ ...note, commitment: toHex(777, { size: 32 }), value: String(e(50) - sharesOf(e(20)) - FEE), status: "ACTIVE" });
    const looked = vi.fn(() => null);
    const then = now();
    /** How long ago the other one was made, by the chain's own clock. */
    const state = (ago = 90) => settleAttempt({ session, client: chain({ receipt: looked, time: () => then + BigInt(ago) }), attempt });
    expect(await state()).toBe("open");
    listed = [row(TX, NOTE, toHex(777, { size: 32 }), { time: Number(then) })];
    // Not while the chain could still change its mind.
    expect(await state(5)).toBe("open");
    expect(await state(90)).toBe("lost");
    expect(looked).not.toHaveBeenCalled();
  });
  it("believes in no transaction that does not carry the number of its own note, whoever names it", async () => {
    lost();
    const { session, note } = account();
    await pay(session);
    note.status = "SPENT";
    const attempt = { ...saved.at(-1)!, txHash: TX };
    listed = [row(TX, NOTE, MADE)];
    const state = (spent: Hex) => settleAttempt({ session, client: chain({ receipt: () => receipt(e(20), SMALL, MADE, 5n, spent) }), attempt });
    expect(await state(toHex(6, { size: 32 }))).toBe("open");
    expect(await state(NOTE)).toBe("done");
  });
  it("looks at the note again right before the proof", async () => {
    const { session, spies, note } = account();
    spies.discoverNotes.mockImplementation(async () => void (note.status = "SPENT"));
    await expect(pay(session)).rejects.toThrow("Not enough approved money");
    spies.discoverNotes.mockRejectedValue(new Error("HTTP request failed."));
    await expect(pay(session)).rejects.toThrow("could not be read, so nothing was sent");
    expect(saved).toEqual([]);
    expect(spies.prepareYieldWithdrawRelay).not.toHaveBeenCalled();
  });
  it("does not hand over what it could not write down", async () => {
    const { session } = account();
    const full = (a: Attempt | null) => {
      if (a?.outputs) throw new Error("This browser could not save");
      saved.push(a);
    };
    await expect(pay(session, chain(), { save: full })).rejects.toThrow("could not save");
    expect(handed()).toEqual([]);
    expect(saved.at(-1)).toBeNull();
  });
  it("waits until it is written down, however long that takes", async () => {
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    let known: number | null = null;
    const slowly = async (a: Attempt | null) => {
      await new Promise((r) => setTimeout(r, 2_000));
      if (a?.outputs) known ??= handed().length;
      saved.push(a);
    };
    expect(await pay(session, chain({ receipt: () => receipt(e(20)) }), { save: slowly })).toMatchObject({ state: "done" });
    expect(known).toBe(0);
    expect(handed()).toHaveLength(1);
  });
  it("follows a payment that was handed over also when the browser can write nothing down any more", async () => {
    const { session } = account({ spend: (n) => (n.status = "SPENT") });
    const full = async (a: Attempt | null) => {
      if (handed().length) throw new Error("This browser could not save");
      saved.push(a);
    };
    expect(await pay(session, chain({ receipt: () => receipt(e(20)) }), { save: full })).toEqual({ state: "done", txHash: TX, received: e(20) });
    // What it wrote before is enough to find it again.
    expect(saved.at(-1)!.outputs).toEqual([MADE]);
  });
  it("says until when, when our own server answers no more today", async () => {
    const no = new HttpRequestError({ url: "https://node.test", status: 429, details: JSON.stringify({ error: "Your network has asked BNB Chain too often today. Try again tomorrow." }) });
    await expect(pay(account().session, chain({ time: () => { throw no; } }))).rejects.toThrow("Your network has asked BNB Chain too often today. Try again tomorrow. Nothing was sent. Your money is still in the pool.");
  });
  it("asks nobody anything while the device's clock is wrong", async () => {
    await expect(pay(account().session, chain({ time: () => now() - 86_400n }))).rejects.toThrow("Your device's clock and BNB Chain's differ by about 1440 minutes, so nothing was sent.");
    expect(asked).toEqual([]);
  });
});

describe("the relayer's terms", () => {
  const said = (r: object = {}, c: object = {}) => {
    const data = encodeAbiParameters(PAYOUT_ROUTING_ABI, [{ recipient: SMALL, feeRecipient: THIEF, feeAmount: 3n, nativeGas: 0n, ...r }] as never);
    return { feeAmount: "3", feeCommitment: { data, asset: PP_USDT, amountSent: "103", amountReceived: "100", feeAmount: "3", expiration: 1, signedRelayerCommitment: "0x", ...c } } as never;
  };
  it("are taken only when they are what we asked for", () => {
    const want = { to: SMALL, net: 100n, gas: false };
    // The fee may go to any address, because 0xbow uses more than one. How much it may be is checked elsewhere.
    expect(checkPayout(said(), want)).toMatchObject({ fee: 3n, shares: 103n });
    expect(() => checkPayout(said({ nativeGas: 3n * 10n ** 13n }), { ...want, gas: true })).not.toThrow();
    for (const nativeGas of [0n, 10n ** 14n + 1n]) expect(() => checkPayout(said({ nativeGas }), { ...want, gas: true })).toThrow("another amount of BNB");
    for (const [q, why] of [[said({ recipient: THIEF }), "another receiver"], [said({ nativeGas: 1n }), "extra steps"], [said({ feeAmount: 4n }), "different fees"], [said({ feeRecipient: zeroAddress }), "different fees"], [said({}, { asset: USDT }), "another amount"], [said({}, { amountSent: "104" }), "another amount"], [said({}, { amountReceived: "99" }), "another amount"], [null, "parts missing"]] as const)
      expect(() => checkPayout(q, want)).toThrow(why);
  });
});

describe("which note pays", () => {
  const of = (...values: number[]) => {
    const { session, notes, note } = account();
    notes.splice(0, 1, ...values.map((v, i) => ({ ...note, commitment: toHex(i + 1, { size: 32 }), value: String(e(v)) })));
    return session;
  };
  it("is the smallest that covers it, and never two together", async () => {
    expect(await pickNote(of(50, 0, 30, 25), e(26))).toBe(toHex(3, { size: 32 }));
    await expect(pickNote(of(20, 20), e(30))).rejects.toThrow("Not enough approved money");
  });
  it("keeps a little, because a payment that takes a deposit whole names whoever made it", async () => {
    expect(worth(LEFT_IN)).toBeGreaterThanOrEqual(e(1));
    expect(await pickNote(of(20, 50), e(20) - LEFT_IN)).toBe(toHex(1, { size: 32 }));
    expect(await pickNote(of(20, 50), e(20) - LEFT_IN + 1n)).toBe(toHex(2, { size: 32 }));
    await expect(pickNote(of(20), e(20) - LEFT_IN + 1n)).rejects.toThrow("Not enough approved money");
    expect(mostOut([{ shares: e(5) }, { shares: e(20) }])).toBe(e(20) - LEFT_IN);
    expect([mostOut([]), mostOut([{ shares: e(0.5) }])]).toEqual([0n, 0n]);
  });
});

describe("all payments of this account", () => {
  const TX2 = toHex(98, { size: 32 });
  const LAST = toHex(556, { size: 32 });
  const others = [row(toHex(3, { size: 32 }), toHex(4, { size: 32 }), toHex(5, { size: 32 })), row(toHex(6, { size: 32 }), toHex(8, { size: 32 }), toHex(9, { size: 32 }), { asset: USDT })];
  /** NOTE paid the small wallet, and what it left over paid somebody else. */
  const history = () => {
    const { session, notes, note } = account();
    Object.assign(note, { status: "SPENT", txHash: toHex(1, { size: 32 }) });
    const left = e(50) - sharesOf(e(20)) - FEE;
    notes.push({ ...note, commitment: MADE, txHash: TX, createdAtBlock: "0x2", value: String(left) }, { ...note, commitment: LAST, txHash: TX2, createdAtBlock: "0x929", value: String(left - 7n), status: "ACTIVE" });
    listed = [others[0]!, row(TX2, MADE, LAST, { time: 2345, shares: 7n }), row(TX, NOTE, MADE), others[1]!];
    const looked: Hex[] = [];
    const client = chain({ receipt: (hash) => (looked.push(hash), hash === TX ? receipt(e(20)) : receipt(e(10), THIEF, LAST, 9n, MADE)) });
    const got = new Map<Hex, Payee>([[TX, { to: SMALL, usdt: e(20) }], [TX2, { to: THIEF, usdt: e(10) }]]);
    const ask = vi.fn(async (hashes: readonly Hex[]) => hashes.map((h) => got.get(h) ?? null));
    return { session, notes, client, looked, got, ask };
  };
  it("finds each in the public list, who got it and how much, and asks nobody about one of them", async () => {
    const h = history();
    expect(await payments(h.session, h.client, h.ask)).toEqual([{ time: 1234, shares: sharesOf(e(20)) + FEE, to: SMALL, usdt: e(20), hash: TX, spent: [NOTE] }, { time: 2345, shares: 7n, to: THIEF, usdt: e(10), hash: TX2, spent: [MADE] }]);
    expect(h.looked).toEqual([]);
    // It names everybody's payments out of this kind of money, in the list's own order.
    expect(h.ask.mock.calls).toEqual([[[others[0]!.hash, TX2, TX]]]);
  });
  it("does not ask again for what it knows: the newest payment in the list would be a hint at whose it is", async () => {
    const h = history();
    const known = new Map<Hex, Payee>();
    const first = await payments(h.session, h.client, h.ask, known);
    // Nobody could say who got the first one, and it is not this person's.
    expect([...known.keys()]).toEqual([TX2, TX]);
    expect(await payments(h.session, h.client, h.ask, known)).toEqual(first);
    expect(h.ask).toHaveBeenCalledOnce();
    known.delete(TX2);
    await payments(h.session, h.client, h.ask, known);
    expect(h.ask.mock.calls[1]).toEqual(h.ask.mock.calls[0]);
  });
  it("reads one that is newer than the list from its own transaction, and never the deposit's, which the public knows by the refill wallet", async () => {
    const h = history();
    listed = [row(TX, NOTE, MADE)];
    // The change it left behind says when that was.
    expect((await payments(h.session, h.client, h.ask))[1]).toEqual({ time: 0x929, shares: sharesOf(e(20)) + FEE, to: THIEF, usdt: e(10), hash: TX2, spent: [MADE] });
    expect(h.looked).toEqual([TX2]);
    listed = [];
    await payments(h.session, h.client, h.ask);
    expect(h.looked).not.toContain(toHex(1, { size: 32 }));
  });
  it("asks nothing for somebody who has paid nothing yet", async () => {
    const { session } = account();
    listed = others;
    const ask = vi.fn();
    expect(await payments(session, chain(), ask)).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });
  it("knows a move inside the pool, which another app with the same keys can make, for one that pays nobody", async () => {
    const h = history();
    // The pool writes such a one down without an asset, and nobody could say who got it.
    listed[1] = row(TX2, MADE, LAST, { time: 2345, shares: 0n, asset: zeroAddress });
    h.got.delete(TX2);
    expect(await payments(h.session, h.client, h.ask)).toMatchObject([{ to: SMALL }, { to: null, usdt: 0n, shares: 0n, hash: TX2 }]);
    expect(h.ask.mock.calls).toEqual([[[others[0]!.hash, TX]]]);
  });
  it("throws rather than leave one out", async () => {
    const h = history();
    const full = listed;
    const all = () => payments(h.session, chain(), h.ask);
    h.got.delete(TX);
    await expect(all()).rejects.toThrow("could not be read in full");
    h.ask.mockRejectedValueOnce(new Error("down"));
    await expect(all()).rejects.toThrow("could not be read in full");
    h.got.set(TX, { to: SMALL, usdt: e(20) });
    expect(await all()).toHaveLength(2);
    listed = [row(TX, NOTE, MADE)];
    await expect(all()).rejects.toThrow("could not be read in full");
    // One note stands in the row of another payment, so the sums do not add up.
    for (const shares of [6n, 8n]) {
      listed = full.map((r) => (r.hash === TX2 ? { ...r, shares } : r));
      await expect(all()).rejects.toThrow("could not be read in full");
    }
    listed = full;
    h.notes.pop();
    await expect(all()).rejects.toThrow("could not be read in full");
  });
});

it("tells from the list alone, and asks nobody, whether it bears out that every spent note was spent by this account", async () => {
  const { session, notes, note } = account();
  expect(await bearsOut(session)).toBe(true);
  Object.assign(note, { status: "SPENT" });
  const left = e(50) - sharesOf(e(20)) - FEE;
  notes.push({ ...note, commitment: MADE, value: String(left), status: "EXITED" });
  listed = [row(TX, NOTE, MADE)];
  expect(await bearsOut(session)).toBe(true);
  // Its number stands in the row of somebody else.
  listed = [row(TX, NOTE, toHex(5, { size: 32 }))];
  expect(await bearsOut(session)).toBe(false);
  // Or nowhere.
  listed = [];
  expect(await bearsOut(session)).toBe(false);
});

it("refuses receivers nobody can take money out of", () => {
  for (const a of [zeroAddress, "0x0000000000000000000000000000000000001000", "0x000000000000000000000000000000000000dEaD", USDT, PP_USDT, PP_USDT_ROUTER, POOL.poolVault, POOL.relaySwaps, POOL.relay.toLowerCase(), "0xcA11bde05977b3631167028862bE2a173976CA11"] as Address[]) expect(() => assertReceiver(a)).toThrow("Nothing was sent");
  expect(() => assertReceiver(SMALL)).not.toThrow();
});

describe("the terms and the wait", () => {
  it("lets an offer count for two minutes at most, however long the relayer says it does: our own server lets nothing older through", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    terms = [{ expires: Date.now() + 3_600_000 }];
    const mine = account({ prove: () => void vi.setSystemTime(Date.now() + 125_000) });
    const p = settled(payOut({ session: mine.session, client: chain(), relayer, to: SMALL, usdt: e(20), gas: false, save }));
    await expect(p).rejects.toThrow("so nothing was sent");
    expect(handed()).toEqual([]);
    expect(saved.at(-1)).toBeNull();
  });
  it("waits half a minute for BNB Chain before it calls a payment open", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const began = Date.now();
    const { note, session } = account();
    const p = payOut({ session, client: chain({ receipt: () => receipt(e(20)) }), relayer, to: SMALL, usdt: e(20), gas: false, save });
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(handed()).toHaveLength(1);
    // The transaction's number is kept before the wait: a reload finds it by that.
    expect(saved.at(-1)).toMatchObject({ txHash: TX, outputs: [MADE] });
    note.status = "SPENT";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toMatchObject({ state: "done", txHash: TX });
    expect(Date.now() - began).toBeLessThan(31_000);
  });
  it("takes no offer in which a part is missing", () => {
    const want = { to: SMALL, net: 100n, gas: false };
    const good = { feeAmount: "5", feeCommitment: { data: encodeAbiParameters(PAYOUT_ROUTING_ABI, [{ recipient: SMALL, feeRecipient: RELAYER_ADDRESS, feeAmount: 5n, nativeGas: 0n }] as never), asset: PP_USDT, amountSent: "105", amountReceived: "100", feeAmount: "5", expiration: 5, signedRelayerCommitment: "0x1" } };
    expect(checkPayout(good as never, want)).toMatchObject({ shares: 105n, fee: 5n });
    for (const key of ["data", "expiration", "signedRelayerCommitment"]) expect(() => checkPayout({ ...good, feeCommitment: { ...good.feeCommitment, [key]: undefined } } as never, want), key).toThrow("parts missing");
    for (const data of ["0x0", "0x", "terms"]) expect(() => checkPayout({ ...good, feeCommitment: { ...good.feeCommitment, data } } as never, want), data).toThrow("parts missing");
    expect(() => checkPayout({ ...good, feeAmount: "4" } as never, want)).toThrow("two different fees");
    expect(() => checkPayout({ ...good, feeCommitment: { ...good.feeCommitment, feeAmount: "4" } } as never, want)).toThrow("two different fees");
  });
});
