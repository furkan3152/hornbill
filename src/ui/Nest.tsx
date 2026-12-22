import { useState } from "react";
import { type Address, parseEther } from "viem";
import type { NestFile } from "../core/backup.ts";
import { type Buy as Bought, type Check, linkedCrowd } from "../core/checks.ts";
import { ASSETS, ASSET_IDS, type AssetId, BUCKETS, PP_USDT, factory } from "../core/config.ts";
import { type Exit, assertNest, swapInNest } from "../core/exit.ts";
import { tbillMarket } from "../core/market.ts";
import { type Offer, offerBuy, reach } from "../core/spend.ts";
import { now } from "../moves.ts";
import { backupProven, damagedNests, nests, setActiveNest } from "../store.ts";
import { chain, nestChain } from "../wallet.ts";
import { type SheetProps, checksFor, inNest, sum, worth } from "./Account.tsx";
import { Broken } from "./Broken.tsx";
import { Build, Prove, download } from "./Build.tsx";
import { FLYING, OfferReview, OpenMove, OpenOrder, Sign, assetAmount } from "./Order.tsx";
import { Plan } from "./Plan.tsx";
import { type Act, AddressLink, Choices, Select, Sheet, Tabs, amount, short, useAction, useStep } from "./bits.tsx";

export type Built = SheetProps & Act & { nest: NestFile };
type Tab = "buy" | "plan" | "swap";

export function Nest(p: SheetProps) {
  const { busy, run, status } = useAction();
  const act = { busy, run };
  const { nest, proven, attempt } = p.kept;
  const flying = p.planDue !== null && p.planDue.kind !== "wait" && p.planDue.kind !== "done" && p.planDue.kind !== "ended";
  const [tab, setTab] = useState<Tab>(flying || p.kept.planLost ? "plan" : "buy");
  /** Another nest: to be built or loaded, or built and not yet proven. */
  const [adding, setAdding] = useState<"build" | "load" | NestFile | null>(null);
  const lost = (w: string) => p.kept.broken.some((b) => b.what === w);
  let title = "Vault";
  let body;
  if (lost("nest") && !adding) {
    title = "Load your vault file";
    body = <><p className="error">{p.kept.broken.find((b) => b.what === "nest")!.text}</p><Build {...act} restore onNest={p.reread} />
      {!busy && <p className="hint which">
        {nests().filter(backupProven).map((n) => <button key={n.nest} className="link" onClick={() => { setActiveNest(n.nest); p.reread(); }}>Go to {short(n.nest)}</button>)}
        <button className="link" onClick={() => setAdding("build")}>Build a new one</button>
      </p>}</>;
  } else if (!factory()) body = <p>The vault contract is not on BNB Chain yet, so this step is closed. A deposit keeps earning interest in the pool, and you can take it back in public.</p>;
  else if (adding && typeof adding !== "string") {
    title = "Keep the way back in";
    body = <><Prove {...act} key={adding.nest} nest={adding} onNest={() => { setAdding(null); p.reread(); }} />{!busy && <button className="link" onClick={() => setAdding(null)}>Back to {short(nest?.nest ?? adding.nest)}</button>}</>;
  } else if (!nest || adding) {
    title = adding ? "Another vault" : "Build your vault";
    body = <><Build {...act} restore={adding === "load"} onNest={(n) => { setAdding((nest || lost("nest")) && !backupProven(n) ? n : null); p.reread(); }} />{adding && !busy && <button className="link" onClick={() => setAdding(null)}>Back</button>}</>;
  } else if (!proven) {
    title = "Keep the way back in";
    body = <Prove {...act} key={nest.nest} nest={nest} onNest={p.reread} />;
  } else {
    const built: Built = { ...p, ...act, nest };
    const open = attempt ?? p.kept.plan?.runs.find((r) => r.state === "sent")?.attempt ?? null;
    body = (
      <>
        <Tabs options={[["buy", "Buy now"], ["plan", "Plan"], ["swap", "Swap"]]} value={tab} onChange={setTab} disabled={busy} />
        {tab === "swap" ? lost("order") ? <Broken {...p} {...act} what="order" /> : <Swap {...built} /> : tab === "plan" && p.kept.planLost ? <Plan {...built} /> : lost("move") ? <Broken {...p} {...act} what="move" /> : open ? open.kind === "buy" ? <OpenMove {...built} attempt={open} /> : <p>Your last payment out of the pool is not confirmed yet. Nothing else leaves until it is. Look under Take out.</p> : tab === "plan" ? <Plan {...built} /> : <Buy {...built} />}
        {!busy && <Which nest={nest} reread={p.reread} onAdd={setAdding} />}
      </>
    );
  }
  return (
    <Sheet title={title} onClose={p.onClose} busy={busy}>
      {body}
      {status}
    </Sheet>
  );
}

/** Which nest this is, and the others on this device. */
function Which({ nest, reread, onAdd }: { nest: NestFile; reread: () => void; onAdd: (a: "build" | "load" | NestFile) => void }) {
  const others = nests().filter((n) => n.nest !== nest.nest);
  return (
    <p className="hint which">
      Vault <AddressLink address={nest.nest} />
      <button className="link" onClick={() => download(nest)}>Save its file</button>
      {others.map((n) => backupProven(n) ? <button key={n.nest} className="link" onClick={() => { setActiveNest(n.nest); reread(); }}>Go to {short(n.nest)}</button> : <button key={n.nest} className="link" onClick={() => onAdd(n)}>Finish {short(n.nest)}</button>)}
      {damagedNests().map((a: Address) => <button key={a} className="link" onClick={() => onAdd("load")}>{short(a)} is damaged here: load its file</button>)}
      <button className="link" onClick={() => onAdd("build")}>Another vault</button>
    </p>
  );
}

const MARK: Record<Check["verdict"], string> = { good: "Good", weak: "Weak", unknown: "Unknown" };
/** Null when it was not read. */
export const crowdFor = (p: Built, buys: readonly Bought[]) => {
  const earlier = p.held.bought;
  return p.held.deposits && earlier && linkedCrowd(p.held.deposits, p.address, PP_USDT, [...earlier, ...buys]);
};

export async function priceFor(p: Built, asset: AssetId, shares: number): Promise<Offer> {
  await assertNest(nestChain, p.nest);
  return offerBuy({ session: p.pool.session, relayer: p.pool.relayer!, client: chain, nest: p.nest.nest, asset, shares: parseEther(String(shares)) });
}
const when = (t: number) => `on ${new Date(t * 1000).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })}, your time`;
/** What each one is, in one honest line. */
export const ABOUT: Record<AssetId, string> = {
  sgov: "Follows a fund of US Treasury bills. It is a claim on Ondo, not on the bills, and trades on US working days.",
  xaut: "Follows the gold price, issued by Tether. It can fall for years.",
  btcb: "Follows Bitcoin, issued by Binance. It can lose half its value in months.",
  wbnb: "BNB itself, wrapped as a token. It can lose half its value in months.",
};

function Buy(p: Built) {
  const { held, address, busy, run, pool } = p;
  const most = reach(held.notes.ready);
  const options = BUCKETS.filter((b) => parseEther(String(b)) <= most);
  const [shares, setShares] = useState<number>(BUCKETS[0]);
  const [asset, setAsset] = useState<AssetId>(() => (tbillMarket(now()).open ? "sgov" : "xaut"));
  const [anyway, setAnyway] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [checking, setChecking] = useState(false);
  useStep(checking);
  if (!pool.relayer) return <p>This account was opened only to take money home. Reload the page and open it the normal way to buy.</p>;
  if (options.length === 0)
    return <p>{held.notes.waiting.length > 0 ? "Your vault is ready. When the pool has cleared your deposit, you can buy here." : held.notes.ready.length > 0 ? `What is left in the pool is less than the smallest purchase, ${amount(worth(parseEther(String(BUCKETS[0])), held.rate))} USDT.` : "Your vault is ready. Put in USDT first, then buy here."}</p>;
  if (offer) return <OfferReview {...p} offer={offer} onOffer={setOffer} />;

  const checks = checksFor(held, address, parseEther(String(shares)));
  const market = tbillMarket(now());
  const careful = checks.some((c) => c.verdict !== "good");
  if (!checking)
    return (
      <>
        <Choices legend="Save in" name="asset" options={ASSET_IDS.map((id) => ({ value: id, label: ASSETS[id].name, note: id === "sgov" && !market.open ? "market closed" : undefined }))} value={asset} onChange={setAsset} />
        <p className="hint">{ABOUT[asset]}{asset === "sgov" && !market.open && ` It is closed now${market.opens ? ` and opens ${when(market.opens)}` : ""}.`}</p>
        <Choices legend="Amount" name="buy" options={options.map((b) => ({ value: b as number, label: `${amount(worth(parseEther(String(b)), held.rate))} USDT` }))} value={shares} onChange={(b) => { setShares(b); setAnyway(false); }} />
        {sum(held.notes.ready) > most && <p className="hint">One purchase can use two deposits. For the rest, buy again.</p>}
        <button className="go" onClick={() => setChecking(true)}>Check how private it is</button>
      </>
    );
  return (
    <>
      <h3>Could someone guess it was you?</h3>
      <ul className="checks">
        {checks.map((c) => <li key={c.id} className={c.verdict}><strong>{MARK[c.verdict]}</strong><span>{c.text}</span></li>)}
      </ul>
      {careful && (
        <label className="agree">
          <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} disabled={busy} />
          <span>I read this and want to go on now.</span>
        </label>
      )}
      <button className="go" disabled={busy || (careful && !anyway)} onClick={() => void run(FLYING.quote, async () => setOffer(await priceFor(p, asset, shares)))}>See the price</button>
      {!busy && <button className="plain" onClick={() => setChecking(false)}>Back</button>}
    </>
  );
}

const PARTS = [{ value: 100, label: "All" }, { value: 50, label: "Half" }, { value: 25, label: "A quarter" }] as const;

function Swap(p: Built) {
  const { held, nest, kept, busy, run } = p;
  const has = inNest(held);
  const [from, setFrom] = useState<AssetId | "usdt">(has[0]?.id ?? "usdt");
  const [into, setInto] = useState<AssetId | "usdt">(from === "btcb" ? "sgov" : "btcb");
  const [part, setPart] = useState<number>(100);
  const [exit, setExit] = useState<Exit | null>(null);
  if (kept.order) return <OpenOrder {...p} nest={nest.nest} order={kept.order} />;
  if (!held.nest) return <p>Looking into this vault.</p>;
  if (has.length === 0) return <p>There is nothing in this vault to swap yet.</p>;
  if (exit) return <Sign {...p} exit={exit} to={null} done={(link) => <>Swapped inside the vault. {link}</>} onBack={() => setExit(null)} />;
  const own = has.find((x) => x.id === from) ?? has[0]!;
  const n = (own.n * BigInt(part)) / 100n;
  const goals = (["usdt", ...ASSET_IDS] as const).filter((id) => id !== own.id);
  const goal = goals.includes(into as never) ? into : goals[0]!;
  const name = (id: AssetId | "usdt") => (id === "usdt" ? "USDT" : ASSETS[id].name);
  return (
    <>
      <Select label="From" options={has.map((x) => ({ value: x.id, label: name(x.id) }))} value={own.id} onChange={setFrom} disabled={busy} />
      <Choices legend="How much" name="part" options={PARTS} value={part as 100} onChange={setPart} disabled={busy} />
      <Select label="Into" options={goals.map((id) => ({ value: id, label: name(id) }))} value={goal} onChange={setInto} disabled={busy} />
      <p className="hint">{goal !== "usdt" && ABOUT[goal]} Everyone sees this vault trade; the chain does not say it is yours.</p>
      <button className="go" disabled={busy} onClick={() => void run("Asking for a price", async () => { await assertNest(nestChain, nest); setExit(await swapInNest({ client: nestChain, nest: nest.nest, from: own.id, into: goal, amount: n })); })}>See the price for {assetAmount(own.id, n)}</button>
    </>
  );
}
