/**
 * The whole way on a fork of BNB Chain with the production code: a plain payment
 * from a big wallet, a deposit, refills to a wallet that never did anything, the
 * way home, and the way out when nobody else answers. Contracts, proofs and the
 * relayer's signed quotes are real. The rest is played by the test, as
 * support/fork-pool.ts says: the pool's approval, the relayer's own transaction,
 * and what its index and a node with full history would know of the fork.
 * Everything that anybody is told on the way is written down and read afterwards.
 */
import { appendFileSync } from "node:fs";
import { format } from "node:util";
import { PP_ROUTER_DEPOSIT_ABI, PP_ROUTER_WITHDRAW_ABI } from "@0xbow/privacy-pools-v2-sdk";
import { decodeFunctionData, formatEther, formatGwei, getAbiItem, numberToHex, parseAbi, parseEther, parseEventLogs, toEventSelector, toFunctionSelector } from "viem";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { poolAbi } from "../src/core/abi.ts";
import { KEYSTORE_START_BLOCK, POOL, PP_USDT, PP_USDT_ROUTER } from "../src/core/config.ts";
import type { Keeper } from "../src/core/keeper.ts";
import { openKeys } from "../src/core/pool.ts";
import { fetchPublicRecord } from "../src/core/record.ts";
import { accountOf } from "../src/core/words.ts";
import marks from "./fixtures/marks.json" with { type: "json" };
import { leaks } from "./support/hidden.ts";
import { world } from "./support/world.ts";

/** What it cost and how long it took, past the test runner that hides it. */
const say = (line: string) => appendFileSync(process.env.SAY ?? "/dev/null", `${line}\n`);
const LIST = "/ours/payouts ";
const SPENT = toFunctionSelector("spentNullifiers(uint256)").slice(2);
const TREE = toEventSelector("LeavesInserted(uint256[],uint256,uint256)");
/** The first block of each list of the pool's events that our server was asked for. The pool's tree is left out: this page goes on there from where it was. */
const starts = () => w.fork.heard.ours.filter((q) => q.includes('"eth_getlogs"') && q.includes(POOL.poolVault.toLowerCase()) && !q.includes(TREE)).map((q) => BigInt(JSON.parse(q.slice(q.indexOf("{"))).params[0].fromblock));
/** Which of these numbers and addresses somebody has heard. */
const told = (who: keyof typeof w.fork.heard, what: string[], from = 0) => what.filter((x) => w.fork.heard[who].slice(from).some((q) => !q.startsWith(LIST) && q.includes(x)));
const bare = (x: string | bigint) => (typeof x === "bigint" ? [x.toString(16), x.toString()] : [x.replace(/^0x0*/, "").toLowerCase()]);
/** The words of every refill wallet here, and every line that the code has written for whoever opens the console. */
const [wallets, lines] = [[] as string[], [] as string[]];
for (const how of ["log", "info", "warn", "error", "debug"] as const) {
  const write = console[how].bind(console);
  vi.spyOn(console, how).mockImplementation((...a) => (lines.push(format(...a)), write(...a)));
}
let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => void (w = await world(8667)), 60_000);
afterAll(() => w?.stop());

const must = async (k: Keeper, done: Promise<boolean>) => expect(await done, k.view().trouble ?? "").toBe(true);

it("one plain payment in, refills out, and nobody but this browser is told that they belong together", async () => {
  const { client, fork, usdt } = w;
  const t0 = Date.now();
  const first = await client.getBlockNumber();
  const at = (what: string) => say(`${((Date.now() - t0) / 1000).toFixed(1)}s ${what}`);
  const big = await w.rich("5000");
  const k = w.browser();
  const words = k.make();
  wallets.push(words);
  expect(await k.keep(words)).toBe(true);
  const D = k.view().address!;
  await k.look();
  expect(k.view()).toMatchObject({ loose: { usdt: 0n, bnb: 0n }, pool: { ready: [], waiting: [] }, trouble: null });

  // The big wallet makes two plain payments, and is never asked for anything again.
  await w.pay(big, D, "100");
  await w.payBnb(big, D, "0.001");
  await k.look();
  expect(k.view().loose).toMatchObject({ usdt: parseEther("100"), bnb: parseEther("0.001") });
  at("the big wallet has paid");
  await must(k, k.start());
  at("in the pool");
  const [deposit] = k.view().pool!.waiting;
  expect(k.view().loose!.usdt).toBeLessThan(parseEther("0.001"));
  say(`BNB used for the deposit: ${formatEther(parseEther("0.001") - k.view().loose!.bnb)}`);
  await fork.approve(deposit!.label);
  await k.look();
  expect(k.view()).toMatchObject({ pool: { ready: [{ commitment: deposit!.commitment }], waiting: [] }, payments: [], trouble: null });
  expect(k.view().counts![20]).toMatchObject({ after: 0, likely: expect.any(Number), enough: expect.any(Number) });
  at("approved");

  const small = w.someone();
  const S = small.address;
  expect(await k.check(S)).toEqual({ link: "new", needsGas: true });
  expect(await k.use(S)).toBe(true);
  await must(k, k.refill(20));
  at("first refill");
  // The round amount, plus the interest of the seconds in between, and BNB for the first fees.
  expect(Number(formatEther(await usdt(S))).toFixed(4)).toBe("20.0000");
  expect(await usdt(S)).toBeGreaterThanOrEqual(parseEther("20"));
  expect(await client.getBalance({ address: S })).toBeGreaterThanOrEqual(3n * 10n ** 13n);
  // The smallest one there is.
  await must(k, k.refill(5));
  at("second refill");
  expect(Number(formatEther(await usdt(S))).toFixed(4)).toBe("25.0000");
  // Both were found again on the chain, with who got them.
  const paid = k.view().payments!;
  expect(paid.map((p) => [p.to, Number(formatEther(p.usdt)).toFixed(3)])).toEqual([[S, "20.000"], [S, "5.000"]]);
  expect(k.view().holds!.usdt).toBe(await usdt(S));
  // The small wallet has BNB by now, so the second one brought none.
  expect(await client.getBalance({ address: S })).toBeLessThan(6n * 10n ** 13n);

  // The deposit and the payouts look like most others in this pool.
  const deposits = await client.getLogs({ address: POOL.poolVault, event: getAbiItem({ abi: poolAbi, name: "Deposited" }), fromBlock: (await client.getTransactionReceipt({ hash: paid[0]!.hash })).blockNumber - 200n });
  const made = deposits.find((l) => l.args.outputCommitment === BigInt(deposit!.commitment));
  const tx = await client.getTransaction({ hash: made!.transactionHash! });
  expect(marks.deposits.fee).toHaveProperty([`type 2, most ${formatGwei(tx.maxFeePerGas!)} gwei, tip ${formatGwei(tx.maxPriorityFeePerGas!)} gwei`]);
  const { args } = decodeFunctionData({ abi: PP_ROUTER_DEPOSIT_ABI, data: tx.input }) as unknown as { args: [{ pubSignals: bigint[] }, unknown, unknown, bigint] };
  const price = await client.readContract({ address: PP_USDT, abi: parseAbi(["function previewMint(uint256) view returns (uint256)"]), functionName: "previewMint", args: [args[0].pubSignals[2]!], blockNumber: tx.blockNumber! });
  const ppm = (Number(args[3] - price) / Number(price)) * 1e6;
  say(`most paid above the price: ${ppm.toFixed(3)} ppm`);
  expect(ppm).toBeGreaterThan(0.5);
  expect(ppm).toBeLessThan(1.05);
  for (const p of paid) {
    const out = decodeFunctionData({ abi: PP_ROUTER_WITHDRAW_ABI, data: (await client.getTransaction({ hash: p.hash })).input }) as unknown as { args: [{ pubSignals: bigint[][] }, unknown, unknown, bigint] };
    expect(((1 - Number(out.args[3]) / Number(p.usdt)) * 100).toFixed(2)).toBe("1.00");
    expect(out.args[0].pubSignals.slice(0, 2).map((x) => x.length)).toEqual([1, 1]);
  }

  // Some of it goes home in private.
  const before = await usdt(big.address);
  await must(k, k.home(big.address, 20));
  expect(Number(formatEther((await usdt(big.address)) - before)).toFixed(4)).toBe("20.0000");
  expect(k.view().payments).toHaveLength(3);
  at("20 USDT home in private");

  // Another device with the same words finds everything, and has no small wallet of its own. For some
  // seconds the last payment is too new for the public list. It does not ask anybody about it then.
  const other = w.browser();
  expect(await other.keep(words)).toBe(true);
  await other.look();
  expect(other.view()).toMatchObject({ pool: null, payments: null, counts: null, trouble: expect.stringContaining("not on the pool's public list yet") });
  await fork.settle();
  await other.look();
  expect(other.view().trouble).toBeNull();
  expect(other.view().payments!.map((p) => [p.hash, p.to, p.usdt])).toEqual(k.view().payments!.map((p) => [p.hash, p.to, p.usdt]));
  expect(other.view().pool!.ready).toEqual(k.view().pool!.ready);
  at("another device sees the same");

  // Who was told what, until here. Nobody was told about both sides.
  const [toSmall, toBig] = [paid, k.view().payments!.slice(2)];
  const change = async (l: typeof paid) => (await Promise.all(l.map((p) => client.getTransactionReceipt({ hash: p.hash })))).flatMap((r) => parseEventLogs({ abi: poolAbi, eventName: "Transacted", logs: r.logs }).flatMap((l) => [...l.args.outputCommitments]));
  const deposited = [D, made!.transactionHash, BigInt(deposit!.commitment), deposit!.shares].flatMap(bare);
  const near = [...deposited, ...[big.address, ...toBig.map((p) => p.hash), ...(await change(toBig))].flatMap(bare)];
  const far = [S, ...toSmall.map((p) => p.hash), ...(await change(toSmall))].flatMap(bare);
  expect([near.length, far.length]).toEqual([10, 7]);
  // The relayer has to know whom it pays. Our server names the small wallet to it, this browser the big one, and nobody the refill wallet.
  expect({ ours: told("ours", near), node: told("node", far), asp: told("asp", [...near, ...far]), relayer: told("relayer", near), direct: told("direct", [...deposited, ...far]) }).toEqual({ ours: [], node: [], asp: [], relayer: [], direct: [] });
  // Nor does the start of a question say in which block something of this person's happened. Whoever looks there finds the refill wallet or the big one.
  expect(starts().length).toBeGreaterThan(20);
  expect(starts().filter((n) => n >= first)).toEqual([]);
  // And the lists above are not empty for want of asking.
  expect([told("node", bare(D)), told("node", bare(toBig[0]!.hash)), told("ours", bare(S)), told("relayer", bare(S)), told("direct", bare(big.address))].flat()).toHaveLength(5);
  // That one payment home is all that 0xbow hears from the browser itself, and so with its IP address.
  expect(fork.heard.direct.map((q) => q.split(" ")[0])).toEqual(["/direct/relayer/v1/details", "/direct/relayer/v1/quote/evm/56/receive", "/direct/relayer/v1/relay/evm/56/withdrawal"]);
  // Our server was asked who got the payments, but always for everybody's and never for one of them.
  const everybody = (await fetchPublicRecord(fork.services)).spends.filter((s) => s.asset === PP_USDT.toLowerCase()).map((s) => s.hash);
  const lists = fork.heard.ours.filter((q) => q.startsWith(LIST)).map((q) => JSON.parse(q.slice(LIST.length)).hashes as string[]);
  expect(lists.length).toBeGreaterThan(0);
  for (const l of lists) expect(l).toEqual(everybody.slice(0, l.length));
  expect(everybody.length).toBeGreaterThan(130);
  // The index gave out whole lists, the same ones to everybody. And nobody was asked whether a note is spent.
  expect([...new Set(fork.heard.asp.map((q) => q.split("?")[0]))].sort()).toEqual(["/asp/56/public/event-snapshot/payload", "/asp/association-set/leaves", "/asp/labels/poi-required", "/asp/labels/rejected"]);
  expect([told("ours", [SPENT]), told("node", [SPENT])]).toEqual([[], []]);
  say(`asked: ${Object.entries(fork.heard).map(([who, l]) => `${who} ${l.length}`).join(", ")}; lists of ${lists.map((l) => l.length).join(", ")}`);

  // The rest in public, while the index and the relayer are both down: the words and the chain are enough.
  fork.down = "both";
  // Our server still has the index's last answer for a few seconds.
  await fork.settle();
  const last = w.browser();
  await last.keep(words);
  await last.look();
  expect(last.view()).toMatchObject({ pool: null, trouble: expect.stringContaining("did not answer") });
  await must(last, last.exit("all"));
  fork.down = null;
  at("the rest out in public");
  expect(last.view().loose!.usdt).toBeGreaterThan(parseEther("54.7"));
  // Our server says for five seconds more that the index does not answer.
  await new Promise((r) => setTimeout(r, 5_000));
  await last.look();
  expect(last.view()).toMatchObject({ pool: { ready: [], waiting: [], refused: [] }, trouble: null });
  // Not to an address that the pool has paid: nobody has told this device that it is the small wallet.
  expect(last.view().payments!.map((p) => p.to)).toEqual([S, S, big.address]);
  expect(await last.back(S)).toBe(false);
  expect(last.view().trouble).toContain("may be one of your small wallets");
  // The pool has paid the big one too, but the chain says that it filled the refill wallet.
  await must(last, last.back(big.address));
  expect(await usdt(D)).toBe(0n);
  expect(await client.getBalance({ address: D })).toBeLessThan(parseEther("0.00002"));
  at("nothing left");
}, 280_000);

it("keeps two wallets apart that already had a payment with each other", async () => {
  const k = w.browser();
  const { big, words, address } = await w.approved(k, "50");
  wallets.push(words);
  const [old, tied, gas] = [w.someone().address, w.someone().address, w.someone().address];
  await w.pay(big, tied, "5");
  await w.payBnb(big, gas, "0.001");
  await w.pay(await w.rich("10"), old, "7");
  expect(await k.check(old)).toMatchObject({ link: "apart" });
  for (const at of [tied, gas]) {
    expect(await k.check(at)).toMatchObject({ link: "linked", by: big.address });
    await k.use(at);
    expect(await k.refill(10)).toBe(false);
    expect(k.view().trouble).toContain("everyone can see that they belong together");
  }
  await expect(k.check(big.address)).rejects.toThrow("your big wallet");
  await expect(k.check(address)).rejects.toThrow("your refill wallet");
  expect(k.view().payments).toEqual([]);
}, 120_000);

it("takes a deposit home that was never used while the relayer is down, and puts in what comes later", async () => {
  const start = w.fork.heard.ours.length;
  const k = w.browser();
  const { big, words, address } = await w.approved(k, "30");
  wallets.push(words);
  await w.pay(big, address, "990");
  await k.look();
  await must(k, k.start());
  const { waiting, ready } = k.view().pool!;
  expect([waiting.length, ready.length]).toEqual([1, 1]);
  // No more than 1000 in all.
  expect(Number(formatEther(k.view().loose!.usdt)).toFixed(1)).toBe("20.0");
  const notes = [...waiting, ...ready];
  // The page is loaded again when the relayer is gone. The money still shows, and no payment is tried.
  k.stop();
  w.fork.down = "relayer";
  const again = w.browser();
  await again.keep(words);
  await again.look();
  expect(again.view()).toMatchObject({ pool: { ready, waiting }, trouble: null });
  expect(await again.home(big.address, 20)).toBe(false);
  expect(again.view().trouble).toContain("The relayer did not answer, so nothing was sent.");
  await must(again, again.exit("all"));
  // For that nobody has to read the pool's whole past.
  expect(told("ours", [numberToHex(KEYSTORE_START_BLOCK)], start)).toEqual([]);
  w.fork.down = null;
  expect(again.view()).toMatchObject({ pool: { ready: [], waiting: [] } });
  expect(Number(formatEther(again.view().loose!.usdt)).toFixed(2)).toBe("1020.00");
  await must(again, again.back(big.address));
  // Everyone can see this way home on the chain. Our server still was not told whose it is.
  const near = [address, big.address, ...notes.flatMap((n) => [BigInt(n.commitment), BigInt(n.label), n.shares])].flatMap(bare);
  expect(told("ours", near, start)).toEqual([]);
  expect(told("node", bare(address))).toHaveLength(1);
}, 120_000);

it("has told nobody the words, the seal or the keys that have to stay on the device: no service, not the chain, not the console", async () => {
  const said = [...Object.values(w.fork.heard).flat(), await w.written(), ...lines].join("\n");
  expect(wallets).toHaveLength(3);
  for (const words of wallets) {
    expect(await leaks(said, words)).toEqual([]);
    // It was the right place to look: the one key that is meant for everybody stands there.
    expect(said).toContain((await openKeys(accountOf(words), null)).second.viewingPublicKey.slice(2));
  }
  say(`searched ${(said.length / 1e6).toFixed(1)} million characters for hidden keys, ${lines.length} lines of the console among them`);
}, 60_000);
