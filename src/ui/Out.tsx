import { type FormEvent, type ReactNode, useState } from "react";
import { PLAY, mostHome } from "../core/config.ts";
import type { Place } from "./Journey.tsx";
import { CENT, SAYS, Sheet, Tabs, amount, cents, inside, outside, same } from "./bits.tsx";

const ONE = 10n ** 18n;
const NONE = { ready: [], waiting: [], refused: [] };
type Way = "private" | "public" | "back" | "words";

/** Every way for the money to come back. */
export function Out({ keeper, v, play, words: first, onClose, onForgot }: Place & { /** Opens where the 12 words are. */ words: boolean; onClose: () => void; onForgot: () => void }) {
  const { ready, waiting, refused } = v.pool ?? NONE;
  /** Nobody could say what is in the pool. The way out in public finds it all the same. */
  const unread = !v.pool;
  const none = !unread && inside(v).length === 0;
  const loose = v.loose!;
  const lies = outside(v);
  const pooled = (inside(v).reduce((s, n) => s + n.shares, 0n) * (v.rate ?? 0n)) / ONE;
  const refusedOnly = refused.length > 0 && ready.length + waiting.length === 0;
  const [way, setWay] = useState<Way>(first || (none && lies < CENT && loose.bnb === 0n) ? "words" : refused.length ? "public" : none || lies > ONE ? "back" : unread ? "public" : "private");
  const [to, setTo] = useState("");
  const most = mostHome(ready, v.rate ?? 0n);
  const [sum, setSum] = useState(String(most));
  const [read, setRead] = useState(false);
  const [sure, setSure] = useState(false);
  const [words, setWords] = useState<string | null>(null);
  const busy = !!v.job;
  const missing = !play && !to.trim();
  const paid = (v.payments ?? []).length > 0;
  /** This browser may not know all small wallets: another device can have filled one. */
  const unsure = !play && (!v.payments || v.payments.some((p) => p.to && same(p.to, to.trim())));
  const go = (work: () => Promise<boolean>, then: () => void) => (e: FormEvent) => (e.preventDefault(), void work().then((done) => done && then()));
  const address = (label: string) => (play ? <p>To {way === "private" ? "a new address of yours" : "your big wallet"}. In real life you paste it here.</p> : (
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
    </div>
  );
  const n = Number(sum);
  const screens: Record<Way, ReactNode> = {
    private: most < 1 ? <p>{unread ? "What you have in the pool could not be read, so it cannot pay anything right now." : waiting.length ? "0xbow is still checking your money. After that it can go home in private." : "There is not enough in the pool for a payment in private."}</p> : (
      <form className="stack" onSubmit={go(() => keeper.home(play ? PLAY.home : to, n, sure, v.open), onClose)}>
        <p>The pool pays it out like a refill, so the chain does not say whose money it was. A new address is best: if your big wallet gets back 70 of its 100 USDT, everyone can guess what became of the other 30.</p>
        {address("To which address")}
        <label>How much, in whole USDT
          <input value={sum} inputMode="numeric" onChange={(e) => setSum(e.target.value.replace(/\D/g, ""))} disabled={busy} />
          <small>At most {most} at once. About 1 USDT stays behind: a payment that empties a deposit shows whose it was.</small>
        </label>
        {state}
        <button className="go" disabled={busy || missing || (unsure && !sure) || !(n >= 1 && n <= most)}>Take {sum || 0} USDT home</button>
      </form>
    ),
    public: none ? <p>Nothing of yours is in the pool.</p> : (
      <form className="stack" onSubmit={go(() => keeper.exit(refusedOnly ? "refused" : "all"), () => setWay("back"))}>
        <p>{refusedOnly ? "0xbow refused this deposit. This brings it back into your refill wallet." : `This works even when 0xbow does not answer${unread ? ". Then the pool’s whole past is read from BNB Chain, which can take a few minutes" : ""}. It brings everything back into your refill wallet.`}</p>
        <p className="notice"><b>What it shows:</b> that your refill wallet put this money in and took it out again{refusedOnly || (v.payments && !paid) ? "." : `, and also${paid ? "" : ", if it has paid your small wallet,"} that it was the one that paid ${paid ? "your small wallet" : "it"}. That can never be taken back.`}</p>
        <label className="agree"><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} disabled={busy} /><span>I have read what this shows.</span></label>
        {state}
        <button className="go" disabled={busy || !read}>Take it out in public</button>
      </form>
    ),
    back: lies < CENT && (loose.bnb === 0n || !none) ? <p>Nothing lies in the refill wallet itself{loose.bnb > 0n ? ` but ${amount(loose.bnb, 5)} BNB for its fees. Those go home last, when the pool is empty` : ""}.</p> : (
      <form className="stack" onSubmit={go(() => keeper.back(play ? PLAY.big : to, sure), onClose)}>
        <p>In the refill wallet itself, outside the pool, lie {cents(lies)} USDT and {amount(loose.bnb, 5)} BNB. {none ? "" : "The BNB stays as long as the pool may hold money of yours. "}Everyone sees where they go, so never send them to a small wallet.</p>
        {address("To your big wallet")}
        {state}
        <button className="go" disabled={busy || missing || (unsure && !sure)}>Send back {lies >= CENT ? `${cents(lies)} USDT` : "the rest"}</button>
      </form>
    ),
    words: (
      <div className="stack">
        <p>They open the refill wallet in this page on another device. In any other wallet app they show what lies in the wallet itself, but not what is in the pool.</p>
        <p className="notice">{unread ? "What is still in the pool could not be read." : none && lies < CENT ? "Nothing is inside now." : `Still inside: ${cents(pooled + lies)} USDT.`} {!(none && lies < CENT) && "Only these words bring it back."}</p>
        {words ? <ol className="twelve">{words.split(" ").map((w, i) => <li key={i}>{w}</li>)}</ol> : <button className="plain" onClick={() => void keeper.words().then(setWords)}>Show my 12 words</button>}
        <label className="agree"><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} disabled={busy} /><span>I have the 12 words on paper.</span></label>
        {state}
        <button className="plain" disabled={busy || !read} onClick={() => void keeper.forget().then((done) => done && onForgot())}>Forget them in this browser</button>
      </div>
    ),
  };
  return (
    <Sheet title="Take it home" step={way} onClose={onClose} busy={busy}>
      <Tabs options={[["private", "In private"], ["public", "In public"], ["back", "Send back"], ["words", "12 words"]]} value={way} onChange={(w) => { void keeper.hush(); setRead(false); setWay(w); }} disabled={busy} />
      {screens[way]}
    </Sheet>
  );
}
