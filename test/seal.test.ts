/**
 * The seal on a refill wallet: the keys that open its payments come from the 12
 * words by hashes alone, and nothing on the chain leads back to them.
 */
import { AUTH_TYPE_DIRECT_KEY, EvmAddressFieldConverter, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { expect, it } from "vitest";
import { assertMyKeystore, derivationPayload, deriveKeys, openKeys } from "../src/core/pool.ts";
import { accountKeyOf } from "../src/core/seal.ts";
import { accountOf } from "../src/core/words.ts";

const KNOWN = accountOf("test test test test test test test test test test test junk");
const OTHER = accountOf("legal winner thank year wave sausage worth useful legal winner thank yellow");

const poseidon = await PoseidonHashService.create();
const hash = (...parts: string[]) => BigInt(poseidon.hash(parts as never));
/** What the pool's keystore holds for a refill wallet that Hornbill has registered. */
const registered = async (account = KNOWN) => {
  const { keys, shown } = await openKeys(account, null);
  return { nullifyingKeyHash: hash(keys.privateNullifyingKey), viewingKey: BigInt(shown) };
};

it("opens the same account for the same words, today and in every later version", async () => {
  // Other values here mean that nobody reaches their money any more. The first two were made with Node's own crypto.
  expect(KNOWN.seal).toEqual({
    secret: "0x4cc620820c42dc1273deca4059128ae70cde5248bc2e253e578bd48e989ad3b526cae4b2dd68fc31d63de6f7e771a2cbe01d721392b8285fa0e9231f2bb153eb1b",
    spare: "0x6caec8c24fa1c5ec078161dd28e1ceb1960d4827e5261faef552e1e11b234bb860121b68940b7eb3d9af58e760f5a7b1f68cbdb60e3d716d8ae1591ebc98d0771b",
  });
  const { keys, shown } = await openKeys(KNOWN, null);
  expect(keys.viewingPublicKey).toBe("0x4126b7a528b44c5e89aaba9162d72cf31c7d593de5066eddb8967c0e1e17ba27");
  expect(hash(keys.privateNullifyingKey)).toBe(18920581989860994981664355885868548420079702140537369878528970616923982668457n);
  expect(shown).toBe("0x5bfdcfd10edb042e072eb4fb14db324d9137f23ac4a4fd7d6f71c83baaf88a0b");
  expect(keys.revocableKeyIndex).toBe("0x0");
});

it("takes no key from a signature, which a computer that breaks the wallet's own key could make again", async () => {
  const usual = deriveKeys(KNOWN.address, await KNOWN.signTypedData(derivationPayload(KNOWN.address)));
  const { keys, shown } = await openKeys(KNOWN, null);
  const ours = [keys.privateNullifyingKey, keys.privateRevocableKey, keys.viewingPrivateKey, keys.viewingPublicKey, shown];
  for (const k of [usual.privateNullifyingKey, usual.privateRevocableKey, usual.viewingPrivateKey, usual.viewingPublicKey]) expect(ours).not.toContain(k);
});

it("gives every refill wallet keys of its own", async () => {
  const [a, b] = await Promise.all([openKeys(KNOWN, null), openKeys(OTHER, null)]);
  expect(new Set([a.shown, b.shown, a.keys.viewingPublicKey, b.keys.viewingPublicKey, a.keys.privateNullifyingKey, b.keys.privateNullifyingKey]).size).toBe(6);
});

it("opens a registered wallet as long as the pool knows it by the key of these words", async () => {
  const mine = await registered();
  const open = await openKeys(KNOWN, null);
  expect(await openKeys(KNOWN, mine)).toEqual(open);
  // Hornbill stopped halfway, or another app wrote its own viewing key there. The money is still the same.
  for (const viewingKey of [0n, 7n]) expect(await openKeys(KNOWN, { ...mine, viewingKey })).toEqual(open);
});

it("refuses to go on when the pool knows this wallet by another key", async () => {
  await expect(openKeys(KNOWN, { nullifyingKeyHash: 5n, viewingKey: 0n })).rejects.toThrow("other keys");
  await expect(openKeys(KNOWN, await registered(OTHER))).rejects.toThrow("other keys");
});

/** A registered wallet, with this viewing key on the chain. */
async function onChain(viewingKey: bigint) {
  const { keys, shown } = await openKeys(KNOWN, null);
  const { nullifyingKeyHash } = await registered();
  const leaf = hash(new EvmAddressFieldConverter().toField(KNOWN.address), `0x${nullifyingKeyHash.toString(16)}`, poseidon.hash([AUTH_TYPE_DIRECT_KEY, keys.privateRevocableKey]));
  return {
    address: KNOWN.address,
    keys,
    shown,
    chain: { readContract: async ({ functionName }: { functionName: string }) => (functionName === "viewingKeys" ? viewingKey : nullifyingKeyHash) },
    keystore: { getKeystoreLeaves: async () => [`0x${leaf.toString(16)}`], isKnownRoot: async () => true },
  } as never as Parameters<typeof assertMyKeystore>[0];
}

it("lets no money in once the chain shows the key that the notes are sealed to", async () => {
  const { keys, shown } = await openKeys(KNOWN, null);
  await expect(assertMyKeystore(await onChain(BigInt(shown)))).resolves.toBeUndefined();
  await expect(assertMyKeystore(await onChain(BigInt(keys.viewingPublicKey)))).rejects.toThrow("no longer sealed");
});

it("makes the key that 0xbow's own app takes, and it opens the same account", async () => {
  const me = KNOWN;
  // As that app reads it, by its public code of 24 December 2026.
  const { kind, v, address, signature } = JSON.parse(atob(accountKeyOf(me)));
  expect([kind, v, address]).toEqual(["ppv2-account-key", 1, me.address]);
  expect(signature).toMatch(/^0x[0-9a-fA-F]{130}$/);
  expect(deriveKeys(address, signature)).toEqual((await openKeys(me, null)).keys);
});
