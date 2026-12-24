/**
 * The seal, on a fork of BNB Chain with real contracts, proofs and notes. Two
 * refill wallets do the same: one uses the pool's SDK as its docs say, the other
 * is Hornbill's. Then somebody gets the private key behind every public key that
 * the two have left on the chain, as from a large quantum computer.
 */
import { CryptoService } from "@0xbow/privacy-pools-v2-sdk";
import { type Hex, type LocalAccount, parseEther } from "viem";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { type Loot, breakOpen } from "../src/core/codebreaker.ts";
import { POOL, PP_USDT } from "../src/core/config.ts";
import { derivationPayload, deriveKeys, readRegistration } from "../src/core/pool.ts";
import { interactor } from "../src/core/spend.ts";
import { connect } from "../src/core/tools.ts";
import type { TxRequest } from "../src/core/tx.ts";
import { accountOf } from "../src/core/words.ts";
import { mined } from "./support/anvil.ts";
import { localCircuits } from "./support/fork-pool.ts";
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

/** A refill wallet as the pool's docs make it: keys out of the wallet's signature, and the viewing key published. */
async function usual() {
  const { fork } = w;
  const me = w.someone();
  const big = await w.rich("100");
  await w.pay(big, me.address, "50");
  await w.payBnb(big, me.address, "0.001");
  const signature = await me.signTypedData(derivationPayload(me.address));
  const account = { ...me, seal: { secret: signature, spare: signature } };
  const tools = connect({ ours: fork.ours, nodes: [fork.node], services: fork.services, circuits: localCircuits, store: null as never, pause: async () => {} });
  const pool = await tools.open(account);
  const send = tools.send(account);
  await pool.session.registerKeystore();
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
  return { wallets: [me, big] as LocalAccount[], keys: pool.keys };
}

/** A refill wallet of Hornbill's, made and used with its own commands. */
async function sealed() {
  const k = w.browser();
  const { big, words, address } = await w.approved(k, "50");
  expect(k.use(w.someone().address)).toBe(true);
  expect(await k.refill(20), k.view().trouble ?? "").toBe(true);
  const me = accountOf(words);
  // The viewing key that it shows the chain comes from here.
  return { wallets: [me, big] as LocalAccount[], keys: deriveKeys(address, me.seal.spare) };
}

it("every key behind every public key on the chain opens the usual way, and not Hornbill's", async () => {
  const from = await w.client.getBlockNumber();
  const theirs = await usual();
  const ours = await sealed();
  await w.fork.settle();
  const logs = await w.client.getLogs({ address: [POOL.poolVault, POOL.aspRegistry], fromBlock: from + 1n });

  const viewing = [];
  for (const { wallets: [me], keys } of [theirs, ours]) {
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
}, 200_000);
