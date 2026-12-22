import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Address, type Hex, formatEther, formatUnits, isAddress } from "viem";
import { Unconfirmed } from "../core/flows.ts";
import { readable } from "../wallet.ts";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const amount = (wei: bigint, digits = 2) => Number(formatEther(wei)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Any token, to about six figures: 0.000512 BTC and 12.3456 SGOVon are both readable. Rounded down. */
export function tokens(n: bigint, decimals: number) {
  const v = formatUnits(n, decimals);
  const [whole, part = ""] = v.split(".");
  const lead = whole !== "0" ? Math.max(2, 6 - whole!.length) : (/^0*/.exec(part)![0].length + 4);
  const cut = part.slice(0, Math.min(lead, 8)).replace(/0+$/, "");
  return `${BigInt(whole!).toLocaleString("en-US")}${cut ? `.${cut}` : ""}`;
}
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Rounded up to the next cent, for amounts someone has to have. */
export const atLeast = (wei: bigint) => amount(((wei + 10n ** 16n - 1n) / 10n ** 16n) * 10n ** 16n);

/** Mixed-case addresses carry a checksum, so a typo shows. */
export function parseAddress(text: string): Address {
  const a = text.trim();
  if (!isAddress(a, { strict: false })) throw new Error("That is not a wallet address. It starts with 0x and has 42 characters.");
  if (/[a-f]/.test(a.slice(2)) && /[A-F]/.test(a.slice(2)) && !isAddress(a)) throw new Error("There is a typo in that address. Copy it again.");
  return a;
}

/** The name, with the T-bill in it. */
export const Name = () => (
  <>
    Horn<span className="bill">bill</span>
  </>
);

/** A panel over the forest: from the side on a wide screen, from below on a phone. It stays open while something runs. */
export function Sheet({ title, onClose, busy = false, className = "", children }: { title: string; className?: string; onClose: () => void; busy?: boolean; children: ReactNode }) {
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
      className={`sheet ${className}`}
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
      onClick={(e) => e.target === el.current && !busy && onClose()}
    >
      <div className="sheet-in">
        <div className="sheet-head">
          <h2 id={id} tabIndex={-1}>{title}</h2>
          {!busy && <button className="close" aria-label="Close" onClick={onClose}>×</button>}
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function TxLink({ hash, children }: { hash: Hex; children: ReactNode }) {
  return <a href={`https://bscscan.com/tx/${hash}`} target="_blank" rel="noreferrer">{children}</a>;
}
export function AddressLink({ address, children }: { address: Address; children?: ReactNode }) {
  return <a href={`https://bscscan.com/address/${address}`} target="_blank" rel="noreferrer">{children ?? short(address)}</a>;
}

/** A whole address, wrapped, for when every character counts. */
export const Whole = ({ address }: { address: Address }) => <span className="whole">{address.match(/.{1,6}/g)!.map((g, i) => <span key={i}>{g}</span>)}</span>;

/** When the content of a sheet changes, reading starts at its top again. */
export function useStep(step: unknown) {
  const last = useRef(step);
  useEffect(() => {
    if (last.current === step) return;
    last.current = step;
    document.querySelector<HTMLElement>("dialog[open] h2")?.focus();
  }, [step]);
}

/** One choice from a short list, in one line. */
export function Select<T extends string>({ label, options, value, onChange, disabled }: { label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <label className="pick"><span>{label}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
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

/** Lets the screen show the message before a second of hashing blocks it. */
export const paint = () => new Promise((r) => setTimeout(r, 50));
export type Act = Pick<ReturnType<typeof useAction>, "busy" | "run">;

/** What is about to happen, line by line, before anything is signed. */
export function Review({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="rows review">
      {rows.map(([name, v]) => <div key={name}><dt>{name}</dt><dd>{v}</dd></div>)}
    </dl>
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
  return { busy: busy !== null, run, status };
}
