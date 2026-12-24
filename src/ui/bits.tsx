import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import { type Address, type Hex, formatEther } from "viem";
import type { Job, View } from "../core/keeper.ts";
import { Unconfirmed } from "../core/tx.ts";
import { readable } from "../readable.ts";
import { Eyelet } from "./icons.tsx";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const amount = (wei: bigint, digits = 2) => Number(formatEther(wei)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** What is safe to promise: rounded down to the cent. */
export const cents = (wei: bigint) => amount((wei / 10n ** 16n) * 10n ** 16n);
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const CENT = 10n ** 16n;
/** What lies in the refill wallet itself, in USDT. Shares of the pool are left there when somebody's way out was interrupted. */
export const outside = (v: View) => (v.loose ? v.loose.usdt + (v.loose.shares * (v.rate ?? 0n)) / 10n ** 18n : 0n);
/** What the refill wallet is doing right now. */
export const SAYS: Record<Job["step"], string> = {
  open: "Opening the pool",
  read: "Reading the pool’s whole past from BNB Chain. This can take a few minutes",
  register: "Signing your refill wallet up with the pool",
  check: "Checking that your small wallet is tied to nothing of yours",
  quote: "Asking the relayer for its fee",
  prove: "Working out the proof on your device",
  proof: "Working out the proof on your device",
  send: "Handing it to the relayer",
  wait: "Waiting for BNB Chain",
  allow: "Letting the pool’s contract take it",
  deposit: "Paying it in",
  leave: "Taking it out of the pool",
  redeem: "Turning it back into USDT",
  pay: "Sending it",
  look: "Looking at what has changed",
};
/** "just now", "3 days ago" and "in 4 days", from seconds. */
export function when(at: number, now = Date.now() / 1000) {
  const d = at - now;
  if (Math.abs(d) < 60) return "just now";
  const [n, unit] = Math.abs(d) < 5_400 ? [d / 60, "minute" as const] : Math.abs(d) < 129_600 ? [d / 3_600, "hour" as const] : [d / 86_400, "day" as const];
  return new Intl.RelativeTimeFormat("en", { numeric: "always" }).format(d > 0 ? Math.ceil(n) : Math.round(n), unit);
}

/** What all pages stand on: the tag of a cloakroom, on a string. It turns over when something else is asked. */
export function Paper({ step, children }: { step?: unknown; children: ReactNode }) {
  const turned = useRef({ step, n: 0 });
  if (turned.current.step !== step) turned.current = { step, n: turned.current.n + 1 };
  return (
    <>
      <i className="shade" aria-hidden="true" />
      <i className="string" aria-hidden="true" />
      <div className={`tag turn${turned.current.n && 1 + (turned.current.n % 2)}`}>
        <i className="frame" aria-hidden="true" />
        <Eyelet />
        <div className="in">{children}</div>
      </div>
    </>
  );
}

/** One step on the way. The street beside it stays in sight. */
export function Panel({ title, step, className = "", onClose, children }: { title: string; /** Changes when something else is asked: reading starts at the top again. */ step?: unknown; className?: string; onClose?: () => void; children: ReactNode }) {
  const el = useRef<HTMLElement>(null);
  const id = useId();
  useEffect(() => {
    el.current?.focus({ preventScroll: true });
    el.current?.querySelector(".in")?.scrollTo(0, 0);
  }, [step]);
  return (
    <section className={`hang ${className}`} ref={el} tabIndex={-1} aria-labelledby={id} onKeyDown={(e) => e.key === "Escape" && onClose?.()}>
      <Paper step={step}>
        <div className="head">
          <h2 id={id}>{title}</h2>
          {onClose && <button className="close" aria-label="Close" onClick={onClose} />}
        </div>
        {children}
      </Paper>
    </section>
  );
}

/** Puts something on the clipboard and says so for a moment. */
export function Copy({ text, children }: { text: string; children: ReactNode }) {
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 2500);
    return () => clearTimeout(t);
  }, [done]);
  return <button type="button" className="plain" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone("Copied"), () => setDone("Could not copy"))}><span aria-live="polite">{done ?? children}</span></button>;
}

/** The same tag in front of another one. It stays open while something runs. */
export function Sheet({ title, step, onClose, busy = false, className = "", children }: { title: string; step?: unknown; className?: string; onClose: () => void; busy?: boolean; children: ReactNode }) {
  const el = useRef<HTMLDialogElement>(null);
  const gone = useRef(false);
  const id = useId();
  useEffect(() => {
    const d = el.current!;
    const from = document.activeElement as HTMLElement | null;
    d.showModal();
    return () => {
      gone.current = true;
      d.close();
      // The button may still be disabled while the balances settle.
      setTimeout(() => !document.querySelector("dialog[open]") && document.contains(from) && from?.focus(), 60);
    };
  }, []);
  return (
    <dialog
      ref={el}
      className={`hang ${className}`}
      aria-labelledby={id}
      onCancel={(e) => {
        if (e.target !== el.current) return;
        e.preventDefault();
        if (!busy) onClose();
      }}
      // A browser may close it on repeated Escape without asking first.
      onClose={(e) => {
        if (e.target !== el.current || gone.current) return;
        if (busy) el.current.showModal();
        else onClose();
      }}
    >
      <Paper step={step}>
        <div className="head">
          <h2 id={id} tabIndex={-1}>{title}</h2>
          {!busy && <button className="close" aria-label="Close" onClick={onClose} />}
        </div>
        {children}
      </Paper>
    </dialog>
  );
}

export function TxLink({ hash, children }: { hash: Hex; children: ReactNode }) {
  return <a href={`https://bscscan.com/tx/${hash}`} target="_blank" rel="noreferrer">{children}</a>;
}

/** A whole address, wrapped, for when every character counts. */
export const Whole = ({ address }: { address: Address }) => <span className="whole">{address.match(/.{1,6}/g)!.map((g, i) => <span key={i}>{g}</span>)}</span>;

/** An address for the camera of a phone, where the wallet app often is. */
export function Code({ address }: { address: Address }) {
  const { size, data } = useMemo(() => encode(address, { ecc: "M", border: 0 }), [address]);
  const dots = data.map((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")).join("")).join("");
  return <svg className="code" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="The address as a code for your phone’s camera"><path d={dots} /></svg>;
}

/** A row of choices that look like buttons. */
export function Choices<T extends string | number>({ legend, name, options, value, onChange, disabled }: { legend: string; name: string; options: readonly { value: T; label: string; note?: string }[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled}>
      <legend>{legend}</legend>
      <div className="choices">
        {options.map((o) => (
          <label key={o.value}>
            <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>{o.label}{o.note && <small>{o.note}</small>}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Tabs inside a sheet. */
export function Tabs<T extends string>({ options, value, onChange, disabled }: { options: readonly (readonly [T, string])[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <nav className="tabs">
      {options.map(([v, label]) => <button key={v} type="button" disabled={disabled} aria-current={v === value ? "page" : undefined} onClick={() => onChange(v)}>{label}</button>)}
    </nav>
  );
}

/** Runs one action at a time and shows its progress or its error next to the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ReactNode>(null);
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || error) at.current?.scrollIntoView({ block: "nearest" });
  }, [busy, error]);
  const run = async (first: string, f: (say: (s: string) => void) => Promise<void>) => {
    setBusy(first);
    setError(null);
    try {
      await f(setBusy);
    } catch (e) {
      console.error(e);
      setError(e instanceof Unconfirmed ? <>{e.message} <TxLink hash={e.hash}>Open the transaction</TxLink></> : readable(e));
    } finally {
      setBusy(null);
    }
  };
  const status = (
    <div role="status" aria-live="polite" ref={at}>
      {busy && <p className="busy">{busy.replace(/\.$/, "")}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
  return { busy: busy !== null, failed: error !== null, run, status };
}
