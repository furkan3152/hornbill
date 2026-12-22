import { useState } from "react";
import { type Hex, parseEther } from "viem";
import { sameAmount } from "../core/checks.ts";
import { BUCKETS, type Bucket, PP_USDT, USDT, isOpen } from "../core/config.ts";
import { type Step, Unconfirmed, shield, shieldCost } from "../core/flows.ts";
import { registerKeystore } from "../core/pool.ts";
import { withLock } from "../store.ts";
import { chain, tokenBalance } from "../wallet.ts";
import { type SheetProps, needed, worth } from "./Account.tsx";
import { Broken } from "./Broken.tsx";
import { Choices, Review, Sheet, TxLink, amount, atLeast, useAction, useStep } from "./bits.tsx";

/** Enough BNB for three ordinary transactions at five times the usual gas price. */
export const GAS_BNB = 10n ** 15n;
const SAY: Record<Step, string> = {
  proof: "Making a proof in this browser. This can take a minute",
  allow: "Confirm in your wallet: allow the pool to take exactly this USDT",
  deposit: "Confirm in your wallet: deposit",
  leave: "",
  redeem: "",
};

export function PutIn(p: SheetProps) {
  const { address, pool, store, held, sent, onClose, finish, refresh } = p;
  const cost = (b: Bucket) => worth(parseEther(String(b)), held.rate);
  const twins = (b: Bucket) => (held.deposits ? sameAmount(held.deposits, address, PP_USDT, parseEther(String(b))) : null);
  const [shares, setShares] = useState<Bucket>(BUCKETS[0]);
  const [most, setMost] = useState<bigint | null>(null);
  const { busy, run, status } = useAction();
  const enough = held.usdt >= needed(shares, held.rate);
  const closed = !isOpen() || !pool.relayer;

  const look = () =>
    run("Reading the price", async () => {
      if (closed) throw new Error("Hornbill is not open for deposits yet.");
      const price = await shieldCost(pool, shares);
      const [usdt, bnb] = await Promise.all([tokenBalance(USDT, address), chain.getBalance({ address })]);
      if (usdt < price) throw new Error("Your wallet has too little USDT for this amount.");
      if (bnb < GAS_BNB) throw new Error("Your wallet needs a little BNB for network fees. 0.001 BNB is enough.");
      setMost(price);
    });
  const deposit = () =>
    run("Preparing", (say) =>
      withLock("deposit", async () => {
        if (store.deposit.get()) throw new Error("Your last deposit is not confirmed yet. Wait for it before you put in more.");
        if (!held.registered) {
          say("Confirm in your wallet: register your private account. This happens once");
          await registerKeystore(pool);
        }
        let last = "proof" as Step;
        try {
          // Written down before the wait, so a closed page does not forget it.
          const write = (hash: Hex, count: number) => {
            try {
              store.deposit.save({ hash, count });
            } catch (e) {
              // It is out already, and saying "nothing was sent" now would be wrong.
              console.warn(e);
            }
          };
          await shield(pool, shares, (s) => say(SAY[(last = s)]), write);
          store.deposit.save(null);
        } catch (e) {
          setMost(null);
          if (last === "deposit" && !(e instanceof Unconfirmed)) store.deposit.save(null);
          void refresh();
          throw e;
        }
        await finish("in", "Your USDT is in the pool. The pool now checks your deposit.");
      }),
    );

  useStep(most);
  if (p.kept.broken.some((b) => b.what === "deposit")) return <Sheet title="Put in" onClose={onClose} busy={busy}><Broken {...p} busy={busy} run={run} what="deposit" />{status}</Sheet>;
  if (most !== null)
    return (
      <Sheet title="Put in: check it" onClose={onClose} busy={busy}>
        <Review
          rows={[
            ["Leaves your wallet", `${atLeast(most)} USDT at most`],
            ["Goes to", "Privacy Pools, as ppUSDT on Aave"],
            ["You get", `${shares} pool shares`],
            ["Everyone sees", "your wallet, the amount, the time"],
          ]}
        />
        <p>Your wallet asks {held.registered ? "twice: to allow this exact amount, then to deposit it" : "up to four times: two to register, once; then to allow this exact amount and to deposit it"}. The network fee is a few cents in BNB.</p>
        <p className="hint">0xbow screens the deposit, often within an hour, at most 7 days. Until then, or if it says no, the only way out is in public, back to this wallet.</p>
        <button className="go" disabled={busy} onClick={() => void deposit()}>Put in {amount(cost(shares))} USDT</button>
        {!busy && <button className="plain" onClick={() => setMost(null)}>Back</button>}
        {status}
      </Sheet>
    );
  return (
    <Sheet title="Put in" onClose={onClose} busy={busy}>
      {closed && <p className="notice"><strong>Not open yet.</strong> {pool.relayer ? "Hornbill takes no deposits until we have tested the whole way with our own money. Please do not send money here." : "This account was opened only to take money home."}</p>}
      <Choices
        legend="Amount"
        name="put"
        options={BUCKETS.map((b) => ({ value: b, label: `${amount(cost(b))} USDT`, note: twins(b) === null ? undefined : twins(b) === 1 ? "1 other wallet" : `${twins(b)} other wallets` }))}
        value={shares}
        onChange={setShares}
        disabled={busy}
      />
      <p className="hint">Four fixed amounts, so that yours can look like someone else’s.{twins(shares) === 0 && " So far nobody else has used this one, so it stands out until others do."}</p>
      <button className="go" disabled={busy || !enough || sent !== null || closed} onClick={() => void look()}>Check it</button>
      {sent && <p className="hint">Your last deposit was sent and is not confirmed yet. <TxLink hash={sent}>Open the transaction</TxLink></p>}
      {!closed && !enough && <p className="hint">Your wallet has {amount(held.usdt)} USDT and this takes {atLeast(needed(shares, held.rate))}. Add USDT on BNB Chain, plus a little BNB for fees.</p>}
      {!closed && enough && !sent && <p className="hint">It earns Aave’s interest from the start; the pool keeps 20% of that interest. You also carry the risk of Aave and of the pool’s contracts.</p>}
      {status}
    </Sheet>
  );
}
