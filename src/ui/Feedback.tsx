import { useState } from "react";
import { onTestNet } from "../core/config.ts";
import { Choices, Sheet, useAction } from "./bits.tsx";

const CLEAR = [["yes", "Yes"], ["partly", "Partly"], ["no", "No"]] as const;
const USE = [["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]] as const;
const of = <T extends string>(l: readonly (readonly [T, string])[]) => l.map(([value, label]) => ({ value, label }));

/** Three questions to whoever has tried it. */
export function Feedback({ play, onClose }: { /** Asked during the practice run. */ play?: boolean; onClose: () => void }) {
  const [clear, setClear] = useState<(typeof CLEAR)[number][0] | "">("");
  const [use, setUse] = useState<(typeof USE)[number][0] | "">("");
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, run, status } = useAction();
  const send = () =>
    void run("Sending", async () => {
      // It must not leave this device, not even to be refused.
      if ((await import("../secret.ts")).secret(text)) throw new Error("This looks like the words of a wallet. Never send them to anybody. Take them out.");
      const res = await fetch("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clear, use, text, play: !!play, test: onTestNet() }), signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? "That did not arrive. Try again in a minute.");
      setSent(true);
    });
  if (sent)
    return (
      <Sheet title="Thank you" step="sent" onClose={onClose}>
        <p role="status">We read every answer.</p>
        <div className="row"><button className="go" onClick={onClose}>Close</button></div>
      </Sheet>
    );
  return (
    <Sheet title="Give feedback" busy={busy} onClose={onClose}>
      <Choices legend="Was it clear what the app does?" name="clear" options={of(CLEAR)} value={clear} onChange={setClear as (v: string) => void} disabled={busy} />
      <Choices legend="Would you use it?" name="use" options={of(USE)} value={use} onChange={setUse as (v: string) => void} disabled={busy} />
      <label>What was confusing or missing?<textarea rows={3} maxLength={1000} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} /></label>
      <p className="hint">We keep your answers, not who you are. We may quote them without a name. Never write your 12 words here.</p>
      {status}
      <div className="row"><button className="go" disabled={busy || !clear || !use} onClick={send}>Send</button></div>
    </Sheet>
  );
}
