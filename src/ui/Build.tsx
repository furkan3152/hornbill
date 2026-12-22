import { useState } from "react";
import { MIN_PASSPHRASE, type NestFile, createNest, openNest, parseNestFile } from "../core/backup.ts";
import { factory, knownFactory } from "../core/config.ts";
import { addNest, keepStorage, markBackupProven } from "../store.ts";
import { type Act, paint } from "./bits.tsx";

export function download(file: NestFile) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  a.download = `hornbill-vault-${file.nest.slice(2, 8)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The saved copy, as a file or as pasted text, for browsers that do not let a page read files. */
function Copy({ text, onText, disabled }: { text: string; onText: (t: string) => void; disabled: boolean }) {
  const [name, setName] = useState("");
  return (
    <>
      <label className="plain filepick">{name || "Choose the vault file"}
        <input type="file" accept="application/json,.json,text/plain" disabled={disabled} onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => { setName(f.name); onText(t); }); }} />
      </label>
      <label>Or paste its text
        <input value={name ? "" : text} onChange={(e) => { setName(""); onText(e.target.value); }} spellCheck={false} autoComplete="off" disabled={disabled} />
      </label>
    </>
  );
}

const Pass = ({ label, value, onChange, fresh = false }: { label: string; value: string; onChange: (v: string) => void; fresh?: boolean }) => (
  <label>{label}
    <input type="password" autoComplete={fresh ? "new-password" : "current-password"} minLength={fresh ? MIN_PASSPHRASE : undefined} required value={value} onChange={(e) => onChange(e.target.value)} />
  </label>
);

/** A new nest, or one from another device. `restore`: only the second. */
export function Build({ busy, run, onNest, restore: only = false }: Act & { onNest: (nest: NestFile) => void; restore?: boolean }) {
  const [old, setOld] = useState(only);
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [text, setText] = useState("");
  const create = () =>
    run("Making your vault key in this browser", async () => {
      if (pass !== again) throw new Error("The two passphrases differ.");
      await paint();
      const file = await createNest(factory()!, pass);
      addNest(file);
      void keepStorage();
      download(file);
      onNest(file);
    });
  const restore = () =>
    run("Opening the file. This takes a few seconds", async () => {
      const file = parseNestFile(text);
      if (!knownFactory(file.factory)) throw new Error("This file belongs to a vault that Hornbill did not build.");
      await paint();
      await openNest(file, pass);
      addNest(file);
      markBackupProven(file);
      void keepStorage();
      onNest(file);
    });
  if (old)
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void restore(); }}>
        {!only && <p>Open a vault you built before. The file stays in this browser.</p>}
        <Copy text={text} onText={setText} disabled={busy} />
        <Pass label="Its passphrase" value={pass} onChange={setPass} />
        <button className="go" disabled={busy || !text}>Open this vault</button>
        {!only && <button type="button" className="plain" disabled={busy} onClick={() => setOld(false)}>Build a new one</button>}
      </form>
    );
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <p>The vault is a new address for what you save. Its key has nothing to do with your wallet and is locked with a passphrase you choose. <strong>Nobody can reset it.</strong></p>
      <Pass label={`Passphrase, ${MIN_PASSPHRASE} characters or more`} value={pass} onChange={setPass} fresh />
      <Pass label="Type it again" value={again} onChange={setAgain} fresh />
      <p className="hint">Anyone who gets the file can try passphrases on it, so use several random words.</p>
      <button className="go" disabled={busy}>Build my vault</button>
      <button type="button" className="plain" disabled={busy} onClick={() => { setPass(""); setOld(true); }}>I have a vault file</button>
    </form>
  );
}

/** No money goes to a nest until its saved copy has been opened once. */
export function Prove({ nest, busy, run, onNest }: Act & { nest: NestFile; onNest: () => void }) {
  const [text, setText] = useState("");
  const [pass, setPass] = useState("");
  const [copied, setCopied] = useState(false);
  const prove = () =>
    run("Opening your copy. This takes a few seconds", async () => {
      const copy = parseNestFile(text);
      if (JSON.stringify(copy) !== JSON.stringify(parseNestFile(JSON.stringify(nest)))) throw new Error("This is the file of another vault.");
      await paint();
      await openNest(copy, pass);
      markBackupProven(nest);
      onNest();
    });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void prove(); }}>
      <p><strong>The file and the passphrase together are the only way to what is in this vault.</strong> Lose one and it is gone. Keep the file somewhere besides this device, then show that your copy opens.</p>
      <div className="pair">
        <button type="button" className="plain" onClick={() => download(nest)}>Save the file</button>
        <button type="button" className="plain" onClick={() => void navigator.clipboard.writeText(JSON.stringify(nest)).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy as text"}</button>
      </div>
      <Copy text={text} onText={setText} disabled={busy} />
      <Pass label="Vault passphrase" value={pass} onChange={setPass} />
      <button className="go" disabled={busy || !text}>Check my copy</button>
    </form>
  );
}
