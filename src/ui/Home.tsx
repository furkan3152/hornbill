import { type RefObject, useState } from "react";
import { LEAST_IN, REFILLS, type Refill, mostOut } from "../core/config.ts";
import { TOO_FEW } from "../core/crowd.ts";
import { UNREAD } from "../core/pocket.ts";
import type { Scene } from "../scene/scene.ts";
import { type Place, current, inside } from "./Journey.tsx";
import { CENT, Choices, SAYS, Sheet, cents, outside, same, when } from "./bits.tsx";

const ONE = 10n ** 18n;
const DAYS = 5;

export function Home({ keeper, v, play, size, setSize, scene, aloft, onSee, onOut, onAgain }: Place & { size: Refill; setSize: (r: Refill) => void; scene: RefObject<Scene | null>; aloft: boolean; onSee: () => void; onOut: () => void; onAgain: (step: "small" | "fill") => void }) {
  const [asking, setAsking] = useState<"few" | "unread" | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [looked, setLooked] = useState(false);
  const c = v.counts?.[size];
  const { ready, waiting, refused } = v.pool!;
  const rate = v.rate ?? ONE;
  const worth = ([...ready, ...waiting].reduce((s, n) => s + n.shares, 0n) * rate) / ONE;
  /** What one refill can bring at the most. */
  const reach = (mostOut(ready) * rate) / ONE;
  const few = !!c && c.after < TOO_FEW;
  const at = current(v);
  const paid = (v.payments ?? []).some((p) => at && p.to && same(p.to, at));
  /** New people no longer help this small wallet. */
  const spent = few && paid && c.enough === Infinity;
  const less = REFILLS.some((r) => r < size && (v.counts?.[r].after ?? 0) >= TOO_FEW) ? "Take a smaller amount, or go" : "Go";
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
  else if (waiting.length && !ready.length) notes.push({ text: play ? "0xbow checks your money. That takes a few seconds here, often under an hour in real life, and at most 7 days." : "0xbow is checking your money: often under an hour, at most 7 days. You can close this page meanwhile." });
  else if (empty) notes.push({ text: "Nothing of yours is in the pool now.", button: "Fill it again", go: () => onAgain("fill") });
  else if (v.loose!.usdt >= BigInt(LEAST_IN) * ONE) notes.push({ text: `${cents(v.loose!.usdt)} USDT more has reached your refill wallet.`, button: "Put it in", go: () => onAgain("fill") });
  else if (spent) notes.push({ text: `This small wallet has had its refills: people who come in now no longer hide it. ${less} on with a new small wallet.`, button: "New small wallet", go: () => onAgain("small") });
  else if (few) notes.push({ text: Number.isFinite(c.enough) && c.enough ? `Wait until it says ${TOO_FEW}. As people come in at the moment, that may be ${when(c.enough)}. Some days more are better still.` : "Hardly anybody puts in this much. Take a smaller amount." });
  else if (play && !paid) notes.push({ text: `Counted with the people who really put money into this pool during the last ${Math.round((Date.now() / 1000 - ready[0]!.time) / 86_400)} days.` });
  else if (!paid) notes.push({ text: "Enough for a refill. Some days more are better still, because others know this page too." });

  return (
    <>
      <section className={`hud ${aloft ? "aside" : ""}`} aria-label="Your next refill">
        {!empty && (
          <>
            <p className="total" aria-live="polite"><strong>{c ? c.after : "…"}</strong>
              {c ? `${c.after === 1 ? "other person" : "other people"} came in after you and could have sent this refill${c.after ? `, ${c.alike || "none"} of them with a small sum like yours` : ""}` : "Counting the people in the pool"}</p>
            <Choices legend="Refill, in USDT" name="size" options={REFILLS.map((r) => ({ value: r, label: String(r) }))} value={size} onChange={setSize} disabled={busy} />
          </>
        )}
        {notes.slice(0, 1).map((n) => (
          <p key={n.text} className={`line ${v.trouble && !v.job ? "bad" : few && !v.job ? "wait" : ""}`} role={v.trouble ? "alert" : "status"}>{n.text}{n.button && <button className="link" onClick={n.go}>{n.button}</button>}</p>
        ))}
        <dl className="places">
          <div><dt>Small wallet</dt><dd>{v.holds ? `${cents(v.holds.usdt)} USDT` : "…"}</dd></div>
          <div><dt>In Privacy Pools</dt><dd>{cents(worth)} USDT</dd></div>
        </dl>
      </section>
      <nav className="plank" aria-label="Your wallet">
        <button className={show ? "next" : ""} onClick={() => { setLooked(true); onSee(); }}>What do they see?</button>
        {play && <button className={few && !paid ? "next" : ""} disabled={busy || !ready.length} onClick={() => void skip()}>Skip {DAYS} days</button>}
        {!empty && <button className={few || show ? "" : "next"} disabled={busy || !c || reach < BigInt(size) * ONE} onClick={() => (few ? setAsking("few") : void refill())}>Refill {size} USDT</button>}
        <button disabled={skipping} onClick={onOut}>Take it home</button>
      </nav>
      {asking && (
        <Sheet title={asking === "few" ? "Too few people yet" : "Its history could not be read"} onClose={() => setAsking(null)}>
          <p>{asking === "few" ? `${c!.after === 0 ? "Nobody has" : c!.after === 1 ? "One other person has" : `Only ${c!.after} other people have`} come in after you. Whoever looks closely will think of you first, and a refill stays on the chain for good.` : UNREAD}</p>
          <div className="row">
            <button className="plain" onClick={() => void refill(asking === "unread")}>Refill anyway</button>
            <button className="go" onClick={() => setAsking(null)}>Wait</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
