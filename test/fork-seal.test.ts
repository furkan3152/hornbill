/**
 * The seal, on a fork of BNB Chain with real contracts, proofs and notes. Two
 * refill wallets do the same: one uses the pool's SDK as its docs say, the other
 * is ours. Then somebody gets the private key behind every public key that
 * the two have left on the chain, as from a large quantum computer. After that the
 * two show what else can happen to a sealed wallet and to one that is not.
 */
import { CryptoService } from "@0xbow/privacy-pools-v2-sdk";
import { type Hex, type LocalAccount, formatEther, numberToHex, parseEther } from "viem";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { type Loot, breakOpen } from "../src/core/codebreaker.ts";
import { POOL, PP_USDT } from "../src/core/config.ts";
import type { Keeper } from "../src/core/keeper.ts";
import { type Pool, derivationPayload, openKeys, readRegistration, registerKeystore } from "../src/core/pool.ts";
import { interactor } from "../src/core/spend.ts";
import { connect } from "../src/core/tools.ts";
import type { TxRequest } from "../src/core/tx.ts";
import { accountOf, makeWords } from "../src/core/words.ts";
import { mined } from "./support/anvil.ts";
import { localCircuits } from "./support/fork-pool.ts";
import { hidden } from "./support/hidden.ts";
import { world } from "./support/world.ts";

let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => void (w = await world(8767)), 60_000);
afterAll(() => w?.stop());

/** Notes and openings are sealed with throwaway keys. Their public halves stand on the chain too. */
const throwaway: Loot["throwaway"] = [];
const make = CryptoService.prototype.generateEphemeralKeyPair;
vi.spyOn(CryptoService.prototype, "generateEphemeralKeyPair").mockImplementation(function (this: CryptoService) {
  const pair = make.call(this);
  throwaway.push(pair as never);
  return pair;
});

/** A refill wallet as the pool's docs make it: keys out of the wallet's signature, and the viewing key published. Its app asks 0xbow itself. */
async function usual() {
  const { fork } = w;
  const words = makeWords();
  const me = accountOf(words);
  const big = await w.rich("100");
  await w.pay(big, me.address, "50");
  await w.payBnb(big, me.address, "0.001");
  const signature = await me.signTypedData(derivationPayload(me.address));
  const account = { ...me, seal: signature };
  const tools = connect({ ours: fork.ours, nodes: [fork.node], services: fork.direct, circuits: localCircuits, store: null as never, pause: async () => {} });
  const pool = await tools.open(account);
  const send = tools.send(account);
  await registerKeystore(pool);
  const { deposit, withdraw } = pool.session.yieldFor(PP_USDT)!;
  const { shares, maxUnderlyingIn } = await deposit.sizeSharesForBudget(parseEther("50"));
  const { approvalTxs, depositTx, pendingNote } = await deposit.prepareYieldDeposit({ value: shares, maxUnderlyingIn });
  for (const tx of [...approvalTxs, depositTx]) await send(tx as TxRequest);
  await fork.approve(pendingNote.label as Hex);
  await pool.session.discoverNotes();
  const [relayer, recipient] = [pool.relayer!, w.someone().address];
  const { feeCommitment } = await interactor(relayer).getWithdrawalQuote(relayer, { asset: PP_USDT, amount: String(parseEther("20")), recipient, extraGas: false, commit: true });
  const amount = BigInt(feeCommitment!.amountSent!);
  const { relayParams } = await withdraw.prepareYieldWithdrawRelay({ inputCommitments: [pendingNote.commitment], amount, amountOut: amount, recipient, signedFeeCommitment: feeCommitment!, extraGas: false });
  await mined(w.client, (await interactor(relayer).relayWithdrawal(relayer, relayParams)) as Hex);
  expect(await w.usdt(recipient)).toBeGreaterThan(parseEther("20"));
  return { wallets: [me, big] as LocalAccount[], keys: pool.keys, words, pool };
}

/** A refill wallet of ours, made and used with the app's own commands. */
async function sealed() {
  const k = w.browser();
  const { big, words } = await w.approved(k, "50");
  expect(await k.use(w.someone().address)).toBe(true);
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  const me = accountOf(words);
  // The viewing key that it shows the chain is the second one.
  return { wallets: [me, big] as LocalAccount[], keys: (await openKeys(me, null)).second, words, k };
}
let theirs: { wallets: LocalAccount[]; words: string; pool: Pool };
let ours: { wallets: LocalAccount[]; words: string; k: Keeper };
const must = async (k: Keeper, done: Promise<boolean>) => expect(await done, k.view().trouble ?? "").toBe(true);
const inPool = (k: Keeper) => k.view().pool!.ready.map((n) => Number(formatEther(n.shares)).toFixed(1)).sort();

it("every key behind every public key on the chain opens the usual way, and not ours", async () => {
  const from = await w.client.getBlockNumber();
  const [a, b] = [await usual(), await sealed()];
  [theirs, ours] = [a, b];
  await w.fork.settle();
  const logs = await w.client.getLogs({ address: [POOL.poolVault, POOL.aspRegistry], fromBlock: from + 1n });

  const viewing = [];
  for (const { wallets: [me], keys } of [a, b]) {
    // Both look the same to whoever looks today: registered, with a viewing key, after four transactions.
    expect((await readRegistration(w.client as never, me!.address))?.viewingKey).toBe(BigInt(keys.viewingPublicKey));
    expect(await w.client.getTransactionCount({ address: me!.address })).toBe(4);
    viewing.push({ owner: me!.address, publicKey: keys.viewingPublicKey, privateKey: keys.viewingPrivateKey });
  }

  const { opened, traces } = await breakOpen(logs, { wallets: [...theirs.wallets, ...ours.wallets], viewing, throwaway });
  // What each deposit told the pool's screening is open now. It names no payment.
  expect(opened).toHaveLength(2);
  const owner = theirs.wallets[0]!.address;
  const { deposit, payment } = traces[0]!;
  expect(traces).toEqual([
    { owner, by: "signature", deposit, payment },
    { owner, by: "viewing key", deposit, payment },
    { owner, by: "throwaway key", deposit, payment },
  ]);
  expect((await w.client.getTransactionReceipt({ hash: deposit })).from).toBe(owner.toLowerCase());
  if (process.env.npm_lifecycle_event !== "quantum") return;
  const [usually, here] = [owner, ours.wallets[0]!.address].map((who) => (by: string) => (traces.some((t) => t.owner === who && t.by === by) ? "the refill lies open" : "no refill"));
  const rows = [["Private key of", "usual account", "sealed account"], ["the wallet", "signature"], ["the viewing key in the pool's list", "viewing key"], ["the note's one-time key", "throwaway key"]].map(([a, by, c]) => [a!, c ? by! : usually!(by!), c ?? here!(by!)]);
  console.log(`Both paid in and refilled a small wallet, with real contracts and proofs, on a copy of BNB Chain at block ${from}.\n\n${rows.map(([a, b, c]) => `${a!.padEnd(36)}${b!.padEnd(24)}${c}`).join("\n")}\n`);
}, 200_000);

it("finds what somebody else has paid to the refill wallet in private, and pays with it", async () => {
  // The other one looks this wallet up in the pool's list of accounts, as the SDK does for every private payment.
  const { session } = theirs.pool;
  const [me, small] = [ours.wallets[0]!.address, w.someone().address];
  await session.discoverNotes();
  const input = (await session.exportAccount()).notes.find((n) => n.status === "ACTIVE" && n.tokenId.toLowerCase() === PP_USDT.toLowerCase())!;
  const before = inPool(ours.k);
  await w.payBnb(theirs.wallets[1] as never, theirs.wallets[0]!.address, "0.02");
  const plan = await session.prepareTransfer({ inputCommitments: [input.commitment], amount: numberToHex(parseEther("15")), tokenId: PP_USDT, recipientDiscoveryData: { evmAddress: me } });
  const { to, data } = plan.executeOptions.transactTx as { to: Hex; data: Hex };
  expect((await mined(w.client, await w.client.sendTransaction({ account: theirs.wallets[0]!, to, data, gas: 8_000_000n } as never))).status).toBe("success");
  await w.fork.settle();
  await ours.k.look();
  expect(ours.k.view().trouble).toBeNull();
  expect(inPool(ours.k)).toEqual([...before, "15.0"].sort());
  // Another device with the same words finds it too, and can pay with it alone.
  const other = w.browser();
  await other.keep(ours.words);
  await other.look();
  expect(inPool(other)).toEqual(inPool(ours.k));
  await other.use(small);
  await must(other, other.refill(20));
  await must(other, other.refill(10));
  expect(Number(formatEther(await w.usdt(small))).toFixed(3)).toBe("30.000");
}, 200_000);

it("opens a wallet that was registered the usual way: its money can leave, and no more goes in", async () => {
  const [me, big] = theirs.wallets as [LocalAccount, LocalAccount];
  await theirs.pool.session.discoverNotes();
  const k = w.browser();
  await k.keep(theirs.words);
  await k.look();
  expect(k.view()).toMatchObject({ sealed: false, trouble: null });
  expect(inPool(k)).toHaveLength(1);
  const small = w.someone().address;
  await k.use(small);
  await must(k, k.refill(10));
  expect(Number(formatEther(await w.usdt(small))).toFixed(3)).toBe("10.000");
  await w.pay(big as never, me.address, "20");
  await w.payBnb(big as never, me.address, "0.001");
  const before = await w.client.getTransactionCount({ address: me.address });
  expect(await k.start()).toBe(false);
  expect(k.view().trouble).toContain("not sealed");
  expect(await w.client.getTransactionCount({ address: me.address })).toBe(before);
  await must(k, k.exit("all"));
  expect(k.view().pool).toEqual({ ready: [], waiting: [], refused: [] });
}, 200_000);

it("goes on after a registration that stopped halfway, and never tells anybody the keys that have to stay here", async () => {
  const words = makeWords();
  const me = accountOf(words);
  const big = await w.rich("100");
  await w.pay(big, me.address, "50");
  await w.payBnb(big, me.address, "0.001");
  // The page is closed between the two steps.
  const closed = w.browser({ pause: async () => Promise.reject(new Error("closed")) });
  await closed.keep(words);
  expect(await closed.start()).toBe(false);
  expect(await readRegistration(w.client as never, me.address)).toMatchObject({ viewingKey: 0n });
  const k = w.browser();
  await k.keep(words);
  await k.look();
  expect(k.view()).toMatchObject({ sealed: true, trouble: null });
  await must(k, k.start());
  const { second } = await openKeys(me, null);
  expect((await readRegistration(w.client as never, me.address))?.viewingKey).toBe(BigInt(second.viewingPublicKey));

  const said = Object.values(w.fork.heard).flat().join("\n");
  for (const wallet of [words, ours.words]) {
    for (const secret of await hidden(wallet)) expect(said).not.toContain(secret);
    expect(said).toContain((await openKeys(accountOf(wallet), null)).second.viewingPublicKey.slice(2));
  }
}, 200_000);
