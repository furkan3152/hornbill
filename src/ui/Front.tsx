import type { ReactNode } from "react";
import { onTestNet } from "../core/config.ts";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Links, Paper, Tabs, type Way } from "./bits.tsx";
import { Icon } from "./icons.tsx";

/** The stories of the front page, in their order. */
export const TALES = ["usual", "covered", "later"] as const satisfies SceneName[];
export type Tale = (typeof TALES)[number];

const TABS = [["usual", "The usual refill"], ["covered", `With ${NAME}`], ["later", "And quantum?"]] as const;
interface Told {
  figure?: string;
  rest: ReactNode;
}
const CROWD = "wallets have paid into the same pool, and that crowd is all they find. Only a few of them could be you, so the app asks you to wait, often for weeks, until they are enough.";
/** people: how many wallets the pool has, read just now. Null while nobody has said. */
const tell = (tale: Tale, people: number | null): Told =>
  tale === "usual"
    ? { figure: "4 in 10", rest: <>wallets we checked had been filled from another personal one, about 1 in 50 from what looks like savings. Anybody can see that. <a href={doc("problem")} target="_blank" rel="noreferrer">How we counted</a></> }
    : tale === "covered"
      ? people === null ? { rest: `Many ${CROWD}` } : { figure: String(people), rest: CROWD }
      : { figure: "52 of 52", rest: `USDT accounts in the pool showed half of the key to their notes (24 December 2026). A quantum computer may find the rest one day. ${NAME} keeps yours off the chain. That part is our own idea, and still young.` };

/** way: the next step, the one button. more: what somebody may want to know first. doing: what runs since it was pressed. wrong: how that ended. */
export function Front({ tale, onTale, onTouch, people, note, way, more, doing, wrong }: { tale: Tale; onTale: (t: Tale) => void; /** Somebody is here. */ onTouch: () => void; people: number | null; note?: string; way: Way; more: Way[]; doing: string | null; wrong: ReactNode }) {
  const told = tell(tale, people);
  return (
    <section className="hang front" aria-label={NAME} onFocus={onTouch} onPointerDown={onTouch}>
      <Paper top={<p className="top"><b>{NAME}</b>{note && <span>{note}</span>}</p>}>
        <h1>They see your pocket. Not your savings.</h1>
        <p className="lead">{onTestNet() ? "A copy of BNB Chain with the real Privacy Pools contracts. Only the money is not real." : `${NAME} refills the small wallet you pay with, out of a shared pool: Privacy Pools on BNB Chain.`}</p>
        <hr />
        <Tabs options={TABS} value={tale} onChange={onTale} />
        {/* They share one cell, also with what went wrong, so the tag keeps its height and the button its place. */}
        <div className="pages">
          {TALES.map((t) => {
            const { figure, rest } = t === tale ? told : tell(t, people);
            return <div key={t} className={`${t === tale && !wrong ? "on" : ""} ${t === "covered" ? "fine" : ""}`}>{figure && <p className="figure">{figure}</p>}<p>{rest}</p></div>;
          })}
          <div role="alert">{wrong}</div>
        </div>
        <hr />
        <nav className="ways" aria-label="Start">
          <button id="start" className="patch red" disabled={!!doing} onClick={way.go}><Icon name={way.icon} /><span aria-live="polite">{doing ? `${doing}…` : way.text}</span></button>
          <Links of={more} />
        </nav>
      </Paper>
    </section>
  );
}
