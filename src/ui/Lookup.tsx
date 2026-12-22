import { type FormEvent, useState } from "react";
import type { Address } from "viem";
import { SGOV, USDT } from "../core/config.ts";
import { chain, tokenBalance } from "../wallet.ts";
import { Sheet, amount, parseAddress, short, useAction } from "./bits.tsx";

/** One of Binance's own wallets, labelled so on BscScan. A company's, so that nobody's private savings serve as the example. */
const EXAMPLE = "0xF977814e90dA44bFA03b6295A0616a897441aceC";

/** Looks a wallet up the way anyone can. */
export function Lookup({ onClose, onStory }: { onClose: () => void; onStory: () => void }) {
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<{ address: Address; rows: [string, bigint][] } | null>(null);
  const { busy, run, status } = useAction();
  const look = (text: string) =>
    void run("Looking", async () => {
      setSeen(null);
      const address = parseAddress(text);
      const [bnb, usdt, bonds] = await Promise.all([chain.getBalance({ address }), tokenBalance(USDT, address), tokenBalance(SGOV, address)]);
      setSeen({ address, rows: [["BNB", bnb], ["USDT", usdt], ["T-bill token (SGOVon)", bonds]] });
    });
  return (
    <Sheet title="What everyone can see" onClose={onClose}>
      <p>Paste any wallet on BNB Chain. This is what everyone can see, without asking.</p>
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); look(text); }}>
        <label>Wallet address
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
        </label>
        <div className="pair">
          <button type="button" className="plain" disabled={busy} onClick={() => { setText(EXAMPLE); look(EXAMPLE); }}>Try one of Binance’s</button>
          <button className="go" disabled={busy}>Look</button>
        </div>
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
          <button className="plain" onClick={onStory}>See how Hornbill changes this</button>
        </>
      )}
    </Sheet>
  );
}
