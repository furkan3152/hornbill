import type { EvmPoolSession, RelayerInfo } from "@0xbow/privacy-pools-v2-sdk";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { formatEther, parseEther } from "viem";
import type { VaultFile } from "../core/backup.ts";
import { type PublicDeposit, moveChecks } from "../core/checks.ts";
import { BUCKETS, PP_USDT, SGOV, USDT } from "../core/config.ts";
import { poolNotes } from "../core/flows.ts";
import { createSession, derivationPayload, deriveKeys, fetchRelayerDetails, interestEarned } from "../core/pool.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { Flight, Scene, SceneState } from "../scene/scene.ts";
import { savedVault } from "../store.ts";
import { sender, signTyped, tokenBalance } from "../wallet.ts";
import type { Who } from "./App.tsx";
import { Nest } from "./Nest.tsx";
import { PutIn } from "./PutIn.tsx";
import { TakeOut } from "./TakeOut.tsx";
import { Name, Sheet, amount, money, short, useAction } from "./bits.tsx";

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
export interface Holdings {
  usdt: bigint;
  /** USDT that one pool share is worth, scaled by 1e18. */
  rate: bigint;
  notes: Notes;
  registered: boolean;
  deposits: PublicDeposit[] | null;
  bonds: bigint;
  /** Dollars per T-bill token, or null when the price service is silent. */
  bondPrice: number | null;
  /** USDT earned in the pool so far, or null when it could not be read. */
  earned: bigint | null;
}
export interface SheetProps extends Who {
  pool: Pool;
  held: Holdings;
  vault: VaultFile | null;
  setVault: (v: VaultFile) => void;
  send: ReturnType<typeof sender>;
  onClose: () => void;
  /** Closes the sheet, lets the bird fly, and shows the new balances with a line about what happened. */
  finish: (flight: Flight, note: ReactNode) => Promise<void>;
}

export const sum = (l: { shares: bigint }[]) => l.reduce((s, n) => s + n.shares, 0n);
export const worth = (shares: bigint, rate: bigint) => (shares * rate) / 10n ** 18n;
export const smallest = (rate: bigint) => worth(parseEther(String(BUCKETS[0])), rate);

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
  const good = moveChecks({ deposits: h.deposits, me, asset: PP_USDT, shares: parseEther(String(BUCKETS[0])) }).filter((c) => c.verdict === "good").length;
  return good === 3 ? 3 : good === 2 ? 2 : 1;
}
const MIST = { 1: "thin today", 2: "getting thicker", 3: "thick" };

/** What to do next, in one sentence, and which button does it. */
function nextStep({ notes, bonds, usdt, rate }: Holdings): [string, "in" | "nest" | "out" | null] {
  if (notes.ready.length > 0) return ["The pool has cleared your deposit. You can nest it now.", "nest"];
  if (notes.waiting.length > 0) return ["The pool is checking your deposit. Often hours, 7 days at most. Come back later: nothing is lost if you close this.", null];
  if (notes.refused.length > 0) return ["The pool did not accept a deposit. You can take it back.", "out"];
  if (bonds > 0n) return ["Your T-bills are in the nest.", null];
  if (usdt >= smallest(rate)) return ["Your USDT sits in the clearing, where anyone can count it.", "in"];
  return [`Send at least ${amount(smallest(rate))} USDT on BNB Chain to your wallet, plus a little BNB for fees.`, null];
}

export function Account({ address, provider, scene, setOwn, onLeave }: Who & { scene: RefObject<Scene | null>; setOwn: (s: Omit<SceneState, "flock">) => void; onLeave: () => void }) {
  const [pool, setPool] = useState<Pool | null>(null);
  const [held, setHeld] = useState<Holdings | null>(null);
  const [vault, setVault] = useState<VaultFile | null>(savedVault);
  const [sheet, setSheet] = useState<"in" | "nest" | "out" | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const [trouble, setTrouble] = useState(false);
  const moving = useRef(false);
  const send = sender(provider, address);

  const read = useCallback(
    async (p: Pool): Promise<Holdings> => {
      await p.session.discoverNotes();
      const [usdt, bonds, rate, notes, registered, deposits, price, earned] = await Promise.all([
        tokenBalance(USDT, address),
        vault ? tokenBalance(SGOV, vault.vault) : 0n,
        p.session.yieldFor(PP_USDT)!.router.quote(10n ** 18n).then((q) => q.underlyingNeeded),
        poolNotes(p.session),
        p.session.isKeystoreRegistered(),
        fetchPublicRecord().then((r) => r.deposits, () => null),
        bondPrice(),
        interestEarned(p.session).catch(() => null),
      ]);
      return { usdt, bonds, rate, notes, registered, deposits, bondPrice: price, earned };
    },
    [address, vault],
  );
  const refresh = useCallback(async () => {
    if (!pool || moving.current) return;
    try {
      const h = await read(pool);
      if (!moving.current) setHeld(h);
      setTrouble(false);
    } catch (e) {
      console.error(e);
      setTrouble(true);
    }
  }, [pool, read]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!held) return;
    const mine = held.notes.ready.length + held.notes.waiting.length + held.notes.refused.length;
    setOwn({ mine, home: held.usdt >= smallest(held.rate) || (mine === 0 && held.bonds === 0n), nest: held.bonds > 0n ? "full" : vault ? "open" : "bare", mist: mine > 0 ? mistFor(held, address) : 3 });
  }, [held, vault, setOwn, address]);

  const finish = async (flight: Flight, line: ReactNode) => {
    moving.current = true;
    setSheet(null);
    setNote(line);
    try {
      const [h] = await Promise.all([read(pool!), scene.current?.fly(flight)]);
      setHeld(h);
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
  const inPool = worth(sum(notes.ready) + sum(notes.waiting) + sum(notes.refused), rate);
  const nestUsd = held.bondPrice === null ? null : Number(formatEther(held.bonds)) * held.bondPrice;
  const [line, next] = nextStep(held);
  const props: SheetProps = { address, provider, pool, held, vault, setVault, send, onClose: () => setSheet(null), finish };
  const nestLine = notes.ready.length > 0 ? `${amount(worth(sum(notes.ready), rate))} USDT ready` : notes.waiting.length > 0 ? "being checked" : "buy T-bills";
  return (
    <>
      <header className="bar">
        <span className="wordmark"><Name /></span>
        <span className="chip">{short(address)}</span>
      </header>
      <section className="hud" aria-label="Your savings">
        <p className="total"><strong>{nestUsd === null ? `${amount(held.bonds, 4)} SGOVon + ${amount(inPool)} USDT` : money(nestUsd + Number(formatEther(inPool)))}</strong> <span>out of sight</span></p>
        <dl className="places">
          <div><dt>Clearing</dt><dd>{amount(held.usdt)} <small>USDT</small></dd><dd className="who-sees">anyone can see</dd></div>
          <div><dt>Mist</dt><dd>{amount(inPool)} <small>USDT</small></dd><dd className="who-sees">{inPool > 0n ? MIST[mistFor(held, address)] : "in the pool"}</dd></div>
          <div><dt>Nest</dt><dd>{nestUsd === null ? amount(held.bonds, 4) : money(nestUsd)}</dd><dd className="who-sees">in T-bills</dd></div>
        </dl>
        {held.earned !== null && held.earned > 0n && <p className="earned">{amount(held.earned, 4)} USDT earned in the mist</p>}
        <p className="line" role="status">{note ?? line}{note && <button className="link" onClick={() => setNote(null)}>OK</button>}</p>
        {trouble && <p className="line" role="alert">The last update failed, so these numbers may be old. <button className="link" onClick={() => void refresh()}>Try again</button></p>}
      </section>
      <div className="spots" aria-hidden="true">
        <button tabIndex={-1} title="Put in" onClick={() => setSheet("in")} />
        <button tabIndex={-1} title="Nest" onClick={() => setSheet("nest")} />
      </div>
      <nav className="plank" aria-label="Actions">
        <button className={next === "in" ? "next" : ""} onClick={() => setSheet("in")}>Put in<small>into the mist</small></button>
        <button className={next === "nest" ? "next" : ""} onClick={() => setSheet("nest")}>Nest<small>{nestLine}</small></button>
        <button className={next === "out" ? "next" : ""} onClick={() => setSheet("out")}>Take out<small>any time</small></button>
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
      <p>Your wallet signs one message, and this page turns it into your private keys for the pool. They stay in this tab. Sign again on any device and your account comes back.</p>
      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={busy} />
        <span>I am not a US person, tokenized US funds may be offered to me where I live, and I understand that this is new, unaudited software that could lose my money.</span>
      </label>
      <button className="go" disabled={!agreed || busy} onClick={() => void open()}>Sign and open</button>
      {status}
    </Sheet>
  );
}
