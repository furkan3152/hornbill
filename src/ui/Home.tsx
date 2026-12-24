import { useState } from "react";
import { LEAST_IN, REFILLS, type Refill, mostHome } from "../core/config.ts";
import { FAR } from "../core/guess.ts";
import { UNREAD } from "../core/pocket.ts";
import { NAME } from "../name.ts";
import { remind } from "../remind.ts";
import { type Place, current, inside } from "./Journey.tsx";
import { CENT, Choices, Panel, SAYS, Sheet, cents, outside, same, when } from "./bits.tsx";
import { Icon } from "./icons.tsx";

const ONE = 10n ** 18n;
const DAYS = 5;

export function Home({ keeper, v, play, size, setSize, onDays, onSee, onOut, onAgain, onClose }: Place & { size: Refill; setSize: (r: Refill) => void; /** Days go by. */ onDays: () => void; onSee: () => void; onOut: () => void; onAgain: (step: "small" | "fill") => void; onClose: () => void }) {
  const [asking, setAsking] = useState<"high" | "unread" | null>(null);
  const [skipping, setSkipping] = useState(false);
  const [looked, setLooked] = useState(false);
  const c = v.counts?.[size];
  const { ready, waiting, refused } = v.pool!;
  const rate = v.rate ?? ONE;
  const worth = ([...ready, ...waiting].reduce((s, n) => s + n.shares, 0n) * rate) / ONE;
  /** What one refill can bring at the most, in whole USDT. */
  const reach = mostHome(ready, rate);
  /** How many refills of this size are in it, with the relayer's fee on top of each. */
  const left = Math.floor(Math.max(0, Number(worth / 10n ** 16n) / 100 - 1) / (size + 0.05));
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
    onDays();
    // As long as the sun goes up and down in the street.
    await new Promise((r) => setTimeout(r, 2_300));
    await play!.skip(DAYS);
    setSkipping(false);
  };

  const notes: { text: string; button?: string; go?: () => void }[] = [];
  if (v.job) notes.push({ text: `${SAYS[v.job.step]}…` });
  else if (v.trouble) notes.push({ text: v.trouble, button: "Close", go: keeper.hush });
  else if (v.open) notes.push({ text: `Your last payment is still on its way. ${NAME} keeps looking for it, so do not pay again.` });
  else if (v.sent) notes.push({ text: "Your deposit is on its way. BNB Chain has not confirmed it yet." });
  else if (outside(v) - v.loose!.usdt > CENT) notes.push({ text: `${cents(outside(v) - v.loose!.usdt)} USDT are out of the pool, but not turned back into USDT yet.`, button: "Finish it", go: onOut });
  else if (refused.length) notes.push({ text: "0xbow refused this deposit. You can take the money out in public.", button: "Take it out", go: onOut });
  else if (waiting.length && size > reach) notes.push({ text: play ? "0xbow checks your money. That takes a few seconds here, often under an hour in real life, and at most 7 days." : "0xbow is checking your money: often under an hour, at most 7 days. You can close this page meanwhile." });
  else if (v.sealed === false && (empty || v.loose!.usdt >= BigInt(LEAST_IN) * ONE)) notes.push({ text: "Another app opened this refill wallet first, so its payments are not sealed. What is inside can still pay and go home. For new money, make a new refill wallet.", button: "Take it home", go: onOut });
  else if (empty) notes.push({ text: "Nothing of yours is in the pool now.", button: "Fill it again", go: () => onAgain("fill") });
  else if (v.loose!.usdt >= BigInt(LEAST_IN) * ONE) notes.push({ text: `${cents(v.loose!.usdt)} USDT more has reached your refill wallet.`, button: "Put it in", go: () => onAgain("fill") });
  else if (size > reach) notes.push(smaller ? { text: `Not enough is left for ${size} USDT. The fee comes on top, and about 1 USDT always stays behind.`, button: `Take ${smaller}`, go: () => setSize(smaller) } : { text: "What is left is too little for another refill.", button: "Take it home", go: onOut });
  else if (high && smaller) notes.push({ text: `Too high up. A refill of ${smaller} USDT would hide better.`, button: `Take ${smaller}`, go: () => setSize(smaller) });
  // New people no longer help this small wallet.
  else if (high && paid) notes.push({ text: "Too high up. This small wallet has had its refills: people who come in now no longer hide it.", button: "Take a new one", go: () => onAgain("small") });
  else if (high && Number.isFinite(c.enough)) notes.push({ text: `Too high up. As people come in at the moment, you may be far enough down ${when(c.enough!)}.`, ...(!play && { button: "Remind me", go: () => remind(c.enough!) }) });
  else if (high) notes.push({ text: "Too high up, and waiting does not help: few have put in as little as you. More money in the pool would." });
  else if (play && !paid) notes.push({ text: "Far enough down. The others on it are real: they use this pool today." });
  else if (!paid) notes.push({ text: "Far enough down. Some days more are better still, because others know this page too." });

  const patch = (red: boolean) => `patch ${red ? "red" : ""}`;
  return (
    <>
      <Panel title={empty ? "Your refill wallet is empty" : "Your next refill"} onClose={onClose}>
        {!empty && (
          <>
            <p className="total" aria-live="polite"><strong className="figure">{c ? `No. ${c.place}` : "…"}</strong>{" "}
              <span>{c ? `${c.place > 1 ? "or so " : ""}on the watchers’ list of suspects for this refill, if they go by time and amount` : "Looking for you the way a watcher would"}</span></p>
            <Choices legend="Refill, in USDT" name="size" options={REFILLS.map((r) => ({ value: r, label: String(r) }))} value={size} onChange={setSize} disabled={busy} />
          </>
        )}
        {notes.slice(0, 1).map((n) => (
          <p key={n.text} className={`line ${v.trouble && !v.job ? "bad" : high && !v.job ? "wait" : ""}`} role={v.trouble ? "alert" : "status"}>{n.text}{n.button && <button className="link" onClick={n.go}>{n.button}</button>}</p>
        ))}
        <dl className="places">
          <div><dt>In your pocket</dt><dd>{v.holds ? `${cents(v.holds.usdt)} USDT` : "…"}</dd></div>
          <div><dt>In the pool</dt><dd>{cents(worth)} USDT</dd>{left > 0 && <dd className="hint">{left} {left > 1 ? "refills" : "refill"} of {size}</dd>}</div>
        </dl>
        <hr />
        <nav className="ways" aria-label="Your wallet">
          {!empty && <button className={patch(!high && !show)} disabled={busy || !c || size > reach} onClick={() => (high ? setAsking("high") : void refill())}><Icon name="pocket" /><span>Refill {size} USDT</span></button>}
          {play && <button className={patch(high && !paid)} disabled={busy || !ready.length} onClick={() => void skip()}><Icon name="days" /><span>Skip {DAYS} days</span></button>}
          <button className={patch(show)} onClick={() => { setLooked(true); onSee(); }}><Icon name="prints" /><span>What do they see?</span></button>
          <button className="patch" disabled={skipping} onClick={onOut}><Icon name="house" /><span>Take it home</span></button>
        </nav>
      </Panel>
      {asking && (
        <Sheet title={asking === "high" ? "You are too high on the list" : "Its history could not be read"} onClose={() => setAsking(null)}>
          <p>{asking === "high" ? `${c!.place === 1 ? "You are the first suspect" : `About No. ${c!.place}`}: whoever looks closely gets to you at once, and a refill stays on the chain for good. Better wait until you are No. ${FAR} or further down.` : UNREAD}</p>
          <div className="row">
            <button className="plain" onClick={() => void refill(asking === "unread")}>Refill anyway</button>
            <button className="go" onClick={() => setAsking(null)}>Wait</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
