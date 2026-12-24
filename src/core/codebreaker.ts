/**
 * Somebody who has the private key behind every public key on the chain. A large
 * quantum computer could work them out. None exists yet, so here the keys are
 * handed over, and each is tried on everything that the pool's contracts tell.
 */
import { CryptoService, NoteComputationService, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Address, type Hex, type LocalAccount, type Log, numberToHex, parseAbi, parseEventLogs } from "viem";
import { poolAbi } from "./abi.ts";
import { ASP_PUBLIC_KEY } from "./config.ts";
import { derivationPayload, deriveKeys } from "./pool.ts";

/** The two sealed messages: to the owner of what a payment leaves over, and to the pool's screening. */
export const messageAbi = parseAbi(["event Note(bytes32 indexed hint, bytes data)", "event LabelRegistered(bytes data)"]);

interface KeyPair {
  publicKey: Hex;
  privateKey: Hex;
}
export interface Loot {
  wallets: Pick<LocalAccount, "address" | "signTypedData">[];
  /** Of the pool's list of accounts. */
  viewing: ({ owner: Address } & KeyPair)[];
  /** Made for one message each. The public half stands in front of the message. */
  throwaway: KeyPair[];
  /** Of the pool's screening. Nobody but 0xbow has the real one, so a rehearsal makes one up. */
  screening?: KeyPair;
}
/** A payment out of the pool, and the deposit it comes from. */
export interface Trace {
  owner: Address;
  by: "signature" | "viewing key" | "throwaway key";
  deposit: Hex;
  payment: Hex;
}

/**
 * `logs`: what the pool's contracts wrote down. `opened`: the deposits whose
 * message to the pool's screening could be read. `left`: what no trace leads to,
 * once everybody who lies open is crossed out. `pause` lets a page breathe
 * between two people.
 */
export async function breakOpen(logs: Log[], { wallets, viewing, throwaway, screening }: Loot, pause?: () => Promise<void>): Promise<{ opened: Hex[]; traces: Trace[]; left: { deposits: Hex[]; payments: Hex[] } }> {
  const crypto = new CryptoService();
  const notes = new NoteComputationService({ hashService: await PoseidonHashService.create(), cryptoService: crypto });
  const events = parseEventLogs({ abi: [...poolAbi, ...messageAbi], logs });
  const payments = events.filter((e) => e.eventName === "Transacted");
  const traces: Trace[] = [];

  /** A message opens for its reader's private key, or for the key it was made with. */
  const read = <T>(message: Hex, reader: { publicKey: Hex; privateKey?: Hex }, by: "viewing key" | "throwaway key", parse: (plain: Uint8Array) => T): T | null => {
    const front = message.slice(0, 66) as Hex;
    const [secret, other] = by === "viewing key" ? [reader.privateKey, front] : [throwaway.find((t) => t.publicKey === front)?.privateKey, reader.publicKey];
    try {
      return secret ? parse(crypto.decrypt(`0x${message.slice(66)}`, crypto.ecdh(secret, other))) : null;
    } catch {
      return null; // Sealed to another key.
    }
  };

  // Every deposit tells the screening its number. Whatever is ever left of it carries the same one.
  const numbers = new Map<Hex, Hex>();
  for (const e of events) {
    if (e.eventName !== "LabelRegistered") continue;
    const parse = (plain: Uint8Array) => JSON.parse(new TextDecoder().decode(plain));
    const said = (screening && read(e.args.data, screening, "viewing key", parse)) ?? read(e.args.data, { publicKey: screening?.publicKey ?? ASP_PUBLIC_KEY }, "throwaway key", parse);
    if (said) numbers.set(notes.computeLabel(notes.computePrecommitment(said.noteAddressHash, said.tokenId, said.value), said.depositSecret), e.transactionHash);
  }

  // Signing the pool's text again gives all keys of an account that was made from that signature.
  for (const wallet of wallets) {
    await pause?.();
    const { privateNullifyingKey } = deriveKeys(wallet.address, await wallet.signTypedData(derivationPayload(wallet.address)));
    for (const e of events) {
      if (e.eventName !== "Deposited") continue;
      const mark = BigInt(notes.computeNullifier(privateNullifyingKey, numberToHex(e.args.outputCommitment)));
      const spent = payments.find((p) => p.args.nullifierHashes.includes(mark));
      if (spent) traces.push({ owner: wallet.address, by: "signature", deposit: e.transactionHash, payment: spent.transactionHash });
    }
  }

  // The note that a payment leaves behind is written to the reader's viewing key.
  for (const by of ["viewing key", "throwaway key"] as const) {
    for (const reader of viewing) {
      await pause?.();
      for (const e of events) {
        if (e.eventName !== "Note" || !payments.some((p) => p.transactionHash === e.transactionHash)) continue;
        const deposit = numbers.get(read(e.args.data, reader, by, (plain) => notes.decodeNotePayload(plain).label) ?? "0x");
        if (deposit) traces.push({ owner: reader.owner, by, deposit, payment: e.transactionHash });
      }
    }
  }
  const rest = (kind: "Deposited" | "Transacted", known: Hex[]) => events.filter((e) => e.eventName === kind && !known.includes(e.transactionHash)).map((e) => e.transactionHash);
  return { opened: [...numbers.values()], traces, left: { deposits: rest("Deposited", traces.map((t) => t.deposit)), payments: rest("Transacted", traces.map((t) => t.payment)) } };
}
