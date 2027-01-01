import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { PLAY, mostHome, onTestNet } from "../core/config.ts";
import type { Place } from "./Journey.tsx";
import { CENT, Choices, DUST, FeeTo, SAYS, Sheet, Tabs, amount, cents, inside, outside, same, whole, anyAddress } from "./bits.tsx";
import { firstSize, underWay } from "./now.ts";

const ONE = 10n ** 18n;
const NONE = { ready: [], waiting: [], refused: [] };
export type Exit = "private" | "public" | "back" | "words";

/** Every way for the money to come back. */
export function Out({ keeper, v, play, first, onBack, onTaken, onClose, onForgot }: Place & { /** Where it opens. */ first?: Exit; /** What went back, in a sentence. */ onBack: (said: string) => void; /** Everything is out of the pool. */ onTaken: () => void; onClose: () => void; onForgot: () => void }) {
  const { ready, waiting, refused } = v.pool ?? NONE;
  /** Nobody could say what is in the pool. The way out in public finds it all the same. */
  const unread = !v.pool || (v.unread && inside(v).length === 0);
  const none = !unread && inside(v).length === 0;
  const loose = v.loose!;
  const open = underWay(v);
  const lies = outside(v);
  /** The last fee leaves a little BNB behind that is worth less than sending it. */
  const nothing = none && lies < CENT && loose.bnb <= DUST && !v.sent && !v.step;
  const pooled = (inside(v).reduce((s, n) => s + n.shares, 0n) * (v.rate ?? 0n)) / ONE;
  /** A refused deposit can leave without the rest. */
  const both = refused.length > 0 && ready.length + waiting.length > 0;
  const [all, setAll] = useState(false);
  const refusedOnly = refused.length > 0 && !(both && all);
  const [way, setWay] = useState<Exit>(first ?? (none && lies < CENT && loose.bnb <= DUST ? "words" : open?.home ? "private" : refused.length && !both ? "public" : none || lies > ONE ? "back" : unread ? "public" : "private"));
  const busy = !!v.job;
  /** It stays while a payment runs, and so does the form: the page behind says how it ended. */
  const top = useRef(mostHome(ready, v.rate ?? 0n));
  if (!busy) top.current = mostHome(ready, v.rate ?? 0n);
  const most = top.current;
  /** A payment home that has not shown up is filled in, to try it again as it was. Otherwise a small sum, for nearly all of a deposit is easy to match to it. */
  const [to, setTo] = useState<string>(() => (open?.home ? open.to : onTestNet() ? anyAddress() : ""));
  const [sum, setSum] = useState(String(open?.home ? BigInt(open.usdt) / ONE : Math.min(most, firstSize(v, null))));
  /** What somebody has ticked. The tick belongs to that text, so another one asks for a new tick. */
  const [read, setRead] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [words, setWords] = useState<string | null>(null);
  // A payment that had not shown up has arrived by itself, or never will. The page behind this says so, and nothing filled in here may pay it again.
  const was = useRef(open);
  useEffect(() => {
    if (was.current?.home && !open && !v.job) onClose();
    was.current = open;
  }, [open, v.job]);
  /** The newest deposit is the easiest to match. */
  const fresh = !play && ready.some((n) => Date.now() / 1000 - n.since < 7 * 86_400);
  const missing = !play && !to.trim();
  const paid = (v.payments ?? []).length > 0;
  /** What a payment has left of a deposit names that payment. */
  const names = refusedOnly ? refused.some((n) => n.time !== n.since) : !v.payments || paid;
  /** Several of them name several payments, and so tie together whoever got those. */
  const ties = (refusedOnly ? refused : inside(v)).filter((n) => n.time !== n.since).length > 1 && new Set(v.payments?.map((p) => p.to?.toLowerCase())).size !== 1;
  const elsewhere = v.payments?.some((p) => !p.to || !v.small.some((w) => same(w.at, p.to!)));
  const brings = refusedOnly ? "0xbow refused this deposit. This brings it back into your refill wallet." : `This works even when 0xbow does not answer${unread ? ". Then the pool’s whole past is read from BNB Chain, which can take a few minutes" : ""}. It brings everything back into your refill wallet.`;
  const shows = `that your refill wallet put this money in and took it out again${!names ? "." : `, and also${paid ? "" : ", if it has paid your small wallet,"} that it was the one that paid ${!paid ? "it" : `your small wallet${ties ? "s" : ""}${elsewhere ? `, or the address${ties ? "es" : ""} that got your money in private` : ""}`}.${ties ? " Each deposit names the last wallet it paid, so these get tied to each other." : ""} That can never be taken back.`}`;
  const tick = (text: string, says: string) => <label className="agree"><input type="checkbox" checked={read === text} onChange={(e) => setRead(e.target.checked ? text : null)} disabled={busy} /><span>{says}</span></label>;
  /** This browser may not know all small wallets: another device can have filled one. */
  const unsure = !play && (!v.payments || v.payments.some((p) => p.to && same(p.to, to.trim())));
  const go = (work: () => Promise<boolean>, then: () => void) => (e: FormEvent) => (e.preventDefault(), void work().then((done) => done && then()));
  const address = (label: string) => (play ? <p>To {way === "private" ? "a new address of yours" : "your savings"}. In real life you paste it here.</p> : (
    <>
      <label>{label}
        <input value={to} onChange={(e) => (setTo(e.target.value), setSure(false))} placeholder="0x…" spellCheck={false} autoComplete="off" disabled={busy} />
      </label>
      {/* The payment that has just gone out makes this address a known one, a moment before the sheet closes. */}
      {unsure && (sure || !busy) && <label className="agree"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} disabled={busy} /><span>{v.payments ? "The pool has paid this address for you before." : "Your earlier payments could not be read."} I am sure that it is not a small wallet of mine.</span></label>}
    </>
  ));
  const state = (
    <div role="status" aria-live="polite">
      {v.job && <p className="busy">{SAYS[v.job.step]}</p>}
      {/* What a look ran into stands on the screen behind this, and stops nobody here. */}
      {!v.job && v.by === "command" && <p className="error">{v.trouble}</p>}
      {!v.job && v.by === "command" && <FeeTo v={v} />}
    </div>
  );
  const n = whole(sum);
  const screens: Record<Exit, ReactNode> = {
    private: most < 1 && !busy ? <p>{unread ? "What you have in the pool could not be read, so it cannot pay anything right now." : waiting.some((n) => !n.asks) ? "0xbow is still checking your money. After that it can come out in private." : waiting.length ? "0xbow wants to know more about your money. Until it has approved it, it can come out only in public." : refused.length ? "0xbow refused your money, so it can come out only in public." : "There is not enough in the pool for a payment in private."}</p> : (
      <form className="stack" onSubmit={go(() => keeper.home(play ? PLAY.home : to, n, sure, v.open), onClose)}>
        <p>The pool pays it out like a refill, so the chain does not say whose money it was. A new address is best: if your savings get back 70 of their 100 USDT, everyone can guess what became of the other 30.</p>
        {open && !busy && <p className="notice">Your last payment {open.failed ? "failed" : "has not shown up"}. This one takes its place, so only one of the two goes through.</p>}
        {address("To which address")}
        <label>How much, in whole USDT
          <input value={sum} inputMode="numeric" onChange={(e) => setSum(e.target.value)} disabled={busy} />
          <small>{`At most ${most} at once: 1 to 2 USDT of each deposit can only come out in public. Nearly all you put in, or any sum soon after, is easy to match to you. So is your refill then.`}</small>
        </label>
        {!busy && fresh && <p className="notice">You paid in less than a week ago. If money comes out now, anyone can guess that it is yours.</p>}
        {!busy && sum.trim() !== "" && !(n >= 1 && n <= most) && <p className="error" role="status">{n > most ? `That is more than the ${most} USDT that can come out at once.` : "Only whole USDT, from 1 on."}</p>}
        {state}
        <div className="row"><button className="go" disabled={busy || missing || (unsure && !sure) || !(n >= 1 && n <= most)}>{n > 0 ? `Take out ${n} USDT` : "Take out"}</button></div>
      </form>
    ),
    public: none && !busy ? <p>Nothing of yours is in the pool.</p> : (
      <form className="stack" onSubmit={go(() => keeper.exit(refusedOnly ? "refused" : "all"), () => (onTaken(), setWay("back")))}>
        {both && <Choices legend="What to take out" name="what" options={[{ value: 0, label: "The refused deposit" }, { value: 1, label: "Everything" }]} value={all ? 1 : 0} onChange={(x) => setAll(!!x)} disabled={busy} />}
        <p>{brings}</p>
        <p className="notice"><b>What it shows:</b> {shows}</p>
        {tick(brings + shows, "I have read what this shows.")}
        {state}
        <div className="row"><button className="go" disabled={busy || read !== brings + shows}>Take it out in public</button></div>
      </form>
    ),
    back: lies < CENT && (loose.bnb <= DUST || !none) && !busy ? <p>{pooled > CENT && <><b>Your {cents(pooled)} USDT are in the pool.</b> Take them out in private, or in public, first. </>}Nothing lies in the refill wallet itself{loose.bnb > DUST ? ` but ${amount(loose.bnb, 5)} BNB for its fees. Those go back last` : ""}.</p> : (
      <form className="stack" onSubmit={go(() => keeper.back(play ? PLAY.big : to, sure), () => (onBack([lies >= CENT ? `${cents(lies)} USDT are back in your savings.` : "", !none ? "" : keeper.view().loose!.bnb > DUST ? "The BNB is still in the refill wallet: nobody could say for sure that the pool is empty. Send it back later." : lies < CENT ? "The rest is back in your savings." : ""].filter(Boolean).join(" ")), onClose()))}>
        <p>In the refill wallet itself, outside the pool, lie {cents(lies)} USDT and {amount(loose.bnb, 5)} BNB. {none ? "" : "The BNB stays as long as the pool may hold money of yours. "}Everyone sees where they go, so never send them to a small wallet.</p>
        {address("To your savings wallet")}
        {state}
        <div className="row"><button className="go" disabled={busy || missing || (unsure && !sure)}>{`Send back ${lies >= CENT ? `${cents(lies)} USDT` : "the rest"}`}</button></div>
      </form>
    ),
    words: (
      <div className="stack">
        <p>They open the refill wallet in this page on another device. In any other wallet app they show what lies in the wallet itself, but not what is in the pool.</p>
        <p className="notice">{unread ? "What is still in the pool could not be read." : v.sent || v.step ? "Something is still on its way." : nothing ? "Nothing is inside now." : `Still inside: ${none && lies < CENT ? "" : `${cents(pooled + lies)} USDT`}${none && loose.bnb > DUST ? `${lies < CENT ? "" : " and "}${amount(loose.bnb, 5)} BNB` : ""}.`} {!nothing && "Only these words bring it back."}</p>
        {words ? <ol className="twelve" translate="no">{words.split(" ").map((w, i) => <li key={i}>{w}</li>)}</ol> : <button className="plain" onClick={() => void keeper.words().then(setWords)}>Show my 12 words</button>}
        {tick("12 words", "I have the 12 words on paper.")}
        {state}
        <button className="plain" disabled={busy || read !== "12 words"} onClick={() => void keeper.forget().then((done) => done && onForgot())}>Forget them in this browser</button>
      </div>
    ),
  };
  return (
    <Sheet title="Take money out" step={way} onClose={onClose} busy={busy}>
      <Tabs options={[["private", "In private"], ["public", "In public"], ["back", "Send back"], ["words", "12 words"]]} value={way} onChange={(w) => { void keeper.hush(); setRead(null); setWay(w); }} disabled={busy} />
      {screens[way]}
    </Sheet>
  );
}
