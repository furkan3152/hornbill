import { type FormEvent, useState } from "react";
import { type Address, isAddress } from "viem";
import { SGOV, USDT } from "../core/config.ts";
import { chain, tokenBalance } from "../wallet.ts";
import { Sheet, amount, short, useAction } from "./bits.tsx";

/** Looks a wallet up the way anyone can. */
export function Lookup({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<{ address: Address; rows: [string, bigint][] } | null>(null);
  const { busy, run, status } = useAction();
  const look = (e: FormEvent) => {
    e.preventDefault();
    void run("Looking", async () => {
      const address = text.trim() as Address;
      if (!isAddress(address, { strict: false })) throw new Error("That is not a wallet address. It starts with 0x and has 42 characters.");
      const [bnb, usdt, bonds] = await Promise.all([chain.getBalance({ address }), tokenBalance(USDT, address), tokenBalance(SGOV, address)]);
      setSeen({ address, rows: [["BNB", bnb], ["USDT", usdt], ["T-bills (SGOVon)", bonds]] });
    });
  };
  return (
    <Sheet title="Be the birdwatcher" onClose={onClose}>
      <p>Paste any wallet on BNB Chain. This is what everyone can see, without asking.</p>
      <form className="stack" onSubmit={look}>
        <label>Wallet address
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </label>
        <button className="go" disabled={busy}>Look</button>
      </form>
      {status}
      {seen && (
        <>
          <h3>{short(seen.address)}</h3>
          <dl className="rows">
            {seen.rows.map(([name, v]) => (
              <div key={name}><dt>{name}</dt><dd>{amount(v, 4)}</dd></div>
            ))}
          </dl>
          <p className="hint">Also open to everyone: each payment this wallet ever made.</p>
        </>
      )}
    </Sheet>
  );
}
