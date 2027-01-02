/** The steps on the way to the first refill. */
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import type { Address } from "viem";
import { FAR, LEAST_IN, PLAY, REFILLS, mostHome, onTestNet, playSmall } from "../core/config.ts";
import type { Job, View } from "../core/keeper.ts";
import type { Pocket } from "../core/pocket.ts";
import type { Question } from "../core/words.ts";
import { NAME } from "../name.ts";
import { gift } from "../threads/desk.ts";
import { Deal } from "./Deal.tsx";
import { Icon } from "./icons.tsx";
import type { Place } from "./Journey.tsx";
import { CENT, Copy, DUST, FeeTo, Links, Panel, Path, Pays, SAYS, Whole, amount, anyAddress, brief, cents, inside, isTest, outside, same, short, useAction } from "./bits.tsx";

/** Two words that have changed places can open another wallet, one time in eighteen without any other sign. */
const Empty = () => <p className="notice">Nothing here or in the pool. Expected money? Compare your 12 words with your paper.</p>;
/** For whoever has nothing in the pool while the page is closed: they may only get money out, not in. The words may even be those of their savings. */
export function Closed({ v, returned, taken, onOut, onWords, onClose }: { v: View; /** What has just come home. */ returned?: string | null; /** What lies here has just come out of the pool. */ taken?: boolean; onOut: () => void; onWords: () => void; onClose: () => void }) {
  const lies = [outside(v) >= CENT && `${cents(outside(v))} USDT`, v.loose!.bnb > DUST && `${amount(v.loose!.bnb, 5)} BNB`].filter(Boolean).join(" and ");
  return (
    <Panel title="Your refill wallet" step="closed" onClose={onClose}>
      {returned ? <p className="notice" role="status">{returned}</p> : lies ? <p className="notice">{lies} lie in this wallet, and nothing of it is in the pool. {taken ? "One step is left: send it home." : `If ${NAME} did not make these words, forget them here.`}</p> : <Empty />}
      <p>{NAME} is still being tested. It takes no new money yet.</p>
      <div className="row"><button className="plain" onClick={onWords}>My 12 words</button>{lies ? <button className="go" onClick={onOut}>Send it back</button> : <button className="go" onClick={onClose}>Close</button>}</div>
    </Panel>
  );
}
/** In the pool and in the refill wallet itself. */
const usdtIn = (v: View) => (inside(v).reduce((s, n) => s + n.shares, 0n) * (v.rate ?? 10n ** 18n)) / 10n ** 18n + outside(v);
/** The last fee leaves a little BNB behind that is worth less than sending it. */
export const isEmpty = (v: View) => v.payments?.length === 0 && !!v.pool && !inside(v).length && !v.sent && !v.step && !!v.loose && outside(v) < CENT && v.loose.bnb <= DUST;

const Trouble = ({ v }: Pick<Place, "v">) => v.trouble && <p className="error" role="alert">{v.trouble}</p>;

export function Words({ keeper, v, play, fresh: words, old, gone, onTyped, onClose }: Place & { /** There was a wallet, and this browser no longer has it. */ gone?: boolean; onTyped: (yes: boolean) => void; onClose: () => void }) {
  const [way, setMode] = useState<"new" | "quiz" | "old">(old ? "old" : "new");
  /** New words would take the place of those that hold the money, also when this comes out while they are on the screen. */
  const lost = v.damaged || !!gone;
  const mode = lost ? "old" : way;
  const [asked, setAsked] = useState<Question[]>([]);
  const [wrong, setWrong] = useState(false);
  const [typed, setTyped] = useState("");
  /** Making the wallet out of the words takes a phone a moment. */
  const [busy, setBusy] = useState(false);
  const keep = async (words: string) => (onTyped(mode === "old"), setBusy(true), await keeper.keep(words), setBusy(false));
  const q = asked[0];
  if (mode === "old")
    return (
      <Panel title="Open your refill wallet" step={mode} onClose={onClose}>
        {lost && <p>{v.damaged ? "What this browser kept of your refill wallet can no longer be read." : "This browser no longer keeps your refill wallet."} Your money is safe, and the 12 words bring it back.</p>}
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void keep(typed); }}>
          <label>The 12 words that {NAME} made, in their order
            <textarea rows={3} value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" autoCapitalize="none" />
          </label>
          <p className="hint">Never type the words of your wallet app or of any other wallet, here or on any page.</p>
          <Trouble v={v} />
          <div className="row">
            {!lost && <button type="button" className="plain" onClick={() => { void keeper.hush(); old ? onClose() : setMode("new"); }}>Back</button>}
            <button className="go" disabled={busy}>Open</button>
          </div>
        </form>
      </Panel>
    );
  if (mode === "quiz" && q)
    return (
      <Panel title={`Which is word number ${q.place}?`} step={q.place} onClose={onClose}>
        <p>Look at your paper. {asked.length === 1 ? "This is the last one." : `${asked.length} to go.`}</p>
        <div className="answers" translate="no">
          {q.choices.map((w) => (
            <Pays key={`${q.place} ${w}`} className="plain" sleeps ms={400} off={busy} go={() => {
              if (w !== q.word) return setWrong(true);
              setWrong(false);
              if (asked.length > 1) setAsked(asked.slice(1));
              else void keep(words);
            }}>{w}</Pays>
          ))}
        </div>
        {wrong && <p className="error" role="alert">That is not word number {q.place}. Compare your paper with the words again.</p>}
        <Trouble v={v} />
        <div className="row"><button className="plain" onClick={() => { setWrong(false); setMode("new"); }}>Show the words</button></div>
      </Panel>
    );
  return (
    <Panel title="Your refill wallet" step={mode} onClose={onClose}>
      <Path at={0} />
      <p><span className="roomy">It stands between your savings and the small wallet you pay with. </span>These twelve words are its key.</p>
      <ol className="twelve" translate="no">{words.split(" ").map((w, i) => <li key={i}>{w}</li>)}</ol>
      <p>{play ? "Play words. In real life you write them down, because whoever has them has the money." : onTestNet() ? "For test money only: never send real money to this wallet. Keep the words at hand, you are asked for some of them next." : `Write them on paper, and “${globalThis.location?.host || NAME}” beside them. Whoever has them, or can open this browser, has the money. Nobody can bring them back.`}</p>
      <Trouble v={v} />
      <div className="row">
        {play ? <button className="go" disabled={busy} onClick={() => void keep(words)}>Go on</button> : <>
          <button className="plain" onClick={() => setMode("old")}>I already have one</button>
          <button className="go" onClick={() => void keeper.quiz(words).then((q) => { setAsked(q); setMode("quiz"); })}>I wrote them down</button>
        </>}
      </div>
    </Panel>
  );
}

export function Small({ keeper, v, play, typed, onTied, onDone, onOut, onWords, onClose }: Place & { /** Its words were typed in. */ typed?: boolean; onTied: (yes: boolean) => void; onDone: () => void; onOut: () => void; onWords: () => void; onClose: () => void }) {
  const [at, setAt] = useState("");
  const [big, setBig] = useState("");
  const [found, setFound] = useState<Pocket | null>(null);
  const { busy, run, status } = useAction();
  const reset = () => (setFound(null), onTied(false));
  const check = (at: string, big = "") =>
    void run("Looking at its payments", async () => {
      // One that is wrong is put right where it stands, so its field stays too.
      setFound((f) => (f?.link === "apart" ? f : null));
      if (play) await new Promise((r) => setTimeout(r, 700));
      const p = await keeper.check(at, big);
      if (p.link === "new" || (p.link === "apart" && big.trim())) return void ((await keeper.use(at, big)) && onDone());
      setFound(p);
      onTied(p.link === "linked");
    });
  const close = () => (reset(), onClose());
  const anyNew = () => {
    const made = anyAddress();
    setAt(made);
    setBig("");
    check(made);
  };
  /** On a device that knows the 12 words only, the chain still tells where the last refill went. */
  /** Money that went home may look the same, so only the person can say. Another sum than a refill was never one. */
  const last = v.small.length ? null : v.payments?.filter((p) => REFILLS.some((r) => p.usdt > BigInt(r) * 10n ** 18n - CENT && p.usdt < BigInt(r) * 10n ** 18n + CENT)).at(-1)?.to;
  const full = v.small.length === 0 && !!v.pool && !!v.loose && (inside(v).length > 0 || v.loose.usdt > 0n || v.loose.bnb > 0n);
  if (found?.link === "linked")
    return (
      <Panel title="That one is tied to you" step="tied" onClose={close}>
        {!v.small.length && <Path at={1} />}
        <p>{play ? "In this practice run it once got money straight from your savings, as many did." : `It had a payment with ${same(found.by!, v.address!) ? "your refill wallet" : `your wallet ${short(found.by!)}`}.`} That stays on the chain for good, and anybody can follow it back to you. A private refill would change nothing.</p>
        <p>{play ? "So take a new one. In real life you make it in your wallet app." : "So make a new one in your wallet app. Its first USDT, and a little BNB for fees, come out of the pool. Never pay from one to the other."}</p>
        {status}
        <div className="row"><button className="go" onClick={() => { setAt(""); setBig(""); reset(); if (play) check(playSmall(v.small.length)); }}>Use a new one</button></div>
      </Panel>
    );
  return (
    <Panel title={v.small.length ? "A new small wallet" : "Where should the refills go?"} step="small" onClose={close}>
      {typed && !found && !v.small.length && isEmpty(v) ? <Empty /> : full && usdtIn(v) > CENT ? <p className="notice">{cents(usdtIn(v))} USDT of yours are here.</p> : !v.small.length && <Path at={1} />}
      <p>{v.small.length ? "Spend what is left on the old one, and never pay from one to the other." : "Into the small wallet you pay with. Everybody you pay can look it up, so it must have no tie to your savings."} {!play ? onTestNet() ? "Paste the address of a new one, or let this page make one up for the test." : "Make a new one in your wallet app, then paste its address." : v.small.length ? "In real life you make the new one in your wallet app now." : "Which one do you take?"}</p>
      {play && status}
      {play ? (
        <div className="row">
          {!v.small.length && <button className="plain" disabled={busy} onClick={() => check(PLAY.old)}>The one I use now</button>}
          <button className="go" disabled={busy} onClick={() => check(playSmall(v.small.length))}>{v.small.length ? "Take the new one" : "A new one"}</button>
        </div>
      ) : (
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); check(at, big); }}>
          <label>Address of the small wallet
            <input value={at} onChange={(e) => { setAt(e.target.value); setBig(""); reset(); }} placeholder="0x…" spellCheck={false} autoComplete="off" />
          </label>
          {last && !at && <p className="hint">The pool last sent a refill, or money home, to {short(last)}. Only if it is your small wallet: <button type="button" className="link" onClick={() => setAt(last)}>Take that one again</button></p>}
          {found?.link === "apart" && (
            <label>It has had payments before. Was one with your savings wallet? Paste its address too
              <input value={big} onChange={(e) => setBig(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
              <small>It stays on your device. Payments in USDT, USDC and BNB are compared. If you have none, take a new small wallet.</small>
            </label>
          )}
          {found?.link === "unknown" && <p className="error" role="alert">Its history could not be read in full, so {NAME} cannot tell whether it is tied to your other wallets. Try again in a minute.</p>}
          {status}
          <div className="row">
            {v.loose && <button type="button" className="plain" onClick={full ? onOut : onWords}>{full ? "Take money out" : "My 12 words"}</button>}
            {onTestNet() && !at.trim() ? <button type="button" className="go" disabled={busy} onClick={anyNew}>Make one up</button> : <button className="go" disabled={busy || !at.trim() || (found?.link === "apart" && !big.trim())}>Check it</button>}
          </div>
        </form>
      )}
    </Panel>
  );
}

/** An address for the camera of a phone, where the wallet app often is. */
function Code({ address }: { address: Address }) {
  const { size, data } = useMemo(() => encode(address, { ecc: "M", border: 0 }), [address]);
  const dots = data.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return <svg className="code" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="The address as a code for your phone’s camera"><path d={dots} /></svg>;
}

/** Not round, for few in the pool have put in a round sum. From a wide range, for a narrow one that everybody can read here would be a mark of its own. */
export const oddSum = () => `${400 + Math.floor(Math.random() * 590)}.${Math.floor(Math.random() * 10)}${1 + Math.floor(Math.random() * 9)}`;

/** What the made-up savings hold, here and in server/copy/run.ts. */
const STORE = "5,000";
interface Filling extends Place {
  /** What has just come home. */
  returned?: string | null;
  onDone: () => void;
  onOut: () => void;
  onWords: () => void;
  /** Takes another small wallet. */
  onSmall: () => void;
  onClose: () => void;
}
/** What still fits next to the money that is in already. */
const room = (v: View) => BigInt(v.most) * 10n ** 18n - (inside(v).reduce((s, n) => s + n.shares, 0n) * (v.rate ?? 0n)) / 10n ** 18n;

/** With play money and on the test network this page is the savings wallet as well, so one press does everything: the payment, and then the deposit. */
function PutIn({ keeper, v, play, returned, onDone, onOut, onWords, onSmall, onClose }: Filling) {
  const { usdt, bnb } = v.loose!;
  const here = usdt >= BigInt(LEAST_IN) * 10n ** 18n && bnb > DUST;
  const { run, busy, doing, wrong } = useAction();
  /** It was pressed, and the money is on its way here. */
  const [on, setOn] = useState(false);
  const moves = busy || on;
  const start = () => (onDone(), void keeper.start());
  useEffect(() => {
    if (on && here && !v.job) start();
  }, [on, here, v.job]);
  const go = () => {
    if (here) return start();
    void run("Your savings pay", async () => {
      if (play) await play.give();
      else await gift(v.address!);
      setOn(true);
      await keeper.look();
    });
  };
  const at = v.small.at(-1)?.at;
  const sum = usdt > CENT ? brief(usdt > room(v) ? room(v) : usdt) : play ? "500" : null;
  return (
    <Panel title="Put money in" step="fill" onClose={onClose}>
      {returned && <p className="notice" role="status">{returned}</p>}
      <Deal
        savings={{ sum: STORE, more: play ? "Play money" : "Test money" }}
        pool={{ sum: brief(usdtIn(v) - outside(v)) }}
        pocket={{ sum: v.holds ? brief(v.holds.usdt) : "0", more: at && `Small wallet ${short(at)}` }}
        first={moves ? "moves" : "next"}
        goes={sum ?? "400+"}
      />
      <p>{play ? "Nothing here is real, except the people in the pool." : "This page plays your savings wallet. The pool’s contracts and the proofs are the real ones."} Put in much and take out little: that is harder to match. The rest stays yours.</p>
      {wrong}
      <Trouble v={v} />
      <FeeTo v={v} />
      <nav className="ways" aria-label="Put money in">
        <button className="patch red" disabled={moves || !!v.job} onClick={go}><Icon name="crowd" /><span aria-live="polite">{moves ? `${doing ?? "Your savings pay"}…` : sum ? `Put ${sum} USDT in` : "Put test money in"}</span></button>
        {!moves && <Links of={[...(usdt > CENT ? [{ text: "Send it back", icon: "house" as const, go: onOut }] : []), ...(play ? [] : [{ text: "Use my own pocket", icon: "pocket" as const, go: onSmall }, { text: "My 12 words", icon: "book" as const, go: onWords }])]} />}
      </nav>
    </Panel>
  );
}

export const Fill = (p: Filling) => (p.play || onTestNet() ? <PutIn {...p} /> : <PayIn {...p} />);

function PayIn({ keeper, v, returned, onDone, onOut, onWords, onClose }: Filling) {
  const [agreed, setAgreed] = useState(false);
  const { usdt, bnb } = v.loose!;
  const most = room(v);
  const enough = usdt >= BigInt(LEAST_IN) * 10n ** 18n;
  const some = usdt > 0n || bnb > DUST;
  const here = enough && bnb > DUST;
  /** Sending more to what is here already. */
  const [more, setMore] = useState(false);
  const start = () => (onDone(), void keeper.start());
  const held = inside(v).length > 0;
  const { at, day } = v.small.at(-1) ?? {};
  /** The first refill of this small wallet could go today. The count begins anew with the newest deposit. */
  const first = held && !!day && day <= Date.now() / 1000 && !!v.payments && !v.payments.some((p) => p.to && same(p.to, at!)) && REFILLS.some((r) => r <= mostHome(v.pool!.ready, v.rate ?? 0n) && (v.counts?.[r]?.place ?? 0) >= FAR);
  const odd = useMemo(oddSum, []);
  return (
    <Panel title={here && !more ? "Now into the pool" : "Pay in from your savings"} step="fill" onClose={onClose}>
      <div className="stack">
          {returned ? <p className="notice" role="status">{returned}</p> : !v.payments?.length && <Path at={2} />}
          {here && !more ? <p>Anybody sees that this money came from your savings. In the pool it lies among the money of many people. It stays yours.</p> : (
            <>
              <p>{isTest() ? <><b>This is a test with real money.</b> Send only what you can afford to lose, as two payments on BNB Chain (BEP-20) to your refill wallet:</> : "Two ordinary payments from your wallet app, on BNB Chain (BEP-20), to your refill wallet:"}</p>
              <p className="address"><Whole address={v.address!} /></p>
              <div className="take">
                <div className="stack">
                  <Copy text={v.address!}>Copy the address</Copy>
                  {!some && <button type="button" className="link" onClick={onWords}>My 12 words</button>}
                </div>
                <Code address={v.address!} />
              </div>
              <p className="hint">{more ? "Take the address from here every time, never from your payment history." : "It is your own new wallet, not ours. Take the address from here every time, never from your payment history. Send a little first, then more."}</p>
            </>
          )}
          <ul className="arrive" aria-live="polite">
            <li className={enough ? "yes" : ""}><b>{`${LEAST_IN} to ${held ? most / 10n ** 18n : v.most} USDT`}</b><span>{usdt > 0n ? `${cents(usdt)} USDT arrived` : "not here yet"}</span></li>
            <li className={bnb > DUST ? "yes" : ""}><b>0.001 BNB for fees</b><span>{bnb > DUST ? `${amount(bnb, 4)} BNB arrived` : "not here yet"}</span></li>
          </ul>
          {!more && (!held || here) && <p className="hint">{!held && (v.most < 400 ? `Send 15. Take one refill of 5, and the rest home the same day. That shows that it works, and it does not hide you. ` : `For refills of 20 send 400 to 1,000, like ${odd}: a round sum stands out. The rest stays yours. ${some || isTest() ? "" : "But put in only what you can afford to lose. "}`)}{here && <button type="button" className="link" onClick={() => setMore(true)}>Send more</button>}</p>}
          {first && <p className="notice">Take your refill first: when new money goes in, the next one has to wait some days again.</p>}
          {outside(v) - usdt > CENT && <p className="notice">{cents(outside(v) - usdt)} USDT more are here in the pool’s own form. Send them back first: that turns them into USDT.</p>}
          {here && !more && (
            <label className="agree">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>I know that I could lose everything I put in: this is new software nobody has audited, and the Ethereum Foundation calls the curve under the pool’s proofs insecure. 0xbow’s second check of them is not live yet.</span>
            </label>
          )}
          <Trouble v={v} />
          {here && !more && <FeeTo v={v} />}
          {more ? <div className="row"><button className="go" onClick={() => setMore(false)}>Go on</button></div> : some && (
            <div className="row">
              <button className="plain" onClick={onOut}>Send it back</button>
              {here && <button className="go" disabled={!agreed || !!v.job} onClick={start}>{`Put ${brief(usdt > most ? most : usdt)} USDT into the pool`}</button>}
            </div>
          )}
      </div>
    </Panel>
  );
}

const STEPS: Extract<Job, { what: "start" }>["step"][] = ["register", "proof", "allow", "deposit"];
export function Working({ v, play }: Place) {
  // Opening the pool comes before the first of them and takes a moment too.
  const n = v.job!.step === "look" ? STEPS.length : Math.max(0, STEPS.findIndex((s) => s === v.job!.step));
  return (
    <Panel title="Your money joins the crowd" step="working">
      <Deal savings={{ more: "Paying in" }} goes={brief(v.loose?.usdt ?? 0n)} pool={{ sum: brief(usdtIn(v) - outside(v)) }} pocket={{ sum: v.holds ? brief(v.holds.usdt) : "0" }} first="moves" />
      {/* A list that is told to whoever cannot see it only says what is new in it, so a step that begins comes in anew. */}
      <ol className="steps" aria-live="polite">
        {STEPS.map((s, i) => <li key={`${s} ${i <= n}`} aria-current={i === n ? "step" : undefined} className={i < n ? "done" : i === n ? "now" : ""}>{SAYS[s]}</li>)}
      </ol>
      <p>{play ? "This runs by itself. With real money it takes about a minute." : "This runs by itself and takes about a minute. Keep the page open."}</p>
    </Panel>
  );
}
