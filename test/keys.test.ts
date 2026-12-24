/** Who has left the key to their payments on the chain: npm run keys. */
import { expect, it } from "vitest";
import { doors } from "../scripts/keys.ts";

const wallet = (n: number) => `0x${String(n).padStart(40, "0")}`;
const USDT = "0x6c17be9c864254ca4b2d36223f31ade94b4d64c2";
const BNB = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

it("counts each wallet once, whatever it put in and how often", () => {
  const deposits = [[1, USDT], [1, USDT], [1, BNB], [2, USDT], [3, BNB], [4, USDT]].map(([n, asset]) => ({ from: wallet(n as number), asset: asset as string }));
  const chain = new Map([
    [wallet(1), { nullifyingKeyHash: 5n, viewingKey: 7n }],
    [wallet(2), { nullifyingKeyHash: 5n, viewingKey: 0n }],
    [wallet(3), { nullifyingKeyHash: 5n, viewingKey: 9n }],
    [wallet(4), null],
  ]);
  expect(doors(deposits, chain, USDT)).toEqual({ wallets: 3, registered: 2, shown: 1 });
  expect(doors(deposits, chain)).toEqual({ wallets: 4, registered: 3, shown: 2 });
});
