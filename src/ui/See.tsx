import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { NAME, doc } from "../name.ts";
import type { Filled } from "../see.ts";
import { player, testCopy } from "../threads/desk.ts";
import type { Play } from "../threads/play.ts";
import type { Place } from "./Journey.tsx";
import { Sheet, TxLink, amount, cents, current, same, short, useAction, when } from "./bits.tsx";

interface Card {
  who: string;
  /** What anybody reads there. */
  lines: ReactNode[];
  /** open: somebody's own wallet, there to be read. shut: the trail ends. */
  kind?: "open" | "shut";
}
/** One wallet and whoever filled it, the way anybody finds them. */
function Trail({ title, from, back }: { title?: string; from: Card; back: Card }) {
  return (
    <section className="trail">
      {title && <h3>{title}</h3>}
      <ol>
        {[from, back].map((c, i) => (
          <li key={i} className={c.kind}><b>{c.who}</b>{c.lines.map((l, j) => <span key={j}>{l}</span>)}</li>
        ))}
      </ol>
    </section>
  );
}

/** Made up. */
const RICHER = "$5,000 and every payment it ever made";
const pool = (more: string) => ({ who: "Privacy Pools", kind: "shut" as const, lines: [more] });

function behind(f: Filled): Card {
  const got = <TxLink hash={f.hash}>{f.coin === "BNB" ? `${amount(f.value, 4)} BNB` : `${cents(f.value)} ${f.coin}`}, {when(f.time)}</TxLink>;
  const holds = `Holds ${cents(f.dollars)} in USDT and USDC, and ${amount(f.bnb, 4)} BNB`;
  if (f.kind === "pool") return { who: "Privacy Pools", kind: "shut", lines: [got, "The chain does not say whose money it was"] };
  if (f.kind === "company") return { who: `${short(f.from)}, a company`, lines: [got, "More than 10,000 transactions. The company knows the name, strangers do not"] };
  if (f.kind === "contract") return { who: `${short(f.from)}, a contract`, lines: [got, "A swap or a lending market, for example"] };
  return { who: short(f.from), kind: "open", lines: [got, holds, `${f.made.toLocaleString("en-US")} ${f.made === 1 ? "transaction" : "transactions"}, all there to read`] };
}
type Back = Awaited<ReturnType<Play["behind"]>>;
const look = async (typed: string): Promise<Back> => (await player()).behind(typed, await testCopy());
const Found = ({ found: { of, ...found }, who }: { who?: string; found: Back }) =>
  found.filled[0] ? (
    <>
      <Trail from={who ? { who, lines: [short(of)] } : { who: short(of), lines: ["The wallet you asked about"] }} back={behind(found.filled[0])} />
      {found.filled.length > 1 && <p className="hint">Filled before that by {found.filled.slice(1).map((f) => (f.kind === "pool" ? "Privacy Pools" : `${short(f.from)}${f.kind === "wallet" ? ` ($${cents(f.dollars)})` : ""}`)).join(", ")}.</p>}
    </>
  ) : <p className="notice">{found.complete ? "Nobody has sent this wallet USDT, USDC or BNB worth speaking of." : "Its history is too long to read here."}</p>;

const seen = "Whoever you pay can look up your wallet, and one step back the one that filled it.";

/** Any wallet, looked up as anybody can. */
export function See({ onClose, onTry }: { onClose: () => void; onTry: () => void }) {
  const [text, setText] = useState("");
  const [got, setGot] = useState<Back | null>(null);
  const { busy, wrong, run, status } = useAction();
  return (
    <Sheet title="What do they see?" onClose={onClose}>
      <p>{seen}</p>
      {got ? <Found found={got} /> : <Trail title="For example" from={{ who: "The wallet you pay from", lines: ["40 USDT"] }} back={{ who: "The wallet that filled it", kind: "open", lines: [RICHER] }} />}
      <form className="stack" onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void run("Looking one step back", async () => {
          setGot(null);
          setGot(await look(text));
        });
      }}>
        <label>Look behind any wallet on BNB Chain
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
          <small>{NAME}’s server looks it up and writes nothing down.</small>
        </label>
        <div className="row">
          <button type="button" className="plain" onClick={onTry}>Try it with play money</button>
          <button className="go" disabled={busy || !text.trim()}>Look</button>
        </div>
      </form>
      {status}
      {!wrong && <p className="hint">We looked behind 7,000 payments. Behind about 1 in 50 it looks like somebody’s savings. <a href={doc("problem")} target="_blank" rel="noreferrer">How we counted</a></p>}
    </Sheet>
  );
}

/** The person's own small wallet: as it was, and as it is now. */
export function SeeMine({ v, play, onFinish, onClose }: Place & { /** Leaves the practice run. */ onFinish: () => void; onClose: () => void }) {
  const at = current(v);
  const [found, setFound] = useState<Back | null>(null);
  const { run, status } = useAction();
  const paid = (v.payments ?? []).filter((p) => at && p.to && same(p.to, at));
  const last = paid.at(-1);
  useEffect(() => {
    if (!play && at && last) void run("Looking one step back", async () => setFound(await look(at)));
  }, []);
  const small = { who: "Your small wallet", lines: [last ? `Got ${cents(last.usdt)} USDT ${when(last.time)}` : "Got a refill"] };
  return (
    <Sheet title="What do they see?" onClose={onClose}>
      <Trail title="Refilled straight from your savings" from={small} back={{ who: "Your savings", kind: "open", lines: [`For example ${RICHER}`] }} />
      {last && play && <Trail title={`Refilled by ${NAME}`} from={small} back={pool("The chain does not say whose money it was")} />}
      {last && !play && found && <><h3>Looked up just now, as anybody can</h3><Found who="Your small wallet" found={found} /></>}
      {status}
      {last && <p className="hint">Everybody still sees when your small wallet was refilled, with how much, and whom it pays.</p>}
      <div className="row">
        <button className={play && last ? "plain" : "go"} onClick={onClose}>{play && last ? "Keep playing" : "Back"}</button>
        {play && last && <button className="go" onClick={onFinish}>End the practice</button>}
      </div>
    </Sheet>
  );
}
