/** Everything that never leaves the device of a refill wallet: its words, the seal and the keys that come out of it, as text in hex and in decimal. */
import { bytesToHex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { openKeys } from "../../src/core/pool.ts";
import { accountOf } from "../../src/core/words.ts";

export async function hidden(words: string): Promise<string[]> {
  const me = accountOf(words);
  const { keys, second } = await openKeys(me, null);
  const own = bytesToHex(mnemonicToAccount(words).getHdKey().privateKey!);
  const numbers = [own, me.seal.slice(0, 66), `0x${me.seal.slice(66, 130)}`, keys.viewingPublicKey, keys.viewingPrivateKey, keys.privateNullifyingKey, keys.privateRevocableKey, second.viewingPrivateKey];
  return [words, ...numbers.flatMap((n) => [n.replace(/^0x0*/, ""), String(BigInt(n))])].map((x) => x.toLowerCase());
}
