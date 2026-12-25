/**
 * The seal on a refill wallet: the keys that open its payments come from the 12
 * words by hashes alone, and nothing on the chain leads back to them.
 */
import { AUTH_TYPE_DIRECT_KEY, CryptoService, EvmAddressFieldConverter, NoteComputationService, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Hex, numberToHex } from "viem";
import { expect, it } from "vitest";
import { POOL, POOL_START_BLOCK, PP_USDT } from "../src/core/config.ts";
import { type Pool, assertMyKeystore, assertSealed, derivationPayload, deriveKeys, finder, openKeys, registerKeystore, searchFrom } from "../src/core/pool.ts";
import { accountKeyOf } from "../src/core/seal.ts";
import { type RefillWallet, accountOf } from "../src/core/words.ts";
import { hidden, leaks } from "./support/hidden.ts";

const WORDS = "test test test test test test test test test test test junk";
const KNOWN = accountOf(WORDS);
const OTHER_WORDS = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const OTHER = accountOf(OTHER_WORDS);
/** The keys that the pool's docs make, out of the wallet's own signature. */
const usual = async (of: RefillWallet) => deriveKeys(of.address, await of.signTypedData(derivationPayload(of.address)));

const poseidon = await PoseidonHashService.create();
const hash = (...parts: string[]) => BigInt(poseidon.hash(parts as never));
/** What the pool's keystore holds for a refill wallet that was registered here. */
const registered = async (account = KNOWN) => {
  const { keys, second } = await openKeys(account, null);
  return { nullifyingKeyHash: hash(keys.privateNullifyingKey), viewingKey: BigInt(second.viewingPublicKey) };
};

it("opens the same account for the same words, today and in every later version", async () => {
  // Other values here mean that nobody reaches their money any more. The first one was made with Node's own crypto.
  expect(KNOWN.seal).toBe("0x267499787aa0cc3116a6aaf52383f1d21a999da1a9f76111445871c7abb3adc26d003bacf0c0796b40a868e03b3723b41139f60c569df5fd7fc9591fb0ab49921b");
  const { keys, second, sealed } = await openKeys(KNOWN, null);
  expect(keys).toEqual({
    privateNullifyingKey: "0x03f1e014b2919cba75f2ed56d4ce18ff79de97cdb8448cb4f7f43084f75d1f2e",
    privateRevocableKey: "0x287767bf29c1ff3a63ef40f7b43240388ae65699f105ac923eededbd5b3832d1",
    viewingPrivateKey: "0xc80099905e587f594ea4911990a0bea0599162c70bc809b8afb301bd634df559",
    viewingPublicKey: "0x996508cc1f4a6ddb6633f37bff67c07996129c060f0cfa4a3b869fd27b415740",
    revocableKeyIndex: "0x0",
  });
  expect(hash(keys.privateNullifyingKey)).toBe(11951302655714886474543787646223929383592506628203978121674800833299881568485n);
  expect(second.viewingPublicKey).toBe("0x749af022bf7d52cad93609b35c81e020a5373fffbc2a7f193a4e910151b8cb61");
  expect(sealed).toBe(true);
});

it("takes no key from a signature, which a computer that breaks the wallet's own key could make again", async () => {
  const theirs = await usual(KNOWN);
  const { keys, second } = await openKeys(KNOWN, null);
  const ours = [keys.privateNullifyingKey, keys.privateRevocableKey, keys.viewingPrivateKey, keys.viewingPublicKey];
  for (const k of [theirs.privateNullifyingKey, theirs.privateRevocableKey, theirs.viewingPrivateKey, theirs.viewingPublicKey]) expect(ours).not.toContain(k);
  // But the one that the chain shows: whoever pays this wallet in private seals to it, and no note of our own.
  expect(second.viewingPublicKey).toBe(theirs.viewingPublicKey);
});

it("has what it needs to notice, in the long tests, when one of the things leaks that have to stay on the device", async () => {
  const { keys, second } = await openKeys(KNOWN, null);
  const [a, b] = [KNOWN.seal.slice(2, 66), KNOWN.seal.slice(66, 130)];
  const wallet = "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  for (const text of [`{"words":${JSON.stringify(WORDS.split(" "))}}`, `?w=${WORDS.toUpperCase().replaceAll(" ", "%20")}`, `0x${wallet}`, `${BigInt(`0x${wallet}`)}`, `x${a}${b}1b`, `[${BigInt(`0x${b}`)}]`, keys.viewingPublicKey, keys.viewingPrivateKey, `${BigInt(keys.privateNullifyingKey)}`, keys.privateRevocableKey.toUpperCase(), second.viewingPrivateKey]) expect(await leaks(`before ${text} after`, WORDS), text).not.toEqual([]);
  // What everybody may see is none of it.
  expect(await leaks([KNOWN.address, second.viewingPublicKey, hash(keys.privateNullifyingKey), "test test test", ...(await hidden(OTHER_WORDS))].join(" "), WORDS)).toEqual([]);
});

it("gives every refill wallet keys of its own", async () => {
  const [a, b] = await Promise.all([openKeys(KNOWN, null), openKeys(OTHER, null)]);
  expect(new Set([a, b].flatMap(({ keys, second }) => [second.viewingPublicKey, keys.viewingPublicKey, keys.privateNullifyingKey])).size).toBe(6);
});

it("opens a registered wallet as long as the pool knows it by the key of these words", async () => {
  const mine = await registered();
  const open = await openKeys(KNOWN, null);
  expect(await openKeys(KNOWN, mine)).toEqual(open);
  // It stopped halfway, or another app wrote its own viewing key there. The money is still the same.
  for (const viewingKey of [0n, 7n]) expect(await openKeys(KNOWN, { ...mine, viewingKey })).toEqual(open);
});

it("opens an account that the wallet's own signature made in another app, and says that it is not sealed", async () => {
  const theirs = await usual(KNOWN);
  const on = { nullifyingKeyHash: hash(theirs.privateNullifyingKey), viewingKey: BigInt(theirs.viewingPublicKey) };
  expect(await openKeys(KNOWN, on)).toMatchObject({ keys: theirs, sealed: false });
  // The same when the key that the notes are sealed to stands on the chain: the money is there, the seal is not.
  const { keys } = await openKeys(KNOWN, null);
  expect(await openKeys(KNOWN, { ...(await registered()), viewingKey: BigInt(keys.viewingPublicKey) })).toMatchObject({ keys, sealed: false });
});

it("refuses to go on when the pool knows this wallet by a key that these words do not give", async () => {
  await expect(openKeys(KNOWN, { nullifyingKeyHash: 5n, viewingKey: 0n })).rejects.toThrow("other keys");
  await expect(openKeys(KNOWN, await registered(OTHER))).rejects.toThrow("other keys");
});

/** A wallet's account, and a chain that shows this about it. Everything that is sent to the pool's keystore is written down. */
async function account(on: { nullifyingKeyHash: bigint; viewingKey: bigint } | null, said = on) {
  const opened = await openKeys(KNOWN, said);
  const now = { nullifyingKeyHash: on?.nullifyingKeyHash ?? 0n, viewingKey: on?.viewingKey ?? 0n };
  const leaf = hash(new EvmAddressFieldConverter().toField(KNOWN.address), numberToHex(hash(opened.keys.privateNullifyingKey)), poseidon.hash([AUTH_TYPE_DIRECT_KEY, opened.keys.privateRevocableKey]));
  const did: string[] = [];
  const pool = {
    address: KNOWN.address,
    ...opened,
    chain: { readContract: async ({ functionName }: { functionName: string }) => (functionName === "viewingKeys" ? now.viewingKey : now.nullifyingKeyHash) },
    keystore: { getKeystoreLeaves: async () => (now.nullifyingKeyHash ? [numberToHex(leaf)] : ["0x1"]), isKnownRoot: async () => true, encodeSetViewingKey: async (key: Hex) => ({ to: POOL.keystore, data: key, value: "0x0" }) },
    send: async ({ data }: { data: Hex }) => (did.push(`shows ${data}`), (now.viewingKey = BigInt(data)), "0x1"),
    session: {
      prepareRegisterKeystore: async (o: object) => (did.push(`prepares ${JSON.stringify(o)}`), { alreadyRegistered: now.nullifyingKeyHash > 0n }),
      executeRegisterKeystore: async (plan: { alreadyRegistered: boolean }) => {
        if (plan.alreadyRegistered) return;
        did.push("registers");
        now.nullifyingKeyHash = hash(opened.keys.privateNullifyingKey);
      },
    },
  } as never as Pool;
  return { pool, did, pause: async () => void did.push("waits") };
}

it("lets no money in once the chain shows the key that the notes are sealed to, and always out", async () => {
  const [mine, { keys }, theirs] = [await registered(), await openKeys(KNOWN, null), await usual(KNOWN)];
  const shown = { ...mine, viewingKey: BigInt(keys.viewingPublicKey) };
  const foreign = { nullifyingKeyHash: hash(theirs.privateNullifyingKey), viewingKey: BigInt(theirs.viewingPublicKey) };
  await expect(assertSealed((await account(mine)).pool)).resolves.toBeUndefined();
  // The last one was fine when it was opened.
  for (const { pool } of [await account(shown), await account(foreign), await account(shown, mine)]) {
    await expect(assertSealed(pool)).rejects.toThrow("not sealed");
    await expect(assertMyKeystore(pool)).resolves.toBeUndefined();
  }
});

it("registers in two steps with a break between them, and the chain gets to see the second key only", async () => {
  const { pool, did, pause } = await account(null);
  await registerKeystore(pool, pause);
  const [asks, shows] = ['prepares {"includeViewingKey":false}', `shows ${pool.second.viewingPublicKey}`];
  expect(did).toEqual([asks, "registers", "waits", shows]);
  expect(shows).not.toContain(pool.keys.viewingPublicKey.slice(2));
  // Again it does nothing.
  did.length = 0;
  await registerKeystore(pool, pause);
  expect(did).toEqual([asks]);
  // Somebody closed the page between the two steps.
  const half = await account({ ...(await registered()), viewingKey: 0n });
  await registerKeystore(half.pool, half.pause);
  expect(half.did).toEqual([asks, shows]);
  // A viewing key that another app wrote there stays.
  const other = await account({ ...(await registered()), viewingKey: 7n });
  await registerKeystore(other.pool, other.pause);
  expect(other.did).toEqual([asks]);
});

it("finds its own notes, and with the second key what somebody else has paid to this wallet in private", async () => {
  const cryptoService = new CryptoService();
  const notes = new NoteComputationService({ hashService: poseidon, cryptoService });
  const { keys, second } = await openKeys(KNOWN, null);
  const sealedTo = (key: Hex, value: bigint) => {
    const { hint, data } = notes.generateNoteData({ noteSecret: cryptoService.generateSecret(), value: numberToHex(value), tokenId: PP_USDT, label: numberToHex(7n, { size: 32 }) } as never, key as never) as unknown as { hint: Hex; data: Hex };
    return { hint, ephemeralPubKey: data.slice(0, 66), encryptedPayload: `0x${data.slice(66)}`, blockNumber: "0x1", txHash: numberToHex(value, { size: 32 }) };
  };
  const events = [sealedTo(keys.viewingPublicKey, 1n), sealedTo(second.viewingPublicKey, 2n), sealedTo((await openKeys(OTHER, null)).keys.viewingPublicKey, 3n)];
  const found = (await finder(second)).scanCatchAll(events as never, keys.viewingPrivateKey, KNOWN.address);
  expect(found.map((n) => BigInt(n.value))).toEqual([1n, 2n]);
});

it("starts the search for notes at the block that registered the account, because nobody can pay it before", async () => {
  const on = await registered();
  const row = (leaf: bigint, blockNumber: string) => ({ leaf: String(leaf), blockNumber });
  const look = { record: { toBlock: 900n }, raw: { keystoreLeaves: [row(5n, "600"), row(6n, "700"), row(7n, "800")] } } as never;
  expect(searchFrom(on, 6n, look)).toBe(700n);
  // Not registered: there is nothing that is older than the record.
  expect(searchFrom(null, 6n, look)).toBe(900n);
  // Registered a moment ago, or in a way that is not known here, or no record at all: it looks at everything.
  expect(searchFrom(on, 8n, look)).toBe(BigInt(POOL_START_BLOCK));
  expect(searchFrom(on, 6n, null)).toBe(BigInt(POOL_START_BLOCK));
});

it("makes the key that 0xbow's own app takes, and it opens the same account", async () => {
  const theirs = await usual(KNOWN);
  // One of ours, and one that another app has made with the wallet's own signature.
  for (const on of [await registered(), { nullifyingKeyHash: hash(theirs.privateNullifyingKey), viewingKey: 1n }]) {
    const { keys, secret } = await openKeys(KNOWN, on);
    // As that app reads it, by its public code of 24 December 2026.
    const { kind, v, address, signature } = JSON.parse(atob(accountKeyOf(KNOWN.address, secret)));
    expect([kind, v, address]).toEqual(["ppv2-account-key", 1, KNOWN.address]);
    expect(signature).toMatch(/^0x[0-9a-fA-F]{130}$/);
    expect(deriveKeys(address, signature)).toEqual(keys);
  }
});

it("notices that this wallet has got another key since it was opened, before anything goes in or out", async () => {
  const mine = await registered();
  // The list of accounts only grows: the old leaf stays on it, so the list alone would say that all is well.
  const { pool, did, pause } = await account({ ...mine, nullifyingKeyHash: 5n }, mine);
  await expect(assertMyKeystore(pool)).rejects.toThrow("other keys");
  await expect(registerKeystore(pool, pause)).rejects.toThrow("other keys");
  expect(did).toEqual([]);
});
