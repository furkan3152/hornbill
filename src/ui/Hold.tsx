import { useState } from "react";
import { type Address, type Hex, isAddress, parseEther } from "viem";
import { type VaultFile, MIN_PASSPHRASE, openSeed, parseVaultFile, sealSeed, takeLeaf } from "../core/backup.ts";
import { type Check, moveChecks } from "../core/checks.ts";
import { BUCKETS, CHAIN_ID, PP_USDT, SGOV, factory } from "../core/config.ts";
import { type Exit, sellBonds, sendBonds, sendByCourier } from "../core/exit.ts";
import { moveToVault } from "../core/flows.ts";
import { LmsKey } from "../core/lms.ts";
import { signCalls, vaultAbi, vaultAddress, vaultKey } from "../core/vault.ts";
import { leaves, saveVault } from "../store.ts";
import { type sender, chain, tokenBalance } from "../wallet.ts";
import { type Holdings, type Pool, sum } from "./Account.tsx";
import { AddressLink, TxLink, amount, short, useAction } from "./bits.tsx";

interface Props {
  address: Address;
  pool: Pool;
  held: Holdings;
  vault: VaultFile | null;
  setVault: (v: VaultFile) => void;
  send: ReturnType<typeof sender>;
  done: () => Promise<void>;
}

/** Lets the screen show the message before a second of hashing blocks it. */
const paint = () => new Promise((r) => setTimeout(r, 50));

function download(file: VaultFile) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
  a.download = `unlisted-vault-${file.vault.slice(2, 8)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Hold(p: Props) {
  const [sent, setSent] = useState<Hex | null>(null);
  return (
    <section className="step">
      <h2>3. Hold as T-bills</h2>
      {!factory() ? <p>The vault contract is not on BNB Chain yet, so this step is closed. Your deposit keeps earning interest in the pool.</p> : !p.vault ? <NewVault setVault={p.setVault} /> : (
        <>
          <p>
            Your vault is <AddressLink address={p.vault.vault} />. <button className="quiet" onClick={() => download(p.vault!)}>Save its file again</button>
          </p>
          <Buy {...p} vault={p.vault} />
          {p.held.bonds > 0n && <TakeOut {...p} vault={p.vault} onSent={setSent} />}
          {sent && <p>Sent. <TxLink hash={sent}>View the transaction</TxLink>.</p>}
        </>
      )}
    </section>
  );
}

function NewVault({ setVault }: { setVault: (v: VaultFile) => void }) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [made, setMade] = useState<VaultFile | null>(null);
  const { busy, run, status } = useAction();
  const create = () =>
    run("Making your vault key in this browser", async () => {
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
      if (vaultAddress(factory()!, file).toLowerCase() !== file.vault.toLowerCase()) throw new Error("This file belongs to a different version of Unlisted.");
      saveVault(file);
      setVault(file);
    });
  if (made)
    return (
      <>
        <p>
          Your vault file was downloaded. <strong>It and your passphrase are the only way to your T-bills.</strong> No one can reset either. Keep a copy off this device.
        </p>
        <div className="row">
          <button className="primary" onClick={() => { saveVault(made); setVault(made); }}>I saved the file</button>
          <button className="quiet" onClick={() => download(made)}>Download it again</button>
        </div>
      </>
    );
  return (
    <>
      <p>First, make the vault your T-bills will live in. It is a new address, locked with a key that has nothing to do with your wallet.</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label>Choose a passphrase
          <input type="password" autoComplete="new-password" minLength={MIN_PASSPHRASE} required value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
        <label>Type it again
          <input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <button className="primary" disabled={busy}>Make my vault</button>
      </form>
      <label className="filepick">Have a vault file already? Open it
        <input type="file" accept="application/json,.json" disabled={busy} onChange={(e) => void restore(e.target.files?.[0])} />
      </label>
      {status}
    </>
  );
}

const MARK: Record<Check["verdict"], string> = { good: "Good", weak: "Weak", unknown: "Unknown" };

function Buy({ address, pool, held, vault, done }: Props & { vault: VaultFile }) {
  const ready = sum(held.notes.ready);
  const options = BUCKETS.filter((b) => parseEther(String(b)) <= ready);
  const [shares, setShares] = useState<number>(25);
  const [anyway, setAnyway] = useState(false);
  const [bought, setBought] = useState<{ txHash: Hex } | null>(null);
  const { busy, run, status } = useAction();
  if (options.length === 0) return bought ? <p>Bought. <TxLink hash={bought.txHash}>See what the public sees</TxLink>.</p> : <p className="hint">When a deposit is ready, you can turn it into T-bills here.</p>;

  const checks = moveChecks({ deposits: held.deposits, me: address, asset: PP_USDT, shares: parseEther(String(shares)) });
  const careful = checks.some((c) => c.verdict !== "good");
  const buy = () =>
    run("Asking for a price", async (say) => {
      const { txHash } = await moveToVault({
        ...pool,
        vault: vault.vault,
        shares,
        onStage: (s) => say(s === "prove" ? "Making the private proof in this browser. This takes up to a minute." : s === "retry" ? "The price expired. Getting a new one." : "Asking for a price"),
      });
      setBought({ txHash });
      setAnyway(false);
      say("Bought. Updating");
      await done();
    });
  return (
    <>
      <fieldset disabled={busy}>
        <legend>Turn into T-bills</legend>
        <div className="amounts">
          {options.map((b) => (
            <label key={b}>
              <input type="radio" name="buy" checked={shares === b} onChange={() => { setShares(b); setAnyway(false); }} />
              <span>{amount((parseEther(String(b)) * held.rate) / 10n ** 18n)} USDT</span>
            </label>
          ))}
        </div>
      </fieldset>
      <h3>Could someone guess it was you?</h3>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id} className={c.verdict}><strong>{MARK[c.verdict]}</strong> <span>{c.text}</span></li>
        ))}
      </ul>
      {careful && (
        <label className="agree">
          <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
          <span>I read this and want to go on now.</span>
        </label>
      )}
      <button className="primary" disabled={busy || (careful && !anyway)} onClick={() => void buy()}>Buy T-bills privately</button>
      <p className="hint">Fees come out of the amount: about 1% for the smallest one. Your wallet signs and pays nothing here, so it does not appear.</p>
      {bought && <p>Bought. <TxLink hash={bought.txHash}>See what the public sees</TxLink>.</p>}
      {status}
    </>
  );
}

function TakeOut({ address, held, vault, done, onSent }: Props & { vault: VaultFile; onSent: (tx: Hex) => void }) {
  const [to, setTo] = useState("");
  const [as, setAs] = useState<"usdt" | "bonds">("usdt");
  const [pass, setPass] = useState("");
  const { busy, run, status } = useAction();
  const own = to.trim().toLowerCase() === address.toLowerCase();
  const go = () =>
    run("Opening your vault key", async (say) => {
      const target = to.trim() as Address;
      if (!isAddress(target, { strict: false })) throw new Error("That is not a wallet address.");
      await paint();
      const id = Uint8Array.from(vault.id.slice(2).match(/../g)!, (h) => parseInt(h, 16));
      const seed = await openSeed(vault, pass);
      await paint();
      const key = LmsKey.fromSeed(id, seed);
      seed.fill(0);
      say(as === "usdt" ? "Finding a buyer" : "Preparing");
      const all = await tokenBalance(SGOV, vault.vault);
      const exit: Exit = as === "usdt" ? await sellBonds(vault.vault, target, all) : sendBonds(target, all);
      const deployed = await chain.getCode({ address: vault.vault });
      const next = deployed ? await chain.readContract({ address: vault.vault, abi: vaultAbi, functionName: "nextLeaf" }) : 0;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const sig = signCalls(key, takeLeaf(leaves, vault.vault, next), vault.vault, CHAIN_ID, exit.calls, deadline);
      say("Sending it to BNB Chain");
      const hash = await sendByCourier("/api/courier", { id: vault.id, root: vault.root }, exit, deadline, sig);
      const r = await chain.waitForTransactionReceipt({ hash, pollingInterval: 1000 });
      if (r.status !== "success") throw new Error("BNB Chain rejected it. Your T-bills are still in the vault.");
      onSent(hash);
      setPass("");
      say("Updating");
      await done();
    });
  return (
    <form className="stack takeout" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <h3>Take out {amount(held.bonds, 4)} SGOVon</h3>
      <label>Send to
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" required />
      </label>
      {own && <p className="error">This is the wallet you deposited from ({short(address)}). Sending here shows everyone that the vault was yours. Use an address with no link to it.</p>}
      <fieldset>
        <legend>Arrive as</legend>
        <div className="amounts">
          <label><input type="radio" name="as" checked={as === "usdt"} onChange={() => setAs("usdt")} /><span>USDT</span></label>
          <label><input type="radio" name="as" checked={as === "bonds"} onChange={() => setAs("bonds")} /><span>The T-bill token</span></label>
        </div>
      </fieldset>
      <label>Vault passphrase
        <input type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} required />
      </label>
      <button className="primary" disabled={busy}>Take out</button>
      {status}
    </form>
  );
}
