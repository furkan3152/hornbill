import { useState } from "react";
import { type Pool, createSession, openKeys, readRegistration } from "../core/pool.ts";
import { RPC_URL, chain, sender, signTyped } from "../wallet.ts";
import type { Who } from "./App.tsx";
import { Sheet, useAction } from "./bits.tsx";

const circuit = (file: string) => async (name: string) => {
  const res = await fetch(`/circuits/${name}/${file}`);
  if (!res.ok) throw new Error("A proof file did not load. Check your connection and try again.");
  return new Uint8Array(await res.arrayBuffer());
};
const circuits = { getWasm: circuit("wasm"), getProvingKey: circuit("zkey"), getVerificationKey: circuit("vkey.json") };

export function Open({ address, provider, onOpen, onClose, onNest, deep }: Who & { deep: boolean; onNest: () => void; onOpen: (p: Pool) => void; onClose: () => void }) {
  const [agreed, setAgreed] = useState(false);
  /** The normal way in failed. Money can still be taken home without the services that did not answer. */
  const [stuck, setStuck] = useState(false);
  const { busy, run, status } = useAction();
  const open = (exitOnly: boolean) =>
    run("Reading the pool", async (say) => {
      const registered = await readRegistration(chain, address);
      let signed = 0;
      const keys = await openKeys(
        address,
        (payload) => {
          signed++;
          say(registered ? "Sign in your wallet. It is free and moves nothing." : signed === 1 ? "Sign in your wallet (1 of 2). It is free and moves nothing." : "Sign the same message once more (2 of 2). This makes sure your wallet can always reopen this account.");
          return signTyped(provider, address, payload);
        },
        { registered },
      );
      say(exitOnly ? "Reading the pool’s history from BNB Chain. Keep this page open. It takes ten minutes or more." : "Opening your private account");
      try {
        onOpen(await createSession({ address, keys, chain, rpcUrl: RPC_URL, send: sender(provider, address), circuits, exitOnly }));
      } catch (e) {
        setStuck(true);
        throw e;
      }
    });
  return (
    <Sheet title="Open your account" onClose={onClose} busy={busy}>
      <p>Your wallet signs a message, and this page turns it into your private keys for Privacy Pools. They stay in this tab. Sign again on any device and your money in the pool comes back. <strong>Never sign this message on another site.</strong></p>
      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={busy} />
        <span>I am not a US person, and I may buy tokenized US funds where I live. I understand that this is new, unaudited software and that I could lose my money.</span>
      </label>
      {deep && <p className="notice">This looks for your deposits on BNB Chain itself, without the pool’s index. It takes ten minutes or more. Then you can take them back in public.</p>}
      <button className="go" disabled={!agreed || busy} onClick={() => void open(deep)}>Sign and {deep ? "search" : "open"}</button>
      {status}
      {stuck && !deep && !busy && (
        <div className="notice stack">
          <p>Nothing is lost. Buying waits until the pool’s services answer. What is in your vault needs none of them, and deposits can go home in public.</p>
          <div className="pair">
            <button className="plain" onClick={onNest}>Open my vault</button>
            <button className="plain" disabled={!agreed} onClick={() => void open(true)}>Take deposits home</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
