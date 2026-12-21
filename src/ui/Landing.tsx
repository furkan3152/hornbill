import { type FormEvent, useEffect, useState } from "react";
import { type Address, isAddress } from "viem";
import { PP_USDT, SGOV, USDT } from "../core/config.ts";
import { fetchPublicRecord } from "../core/record.ts";
import { chain, tokenBalance } from "../wallet.ts";
import { Entry, amount, short, useAction } from "./bits.tsx";

interface Listing {
  address: Address;
  rows: [string, bigint][];
}

/** Looks a wallet up the way anyone can. */
function Lookup() {
  const [text, setText] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [savers, setSavers] = useState<number | null>(null);
  const { busy, run, status } = useAction();
  useEffect(() => {
    fetchPublicRecord()
      .then((r) => setSavers(new Set(r.deposits.filter((d) => d.asset.toLowerCase() === PP_USDT.toLowerCase()).map((d) => d.from)).size))
      .catch(() => {});
  }, []);
  const look = (e: FormEvent) => {
    e.preventDefault();
    void run("Looking it up", async () => {
      const address = text.trim() as Address;
      if (!isAddress(address, { strict: false })) throw new Error("That is not a wallet address. It starts with 0x and has 42 characters.");
      const [bnb, usdt, bonds] = await Promise.all([chain.getBalance({ address }), tokenBalance(USDT, address), tokenBalance(SGOV, address)]);
      setListing({ address, rows: [["BNB", bnb], ["USDT", usdt], ["Treasury bills (SGOVon)", bonds]] });
    });
  };
  return (
    <section className="lookup" aria-label="Look up a wallet">
      <form onSubmit={look}>
        <label htmlFor="who">Look up any wallet</label>
        <div className="field">
          <input id="who" value={text} onChange={(e) => setText(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
          <button disabled={busy}>Look up</button>
        </div>
      </form>
      {status}
      <dl className="listing">
        {listing && (
          <>
            {listing.rows.map(([name, v]) => (
              <Entry key={name} name={`${short(listing.address)} ${name}`}>{amount(v, 4)}</Entry>
            ))}
            <p className="aside">Anyone who knows this address can see this, and everything it ever sent.</p>
          </>
        )}
        <Entry name="Savers in the private pool">{savers ?? "…"}</Entry>
        <Entry name="Who holds how many Treasury bills" hidden>not listed</Entry>
      </dl>
    </section>
  );
}

export function Landing({ onStart }: { onStart: () => void }) {
  return (
    <main>
      <div className="page-yellow">
        <div className="wrap hero">
          <div>
            <h1>Your wallet is in the directory. Your savings don’t have to be.</h1>
            <p className="lead">On a blockchain, anyone who knows your address can see what you own. Unlisted lets you hold US Treasury bills at an address no one can look up as yours.</p>
            <button className="primary" onClick={onStart}>Open Unlisted</button>
          </div>
          <Lookup />
        </div>
      </div>

      <div className="wrap">
        <section className="how">
          <h2>How it works</h2>
          <ol>
            <li>
              <h3>Put in</h3>
              <p>You deposit USDT into a private pool shared with other people. It earns Aave interest from the first minute.</p>
            </li>
            <li>
              <h3>Hide</h3>
              <p>The pool checks that the money is not stolen, which can take up to 7 days. Meanwhile others deposit too, and the crowd grows.</p>
            </li>
            <li>
              <h3>Hold as T-bills</h3>
              <p>One private transaction buys Treasury bills and delivers them to a fresh address. The transaction does not say whose money it was.</p>
            </li>
          </ol>
        </section>

        <section className="lock">
          <h2>Locked for the long run</h2>
          <p>Savings sit still for years, and a public chain keeps everything forever. Ordinary wallet signatures can be broken by a large enough quantum computer. So the address that holds your T-bills opens only with a hash-based signature (LMS, RFC 8554), a kind that is not known to be breakable that way.</p>
        </section>

        <section>
          <h2>What people can see</h2>
          <table>
              <thead>
                <tr><th scope="col" /><th scope="col">Listed</th><th scope="col">Not listed</th></tr>
              </thead>
              <tbody>
                <tr><th scope="row">Put in</th><td data-col="Listed">Your wallet, the amount, the time</td><td data-col="Not listed">What you do with it next</td></tr>
                <tr><th scope="row">Buy T-bills</th><td data-col="Listed">That someone in the pool bought them, how many, and the new address</td><td data-col="Not listed">That it was you</td></tr>
                <tr><th scope="row">Hold</th><td data-col="Listed">That the address is an Unlisted vault and what it holds</td><td data-col="Not listed">Whose it is</td></tr>
                <tr><th scope="row">Take out</th><td data-col="Listed">Where the vault sends the money</td><td data-col="Not listed">The link to your first wallet, unless you send it there</td></tr>
              </tbody>
            </table>
          <h3>Where this stops</h3>
          <ul className="limits">
            <li>The pool is young and small. With few people in it, timing and amounts can still give you away, so the app checks both before you move.</li>
            <li>Only the T-bill address has the hash-based lock. The pool itself uses today’s cryptography, so a future quantum computer might uncover old links.</li>
            <li>The T-bill token (SGOVon) is issued by Ondo, is not offered to US persons, and trades around US market hours.</li>
            <li>The vault contract is new and has not been audited. Start small.</li>
          </ul>
        </section>
      </div>
    </main>
  );
}
