import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Address, type Hex, formatEther } from "viem";
import { readable } from "../wallet.ts";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const amount = (wei: bigint, digits = 2) => Number(formatEther(wei)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The name, with the T-bill in it. */
export const Name = () => (
  <>
    Horn<span className="bill">bill</span>
  </>
);

/** A panel over the forest: from the side on a wide screen, from below on a phone. It stays open while something runs. */
export function Sheet({ title, onClose, busy = false, children }: { title: string; onClose: () => void; busy?: boolean; children: ReactNode }) {
  const el = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = el.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={el}
      className="sheet"
      aria-labelledby={id}
      onCancel={(e) => {
        if (e.target !== el.current) return;
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => e.target === el.current && !busy && onClose()}
    >
      <div className="sheet-in">
        <div className="sheet-head">
          <h2 id={id}>{title}</h2>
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

/** A row of choices that look like buttons. */
export function Choices<T extends string | number>({ legend, name, options, value, onChange, disabled }: { legend: string; name: string; options: readonly { value: T; label: string }[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled}>
      <legend>{legend}</legend>
      <div className="choices">
        {options.map((o) => (
          <label key={o.value}>
            <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Runs one action at a time and shows its progress or its error next to the button that started it. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (first: string, f: (say: (s: string) => void) => Promise<void>) => {
    setBusy(first);
    setError(null);
    try {
      await f(setBusy);
    } catch (e) {
      console.error(e);
      setError(readable(e));
    } finally {
      setBusy(null);
    }
  };
  const status = (
    <div role="status" aria-live="polite">
      {busy && <p className="busy">{busy.replace(/\.$/, "")}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
  return { busy: busy !== null, run, status };
}
