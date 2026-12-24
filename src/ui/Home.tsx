import { type RefObject, useState } from "react";
import { LEAST_IN, REFILLS, type Refill, mostHome } from "../core/config.ts";
import { FAR } from "../core/guess.ts";
import { UNREAD } from "../core/pocket.ts";
import type { Scene } from "../scene/scene.ts";
import { type Place, current, inside } from "./Journey.tsx";
import { CENT, Choices, SAYS, Sheet, cents, outside, same, when } from "./bits.tsx";

const ONE = 10n ** 18n;
const DAYS = 5;

export function Home({ keeper, v, play, size, setSize, scene, aloft, onSee, onOut, onAgain }: Place & { size: Refill; setSize: (r: Refill) => void; scene: RefObject<Scene | null>; aloft: boolean; onSee: () => void; onOut: () => void; onAgain: (step: "small" | "fill") => void }) {
  const [asking, setAsking] = useState<"high" | "unread" | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [looked, setLooked] = useState(false);
  const c = v.counts?.[size];
  const { ready, waiting, refused } = v.pool!;
  const rate = v.rate ?? ONE;
  const worth = ([...ready, ...waiting].reduce((s, n) => s + n.shares, 0n) * rate) / ONE;
  /** What one refill can bring at the most, in whole USDT. */
  const reach = mostHome(ready, rate);
  /** Too close to the top of the list of suspects. */
  const high = !!c && c.place < FAR;
  /** The next smaller refill that would hide, or that there is money for. */
  const smaller = REFILLS.filter((r) => r < size && r <= reach && (size > reach || (v.counts?.[r].place ?? 0) >= FAR)).at(-1);
  const at = current(v);
  const paid = (v.payments ?? []).some((p) => at && p.to && same(p.to, at));
  const busy = !!v.job || skipping;
  /** Nothing to refill from, and nothing on its way there. */
  const empty = !inside(v).length && !v.sent && !v.job;
  /** The practice run leads to the end of the story. */
  const show = !!play && paid && !looked && !busy;
  const refill = async (anyway?: boolean) => {
    setAsking(null);
    if (!(await keeper.refill(size, anyway)) && keeper.view().trouble === UNREAD) setAsking("unread");
  };
  const skip = async () => {
    setSkipping(true);
    for (let i = 0; i < DAYS; i++) {
      scene.current?.turn();
      await play!.skip(1);
      await new Promise((r) => setTimeout(r, 550));
    }
    setSkipping(false);
  };

  const notes: { text: string; button?: string; go?: () => void }[] = [];
  if (v.job) notes.push({ text: `${SAYS[v.job.step]}…` });
  else if (v.trouble) notes.push({ text: v.trouble, button: "Close", go: keeper.hush });
  else if (v.open) notes.push({ text: "Your last payment is still on its way. Hornbill keeps looking for it, so do not pay again." });
  else if (v.sent) notes.push({ text: "Your deposit is on its way. BNB Chain has not confirmed it yet." });
  else if (outside(v) - v.loose!.usdt > CENT) notes.push({ text: `${cents(outside(v) - v.loose!.usdt)} USDT are out of the pool, but not turned back into USDT yet.`, button: "Finish it", go: onOut });
  else if (refused.length) notes.push({ text: "0xbow refused this deposit. You can take the money out in public.", button: "Take it out", go: onOut });
  else if (waiting.length && size > reach) notes.push({ text: play ? "0xbow checks your money. That takes a few seconds here, often under an hour in real life, and at most 7 days." : "0xbow is checking your money: often under an hour, at most 7 days. You can close this page meanwhile." });
  else if (empty) notes.push({ text: "Nothing of yours is in the pool now.", button: "Fill it again", go: () => onAgain("fill") });
  else if (v.loose!.usdt >= BigInt(LEAST_IN) * ONE) notes.push({ text: `${cents(v.loose!.usdt)} USDT more has reached your refill wallet.`, button: "Put it in", go: () => onAgain("fill") });
  else if (size > reach) notes.push(smaller ? { text: `Not enough is left for ${size} USDT. The fee comes on top, and about 1 USDT always stays behind.`, button: `Take ${smaller}`, go: () => setSize(smaller) } : { text: "What is left is too little for another refill.", button: "Take it home", go: onOut });
  else if (high && smaller) notes.push({ text: `Too high up. A refill of ${smaller} USDT would hide better.`, button: `Take ${smaller}`, go: () => setSize(smaller) });
  // New people no longer help this small wallet.
  else if (high && paid) notes.push({ text: "Too high up. This small wallet has had its refills: people who come in now no longer hide it.", button: "Take a new one", go: () => onAgain("small") });
  else if (high) notes.push({ text: Number.isFinite(c.enough) ? `Too high up. As people come in at the moment, you may be far enough down ${when(c.enough!)}.` : "Too high up, and waiting does not help: few have put in as little as you. More money in the pool would." });
  else if (play && !paid) notes.push({ text: "Far enough down. The others on it are real: they use this pool today." });
  else if (!paid) notes.push({ text: "Far enough down. Some days more are better still, because others know this page too." });

  return (
    <>
      <section className={`hud ${aloft ? "aside" : ""}`} aria-label="Your next refill">
        {!empty && (
          <>
            <p className="total" aria-live="polite"><strong>{c ? `No. ${c.place}` : "…"}</strong>{" "}
              {c ? `${c.place > 1 ? "or so " : ""}on the watchers’ list of suspects for this refill, if they go by time and amount` : "Looking for you the way a watcher would"}</p>
            <Choices legend="Refill, in USDT" name="size" options={REFILLS.map((r) => ({ value: r, label: String(r) }))} value={size} onChange={setSize} disabled={busy} />
          </>
        )}
        {notes.slice(0, 1).map((n) => (
          <p key={n.text} className={`line ${v.trouble && !v.job ? "bad" : high && !v.job ? "wait" : ""}`} role={v.trouble ? "alert" : "status"}>{n.text}{n.button && <button className="link" onClick={n.go}>{n.button}</button>}</p>
        ))}
        <dl className="places">
          <div><dt>Small wallet</dt><dd>{v.holds ? `${cents(v.holds.usdt)} USDT` : "…"}</dd></div>
          <div><dt>In Privacy Pools</dt><dd>{cents(worth)} USDT</dd></div>
        </dl>
      </section>
      <nav className="plank" aria-label="Your wallet">
        <button className={show ? "next" : ""} onClick={() => { setLooked(true); onSee(); }}>What do they see?</button>
        {play && <button className={high && !paid ? "next" : ""} disabled={busy || !ready.length} onClick={() => void skip()}>Skip {DAYS} days</button>}
        {!empty && <button className={high || show ? "" : "next"} disabled={busy || !c || size > reach} onClick={() => (high ? setAsking("high") : void refill())}>Refill {size} USDT</button>}
        <button disabled={skipping} onClick={onOut}>Take it home</button>
      </nav>
      {asking && (
        <Sheet title={asking === "high" ? "You are too high on the list" : "Its history could not be read"} onClose={() => setAsking(null)}>
          <p>{asking === "high" ? `${c!.place === 1 ? "You are the first suspect" : `About No. ${c!.place}`}: whoever looks closely gets to you at once, and a refill stays on the chain for good. From No. ${FAR} on we call it hidden, and further down is better.` : UNREAD}</p>
          <div className="row">
            <button className="plain" onClick={() => void refill(asking === "unread")}>Refill anyway</button>
            <button className="go" onClick={() => setAsking(null)}>Wait</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
