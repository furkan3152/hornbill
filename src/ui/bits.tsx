import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Address, type Hex, formatEther } from "viem";
import { isOpen, onTestNet } from "../core/config.ts";
import type { Job, View } from "../core/keeper.ts";
import { waits } from "../film/turn.ts";
import { NEWER, PART, isOld, why } from "../parts.ts";
import { useBack } from "./back.ts";
import { Eyelet, Icon, type IconName } from "./icons.tsx";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const amount = (wei: bigint, digits = 2) => Number(formatEther(wei)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** What is safe to promise: rounded down to the cent. */
export const cents = (wei: bigint) => amount((wei / 10n ** 16n) * 10n ** 16n);
/** The same without an empty fraction, for the card. */
export const brief = (wei: bigint) => cents(wei).replace(/\.00$/, "");
/** A whole number as it was typed, and none when it is anything else: half a sum would become ten times as much without its point. */
export const whole = (typed: string) => (/^\s*\d+\s*$/.test(typed) ? Number(typed) : NaN);
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const CENT = 10n ** 16n;
/** So little BNB is what the last fee leaves behind. Sending it costs as much. */
export const DUST = 2n * 10n ** 13n;
export const inside = (v: View) => (v.pool ? [...v.pool.ready, ...v.pool.waiting, ...v.pool.refused] : []);
/** The small wallet in use. */
export const current = (v: View) => v.small.at(-1)?.at;
/** What lies in the refill wallet itself, in USDT. Shares of the pool are left there when somebody's way out was interrupted. */
export const outside = (v: View) => (v.loose ? v.loose.usdt + (v.loose.shares * (v.rate ?? 0n)) / 10n ** 18n : 0n);
/** Whether real money is only here to test the way. */
export const isTest = () => !onTestNet() && (!isOpen() || location.hash === "#test");
/** For whoever only tests and has no wallet app at hand. Nobody has the key. */
export const anyAddress = (): Address => `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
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

/** A button that goes away takes the focus with it, and then no key does anything here. So the page that it was on gets the focus. */
function useFocus(page: () => HTMLElement | null | undefined) {
  useEffect(() => {
    const t = setTimeout(() => document.activeElement === document.body && page()?.focus({ preventScroll: true }), 50);
    return () => clearTimeout(t);
  });
}

/** What all pages stand on: the tag of a cloakroom, on a string. It turns over when something else is asked. */
export function Paper({ step, top, children }: { step?: unknown; /** Stands beside the string, above whatever scrolls. */ top?: ReactNode; children: ReactNode }) {
  const turned = useRef({ step, n: 0 });
  if (turned.current.step !== step) turned.current = { step, n: turned.current.n + 1 };
  return (
    <>
      <i className="shade" aria-hidden="true" />
      <i className="string" aria-hidden="true" />
      <div className={`tag turn${turned.current.n && 1 + (turned.current.n % 2)}`}>
        <i className="frame" aria-hidden="true" />
        <Eyelet />
        {top}
        <div className="in">{children}</div>
      </div>
    </>
  );
}

/** What the keys do on a page, wherever the focus is. A sheet in front of it has its own, and whoever types needs the arrows. */
export const keys = (onClose?: () => void, onKey?: (e: KeyboardEvent) => void) => (e: KeyboardEvent) => {
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") onClose?.();
  else if (!(e.target as Element).closest("input, textarea")) onKey?.(e);
};
/** One step on the way. The street beside it stays in sight. */
export function Panel({ title, step, className = "", onClose, onKey, children }: { title: string; /** Changes when something else is asked: reading starts at the top again. */ step?: unknown; className?: string; onClose?: () => void; onKey?: (e: KeyboardEvent) => void; children: ReactNode }) {
  const el = useRef<HTMLElement>(null);
  const id = useId();
  useBack(onClose);
  useFocus(() => el.current);
  useEffect(() => {
    el.current?.focus({ preventScroll: true });
    el.current?.querySelector(".in")?.scrollTo(0, 0);
  }, [step]);
  useEffect(() => {
    const on = keys(onClose, onKey);
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  });
  return (
    <section className={`hang ${className}`} ref={el} tabIndex={-1} aria-labelledby={id}>
      <Paper step={step}>
        <div className="head">
          {/* A title that changes while the page stays is read out. A new page is read out because it gets the focus. */}
          <h2 key={String(step)} id={id} aria-live="polite">{title}</h2>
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
  useBack(busy ? undefined : onClose);
  useFocus(() => el.current?.querySelector("h2"));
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
  // Nobody but this site knows the transactions of the test network.
  if (onTestNet()) return <span>{children}</span>;
  return <a href={`https://bscscan.com/tx/${hash}`} target="_blank" rel="noreferrer">{children}</a>;
}

/** A whole address, wrapped, for when every character counts. */
export const Whole = ({ address }: { address: Address }) => <span className="whole" translate="no">{address.match(/.{1,6}/g)!.map((g, i) => <span key={i}>{g}</span>)}</span>;

/** Where the BNB has to go that a step was missing. No other page may show the address any more. */
export const FeeTo = ({ v }: { v: View }) => (v.address && /too little BNB/.test(v.trouble ?? "") ? <div className="row"><p className="address"><Whole address={v.address} /></p><Copy text={v.address}>Copy the address</Copy></div> : null);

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

/** Somewhere to go from a page. */
export interface Way {
  text: string;
  icon: IconName;
  go: () => void;
  id?: string;
  off?: boolean;
  /** It moves money at once. */
  pays?: boolean;
}
/** A button that may move money. With `sleeps` it does nothing right after it has appeared, for the second of two quick taps was meant for whatever stood there before. */
export function Pays({ className, sleeps = false, ms = 700, off = false, go, children }: { className: string; sleeps?: boolean; /** How long. */ ms?: number; off?: boolean; go: () => void; children: ReactNode }) {
  const [asleep, setAsleep] = useState(sleeps);
  useEffect(() => {
    const t = setTimeout(() => setAsleep(false), ms);
    return () => clearTimeout(t);
  }, []);
  return <button className={`${className} ${asleep && !off ? "asleep" : ""}`} disabled={off || asleep} onClick={go}>{children}</button>;
}
/** The other ways, small under the one big button that is the next step. */
export const Links = ({ of }: { of: Way[] }) => <p className="foot">{of.map((w) => <button key={w.text} id={w.id} className="link" disabled={w.off} onClick={w.go}>{w.icon === "house" && <Icon name="house" />}{w.text}</button>)}</p>;

/** Where somebody stands on the way to the first refill. */
export const Path = ({ at }: { at: 0 | 1 | 2 | 3 }) => <ol className="path" aria-label={`Step ${at + 1} of 4`}>{["12 words", "Small wallet", "Pay in", "Refill"].map((w, i) => <li key={w} className={i < at ? "done" : i === at ? "new" : ""} aria-current={i === at ? "step" : undefined}>{w}</li>)}</ol>;

/** Runs one action at a time and shows its progress or its error next to the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || error) at.current?.scrollIntoView({ block: "nearest" });
  }, [busy, error]);
  const run = async (first: string, f: (say: (s: string) => void) => Promise<void>) => {
    setBusy(first);
    setError(null);
    const done = waits();
    try {
      await f(setBusy);
    } catch (e) {
      console.error(e);
      // What comes from a worker is a sentence already. The page itself only loads its own parts.
      const { name, message } = e as Error;
      setError(name !== "Error" || message === PART || isOld() ? await why(e) : message);
    } finally {
      done();
      setBusy(null);
    }
  };
  const wrong = error && <p className="error">{error}{error === NEWER && <> <button type="button" className="link" onClick={() => location.reload()}>Load it</button></>}</p>;
  const status = (
    <div role="status" aria-live="polite" ref={at}>
      {busy && <p className="busy">{busy.replace(/\.$/, "")}</p>}
      {wrong}
    </div>
  );
  return { busy: busy !== null, doing: busy, wrong, hush: () => setError(null), run, status };
}
