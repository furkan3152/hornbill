/** Everything that needs no money of anybody's: who is in the pool, who filled a wallet, the practice run and the attack on the seal. */
import type { Address } from "viem";
import type { Trace } from "../core/codebreaker.ts";
import { servicesAt } from "../core/config.ts";
import { readAddress } from "../core/pocket.ts";
import { createPractice } from "../core/practice.ts";
import { type PublicRecord, fetchPublicRecord } from "../core/record.ts";
import type { rehearse } from "../core/rehearsal.ts";
import { readable } from "../readable.ts";
import type { oneStepBack } from "../see.ts";
import { type Port, serve, serveKeeper } from "./wire.ts";

export interface Broken {
  /** How many of the usual accounts and of the sealed ones each kind of key opens. */
  by: { by: Trace["by"]; usual: number; sealed: number }[];
  /** The usual accounts there are. */
  usual: number;
  /** Payments that nobody has been found for. */
  left: number;
}
export interface Play {
  /** How many wallets have paid USDT into the pool. */
  people(): Promise<number>;
  /** Who filled this wallet, as anybody can look it up. */
  behind(typed: string, /** Which copy of BNB Chain, on the test network. */ copy?: string): Promise<{ of: Address } & Awaited<ReturnType<typeof oneStepBack>>>;
  /** A refill wallet with play money, at the other end of this door. */
  practise(): Promise<MessagePort>;
  /** Makes up the accounts to be broken, so that they are there when somebody presses the button. */
  rehearse(sealed: number): Promise<void>;
  crack(sealed: number): Promise<Broken>;
}

/** Our server counts them, so that the front page need not load the whole record for one number. */
async function count(): Promise<number> {
  const res = await fetch(`${location.origin}/api/people`, { signal: AbortSignal.timeout(15_000) });
  const { people } = (await res.json().catch(() => ({}))) as { people?: number };
  if (!Number.isInteger(people)) throw new Error("The pool's public index did not answer. Try again in a minute.");
  return people!;
}

/** Made-up people who use the pool the way its documents show. */
const USUAL = 12;
const WAYS: Trace["by"][] = ["signature", "viewing key", "throwaway key"];

export function run(port: Port, { read = () => fetchPublicRecord(servicesAt(location.origin)), wait }: { read?: () => Promise<PublicRecord>; wait?: (ms: number) => Promise<void> } = {}): void {
  let reading: Promise<PublicRecord> | null = null;
  const record = () => (reading ??= read().catch((e) => ((reading = null), Promise.reject(e))));
  let made: { sealed: number; people: ReturnType<typeof rehearse> } | null = null;
  const people = (sealed: number) => {
    if (made?.sealed !== sealed) {
      const people = import("../core/rehearsal.ts").then((m) => m.rehearse(USUAL, sealed));
      made = { sealed, people };
      people.catch(() => (made = null));
    }
    return made!.people;
  };

  const play: Play = {
    people: count,
    async behind(typed, copy) {
      const of = readAddress(typed);
      const see = await import("../see.ts");
      return { of, ...(await (copy ? see.oneStepBackOn(copy, of) : see.oneStepBack(of))) };
    },
    async practise() {
      const keeper = createPractice({ record: await record(), wait });
      const { port1, port2 } = new MessageChannel();
      serveKeeper(port1, keeper, readable);
      return port2;
    },
    rehearse: async (sealed) => void (await people(sealed)),
    async crack(sealed) {
      const [{ breakOpen }, made] = await Promise.all([import("../core/codebreaker.ts"), people(sealed)]);
      const { traces, left } = await breakOpen(made.logs, made.loot);
      const ours = new Set(made.people.filter((p) => p.sealed).map((p) => p.address));
      const owners = (by: Trace["by"], sealed: boolean) => new Set(traces.filter((t) => t.by === by && ours.has(t.owner) === sealed).map((t) => t.owner)).size;
      return { by: WAYS.map((by) => ({ by, usual: owners(by, false), sealed: owners(by, true) })), usual: USUAL, left: left.payments.length };
    },
  };
  serve(port, play, readable);
  port.postMessage("up", []);
}
