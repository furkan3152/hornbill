import type { ReactNode } from "react";
import { Coat, Coin, Eye, Icon, type IconName } from "./icons.tsx";

/** What happens between two places. next: the button below does it. moves: it is under way. open: it goes, and everybody can follow it. */
export type Gap = "next" | "moves" | "done" | "wait" | "open";
export interface Spot {
  /** As it is written, in USDT. */
  sum?: ReactNode;
  more?: ReactNode;
  /** Whether somebody who starts at the pocket gets to see it. */
  eye?: "open" | "shut";
  /** The money has just come in here. */
  lit?: boolean;
}

const Row = ({ icon, name, of }: { icon: IconName; name: string; of: Spot }) => (
  <li className={`${of.eye === "open" ? "seen" : ""} ${of.eye === "shut" ? "unseen" : ""} ${of.lit ? "lit" : ""}`}>
    <Icon name={icon} />
    <span className="who"><b>{name}</b>{of.more && <small>{of.more}</small>}</span>
    {of.eye && <Eye open={of.eye === "open"} />}
    {of.sum !== undefined && <span className="much"><b>{of.sum}</b><Coin /></span>}
  </li>
);
const Down = ({ is, sum }: { is?: Gap; sum?: string }) => <li className={`gap ${is ?? ""}`} aria-hidden="true"><i />{sum && <b>{sum}</b>}</li>;

/** Where the money is and where it goes next: always the same picture, read from top to bottom. Without a pool it goes straight, the way most people do it. */
export const Deal = ({ savings, pool, pocket, first, second, goes, pays }: { savings: Spot; pool?: Spot; pocket: Spot; first?: Gap; second?: Gap; /** How much goes into the pool, and how much comes out of it. */ goes?: string; pays?: string }) => (
  <ul className={`deal ${pool ? "" : "straight"}`} aria-label="Where the money goes">
    <Row icon="house" name="Savings" of={savings} />
    <Down is={first} sum={goes} />
    {pool && <><Row icon="crowd" name="Pool" of={pool} /><Down is={second} sum={pays} /></>}
    <Row icon="pocket" name="Pocket" of={pocket} />
  </ul>
);

const MOST = 8;
/** A coat for everybody who would be suspected first, and an empty place for everyone who is still missing. */
export const Crowd = ({ n, need }: { n: number; need: number }) => (
  <span className={`coats ${n < need ? "few" : ""}`} role="img" aria-label={`${n} of the ${need} it takes`}>
    {Array.from({ length: Math.min(MOST, Math.max(n, need)) }, (_, i) => <i key={i} className={i < n ? "on" : undefined}><Coat /></i>)}
  </span>
);
