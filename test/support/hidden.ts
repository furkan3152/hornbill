/** Everything that never leaves the device of a refill wallet: its words, the seal and the keys that come out of it, as text in hex and in decimal. */
import { mnemonicToEntropy, mnemonicToSeedSync } from "@scure/bip39";
import { bytesToHex } from "viem";
import { english, mnemonicToAccount } from "viem/accounts";
import { openKeys } from "../../src/core/pool.ts";
import { accountOf } from "../../src/core/words.ts";

export async function hidden(words: string): Promise<string[]> {
  const me = accountOf(words);
  const { keys, second } = await openKeys(me, null);
  const own = bytesToHex(mnemonicToAccount(words).getHdKey().privateKey!);
  const numbers = [bytesToHex(mnemonicToEntropy(words, english)), bytesToHex(mnemonicToSeedSync(words)), own, me.seal.slice(0, 66), `0x${me.seal.slice(66, 130)}`, keys.viewingPublicKey, keys.viewingPrivateKey, keys.privateNullifyingKey, keys.privateRevocableKey, second.viewingPrivateKey];
  return [words, ...numbers.flatMap((n) => [n.replace(/^0x0*/, ""), String(BigInt(n))])].map((x) => x.toLowerCase());
}

/** Which of these stand somewhere in a text. The words count with anything between them. */
export async function leaks(said: string, words: string): Promise<string[]> {
  const text = said.toLowerCase();
  const letters = text.replace(/[^a-z]+/g, " ");
  return (await hidden(words)).filter((x) => text.includes(x) || letters.includes(x));
}
