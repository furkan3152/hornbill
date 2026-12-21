import { useState } from "react";
import { type Hex, parseEther } from "viem";
import { type VaultFile, MIN_PASSPHRASE, parseVaultFile, sealSeed } from "../core/backup.ts";
import type { Check } from "../core/checks.ts";
import { BUCKETS, factory } from "../core/config.ts";
import { moveToVault, reach } from "../core/flows.ts";
import { LmsKey } from "../core/lms.ts";
import { vaultAddress, vaultKey } from "../core/vault.ts";
import { leaves, saveVault } from "../store.ts";
import { type SheetProps, checksFor, sum, worth } from "./Account.tsx";
import { AddressLink, Choices, Sheet, TxLink, amount, useAction } from "./bits.tsx";

/** Lets the screen show the message before a second of hashing blocks it. */
export const paint = () => new Promise((r) => setTimeout(r, 50));

export function download(file: VaultFile) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  a.download = `hornbill-nest-${file.vault.slice(2, 8)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Nest(p: SheetProps) {
  const { busy, run, status } = useAction();
  const body = !factory() ? (
    <p>The nest contract is not on BNB Chain yet, so this step is closed. Your deposit keeps earning interest in the pool, and you can take it back in public.</p>
  ) : !p.vault ? (
    <Build setVault={p.setVault} busy={busy} run={run} />
  ) : (
    <Buy {...p} vault={p.vault} busy={busy} run={run} />
  );
  return (
    <Sheet title={p.vault || !factory() ? "Nest" : "Build your nest"} onClose={p.onClose} busy={busy}>
      {body}
      {status}
    </Sheet>
  );
}

type Act = Pick<ReturnType<typeof useAction>, "busy" | "run">;

function Build({ setVault, busy, run }: Act & { setVault: (v: VaultFile) => void }) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [made, setMade] = useState<VaultFile | null>(null);
  const create = () =>
    run("Making your nest key in this browser", async () => {
      if (pass !== again) throw new Error("The two passphrases differ.");
      await paint();
      const id = crypto.getRandomValues(new Uint8Array(16));
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const key = vaultKey(LmsKey.fromSeed(id, seed));
      const file = await sealSeed(seed, pass, { vault: vaultAddress(factory()!, key), ...key });
      seed.fill(0);
      leaves.set(file.vault, 0);
      download(file);
      setMade(file);
    });
  const restore = (f: File | undefined) =>
    f && run("Reading the file", async () => {
      const file = parseVaultFile(await f.text());
      if (vaultAddress(factory()!, file).toLowerCase() !== file.vault.toLowerCase()) throw new Error("This file belongs to a different version of Hornbill.");
      saveVault(file);
      setVault(file);
    });
  if (made)
    return (
      <>
        <p>Your nest file was downloaded. <strong>The file and your passphrase together are the only way to your T-bills.</strong> No one can reset them. Keep a copy off this device.</p>
        <button className="go" onClick={() => { saveVault(made); setVault(made); }}>I saved the file</button>
        <button className="plain" onClick={() => download(made)}>Download it again</button>
      </>
    );
  return (
    <>
      <p>The nest is a new address for your T-bills. Its key has nothing to do with your wallet and is locked with a passphrase you choose.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label>Passphrase, {MIN_PASSPHRASE} characters or more
          <input type="password" autoComplete="new-password" minLength={MIN_PASSPHRASE} required value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
        <label>Type it again
          <input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <button className="go" disabled={busy}>Build my nest</button>
      </form>
      <label className="plain filepick">I have a nest file
        <input type="file" accept="application/json,.json" disabled={busy} onChange={(e) => void restore(e.target.files?.[0])} />
      </label>
      <p className="hint">Take money out of a nest from one device at a time. Each signature may be used only once, and two devices cannot tell each other which ones are spent.</p>
    </>
  );
}

const MARK: Record<Check["verdict"], string> = { good: "Good", weak: "Weak", unknown: "Unknown" };

function Buy({ address, pool, held, vault, finish, busy, run }: SheetProps & Act & { vault: VaultFile }) {
  const most = reach(held.notes.ready);
  const options = BUCKETS.filter((b) => parseEther(String(b)) <= most);
  const [shares, setShares] = useState<number>(BUCKETS[0]);
  const [anyway, setAnyway] = useState(false);
  const file = <p className="hint">Your nest: <AddressLink address={vault.vault} />. <button className="link" onClick={() => download(vault)}>Save its file again</button></p>;
  if (options.length === 0)
    return (
      <>
        <p>{held.notes.waiting.length > 0 ? "Your nest is built. When the pool has checked your deposit, you can buy T-bills here." : held.notes.ready.length > 0 ? `Your nest is built. What is left in the pool is less than the smallest purchase, ${amount(worth(parseEther(String(BUCKETS[0])), held.rate))} USDT.` : "Your nest is built. Put in USDT first, then buy T-bills here."}</p>
        {file}
      </>
    );

  const checks = checksFor(held, address, parseEther(String(shares)));
  const careful = checks.some((c) => c.verdict !== "good");
  const buy = () =>
    run("Asking for a price", async (say) => {
      const { txHash }: { txHash: Hex } = await moveToVault({
        ...pool,
        vault: vault.vault,
        shares,
        onStage: (s) => say(s === "prove" ? "Making the private proof in this browser. This takes up to a minute." : s === "retry" ? "The price expired. Getting a new one." : "Asking for a price"),
      });
      await finish("nest", <>Your T-bills are in the nest. <TxLink hash={txHash}>See what the birdwatchers see</TxLink></>);
    });
  return (
    <>
      <Choices legend="Turn into T-bills" name="buy" options={options.map((b) => ({ value: b as number, label: `${amount(worth(parseEther(String(b)), held.rate))} USDT` }))} value={shares} onChange={(b) => { setShares(b); setAnyway(false); }} disabled={busy} />
      {sum(held.notes.ready) > most && <p className="hint">One purchase can use two deposits. For the rest, buy again.</p>}
      <h3>How thick is the mist? Could a birdwatcher guess it was you?</h3>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id} className={c.verdict}><strong>{MARK[c.verdict]}</strong><span>{c.text}</span></li>
        ))}
      </ul>
      {careful && (
        <label className="agree">
          <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} disabled={busy} />
          <span>I read this and want to go on now.</span>
        </label>
      )}
      <button className="go" disabled={busy || (careful && !anyway)} onClick={() => void buy()}>Buy T-bills privately</button>
      <p className="hint">Fees come out of the amount: about 1% for the smallest one. Your wallet signs and pays nothing here, so it does not appear.</p>
      {file}
    </>
  );
}
