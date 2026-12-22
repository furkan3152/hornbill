import type { EvmPoolSession, RelayerInfo } from "@0xbow/privacy-pools-v2-sdk";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { type Hex, formatEther, parseEther } from "viem";
import type { VaultFile } from "../core/backup.ts";
import { type PublicDeposit, moveChecks } from "../core/checks.ts";
import { BUCKETS, type Bucket, PP_USDT, SGOV, USDT, factory } from "../core/config.ts";
import { poolNotes, reach } from "../core/flows.ts";
import { createSession, derivationPayload, deriveKeys, fetchRelayerDetails, interestEarned } from "../core/pool.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { Flight, Scene, SceneState } from "../scene/scene.ts";
import { savedVault } from "../store.ts";
import { chain, nestChain, sender, signTyped, tokenBalance } from "../wallet.ts";
import type { Who } from "./App.tsx";
import { Nest } from "./Nest.tsx";
import { PutIn } from "./PutIn.tsx";
import { TakeOut } from "./TakeOut.tsx";
import { Name, Sheet, amount, atLeast, money, short, useAction } from "./bits.tsx";

const circuit = (file: string) => async (name: string) => {
  const res = await fetch(`/circuits/${name}/${file}`);
  if (!res.ok) throw new Error("A proof file did not load. Check your connection and try again.");
  return new Uint8Array(await res.arrayBuffer());
};
const circuits = { getWasm: circuit("wasm"), getProvingKey: circuit("zkey"), getVerificationKey: circuit("vkey.json") };

export interface Pool {
  session: EvmPoolSession;
  relayer: RelayerInfo;
}
type Notes = Awaited<ReturnType<typeof poolNotes>>;
/** What the next move depends on. Read first. */
interface Core {
  usdt: bigint;
  /** Pool shares that sit in the wallet: a deposit taken back only halfway. */
  loose: bigint;
  /** USDT that one pool share is worth, scaled by 1e18. */
  rate: bigint;
  notes: Notes;
  registered: boolean;
  bonds: bigint;
}
/** From outside services that can be slow or silent. */
interface Extra {
  deposits: PublicDeposit[] | null;
  /** Dollars per T-bill token, or null when the price service is silent. */
  bondPrice: number | null;
  /** USDT earned in the pool so far, or null when it could not be read. */
  earned: bigint | null;
}
export type Holdings = Core & Extra;
export interface SheetProps extends Who {
  pool: Pool;
  held: Holdings;
  vault: VaultFile | null;
  setVault: (v: VaultFile) => void;
  /** A deposit that went out and is not confirmed yet. */
  sent: Hex | null;
  setSent: (hash: Hex) => void;
  refresh: () => Promise<void>;
  send: ReturnType<typeof sender>;
  onClose: () => void;
  /** Closes the sheet, lets the bird fly, and shows the new balances with a line about what happened. */
  finish: (flight: Flight, note: ReactNode) => Promise<void>;
}

export const sum = (l: { shares: bigint }[]) => l.reduce((s, n) => s + n.shares, 0n);
export const worth = (shares: bigint, rate: bigint) => (shares * rate) / 10n ** 18n;
/** USDT to have in the wallet for a deposit: a little above today's price, which rises with interest. */
export const needed = (b: Bucket, rate: bigint) => (worth(parseEther(String(b)), rate) * 10_003n) / 10_000n;
const smallest = (rate: bigint) => needed(BUCKETS[0], rate);
/** Less than this is rounding, not money. */
const DUST = 10n ** 15n;
/** Notes that no deposit of yours made are change from a purchase. While the index is silent, any cleared note might be. */
export const isChange = (n: { commitment: string }, deposits: PublicDeposit[] | null) => !deposits?.some((d) => d.commitment !== undefined && BigInt(d.commitment) === BigInt(n.commitment));
export const checksFor = (h: Holdings, me: string, shares: bigint) => moveChecks({ deposits: h.deposits, me, asset: PP_USDT, shares, usual: BUCKETS.map((b) => parseEther(String(b))) });

async function bondPrice() {
  try {
    const res = await fetch(`https://li.quest/v1/token?chain=56&token=${SGOV}`, { signal: AbortSignal.timeout(10_000) });
    const p = Number(((await res.json()) as { priceUSD?: string }).priceUSD);
    return p > 0 ? p : null;
  } catch {
    return null;
  }
}

/** The mist on screen is the outcome of the privacy checks: 1 thin, 3 thick. An unread check counts as thin. */
export function mistFor(h: Holdings, me: string): 1 | 2 | 3 {
  const good = checksFor(h, me, parseEther(String(BUCKETS[0]))).filter((c) => c.verdict === "good").length;
  return good === 3 ? 3 : good === 2 ? 2 : 1;
}
const MIST = { 1: "thin today", 2: "patchy today", 3: "thick" };

/** What to do next, in one sentence, and which button does it. */
function nextStep({ notes, bonds, usdt, rate, loose }: Holdings): [string, "in" | "nest" | "out" | null] {
  if (loose > DUST) return ["A deposit left the pool, but the last step is missing: it is in your wallet as ppUSDT, not USDT.", "out"];
  if (!factory() && notes.ready.length + notes.waiting.length + notes.refused.length === 0 && bonds === 0n) return ["Hornbill is not open yet. Please do not put money in.", null];
  const enough = reach(notes.ready) >= parseEther(String(BUCKETS[0]));
  if (enough && !factory()) return ["The pool has cleared your deposit. The nest is not on BNB Chain yet, so it stays here and earns interest.", null];
  if (enough) return ["The pool has cleared your deposit. You can nest it now.", "nest"];
  if (notes.waiting.length > 0) return ["The pool is checking your deposit. Often hours, 7 days at most. Come back later: nothing is lost if you close this.", null];
  if (notes.refused.length > 0) return ["The pool did not accept a deposit. You can take it back.", "out"];
  if (notes.ready.length > 0 && bonds === 0n) return ["What is left in the pool is too little to nest. It keeps earning interest.", null];
  if (bonds > 0n) return ["Your T-bills are in the nest.", null];
  if (usdt >= smallest(rate)) return ["Your USDT sits in the clearing, where anyone can count it.", "in"];
  return [`Send at least ${atLeast(smallest(rate))} USDT on BNB Chain to your wallet, plus a little BNB for fees.`, null];
}

export function Account({ address, provider, scene, setOwn, onLeave }: Who & { scene: RefObject<Scene | null>; setOwn: (s: Omit<SceneState, "flock">) => void; onLeave: () => void }) {
  const [pool, setPool] = useState<Pool | null>(null);
  const [held, setHeld] = useState<Holdings | null>(null);
  const [vault, setVault] = useState<VaultFile | null>(savedVault);
  const [sheet, setSheet] = useState<"in" | "nest" | "out" | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const [trouble, setTrouble] = useState(false);
  const [sent, setSent] = useState<Hex | null>(null);
  const moving = useRef(false);
  const send = sender(provider, address);

  const read = useCallback(
    async (p: Pool): Promise<Core> => {
      await p.session.discoverNotes();
      const [usdt, loose, bonds, rate, notes, registered] = await Promise.all([
        tokenBalance(USDT, address),
        tokenBalance(PP_USDT, address),
        vault ? tokenBalance(SGOV, vault.vault, nestChain) : 0n,
        p.session.yieldFor(PP_USDT)!.router.quote(10n ** 18n).then((q) => q.underlyingNeeded),
        poolNotes(p.session),
        p.session.isKeystoreRegistered(),
      ]);
      return { usdt, loose, bonds, rate, notes, registered };
    },
    [address, vault],
  );
  /** A service that stops answering does not wipe what it said before. */
  const readExtra = useCallback(async (p: Pool, core: Core) => {
    const [deposits, price, earned] = await Promise.all([fetchPublicRecord().then((r) => r.deposits, () => null), bondPrice(), interestEarned(p.session).catch(() => null)]);
    setHeld((h) => ({ ...core, ...h, deposits: deposits ?? h?.deposits ?? null, bondPrice: price ?? h?.bondPrice ?? null, earned: earned ?? h?.earned ?? null }));
  }, []);
  const refresh = useCallback(async () => {
    if (!pool || moving.current) return;
    try {
      const core = await read(pool);
      if (moving.current) return;
      setHeld((h) => h && { ...h, ...core });
      setTrouble(false);
      if (sent && (await chain.getTransactionReceipt({ hash: sent }).catch(() => null))) setSent(null);
      await readExtra(pool, core);
    } catch (e) {
      console.error(e);
      setTrouble(true);
    }
  }, [pool, read, readExtra, sent]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!held) return;
    const mine = held.notes.ready.length + held.notes.waiting.length + held.notes.refused.length;
    setOwn({ mine, home: held.usdt >= smallest(held.rate) || (mine === 0 && held.bonds === 0n), nest: held.bonds > 0n ? "full" : vault ? "open" : "bare", mist: mistFor(held, address) });
  }, [held, vault, setOwn, address]);

  // The next step has changed, so a line about the last one is out of date.
  const step = held && nextStep(held)[0];
  const before = useRef(step);
  const mine = useRef(false);
  useEffect(() => {
    if (before.current === step) return;
    before.current = step;
    if (mine.current) mine.current = false;
    else setNote(null);
  }, [step]);

  const finish = async (flight: Flight, line: ReactNode) => {
    moving.current = true;
    setSheet(null);
    setNote(line);
    try {
      const [core] = await Promise.all([read(pool!), scene.current?.fly(flight)]);
      // The move itself changes the next step; its own line stays.
      mine.current = held !== null && nextStep({ ...held, ...core })[0] !== step;
      setHeld((h) => h && { ...h, ...core });
      void readExtra(pool!, core);
    } catch (e) {
      console.error(e);
      setTrouble(true);
    } finally {
      moving.current = false;
    }
  };

  if (!pool) return <Open address={address} provider={provider} onOpen={setPool} onClose={onLeave} />;
  if (!held)
    return trouble ? (
      <p className="hud-note" role="alert">The pool could not be read. <button className="link" onClick={() => void refresh()}>Try again</button></p>
    ) : (
      <p className="busy hud-note" role="status">Looking for your birds</p>
    );

  const { notes, rate } = held;
  const bare = held.bonds === 0n;
  const inPool = worth(sum(notes.ready) + sum(notes.waiting) + sum(notes.refused), rate);
  const nestUsd = bare ? 0 : held.bondPrice === null ? null : Number(formatEther(held.bonds)) * held.bondPrice;
  const [line, next] = nextStep(held);
  const props: SheetProps = { address, provider, pool, held, vault, setVault, sent, setSent, refresh, send, onClose: () => setSheet(null), finish };
  const hint = (f: Flight) => ({ onPointerEnter: () => scene.current?.hint(f), onPointerLeave: () => scene.current?.hint(null), onFocus: () => scene.current?.hint(f), onBlur: () => scene.current?.hint(null) });
  const nestLine = !factory() ? "not open yet" : notes.ready.length > 0 ? `${amount(worth(sum(notes.ready), rate))} USDT ready` : notes.waiting.length > 0 ? "being checked" : "buy T-bills";
  return (
    <>
      <div className="spots" aria-hidden="true">
        <button tabIndex={-1} title="Put in" onClick={() => setSheet("in")} />
        <button tabIndex={-1} title="Nest" onClick={() => setSheet("nest")} />
      </div>
      <header className="bar">
        <span className="wordmark"><Name /></span>
        <span className="chip">{short(address)}</span>
      </header>
      <section className="hud" aria-label="Your savings">
        <p className="total"><strong>{nestUsd === null ? `${amount(inPool)} USDT` : money(nestUsd + Number(formatEther(inPool)))}</strong> <span>{nestUsd === null ? "in the pool, plus your T-bills" : "saved"}</span></p>
        <dl className="places">
          <div><dt>Clearing</dt><dd>{amount(held.usdt)} <small>USDT</small></dd><dd className="who-sees">anyone can see</dd></div>
          <div><dt>Mist</dt><dd>{amount(inPool)} <small>USDT</small></dd><dd className="who-sees">{inPool > 0n ? MIST[mistFor(held, address)] : "in the pool"}</dd></div>
          <div><dt>Nest</dt><dd>{!vault ? "–" : nestUsd === null ? <>{amount(held.bonds, 4)} <small>SGOVon</small></> : money(nestUsd)}</dd><dd className="who-sees">{!vault ? "no nest file here" : bare ? "empty" : "seen, not as yours"}</dd></div>
        </dl>
        {held.earned !== null && held.earned > 0n && <p className="earned">{amount(held.earned, 4)} USDT earned in the mist</p>}
        <p className="line" role="status">{note ?? line}{note && <button className="link" onClick={() => setNote(null)}>OK</button>}</p>
        {trouble && <p className="line" role="alert">The last update failed, so these numbers may be old. <button className="link" onClick={() => void refresh()}>Try again</button></p>}
      </section>
      <nav className="plank" aria-label="Actions">
        <button className={next === "in" ? "next" : ""} {...hint("in")} onClick={() => setSheet("in")}>Put in<small>into the mist</small></button>
        <button className={next === "nest" ? "next" : ""} {...hint("nest")} onClick={() => setSheet("nest")}>Nest<small>{nestLine}</small></button>
        <button className={next === "out" ? "next" : ""} {...hint("out")} onClick={() => setSheet("out")}>Take out<small>any time</small></button>
      </nav>
      {sheet === "in" && <PutIn {...props} />}
      {sheet === "nest" && <Nest {...props} />}
      {sheet === "out" && <TakeOut {...props} />}
    </>
  );
}

function Open({ address, provider, onOpen, onClose }: Who & { onOpen: (p: Pool) => void; onClose: () => void }) {
  const [agreed, setAgreed] = useState(false);
  const { busy, run, status } = useAction();
  const open = () =>
    run("Sign in your wallet. It is free and moves nothing.", async (say) => {
      const keys = deriveKeys(address, await signTyped(provider, address, derivationPayload(address)));
      say("Opening your private account");
      onOpen(await createSession({ address, keys, rpcUrl: `${location.origin}/api/rpc`, details: await fetchRelayerDetails(), wallet: { type: "EIP1193", provider: provider as never }, storage: { type: "memory" }, circuits }));
    });
  return (
    <Sheet title="Open your account" onClose={onClose} busy={busy}>
      <p>Your wallet signs one message, and this page turns it into your private keys for the pool. They stay in this tab. Sign again on any device and your money in the pool comes back. A nest needs its file and passphrase.</p>
      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={busy} />
        <span>I am not a US person, tokenized US funds may be offered to me where I live, and I understand that this is new, unaudited software that could lose my money.</span>
      </label>
      <button className="go" disabled={!agreed || busy} onClick={() => void open()}>Sign and open</button>
      {status}
    </Sheet>
  );
}
