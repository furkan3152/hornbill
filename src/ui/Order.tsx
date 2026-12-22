import { type ReactNode, useEffect, useState } from "react";
import type { Address } from "viem";
import { type NestFile, openNest } from "../core/backup.ts";
import { type Exit, type SignedOrder, StalePrice, type SubmitStage, courierOpen, orderTx, resend, submit } from "../core/exit.ts";
import { type Attempt, type Offer, type SpendStage, offerBuy, offerSend } from "../core/spend.ts";
import { ASSETS, type AssetId } from "../core/config.ts";
import { fly } from "../moves.ts";
import { leaves, openOrder, withLock } from "../store.ts";
import { readRegistration } from "../core/pool.ts";
import { type Wallet, chain, connect, findWallets, nestChain, sender, stayOpen } from "../wallet.ts";
import { type SheetProps, worth } from "./Account.tsx";
import { type Act, AddressLink, Review, TxLink, Whole, amount, paint, parseAddress, short, tokens, useStep } from "./bits.tsx";

const COURIER = "/api/courier";
const SIGNING: Record<SubmitStage, string> = { sign: "Signing with a fresh one-time key", send: "Sending it to our server", wait: "Waiting for BNB Chain" };
export const FLYING: Record<SpendStage, string> = {
  quote: "Asking for a price",
  prove: "Making the private proof in this browser. This takes up to a minute",
  send: "Handing the proof to the relayer",
  wait: "Waiting until BNB Chain shows it. Please keep this page open",
};
const percent = (bps: number) => `${(Math.max(0, bps) / 100).toFixed(2)}%`;

/** How far BNB Chain's clock is ahead of this device's. An order runs out by the chain's. Null: not measured yet. */
let ahead: number | null = null;
const measure = () => nestChain.getBlock().then((b) => void (ahead = Number(b.timestamp) * 1000 - Date.now()), () => {});
/** When it runs out, on this device's clock. */
const ends = (o: SignedOrder) => Number(o.order.deadline) * 1000 - (ahead ?? 0);
/** Only when that is sure: the ways to send it stay until then. The chain refuses one that is late. */
const isOver = (o: SignedOrder) => ahead !== null && Date.now() > ends(o);
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/** The signature exists, so the order could still land until it runs out. Nothing new is signed before that. */
const waits = (r: { order: SignedOrder; why?: string; refused?: true }) =>
  r.refused ? `${r.why ?? "Our server did not send this order."} Nothing moved. You can ask for a new price from ${clock(ends(r.order) + 60_000)}.` : `${r.why ?? "BNB Chain has not shown it yet."} The vault signs nothing new until this order goes through or runs out, at ${clock(ends(r.order))}.`;
/** What a screen needs to sign for a nest, inside an account or without one. */
export interface Signing extends Act {
  nest: NestFile;
  finish: (flight: "out" | null, note: ReactNode) => Promise<void>;
  reread: () => void;
}

/** The last look at an order from the nest, and the passphrase that signs it. */
export function Sign({ nest, exit, to, warn, done, onBack, finish, reread, busy, run }: Signing & { exit: Exit; to: Address | null; warn?: string | null; done: (hash: ReactNode) => ReactNode; onBack: () => void }) {
  const [pass, setPass] = useState("");
  /** The courier does not answer. A signed order can be sent from any wallet all the same. */
  const [alone, setAlone] = useState(false);
  useEffect(() => void measure(), []);
  useEffect(() => void courierOpen(COURIER).then((open) => setAlone(!open), () => setAlone(true)), []);
  useStep(exit);
  const go = () =>
    run("Opening your vault key. This takes a few seconds", (say) =>
      withLock("nest", async () => {
        if (openOrder(nest.nest).get()) throw new Error("The last order of this vault is still open. Wait until it goes through or runs out.");
        await paint();
        const key = await openNest(nest, pass);
        await paint();
        const r = await submit({ client: nestChain, url: COURIER, file: nest, key, leaves, exit, alone, save: openOrder(nest.nest).save, onStage: (s) => say(SIGNING[s]) }).catch((e) => {
          if (e instanceof StalePrice) onBack();
          throw e;
        });
        if (r.state === "failed") {
          onBack();
          throw new Error("It did not go through, most likely because the price moved. Nothing left the vault. Ask for a new price.");
        }
        if (r.state === "open") {
          reread();
          if (alone) return;
          throw new Error(waits(r));
        }
        await finish(to ? "out" : null, done(<TxLink hash={r.txHash}>See it on BscScan</TxLink>));
      }),
    );
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <Review
        rows={[
          ...exit.arrives.flatMap((a): [string, ReactNode][] =>
            a.expected === a.minimum ? [["Arrives", `${tokens(a.expected, a.decimals)} ${a.symbol}`]] : [["Arrives, about", `${tokens(a.expected, a.decimals)} ${a.symbol}`], ["At the very least", `${tokens(a.minimum, a.decimals)} ${a.symbol}`]],
          ),
          ...(exit.costBps === null ? [] : [["Cost, at worst", percent(exit.costBps)] as [string, ReactNode]]),
          ["Goes to", to ? <Whole address={to} /> : "the vault"],
        ]}
      />
      {warn && <p className="notice">{warn}</p>}
      {alone ? <p className="notice">Our server, which pays the network fee, is not answering. You can sign now and send the order yourself, from a wallet that is not the one you put money in with.</p> : <p className="hint">If less than that would arrive, the vault undoes everything. Our server pays the network fee.</p>}
      <label>Vault passphrase
        <input type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} required />
      </label>
      <div className="pair">
        <button type="button" className="plain" disabled={busy} onClick={onBack}>Back</button>
        <button className="go" disabled={busy}>{alone ? "Sign it" : "Sign and send"}</button>
      </div>
    </form>
  );
}

/** An order that was signed and not seen to land. `address`: the wallet that put money in, when known. */
export function OpenOrder({ nest, order, address, refresh, finish, busy, run }: Omit<Signing, "nest" | "reread"> & { nest: Address; address?: Address; refresh: () => Promise<void>; order: SignedOrder }) {
  const [wallets, setWallets] = useState<Wallet[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [over, setOver] = useState(() => isOver(order));
  const [, setMeasured] = useState(0);
  useEffect(() => {
    void measure().then(() => setMeasured((n) => n + 1));
    const t = setInterval(() => setOver(isOver(order)), 1000);
    return () => clearInterval(t);
  }, [order]);
  const own = wallets !== null;
  // Sending it takes another account, and the page would reload itself on that change.
  useEffect(() => (own ? stayOpen() : undefined), [own]);
  const again = () =>
    run("Sending it to our server", (say) =>
      withLock("nest", async () => {
        const r = await resend({ client: nestChain, url: COURIER, order, save: openOrder(nest).save, onStage: (s) => say(SIGNING[s]) });
        if (r.state === "open") throw new Error(waits(r));
        await finish(null, r.state === "done" ? <>Your vault’s order went through. <TxLink hash={r.txHash}>See it on BscScan</TxLink></> : "That order did not go through. Nothing moved.");
      }),
    );
  const send = (w: Wallet) =>
    run("Waiting for your wallet", async () => {
      const from = await connect(w);
      if ((address && from.toLowerCase() === address.toLowerCase()) || (await readRegistration(nestChain, from))) throw new Error(`This wallet has put money into the pool. Sending from it would show everyone that the vault is yours. Switch to another account in your wallet, then press again. The order can be sent until ${clock(ends(order))}.`);
      await sender(w.provider, from)(orderTx(order));
      await refresh();
    });
  return (
    <div className="stack">
      <p><strong>An order from your vault is signed, and BNB Chain does not show it.</strong> {over ? "Its time is over. Look again: once BNB Chain confirms that, you can start anew." : `It can still go through until ${clock(ends(order))}. Until then the vault signs nothing else.`}</p>
      <button className={over ? "go" : "plain"} disabled={busy} onClick={() => void run("Looking at BNB Chain", refresh)}>Look again</button>
      {!over && <button className="plain" disabled={busy} onClick={() => void again()}>Send it to our server again</button>}
      {!over && !wallets && <button className="link" onClick={() => { setWallets([]); findWallets(setWallets); }}>Send it myself</button>}
      {!over && wallets && (
        <div className="notice stack">
          <p><strong>The wallet that sends this is tied to your vault for everyone to see, for good.</strong> Never use the one you put money in with. It needs a little BNB.</p>
          {wallets.map((w) => <button key={w.name} className="go" disabled={busy} onClick={() => void send(w)}>Send from {w.name}</button>)}
          <button className="link" onClick={() => void navigator.clipboard.writeText(JSON.stringify(orderTx(order))).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy the transaction"}</button>
        </div>
      )}
    </div>
  );
}

/** Looks at an offer and sends it: a purchase or a private payment. Nothing here needs the wallet. */
export function OfferReview({ offer, onOffer, note, pool, store, finish, reread, busy, run, flight, retry }: Pick<SheetProps, "pool" | "store" | "finish" | "reread"> & Act & { offer: Offer; onOffer: (o: Offer | null) => void; note?: string | null; flight?: Parameters<typeof fly>[0]["flight"]; retry?: boolean }) {
  const buy = offer.kind === "buy";
  useStep(offer);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
    const t = setTimeout(() => setGone(true), Math.max(0, offer.expires - Date.now()));
    return () => clearTimeout(t);
  }, [offer]);
  const go = () =>
    run(FLYING.prove, async (say) => {
      try {
        const r = await fly({ pool, store, offer, flight, retry, onStage: (s) => say(FLYING[s]) });
        await finish(
          r.state === "done" ? (buy ? "nest" : "out") : null,
          r.state === "done" ? <>{buy ? "It is in the vault." : `${amount(r.received)} USDT arrived at ${short(offer.to)}.`} <TxLink hash={r.txHash}>See what everyone can see</TxLink></> : "It was handed over, but BNB Chain does not show it yet. Nothing else leaves until it does.",
        );
      } catch (e) {
        const changed = (e as { offer?: Offer }).offer;
        onOffer(changed ?? null);
        reread();
        throw e;
      }
    });
  return (
    <>
      <Review
        rows={[
          ["Leaves the pool", `${amount(offer.paidUsdt)} USDT`],
          ["Relayer’s fee, included", `${amount(offer.feeUsdt, 3)} USDT`],
          [buy ? "You get, about" : "Arrives, about", assetAmount(offer.asset, offer.expected)],
          ["At the very least", assetAmount(offer.asset, offer.minimum)],
          ["All costs, at worst", percent(offer.costBps)],
          ["Goes to", buy ? <>your vault <AddressLink address={offer.to} /></> : <Whole address={offer.to} />],
        ]}
      />
      {note && <p className="notice">{note}</p>}
      <div className="pair">
        <button className="plain" disabled={busy} onClick={() => onOffer(null)}>Back</button>
        <button className="go" disabled={busy} onClick={() => void go()}>{buy ? "Buy privately" : "Pay out privately"}</button>
      </div>
      <p className="hint">{gone ? "This price has run out. The app asks again when you go on, and stops if the new one is worse." : "Your wallet signs and pays nothing here, so it does not appear."}</p>
    </>
  );
}
export const assetAmount = (id: AssetId | "usdt", n: bigint) => (id === "usdt" ? `${amount(n)} USDT` : `${tokens(n, ASSETS[id].decimals)} ${ASSETS[id].symbol}`);

/** A move out of the pool that was handed over and not seen to land. It can only be repeated with the same notes. */
export function OpenMove(p: SheetProps & Act & { attempt: Attempt }) {
  const { attempt: a, pool, held, busy, run } = p;
  const [offer, setOffer] = useState<Offer | null>(null);
  const again = () =>
    run("Asking for a new price", async () => {
      const same = { session: pool.session, relayer: pool.relayer!, client: chain, shares: BigInt(a.shares), inputs: a.inputs };
      setOffer(a.kind === "buy" ? await offerBuy({ ...same, nest: a.to, asset: a.asset as AssetId }) : await offerSend({ ...same, to: a.to }));
    });
  if (offer) return <OfferReview {...p} offer={offer} onOffer={setOffer} retry note="This repeats your last try with the same money, so only one of the two can arrive." />;
  return (
    <div className="stack">
      <p><strong>{a.kind === "buy" ? "Your last purchase" : "Your last payment"} is not confirmed yet:</strong> {amount(worth(BigInt(a.shares), held.rate))} USDT to {a.kind === "buy" ? "your vault" : short(a.to)}.</p>
      {a.txHash && <p><TxLink hash={a.txHash}>Open the transaction</TxLink></p>}
      <p>{p.unspent ? "It has taken nothing from the pool so far. Trying again uses the same money, so only one of the two can arrive." : "Nothing else leaves until it is confirmed."}</p>
      <button className={p.unspent ? "plain" : "go"} disabled={busy} onClick={() => void run("Looking at BNB Chain", p.refresh)}>Look again</button>
      {p.unspent && pool.relayer && <button className="go" disabled={busy} onClick={() => void again()}>Try the same again</button>}
      <p className="hint">Did it stay stuck? Taking that money back in public, under Take out, also ends it.</p>
    </div>
  );
}

/** Where money goes, with what anyone can tell about that address. */
export function Destination({ to, onTo, own, whose = "This is the wallet you deposited from.", anyway, onAnyway, what, disabled }: { whose?: string; to: string; onTo: (v: string) => void; own: boolean; anyway: boolean; onAnyway: (v: boolean) => void; what: string; disabled: boolean }) {
  return (
    <>
      <label>Send to
        <input value={to} onChange={(e) => onTo(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" required disabled={disabled} />
      </label>
      {own && (
        <div className="error stack">
          <p>{whose} {what}</p>
          <label className="agree">
            <input type="checkbox" checked={anyway} onChange={(e) => onAnyway(e.target.checked)} disabled={disabled} />
            <span>I want to send it there anyway.</span>
          </label>
        </div>
      )}
    </>
  );
}
/** Checks an address before money goes there, and says what is odd about it. */
export async function inspect(text: string): Promise<{ to: Address; odd: string | null }> {
  const to = parseAddress(text);
  const [code, sent] = await Promise.all([nestChain.getCode({ address: to }), nestChain.getTransactionCount({ address: to })]);
  if (code) return { to, odd: "That address is a contract. Go on only if you know it can send tokens out again. If it belongs to an exchange, check that it accepts this token on BNB Chain." };
  return { to, odd: sent === 0 ? "That address has never sent anything on BNB Chain. That is normal for a new one. Check every character: nobody can bring this money back." : null };
}
