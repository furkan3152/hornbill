import { useEffect, useState } from "react";
import { FAR, LEAST_IN, REFILLS, type Refill, UNREAD, mostHome } from "../core/config.ts";
import { filled, startOf, stays } from "../core/day.ts";
import { NAME } from "../name.ts";
import { remind } from "../remind.ts";
import type { Place } from "./Journey.tsx";
import { CENT, Choices, Panel, SAYS, Sheet, cents, current, inside, outside, same, when } from "./bits.tsx";
import { Icon } from "./icons.tsx";

const ONE = 10n ** 18n;
const DAY = 86_400;
const date = (at: number) => new Date(at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

/** How many stand before you on the list of suspects, in words that fit "… would be suspected before you". */
const before = (place: number) => (place === 2 ? "1 other" : `${place - 1} others`);

export function Home({ keeper, v, play, size, setSize, onDays, onSee, onOut, onAgain, onClose }: Place & { size: Refill; setSize: (r: Refill) => void; /** Days go by. */ onDays: () => void; onSee: () => void; onOut: () => void; onAgain: (step: "small" | "fill") => void; onClose: () => void }) {
  const [asking, setAsking] = useState<"high" | "early" | "unread" | null>(null);
  const [skipping, setSkipping] = useState(false);
  /** Until the page knows how a refill ended. */
  const [paying, setPaying] = useState(false);
  const [looked, setLooked] = useState(false);
  /** The refill that has just come in. */
  const [came, setCame] = useState<Refill | null>(null);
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
  const now = Date.now() / 1000;
  /** The day drawn for this small wallet. */
  const { day = 0 } = v.small.at(-1)!;
  const paid = (v.payments ?? []).some((p) => at && p.to && same(p.to, at));
  /** There is an older pocket to pay from. */
  const meanwhile = !paid && filled(v.payments, v.small, now);
  /** It has not come yet. It counts for the first refill of a small wallet: whoever comes in later could not have sent that one, so waiting helps the others no more. */
  const early = !paid && day > now;
  const busy = !!v.job || skipping || paying;
  /** Nothing to refill from, and nothing on its way there. */
  const empty = !inside(v).length && !v.sent && !v.job;
  /** All refills of one small wallet belong together, and people who come in now no longer hide this one. */
  const spent = high && paid && size <= reach;
  /** From when on a day can be drawn for this refill. Null when nobody can say. */
  const from = !c || size > reach || (high && smaller) ? null : startOf(c.enough, now);
  /** The day may have been drawn for a smaller refill. Then it is too early for this one, and it stays. */
  const draw = from !== null && !paid && !busy && !v.trouble && (early ? from < day && !stays(day, from, now, !meanwhile) : high || !day);
  const named = early && from !== null && from < day;
  useEffect(() => {
    if (draw) void keeper.plan(from!);
  }, [draw]);
  /** The practice run leads to the end of the story. */
  const show = !!play && paid && !looked && !busy;
  const refill = async (anyway?: boolean) => {
    setAsking(null);
    setCame(null);
    // What is left afterwards must not choose another one.
    setSize(size);
    setPaying(true);
    const done = await keeper.refill(size, anyway, v.open);
    setPaying(false);
    if (done) setCame(size);
    else if (keeper.view().trouble === UNREAD) setAsking("unread");
  };
  /** How many days to skip in the practice run. */
  const days = early ? Math.ceil((day - now) / DAY) : 7;
  const skip = async () => {
    setSkipping(true);
    setCame(null);
    onDays();
    // As long as the sun goes up and down in the street.
    await new Promise((r) => setTimeout(r, 2_300));
    await play!.skip(days);
    setSkipping(false);
  };

  const notes: { text: string; button?: string; go?: () => void }[] = [];
  if (v.job) notes.push({ text: `${SAYS[v.job.step]}…` });
  else if (v.trouble) notes.push({ text: v.trouble, button: "Close", go: () => void keeper.hush() });
  else if (v.open) notes.push({ text: `Your last payment is still on its way. ${NAME} keeps looking for it, so do not pay again.` });
  else if (came) notes.push({ text: `${came} USDT arrived in your pocket. One step back they find the pool now, not your savings.` });
  else if (v.sent) notes.push({ text: "Your deposit is on its way. BNB Chain has not confirmed it yet." });
  else if (outside(v) - v.loose!.usdt > CENT) notes.push({ text: `${cents(outside(v) - v.loose!.usdt)} USDT are out of the pool, but not turned back into USDT yet.`, button: "Finish it", go: onOut });
  else if (refused.length) notes.push({ text: "You can take the money out in public.", button: "Take it out", go: onOut });
  else if (waiting.length && size > reach) notes.push({ text: play ? "0xbow checks your money. That takes a few seconds here, often under an hour in real life, and at most 7 days." : "0xbow is checking your money: often under an hour, at most 7 days. You can close this page meanwhile." });
  else if (v.sealed === false && (empty || v.loose!.usdt >= BigInt(LEAST_IN) * ONE)) notes.push({ text: "Another app opened this refill wallet first, so its payments are not sealed. What is inside can still pay and go home. For new money, make a new refill wallet.", button: "Take it home", go: onOut });
  else if (empty) notes.push({ text: "Nothing of yours is in the pool now.", button: "Fill it again", go: () => onAgain("fill") });
  else if (v.loose!.usdt >= BigInt(LEAST_IN) * ONE) notes.push({ text: `${cents(v.loose!.usdt)} USDT more has reached your refill wallet.`, button: "Put it in", go: () => onAgain("fill") });
  else if (size > reach) notes.push(smaller ? { text: `Not enough is left for ${size} USDT. The fee comes on top, and about 1 USDT always stays behind.`, button: `Take ${smaller}`, go: () => setSize(smaller) } : { text: "What is left is too little for another refill.", button: "Take it home", go: onOut });
  else if (spent) notes.push({ text: "All refills of one pocket belong together. So let a new one get ready while you still pay from this one.", button: "Refill this one anyway", go: () => setAsking("high") });
  else if (high && smaller) notes.push({ text: `You would be easy to pick out. A refill of ${smaller} USDT hides better.`, button: `Take ${smaller}`, go: () => setSize(smaller) });
  else if (named) notes.push({ text: high ? "Today you would be easy to pick out. By then enough others may be in. A random day is harder to guess." : `${meanwhile ? "Pay from your old pocket meanwhile." : "Enough others are in."} Whoever knows ${NAME} looks for refills on the first day it says go, so yours is picked at random.`, ...(!play && { button: "Remind me", go: () => remind(day) }) });
  else if (high && from !== null) notes.push({ text: `You would be easy to pick out. As people come in at the moment, it may be time ${when(c!.enough!)}.` });
  else if (high) notes.push({ text: "You would be easy to pick out, and waiting alone may not change that: few people come in and stay. More money in the pool helps." });
  else if (c) {
    const more = paid ? " more" : "";
    const lasts = c.lasts > 1 ? `about ${c.lasts}${more} refills of ${size}, one a week` : `one${more} refill of ${size}`;
    notes.push({ text: `${play && !paid ? "The others are real, they use this pool today. " : ""}This pocket is good for ${lasts}. Then take a new one.` });
  }

  const others = before(c?.place ?? 1);
  const title = skipping ? "Days go by" : empty ? "Your refill wallet is empty" : v.job?.what === "refill" || paying ? "On its way" : came ? "It is in your pocket" : v.open ? "Still on its way" : refused.length ? "0xbow refused this deposit" : waiting.length && size > reach ? "0xbow checks your money" : size > reach ? "Not enough for this one" : !c ? "Your next refill" : spent ? "Time for a new pocket" : draw ? "Your next refill" : named ? (!play ? `Come back on ${date(day)}` : days === 1 ? "Come back tomorrow" : `Come back in ${days} days`) : !high ? "Good to go" : from === null ? "Too easy to pick out" : "Too early";
  const patch = (red: boolean) => `patch ${red ? "red" : ""}`;
  return (
    <>
      <Panel title={title} onClose={onClose}>
        {!empty && (
          <>
            <p className={`total ${high ? "" : "fine"}`} aria-live="polite"><strong className="figure">{c ? others : "…"}</strong>{" "}
              <span>{c ? `would be suspected before you${came ? " next time" : ""}, by time and amount. It takes at least ${FAR - 1}.` : "Looking for you the way a watcher would"}</span></p>
            <Choices legend="Refill, in USDT" name="size" options={REFILLS.map((r) => ({ value: r, label: String(r) }))} value={size} onChange={(r) => { setCame(null); setSize(r); }} disabled={busy} />
          </>
        )}
        {notes.slice(0, 1).map((n) => (
          <p key={n.text} className={`line ${v.trouble && !v.job ? "bad" : high && !v.job && !came ? "wait" : ""}`} role={v.trouble ? "alert" : "status"}>{n.text}{n.button && <button className="link" onClick={n.go}>{n.button}</button>}</p>
        ))}
        <dl className="places">
          <div><dt>{meanwhile ? "In the new pocket" : "In your pocket"}</dt><dd>{v.holds ? `${cents(v.holds.usdt)} USDT` : "…"}</dd></div>
          <div><dt>In the pool</dt><dd>{cents(worth)} USDT</dd></div>
        </dl>
        <hr />
        <nav className="ways" aria-label="Your wallet">
          {/* Two buttons, so that a press that began on one never ends on the other when a new count comes in. */}
          {!empty && (spent
            ? <button key="new" className={patch(!show)} disabled={busy} onClick={() => onAgain("small")}><Icon name="pocket" /><span>Take a new pocket</span></button>
            : <button key="refill" className={patch(!high && !early && !draw && !show && !came && !v.open && size <= reach)} disabled={busy || !c || size > reach} onClick={() => (high ? setAsking("high") : early || draw ? setAsking("early") : void refill())}><Icon name="pocket" /><span>Refill {size} USDT</span></button>)}
          {play && <button className={patch((high || early) && !paid)} disabled={busy || !ready.length} onClick={() => void skip()}><Icon name="days" /><span>{days === 1 ? "Skip a day" : early ? `Skip ${days} days` : "Skip a week"}</span></button>}
          <button className={patch(show)} onClick={() => { setLooked(true); onSee(); }}><Icon name="prints" /><span>What do they see?</span></button>
          <button className="patch" disabled={skipping} onClick={onOut}><Icon name="house" /><span>Take it home</span></button>
        </nav>
      </Panel>
      {asking && (
        <Sheet title={asking === "high" ? "You would be easy to pick out" : asking === "early" ? "Your day has not come" : "Its history could not be read"} onClose={() => setAsking(null)}>
          <p>{asking === "early" ? `Whoever knows ${NAME} looks for refills on the first day it says go. In our test they named the right wallet in 95% of those, and in about half to two thirds on a random day. A refill stays on the chain for good.` : asking === "high" ? `${c!.place === 1 ? "Nobody" : others} would be suspected before you, so whoever looks closely gets to you ${c!.place === 1 ? "at once" : "soon"}. And a refill stays on the chain for good. Better wait until at least ${FAR - 1} others do.` : UNREAD}</p>
          <div className="row">
            <button className="plain" onClick={() => void refill(asking === "unread")}>Refill anyway</button>
            <button className="go" onClick={() => setAsking(null)}>Wait</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
