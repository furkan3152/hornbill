import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { assertNest } from "../src/core/exit.ts";
import { FACTORY_ADDRESS, FACTORY_CODE, deployFactoryCall } from "../scripts/factory.ts";
import { nestAddress } from "../src/core/nest.ts";
import { mined, startAnvil } from "./support/anvil.ts";

let a: Awaited<ReturnType<typeof startAnvil>>;
beforeAll(async () => void (a = await startAnvil(8670)), 20_000);
afterAll(() => a.stop());

it("the code in the app is the compiled contract", () => {
  expect(FACTORY_CODE).toBe(JSON.parse(readFileSync("contracts/out/NestFactory.sol/NestFactory.json", "utf8")).bytecode.object);
});
it("lands at the known address, and its vaults run the code the app expects", async () => {
  await mined(a.client, await a.client.sendTransaction(deployFactoryCall));
  const key = { id: `0x${"11".repeat(16)}`, root: `0x${"22".repeat(32)}` } as const;
  await expect(assertNest(a.client as never, { ...key, factory: FACTORY_ADDRESS, nest: nestAddress(FACTORY_ADDRESS, key) })).resolves.toBeUndefined();
});
