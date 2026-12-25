import type { ReactNode } from "react";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Links, Paper, Tabs, type Way } from "./bits.tsx";
import { Icon } from "./icons.tsx";

/** The stories of the front page, in their order. */
export const TALES = ["usual", "covered", "later"] as const satisfies SceneName[];
export type Tale = (typeof TALES)[number];

const TABS = [["usual", "The usual refill"], ["covered", `With ${NAME}`], ["later", "And quantum?"]] as const;
interface Told {
  figure: string;
  rest: ReactNode;
}
/** people: how many wallets the pool has, read just now. */
const tell = (tale: Tale, people: number | null): Told =>
  tale === "usual"
    ? { figure: "4 in 10", rest: <>wallets we checked had been filled from another personal one, about 1 in 50 from what looks like savings. Anybody can see that. <a href={doc("problem")} target="_blank" rel="noreferrer">How we counted</a></> }
    : tale === "covered"
      ? { figure: people === null ? "…" : String(people), rest: "wallets have paid into the same pool, and that crowd is all they find. Only a few of them could be you, so the app waits, often for weeks, until they are enough." }
      : { figure: "52 of 52", rest: `USDT accounts in the pool showed half of the key to their notes (24 December 2026). A quantum computer may find the rest one day. ${NAME} never shows yours, but so far that hides hardly anyone.` };

/** way: the next step, the one button. more: what somebody may want to know first. */
export function Front({ tale, onTale, people, note, way, more, busy, status }: { tale: Tale; onTale: (t: Tale) => void; people: number | null; note?: string; way: Way; more: Way[]; busy: boolean; status: ReactNode }) {
  const told = tell(tale, people);
  return (
    <section className="hang front" aria-label={NAME}>
      <Paper>
        <p className="top"><b>{NAME}</b>{note && <span>{note}</span>}</p>
        <h1>They see your pocket. Not your savings.</h1>
        <p className="lead">{NAME} refills the small wallet you pay from out of a shared pool: Privacy Pools on BNB Chain.</p>
        <hr />
        <Tabs options={TABS} value={tale} onChange={onTale} />
        {/* They share one cell, so the tag keeps its height. */}
        <div className="pages">
          {TALES.map((t) => {
            const { figure, rest } = t === tale ? told : tell(t, people);
            return <div key={t} className={`${t === tale ? "on" : ""} ${t === "covered" ? "fine" : ""}`}><p className="figure">{figure}</p><p>{rest}</p></div>;
          })}
        </div>
        <hr />
        {status}
        <nav className="ways" aria-label="Start">
          <button className="patch red" disabled={busy} onClick={way.go}><Icon name={way.icon} /><span>{way.text}</span></button>
          <Links of={more} />
        </nav>
      </Paper>
    </section>
  );
}
