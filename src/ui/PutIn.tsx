import { useState } from "react";
import { parseEther } from "viem";
import { sameAmount } from "../core/checks.ts";
import { BUCKETS, type Bucket, PP_USDT, USDT, factory } from "../core/config.ts";
import { Unconfirmed, shield, shieldCost } from "../core/flows.ts";
import { tokenBalance } from "../wallet.ts";
import { type SheetProps, needed, worth } from "./Account.tsx";
import { Choices, Sheet, TxLink, amount, atLeast, useAction } from "./bits.tsx";

export function PutIn({ address, pool, held, sent, setSent, refresh, send, onClose, finish }: SheetProps) {
  const cost = (b: Bucket) => worth(parseEther(String(b)), held.rate);
  const twins = (b: Bucket) => (held.deposits ? sameAmount(held.deposits, address, PP_USDT, parseEther(String(b))) : null);
  const [shares, setShares] = useState<Bucket>(BUCKETS[0]);
  const [early, setEarly] = useState(false);
  const { busy, run, status } = useAction();
  const enough = held.usdt >= needed(shares, held.rate);
  const closed = !factory();
  const deposit = () =>
    run("Preparing", async (say) => {
      if (!held.registered) {
        say("Confirm in your wallet: register your private account (once)");
        await pool.session.registerKeystore();
      }
      if ((await shieldCost(pool.session, shares)) > (await tokenBalance(USDT, address))) throw new Error("Your wallet has too little USDT for this amount.");
      say("Making a proof in this browser");
      await shield(pool.session, shares, async (tx) => {
        const allowance = tx.data?.startsWith("0x095ea7b3");
        say(`Confirm in your wallet: ${allowance ? "allow the pool to take this USDT" : "deposit"}`);
        try {
          return await send(tx);
        } catch (e) {
          if (e instanceof Unconfirmed && !allowance) {
            setSent(e.hash);
            void refresh();
          }
          throw e;
        }
      });
      await finish("in", "You are in the mist. The pool now checks your deposit.");
    });
  const alone = twins(shares) === 0;
  return (
    <Sheet title="Put in" onClose={onClose} busy={busy}>
      {closed && (
        <label className="agree notice">
          <input type="checkbox" checked={early} onChange={(e) => setEarly(e.target.checked)} disabled={busy} />
          <span><strong>Not finished yet.</strong> The nest is not on BNB Chain, so you cannot buy T-bills today. I only want to put in, earn interest and take back in public.</span>
        </label>
      )}
      <Choices
        legend="Amount"
        name="put"
        options={BUCKETS.map((b) => ({ value: b, label: `${amount(cost(b))} USDT`, note: twins(b) === null ? undefined : twins(b) === 1 ? "1 other wallet" : `${twins(b)} other wallets` }))}
        value={shares}
        onChange={setShares}
        disabled={busy}
      />
      <p className="hint">Hornbill offers four fixed amounts. The more wallets use the same one, the less it says about you.{alone && " So far nobody else has used this one, so your deposit stands out until others do."}</p>
      <button className="go" disabled={busy || !enough || sent !== null || (closed && !early)} onClick={() => void deposit()}>Put in {amount(cost(shares))} USDT</button>
      {sent && <p className="hint">Your last deposit was sent and is not confirmed yet. <TxLink hash={sent}>Open the transaction</TxLink></p>}
      {!enough && <p className="hint">Your wallet has {amount(held.usdt)} USDT and this takes {atLeast(needed(shares, held.rate))}. Add USDT on BNB Chain, plus a little BNB for fees.</p>}
      {enough && !sent && <p className="hint">It earns interest from the start. The pool’s check often takes hours and can take up to 7 days. You can take it back in public at any time.</p>}
      {status}
    </Sheet>
  );
}
