import { useState } from "react";
import { type Address, parseEther } from "viem";
import { ASSETS, type AssetId, BUCKETS } from "../core/config.ts";
import { type Exit, takeOut } from "../core/exit.ts";
import { type Step, sharesToUsdt, takeOutInPublic } from "../core/flows.ts";
import { type Offer, offerSend, reach } from "../core/spend.ts";
import { readRegistration } from "../core/pool.ts";
import { withLock } from "../store.ts";
import { chain, nestChain } from "../wallet.ts";
import { DUST, type Holdings, type SheetProps, inNest, isChange, worth } from "./Account.tsx";
import { Broken } from "./Broken.tsx";
import { Destination, FLYING, OfferReview, OpenMove, OpenOrder, Sign, type Signing, assetAmount, inspect } from "./Order.tsx";
import { type Act, Choices, Sheet, Tabs, amount, short, useAction } from "./bits.tsx";

const HOME: Record<Step, string> = {
  proof: "Making a proof in this browser",
  allow: "Confirm in your wallet: allow the pool to turn exactly this back into USDT",
  deposit: "",
  leave: "Confirm in your wallet: leave the pool",
  redeem: "Confirm in your wallet: turn it into USDT",
};
type From = "nest" | "mist" | "home";

export function TakeOut(p: SheetProps) {
  const { busy, run, status } = useAction();
  const act = { busy, run };
  const { ready, waiting, refused } = p.held.notes;
  const { nest, attempt, order, broken } = p.kept;
  const lost = (w: string) => broken.some((b) => b.what === w);
  const holds = nest !== null && (inNest(p.held).length > 0 || order !== null || lost("order"));
  const pays = p.pool.relayer !== null && (ready.length > 0 || attempt?.kind === "send" || lost("move"));
  const mine = ready.length + waiting.length + refused.length > 0;
  const tabs = [...(holds ? [["nest", "From the vault"] as const] : []), ...(pays ? [["mist", "Privately"] as const] : []), ...(mine ? [["home", "In public"] as const] : [])];
  const [pick, setPick] = useState<From | null>(attempt?.kind === "send" && pays ? "mist" : null);
  const from = tabs.find(([t]) => t === pick)?.[0] ?? tabs[0]?.[0];
  return (
    <Sheet title="Take out" onClose={p.onClose} busy={busy}>
      {p.held.loose > DUST && <Halfway {...p} {...act} />}
      {tabs.length > 1 && <Tabs options={tabs} value={from!} onChange={setPick} disabled={busy} />}
      {from === "nest" && lost("order") ? <Broken {...p} {...act} what="order" />
        : from === "mist" && lost("move") ? <Broken {...p} {...act} what="move" />
        : from === "nest" ? order ? <OpenOrder {...p} {...act} nest={nest!.nest} order={order} /> : <FromNest {...p} {...act} nest={nest!} />
        : from === "mist" ? attempt ? <OpenMove {...p} {...act} attempt={attempt} /> : <Pay {...p} {...act} />
        : from === "home" ? <Home {...p} {...act} />
        : p.held.loose > DUST ? null : nest && !p.held.nest ? <p>Looking into your vault.</p> : <p>Nothing to take out yet.{!nest && " If you have a vault on another device, open its file under Vault first."}</p>}
      {p.deep && !busy && <p className="hint deep">Is a deposit missing here?<button className="link" onClick={p.deep}>Search BNB Chain itself</button></p>}
      {status}
    </Sheet>
  );
}

/** A deposit left the pool, but the steps after that were cancelled or failed. */
function Halfway({ pool, held, finish, busy, run }: SheetProps & Act) {
  const go = () =>
    run("Reading the price", async (say) => {
      await sharesToUsdt(pool, held.loose, (s) => say(HOME[s]));
      await finish("back", "The USDT is back in your wallet, where anyone can see it.");
    });
  return (
    <div className="stack notice">
      <p><strong>One step is left.</strong> About {amount(worth(held.loose, held.rate))} USDT has left the pool and sits in your wallet as ppUSDT.</p>
      <button className="go" disabled={busy} onClick={() => void go()}>Turn it into USDT</button>
    </div>
  );
}

const sameAs = (a: string, b: string) => a.trim().toLowerCase() === b.toLowerCase();

/** `address`: the wallet that put money in, when it is known. */
export function FromNest(p: Signing & { address?: string; held: Pick<Holdings, "nest" | "prices"> }) {
  const { address, held, nest, busy, run } = p;
  const has = inNest(held);
  const [asset, setAsset] = useState(has[0]?.id);
  const [to, setTo] = useState("");
  const [as, setAs] = useState<"usdt" | "token">("usdt");
  const [anyway, setAnyway] = useState(false);
  const [exit, setExit] = useState<{ exit: Exit; to: Address; odd: string | null } | null>(null);
  /** An address that turned out to have put money into the pool itself. */
  const [seenIn, setSeenIn] = useState<string | null>(null);
  const mine = address !== undefined && sameAs(to, address);
  const own = mine || (seenIn !== null && sameAs(to, seenIn));
  if (has.length === 0) return <p>This vault is empty.</p>;
  if (exit) return <Sign {...p} exit={exit.exit} to={exit.to} warn={exit.odd} done={(link) => <>Sent to {short(exit.to)}. {link}</>} onBack={() => setExit(null)} />;
  const picked = has.find((x) => x.id === asset) ?? has[0]!;
  const alone = picked.id === "usdt";
  const look = () =>
    run("Asking for a price", async () => {
      const seen = await inspect(to);
      if (!own && (await readRegistration(nestChain, seen.to))) return setSeenIn(seen.to);
      setExit({ exit: await takeOut({ client: nestChain, nest: nest.nest, to: seen.to, asset: picked.id, as: alone ? "token" : as }), to: seen.to, odd: seen.odd });
    });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void look(); }}>
      {has.length > 1 ? <Choices legend="Take out" name="asset" options={has.map((x) => ({ value: x.id, label: assetAmount(x.id, x.n) }))} value={picked.id} onChange={setAsset} disabled={busy} /> : <p>Everything in the vault: {assetAmount(picked.id, picked.n)}.</p>}
      {held.nest!.usdt > 0n && picked.id !== "usdt" && <p className="hint">The {amount(held.nest!.usdt)} USDT in the vault goes along.</p>}
      {!alone && <Choices legend="Arrives as" name="as" options={[{ value: "usdt", label: "USDT" }, { value: "token", label: ASSETS[picked.id as AssetId].symbol }]} value={as} onChange={setAs} disabled={busy} />}
      <Destination to={to} onTo={(v) => { setTo(v); setAnyway(false); }} own={own} whose={mine ? undefined : "This address is registered with the pool, so everyone can see that it puts money in."} anyway={anyway} onAnyway={setAnyway} what={mine ? "Sending here shows everyone, for good, that the vault is yours." : "If it is yours, sending here shows everyone, for good, that the vault is yours too."} disabled={busy} />
      <button className="go" disabled={busy || (own && !anyway)}>{as === "usdt" && !alone ? "See the price" : "Check it"}</button>
    </form>
  );
}

/** Plain USDT to any address, sent by the relayer. */
function Pay(p: SheetProps & Act) {
  const { address, pool, held, busy, run } = p;
  const most = reach(held.notes.ready);
  const parts = BUCKETS.filter((b) => parseEther(String(b)) < most).map((b) => parseEther(String(b)));
  const [shares, setShares] = useState(String(most));
  const [to, setTo] = useState("");
  const [anyway, setAnyway] = useState(false);
  const [offer, setOffer] = useState<{ offer: Offer; odd: string | null } | null>(null);
  const own = sameAs(to, address);
  if (offer) return <OfferReview {...p} offer={offer.offer} onOffer={(o) => setOffer(o && { offer: o, odd: offer.odd })} note={offer.odd} />;
  const look = () =>
    run(FLYING.quote, async () => {
      const seen = await inspect(to);
      setOffer({ offer: await offerSend({ session: pool.session, relayer: pool.relayer!, client: chain, to: seen.to, shares: BigInt(shares) }), odd: seen.odd });
    });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void look(); }}>
      <p>A relayer pays out USDT from the pool. Everyone sees that someone in the pool paid this address. The chain does not say it was you.</p>
      <Choices legend="Amount" name="pay" options={[...parts.map((s) => ({ value: String(s), label: `${amount(worth(s, held.rate))} USDT` })), { value: String(most), label: `${amount(worth(most, held.rate))} USDT`, note: held.notes.ready.length > 2 ? "your two largest" : "everything cleared" }]} value={shares} onChange={setShares} disabled={busy} />
      <p className="hint">A fixed amount looks like other people’s. Taking everything can match what you put in.</p>
      <Destination to={to} onTo={(v) => { setTo(v); setAnyway(false); }} own={own} anyway={anyway} onAnyway={setAnyway} what="Paying out to it privately gains nothing: everyone already knows it uses the pool." disabled={busy} />
      <button className="go" disabled={busy || (own && !anyway)}>See the fee</button>
    </form>
  );
}

/** Ragequit: always open, never private. */
function Home({ address, pool, held, kept, finish, refresh, busy, run }: SheetProps & Act) {
  const { ready, waiting, refused } = held.notes;
  const rows = [...ready.map((n) => ({ ...n, state: "Cleared" })), ...waiting.map((n) => ({ ...n, state: "Being checked" })), ...refused.map((n) => ({ ...n, state: "Not accepted" }))];
  const [pick, setPick] = useState(rows[0]!.commitment);
  const [anyway, setAnyway] = useState(false);
  const note = rows.find((n) => n.commitment === pick) ?? rows[0]!;
  const tells = note.state !== "Being checked" && isChange(note, held.deposits);
  const back = () =>
    run("Preparing", (say) =>
      withLock("deposit", async () => {
        await takeOutInPublic(pool, note.commitment, (s) => say(HOME[s])).catch((e) => {
          void refresh();
          throw e;
        });
        await finish("back", "The USDT is back in your wallet, where anyone can see it.");
      }),
    );
  return (
    <>
      <p>For emergencies, or when the pool says no. It sends a deposit straight back to {short(address)} as USDT, and <strong>everyone can see it</strong>. You confirm up to three steps and pay their fees in BNB.</p>
      <Choices legend="Deposit" name="deposit" options={rows.map((n) => ({ value: n.commitment, label: `${amount(worth(n.shares, held.rate))} USDT`, note: n.state.toLowerCase() }))} value={note.commitment} onChange={(c) => { setPick(c); setAnyway(false); }} disabled={busy} />
      {tells && (
        <div className="error stack">
          <p>{held.deposits ? <><strong>This is what was left after a purchase or a payment.</strong> Taking it back shows everyone where that one went{kept.nest && ", so your vault too"}.</> : <><strong>The pool’s public index did not answer.</strong> If this was left after a purchase, taking it back shows everyone that the vault is yours.</>} {pool.relayer && note.state === "Cleared" && "Paying it out privately does not."}</p>
          <label className="agree">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} disabled={busy} />
            <span>I accept that my wallet and where that money went will be linked for good.</span>
          </label>
        </div>
      )}
      <button className="go" disabled={busy || (tells && !anyway)} onClick={() => void back()}>Take back in public</button>
    </>
  );
}
