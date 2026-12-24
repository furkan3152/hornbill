/**
 * Something for codebreaker.ts to break without a chain and without anybody's
 * money: made-up people who each put 50 USDT into the pool and paid 20 out of it
 * again. The pool's own SDK makes their keys, numbers and sealed messages, and
 * they are written down as the pool's contracts would. Some made their keys the
 * usual way, the others are refill wallets of Hornbill's. In the end every
 * private key is handed over whose public half is there to see.
 */
import { CryptoService, NoteComputationService, PoseidonHashService, type ProtocolKeys, utils } from "@0xbow/privacy-pools-v2-sdk";
import { type AbiEvent, type Address, type Hex, type Log, encodeAbiParameters, encodeEventTopics, numberToHex, padHex, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { poolAbi } from "./abi.ts";
import { type Loot, messageAbi } from "./codebreaker.ts";
import { PP_USDT } from "./config.ts";
import { derivationPayload, deriveKeys, openKeys } from "./pool.ts";
import { accountOf, makeWords } from "./words.ts";

export interface Person {
  address: Address;
  sealed: boolean;
  keys: ProtocolKeys;
  /** The viewing key that the chain shows for this account. */
  shown: Hex;
  deposit: Hex;
  payment: Hex;
}

const [IN, OUT] = [parseEther("50"), parseEther("20")];
const abi = [...poolAbi, ...messageAbi] as readonly { type: string; name?: string }[];

export async function rehearse(usual: number, sealed: number): Promise<{ logs: Log[]; loot: Loot; people: Person[] }> {
  const loot: Loot = { wallets: [], viewing: [], throwaway: [] };
  /** The SDK makes a new key for every message and forgets it. Here it is written down. */
  class Open extends CryptoService {
    override generateEphemeralKeyPair() {
      const pair = super.generateEphemeralKeyPair();
      loot.throwaway.push(pair as { publicKey: Hex; privateKey: Hex });
      return pair;
    }
  }
  const cryptoService = new Open();
  const screening = new CryptoService().generateEphemeralKeyPair() as NonNullable<Loot["screening"]>;
  loot.screening = screening;
  const notes = new NoteComputationService({ hashService: await PoseidonHashService.create(), cryptoService });
  const logs: Log[] = [];
  const people: Person[] = [];

  /** One line of the chain's record, in the transaction `n`. */
  const write = (n: number, eventName: string, args: Record<string, unknown>): Hex => {
    const event = abi.find((e) => e.type === "event" && e.name === eventName) as AbiEvent;
    const open = event.inputs.filter((i) => !i.indexed);
    const transactionHash = padHex(numberToHex(n), { size: 32 });
    logs.push({ topics: encodeEventTopics({ abi: [event], eventName, args } as never), data: encodeAbiParameters(open, open.map((i) => args[i.name!])), transactionHash } as never as Log);
    return transactionHash;
  };

  for (let i = 0; i < usual + sealed; i++) {
    const mine = i >= usual;
    const wallet = mine ? accountOf(makeWords()) : privateKeyToAccount(generatePrivateKey());
    const { address } = wallet;
    const signed = deriveKeys(address, await wallet.signTypedData(derivationPayload(address)));
    const { keys, second } = "seal" in wallet ? await openKeys(wallet, null) : { keys: signed, second: signed };
    loot.wallets.push(wallet);
    loot.viewing.push({ owner: address, publicKey: second.viewingPublicKey, privateKey: second.viewingPrivateKey });

    /** A note of this person's over so much money. */
    const note = (value: bigint) => {
      const noteSecret = cryptoService.generateSecret();
      const noteAddressHash = notes.computeNoteAddressHash(address, noteSecret);
      return { noteSecret, noteAddressHash, tokenId: PP_USDT, value: numberToHex(value) };
    };
    const first = note(IN);
    const depositSecret = cryptoService.generateSecret();
    const label = notes.computeLabel(notes.computePrecommitment(first.noteAddressHash, first.tokenId, first.value), depositSecret);
    const commitment = notes.computeFullCommitment({ ...first, label });
    const { noteAddressHash, tokenId, value } = first;
    write(2 * i + 1, "LabelRegistered", { data: utils.encodeASPCipherText({ noteAddressHash, tokenId, value, depositSecret, metadata: "0x" }, { aspPublicKey: screening.publicKey }, { cryptoService }) });
    const deposit = write(2 * i + 1, "Deposited", { outputCommitment: BigInt(commitment), asset: PP_USDT, depositedValue: IN, caller: address });

    const rest = note(IN - OUT);
    const left = notes.computeFullCommitment({ ...rest, label });
    write(2 * i + 2, "Note", notes.generateNoteData({ noteSecret: rest.noteSecret, value: rest.value, tokenId, label }, keys.viewingPublicKey) as never);
    const payment = write(2 * i + 2, "Transacted", { outputCommitments: [BigInt(left)], nullifierHashes: [BigInt(notes.computeNullifier(keys.privateNullifyingKey, commitment))], asset: PP_USDT, withdrawnValue: OUT, caller: PP_USDT });
    people.push({ address, sealed: mine, keys, shown: second.viewingPublicKey, deposit, payment });
  }
  return { logs, loot, people };
}
