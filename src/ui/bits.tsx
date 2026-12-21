import { type ReactNode, useState } from "react";
import { type Address, type Hex, formatEther } from "viem";
import { readable } from "../wallet.ts";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const amount = (wei: bigint, digits = 2) => Number(formatEther(wei)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** One line of the directory: name, dots, what it says. */
export function Entry({ name, children, hidden }: { name: ReactNode; children: ReactNode; hidden?: boolean }) {
  return (
    <div className={hidden ? "entry entry-hidden" : "entry"}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function TxLink({ hash, children }: { hash: Hex; children: ReactNode }) {
  return <a href={`https://bscscan.com/tx/${hash}`} target="_blank" rel="noreferrer">{children}</a>;
}
export function AddressLink({ address, children }: { address: Address; children?: ReactNode }) {
  return <a href={`https://bscscan.com/address/${address}`} target="_blank" rel="noreferrer">{children ?? short(address)}</a>;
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
      {busy && <p className="busy">{busy}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
  return { busy: busy !== null, run, status };
}
