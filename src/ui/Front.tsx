import type { ReactNode } from "react";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Paper } from "./bits.tsx";
import { Button, Icon, type IconName } from "./icons.tsx";

/** The three stories of the front page, in their order. */
export const TALES = ["usual", "covered", "later"] as const satisfies SceneName[];
export type Tale = (typeof TALES)[number];

const TABS: Record<Tale, string> = { usual: "The usual refill", covered: `With ${NAME}`, later: "Years later" };
interface Told {
  lead: string;
  figure: string;
  rest: ReactNode;
}
/** people: how many wallets the pool has, read just now. */
const tell = (tale: Tale, people: number | null): Told =>
  tale === "usual"
    ? { lead: "We looked one step behind 9,500 payments:", figure: "4 in 10", rest: <>wallets had been filled from another personal wallet, there for anybody to find. Behind about 1 in 50 stood what looks like savings. <a href={doc("problem")} target="_blank" rel="noreferrer">How we counted</a></> }
    : tale === "covered"
      ? { lead: "One step back stands a crowd:", figure: people === null ? "…" : String(people), rest: "wallets have paid into the same pool. No record says which one refilled yours. Time and amount can give hints, so we check them first." }
      : { lead: "A quantum computer may open these one day:", figure: "52 of 52", rest: `of the pool’s USDT accounts have published the key for their notes (24 December 2026). ${NAME} never publishes yours.` };

export interface Way {
  text: string;
  icon: IconName;
  go: () => void;
  id?: string;
}

export function Front({ tale, onTale, people, note, ways, more, busy, status }: { tale: Tale; onTale: (t: Tale) => void; people: number | null; note?: string; ways: Way[]; more: Way[]; busy: boolean; status: ReactNode }) {
  const told = tell(tale, people);
  return (
    <section className="hang front" aria-label={NAME}>
      <Paper>
        <p className="top"><b>{NAME}</b>{note && <span>{note}</span>}</p>
        <h1>They see your pocket. Not your savings.</h1>
        <p className="lead">Whoever you pay can follow your footprints home.</p>
        <hr />
        <div className="tales" role="group" aria-label="What they find">
          {TALES.map((t) => <button key={t} aria-pressed={t === tale} onClick={() => onTale(t)}><Button on={t === tale} />{TABS[t]}</button>)}
        </div>
        {/* All three share one cell, so the tag keeps its height. */}
        <div className="pages">
          {TALES.map((t) => {
            const { lead, figure, rest } = t === tale ? told : tell(t, people);
            return <div key={t} className={t === tale ? "on" : ""}><p>{lead}</p><p className="figure">{figure}</p><p className="hint">{rest}</p></div>;
          })}
        </div>
        <hr />
        {status}
        <nav className="ways" aria-label="Start">
          {ways.map((w, i) => <button key={w.text} id={w.id} className={`patch ${i ? "" : "red"}`} disabled={busy} onClick={w.go}><Icon name={w.icon} /><span>{w.text}</span></button>)}
        </nav>
        <p className="foot">{more.map((w) => <button key={w.text} id={w.id} className="link" onClick={w.go}>{w.text}</button>)}</p>
      </Paper>
    </section>
  );
}
