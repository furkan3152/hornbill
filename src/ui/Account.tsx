import type { EvmPoolSession, RelayerInfo } from "@0xbow/privacy-pools-v2-sdk";
import { useCallback, useEffect, useState } from "react";
import { type Address, formatEther, parseEther } from "viem";
import type { PublicDeposit } from "../core/checks.ts";
import { BUCKETS, type Bucket, PP_USDT, SGOV, USDT } from "../core/config.ts";
import { poolNotes, shield, shieldCost, takeOutInPublic } from "../core/flows.ts";
import { createSession, derivationPayload, deriveKeys, fetchRelayerDetails, interestEarned } from "../core/pool.ts";
import { fetchPublicRecord } from "../core/record.ts";
import type { VaultFile } from "../core/backup.ts";
import { savedVault } from "../store.ts";
import { type Provider, chain, sender, signTyped, tokenBalance } from "../wallet.ts";
import { Hold } from "./Hold.tsx";
import { Entry, amount, money, useAction } from "./bits.tsx";

const circuit = (file: string) => async (name: string) => {
  const res = await fetch(`/circuits/${name}/${file}`);
  if (!res.ok) throw new Error("A proof file did not load. Check your connection and try again.");
  return new Uint8Array(await res.arrayBuffer());
};
const circuits = { getWasm: circuit("wasm"), getProvingKey: circuit("zkey"), getVerificationKey: circuit("vkey.json") };

export interface Pool {
  session: EvmPoolSession;
  relayer: RelayerInfo;
}
type Notes = Awaited<ReturnType<typeof poolNotes>>;
export interface Holdings {
  usdt: bigint;
  /** USDT that one pool share is worth, scaled by 1e18. */
  rate: bigint;
  notes: Notes;
  registered: boolean;
  deposits: PublicDeposit[] | null;
  bonds: bigint;
  /** Dollars per T-bill token, or null when the price service is silent. */
  bondPrice: number | null;
}

export const sum = (l: { shares: bigint }[]) => l.reduce((s, n) => s + n.shares, 0n);
const usd = (shares: bigint, rate: bigint) => Number(formatEther((shares * rate) / 10n ** 18n));

async function bondPrice() {
  try {
    const res = await fetch(`https://li.quest/v1/token?chain=56&token=${SGOV}`, { signal: AbortSignal.timeout(10_000) });
    const p = Number(((await res.json()) as { priceUSD?: string }).priceUSD);
    return p > 0 ? p : null;
  } catch {
    return null;
  }
}

export function Account({ address, provider }: { address: Address; provider: Provider }) {
  const [agreed, setAgreed] = useState(false);
  const [pool, setPool] = useState<Pool | null>(null);
  const [held, setHeld] = useState<Holdings | null>(null);
  const [vault, setVault] = useState<VaultFile | null>(savedVault);
  const { busy, run, status } = useAction();
  const send = sender(provider, address);

  const refresh = useCallback(
    async (p: Pool) => {
      await p.session.discoverNotes();
      const [usdt, bonds, rate, notes, registered, deposits, price] = await Promise.all([
        tokenBalance(USDT, address),
        vault ? tokenBalance(SGOV, vault.vault) : 0n,
        p.session.yieldFor(PP_USDT)!.router.quote(10n ** 18n).then((q) => q.underlyingNeeded),
        poolNotes(p.session),
        p.session.isKeystoreRegistered(),
        fetchPublicRecord().then((r) => r.deposits, () => null),
        bondPrice(),
      ]);
      setHeld({ usdt, bonds, rate, notes, registered, deposits, bondPrice: price });
    },
    [address, vault],
  );
  useEffect(() => {
    if (!pool) return;
    refresh(pool).catch(console.error);
    const t = setInterval(() => document.visibilityState === "visible" && refresh(pool).catch(console.error), 60_000);
    return () => clearInterval(t);
  }, [pool, refresh]);

  const open = () =>
    run("Sign in your wallet. It is free and moves nothing.", async (say) => {
      const keys = deriveKeys(address, await signTyped(provider, address, derivationPayload(address)));
      say("Opening your private account");
      setPool(await createSession({ address, keys, rpcUrl: `${location.origin}/api/rpc`, details: await fetchRelayerDetails(), wallet: { type: "EIP1193", provider: provider as never }, storage: { type: "memory" }, circuits }));
    });

  const [earned, setEarned] = useState<bigint | null>(null);
  useEffect(() => void (pool && interestEarned(pool.session).then(setEarned)), [pool]);

  if (!pool)
    return (
      <main className="wrap narrow">
        <h1>Open your private account</h1>
        <p>Your wallet signs a message, and this page turns it into the keys of your account in the pool. The keys stay in this tab. Signing again on any device brings the account back.</p>
        <label className="agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I am not a US person, tokenized US funds may be offered to me where I live, and I understand that this is new, unaudited software that could lose my money.</span>
        </label>
        <button className="primary" disabled={!agreed || busy} onClick={() => void open()}>Sign and open</button>
        {status}
      </main>
    );
  if (!held)
    return (
      <main className="wrap narrow">
        <p className="busy">Reading the pool</p>
      </main>
    );

  const { notes, rate } = held;
  const inPool = sum(notes.ready) + sum(notes.waiting) + sum(notes.refused);
  return (
    <main className="wrap account">
      <section className="directory" aria-label="What is listed about you">
        <dl className="listing">
          <Entry name="In your wallet">{amount(held.usdt)} USDT</Entry>
          <Entry name="In the private pool" hidden>{money(usd(inPool, rate))}</Entry>
          {earned !== null && <Entry name="Interest earned in the pool" hidden>{amount(earned, 4)} USDT</Entry>}
          <Entry name="In Treasury bills" hidden>{held.bondPrice === null ? `${amount(held.bonds, 4)} SGOVon` : money(Number(formatEther(held.bonds)) * held.bondPrice)}</Entry>
        </dl>
        <p className="aside">Looking up your wallet shows the first line, and that you put money into the pool. It does not lead to the dashed ones.</p>
      </section>

      <PutIn address={address} pool={pool} held={held} send={send} done={() => refresh(pool)} />
      <Hide address={address} pool={pool} held={held} send={send} done={() => refresh(pool)} />
      <Hold address={address} pool={pool} held={held} vault={vault} setVault={setVault} send={send} done={() => refresh(pool)} />
    </main>
  );
}

interface StepProps {
  address: Address;
  pool: Pool;
  held: Holdings;
  send: ReturnType<typeof sender>;
  done: () => Promise<void>;
}

function PutIn({ pool, held, send, done }: StepProps) {
  const [shares, setShares] = useState<Bucket>(25);
  const { busy, run, status } = useAction();
  const cost = (b: Bucket) => (parseEther(String(b)) * held.rate) / 10n ** 18n;
  const enough = held.usdt >= cost(shares);
  const deposit = () =>
    run("Preparing", async (say) => {
      if (!held.registered) {
        say("Confirm in your wallet: register your private account (once)");
        await pool.session.registerKeystore();
      }
      if ((await shieldCost(pool.session, shares)) > (await tokenBalance(USDT, (await pool.session.exportAccount()).owner as Address))) throw new Error("Your wallet has too little USDT for this amount.");
      say("Making a proof in this browser");
      let n = 0;
      await shield(pool.session, shares, (tx) => {
        n += 1;
        say(`Confirm in your wallet: ${tx.data?.startsWith("0x095ea7b3") ? "allow the pool to take this USDT" : "deposit"}`);
        return send(tx);
      });
      say("Done. Updating");
      await done();
    });
  return (
    <section className="step">
      <h2>1. Put in</h2>
      <p>Unlisted offers everyone the same few amounts, so an amount says less about who put it in.</p>
      <fieldset disabled={busy}>
        <legend>Amount</legend>
        <div className="amounts">
          {BUCKETS.map((b) => (
            <label key={b}>
              <input type="radio" name="put" checked={shares === b} onChange={() => setShares(b)} />
              <span>{amount(cost(b))} USDT</span>
            </label>
          ))}
        </div>
      </fieldset>
      <button className="primary" disabled={busy || !enough} onClick={() => void deposit()}>Put in {amount(cost(shares))} USDT</button>
      {!enough && <p className="hint">Your wallet has {amount(held.usdt)} USDT. Add USDT on BNB Chain, plus a little BNB for fees.</p>}
      {status}
    </section>
  );
}

function Hide({ address, pool, held, send, done }: StepProps) {
  const [leaving, setLeaving] = useState<string | null>(null);
  const { busy, run, status } = useAction();
  const { ready, waiting, refused } = held.notes;
  const rows = [...ready.map((n) => ({ ...n, state: "Ready" })), ...waiting.map((n) => ({ ...n, state: "Being checked" })), ...refused.map((n) => ({ ...n, state: "Not accepted by the pool" }))];
  const takeOut = (commitment: `0x${string}`) =>
    run("Making a proof, then confirm three steps in your wallet", async (say) => {
      await takeOutInPublic(pool.session, commitment, address, send);
      say("Done. Updating");
      setLeaving(null);
      await done();
    });
  return (
    <section className="step">
      <h2>2. Hide</h2>
      {rows.length === 0 ? (
        <p>Your deposits show up here while they wait among the others.</p>
      ) : (
        <>
          <ul className="notes">
            {rows.map((n) => (
              <li key={n.commitment}>
                <span>{amount((n.shares * held.rate) / 10n ** 18n)} USDT</span>
                <span className={n.state === "Ready" ? "state ready" : "state"}>{n.state}</span>
                <button className="quiet" disabled={busy} onClick={() => setLeaving(leaving === n.commitment ? null : n.commitment)}>Take back</button>
                {leaving === n.commitment && (
                  <div className="confirm">
                    <p>This sends the USDT straight back to the wallet you are using now. It works at any time, but everyone can see it.</p>
                    <button disabled={busy} onClick={() => void takeOut(n.commitment)}>Take back in public</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {waiting.length > 0 && <p className="hint">The pool screens each deposit for stolen money. It often takes hours and can take up to 7 days. You earn interest while you wait.</p>}
        </>
      )}
      {status}
    </section>
  );
}
