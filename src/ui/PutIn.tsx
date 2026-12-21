import { useState } from "react";
import { type Address, parseEther } from "viem";
import { BUCKETS, type Bucket, USDT } from "../core/config.ts";
import { shield, shieldCost } from "../core/flows.ts";
import { tokenBalance } from "../wallet.ts";
import { type SheetProps, worth } from "./Account.tsx";
import { Choices, Sheet, amount, useAction } from "./bits.tsx";

export function PutIn({ pool, held, send, onClose, finish }: SheetProps) {
  const cost = (b: Bucket) => worth(parseEther(String(b)), held.rate);
  const [shares, setShares] = useState<Bucket>(BUCKETS[0]);
  const { busy, run, status } = useAction();
  const enough = held.usdt >= cost(shares);
  const deposit = () =>
    run("Preparing", async (say) => {
      if (!held.registered) {
        say("Confirm in your wallet: register your private account (once)");
        await pool.session.registerKeystore();
      }
      if ((await shieldCost(pool.session, shares)) > (await tokenBalance(USDT, (await pool.session.exportAccount()).owner as Address))) throw new Error("Your wallet has too little USDT for this amount.");
      say("Making a proof in this browser");
      await shield(pool.session, shares, (tx) => {
        say(`Confirm in your wallet: ${tx.data?.startsWith("0x095ea7b3") ? "allow the pool to take this USDT" : "deposit"}`);
        return send(tx);
      });
      await finish("in", "You are in the mist. The pool now checks your deposit.");
    });
  return (
    <Sheet title="Put in" onClose={onClose} busy={busy}>
      <p>Everyone picks from the same few amounts, so an amount says less about who put it in.</p>
      <Choices legend="Amount" name="put" options={BUCKETS.map((b) => ({ value: b, label: `${amount(cost(b))} USDT` }))} value={shares} onChange={setShares} disabled={busy} />
      <button className="go" disabled={busy || !enough} onClick={() => void deposit()}>Put in {amount(cost(shares))} USDT</button>
      {!enough && <p className="hint">Your wallet has {amount(held.usdt)} USDT. Add USDT on BNB Chain, plus a little BNB for fees.</p>}
      {enough && <p className="hint">It earns interest from the start. The pool’s check often takes hours and can take up to 7 days. You can take it back in public at any time.</p>}
      {status}
    </Sheet>
  );
}
