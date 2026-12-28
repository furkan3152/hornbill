import { wordlist } from "@scure/bip39/wordlists/english";

const LIST = new Set(wordlist);
/** More of them in a row than any sentence has. */
const MANY = 10;

/** Whether the words of a wallet may stand in this text, also numbered or one below the other. */
export function secret(text: string): boolean {
  let row = 0;
  return (text.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => (row = LIST.has(w) ? row + 1 : 0) >= MANY);
}
