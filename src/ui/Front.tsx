import type { ReactNode } from "react";
import { FAR, onTestNet } from "../core/config.ts";
import type { SceneName } from "../film/clips.ts";
import { NAME, doc } from "../name.ts";
import { Crowd, Deal } from "./Deal.tsx";
import { Links, Paper, Tabs, type Way } from "./bits.tsx";
import { Icon } from "./icons.tsx";

/** The two ways to fill a pocket, in the order in which the page shows them. */
export const TALES = ["usual", "covered"] as const satisfies SceneName[];
export type Tale = (typeof TALES)[number];
const TABS = [["usual", "The usual way"], ["covered", `With ${NAME}`]] as const;

/** way: the next step, the one button. more: what somebody may want to know first. people: how many wallets the pool has, null while nobody has said. doing: what runs since it was pressed. wrong: how that ended. */
export function Front({ tale, onTale, onTouch, onSee, people, note, way, more, doing, wrong }: { tale: Tale; onTale: (t: Tale) => void; /** Somebody is here. */ onTouch: () => void; /** Looks behind a wallet of theirs. */ onSee: () => void; people: number | null; note?: string; way: Way; more: Way[]; doing: string | null; wrong: ReactNode }) {
  const told: Record<Tale, ReactNode> = {
    usual: <>
      <Deal savings={{ sum: "5,000", eye: "open" }} pocket={{ sum: "20", eye: "open" }} first="open" goes="20" />
      <p>Whoever you pay can look up who filled your wallet. For 4 in 10 we checked, it was another personal one. <a href={doc("problem")} target="_blank" rel="noreferrer">How we counted</a> <button type="button" className="link" onClick={onSee}>Check yours</button></p>
    </>,
    covered: <>
      <Deal savings={{ sum: "•••", eye: "shut" }} pool={{ more: <><Crowd n={people ?? 8} need={FAR - 1} />{people !== null && ` ${people} wallets`}</> }} pocket={{ sum: "20", eye: "open" }} first="done" second="done" goes="500" pays="20" />
      <p>Whoever looks one step back finds a pool of many. {NAME} counts how many of them look more likely than you, and says when to wait.</p>
    </>,
  };
  return (
    <section className="hang front" aria-label={NAME} onFocus={onTouch} onPointerDown={onTouch}>
      <Paper top={<p className="top"><b>{NAME}</b>{note && <span>{note}</span>}</p>}>
        <h1>They see your pocket. Not your savings.</h1>
        <p className="lead">{`Refill the wallet you pay with, through Privacy Pools on ${onTestNet() ? "a test copy of " : ""}BNB Chain.`}</p>
        <Tabs options={TABS} value={tale} onChange={onTale} />
        {/* They share one cell, also with what went wrong, so the tag keeps its height and the button its place. */}
        <div className="pages">
          {TALES.map((t) => <div key={t} className={t === tale && !wrong ? "on" : ""}>{told[t]}</div>)}
          <div role="alert">{wrong}</div>
        </div>
        <nav className="ways" aria-label="Start">
          <button id="start" className="patch red" disabled={!!doing} onClick={way.go}><Icon name={way.icon} /><span aria-live="polite">{doing ? `${doing}…` : way.text}</span></button>
          <Links of={more} />
        </nav>
      </Paper>
    </section>
  );
}
