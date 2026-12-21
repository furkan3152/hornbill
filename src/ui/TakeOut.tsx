import { useState } from "react";
import { type VaultFile, openSeed, takeLeaf } from "../core/backup.ts";
import { CHAIN_ID, SGOV } from "../core/config.ts";
import { type Exit, sellBonds, sendBonds, sendByCourier } from "../core/exit.ts";
import { sharesToUsdt, takeOutInPublic } from "../core/flows.ts";
import { LmsKey } from "../core/lms.ts";
import { signCalls, vaultAbi } from "../core/vault.ts";
import { leaves } from "../store.ts";
import { confirmed, nestChain, tokenBalance } from "../wallet.ts";
import { type SheetProps, isChange, worth } from "./Account.tsx";
import { paint } from "./Nest.tsx";
import { Choices, Sheet, TxLink, amount, parseAddress, short, useAction } from "./bits.tsx";

export function TakeOut(p: SheetProps) {
  const { busy, run, status } = useAction();
  const { ready, waiting, refused } = p.held.notes;
  const inPool = ready.length + waiting.length + refused.length > 0;
  const inNest = p.vault !== null && p.held.bonds > 0n;
  const [from, setFrom] = useState<"nest" | "mist">(inNest ? "nest" : "mist");
  return (
    <Sheet title="Take out" onClose={p.onClose} busy={busy}>
      {p.held.loose > 10n ** 15n && <Halfway {...p} busy={busy} run={run} />}
      {inNest && inPool && <Choices legend="From" name="from" options={[{ value: "nest", label: "The nest" }, { value: "mist", label: "The mist" }]} value={from} onChange={setFrom} disabled={busy} />}
      {inNest && from === "nest" ? <FromNest {...p} vault={p.vault!} busy={busy} run={run} /> : inPool ? <FromMist {...p} busy={busy} run={run} /> : p.held.loose > 10n ** 15n ? null : <p>Nothing to take out yet.{!p.vault && " If you have a nest on another device, open its file under Nest first."}</p>}
      {status}
    </Sheet>
  );
}

type Act = Pick<ReturnType<typeof useAction>, "busy" | "run">;

/** A deposit left the pool, but the steps after that were cancelled or failed. */
function Halfway({ address, held, send, finish, busy, run }: SheetProps & Act) {
  const go = () =>
    run("Confirm two steps in your wallet", async () => {
      await sharesToUsdt(held.loose, address, send);
      await finish("back", "The USDT is back in your wallet, in the clearing.");
    });
  return (
    <div className="stack notice">
      <p><strong>One step is left.</strong> About {amount(worth(held.loose, held.rate))} USDT has left the pool and sits in your wallet as ppUSDT.</p>
      <button className="go" disabled={busy} onClick={() => void go()}>Turn it into USDT</button>
    </div>
  );
}

function FromNest({ address, held, vault, finish, busy, run }: SheetProps & Act & { vault: VaultFile }) {
  const [to, setTo] = useState("");
  const [as, setAs] = useState<"usdt" | "bonds">("usdt");
  const [pass, setPass] = useState("");
  const own = to.trim().toLowerCase() === address.toLowerCase();
  const go = () =>
    run("Opening your nest key", async (say) => {
      const target = parseAddress(to);
      await paint();
      const id = Uint8Array.from(vault.id.slice(2).match(/../g)!, (h) => parseInt(h, 16));
      const seed = await openSeed(vault, pass);
      await paint();
      const key = LmsKey.fromSeed(id, seed);
      seed.fill(0);
      say(as === "usdt" ? "Finding a buyer" : "Preparing");
      const all = await tokenBalance(SGOV, vault.vault, nestChain);
      const exit: Exit = as === "usdt" ? await sellBonds(vault.vault, target, all) : sendBonds(target, all);
      const deployed = await nestChain.getCode({ address: vault.vault });
      const next = deployed ? await nestChain.readContract({ address: vault.vault, abi: vaultAbi, functionName: "nextLeaf" }) : 0;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const sig = signCalls(key, takeLeaf(leaves, vault.vault, next), vault.vault, CHAIN_ID, exit.calls, deadline);
      say("Sending it to BNB Chain");
      const hash = await sendByCourier("/api/courier", { id: vault.id, root: vault.root }, exit, deadline, sig);
      await confirmed(hash, "BNB Chain rejected it. Your T-bills are still in the nest.");
      await finish("out", <>Sent to {short(target)}. <TxLink hash={hash}>View the transaction</TxLink></>);
    });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <p>Everything in the nest: {amount(held.bonds, 4)} SGOVon.</p>
      <Choices legend="Arrives as" name="as" options={[{ value: "usdt", label: "USDT" }, { value: "bonds", label: "T-bill token" }]} value={as} onChange={setAs} disabled={busy} />
      <label>Send to
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" required />
      </label>
      {own && <p className="error">This is the wallet you deposited from ({short(address)}). Sending here shows everyone that the nest was yours. Use an address with no link to it.</p>}
      <label>Nest passphrase
        <input type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} required />
      </label>
      <button className="go" disabled={busy}>Take out</button>
    </form>
  );
}

function FromMist({ address, pool, held, vault, send, finish, refresh, busy, run }: SheetProps & Act) {
  const { ready, waiting, refused } = held.notes;
  const rows = [...ready.map((n) => ({ ...n, state: "Ready" })), ...waiting.map((n) => ({ ...n, state: "Being checked" })), ...refused.map((n) => ({ ...n, state: "Not accepted" }))];
  const [pick, setPick] = useState(rows[0]!.commitment);
  const [anyway, setAnyway] = useState(false);
  const note = rows.find((n) => n.commitment === pick) ?? rows[0]!;
  const tells = note.state !== "Being checked" && isChange(note, held.deposits);
  const back = () =>
    run("Making a proof, then confirm three steps in your wallet", async () => {
      await takeOutInPublic(pool.session, note.commitment, address, send).catch((e) => {
        void refresh();
        throw e;
      });
      await finish("back", "The USDT is back in your wallet, in the clearing.");
    });
  return (
    <>
      <p>This sends a deposit straight back to your wallet as USDT. It works at any time, but <strong>everyone can see it</strong>.</p>
      <Choices legend="Deposit" name="deposit" options={rows.map((n) => ({ value: n.commitment, label: `${amount(worth(n.shares, held.rate))} USDT, ${n.state.toLowerCase()}` }))} value={note.commitment} onChange={(c) => { setPick(c); setAnyway(false); }} disabled={busy} />
      {tells && (
        <div className="error stack">
          <p>{held.deposits ? <><strong>This is what was left after you bought T-bills.</strong> Taking it back shows everyone that the nest is yours.</> : <><strong>The pool’s public index did not answer.</strong> If this is what was left after you bought T-bills, taking it back shows everyone that the nest is yours.</>} {vault && "Nesting it, or leaving it to earn interest, does not."}</p>
          <label className="agree">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} disabled={busy} />
            <span>I accept that my wallet and my nest will be linked for good.</span>
          </label>
        </div>
      )}
      <button className="go" disabled={busy || (tells && !anyway)} onClick={() => void back()}>Take back in public</button>
    </>
  );
}
