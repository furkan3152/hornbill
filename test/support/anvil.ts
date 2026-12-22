import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { type Abi, type Address, type Hex, createTestClient, http, publicActions, walletActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";

/** Anvil's first default account. A public test key, never funded. */
export const deployer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

export async function startAnvil(port: number, extra: string[] = []) {
  const proc: ChildProcess = spawn(process.execPath, ["node_modules/@foundry-rs/anvil/bin.mjs", "--port", String(port), "--chain-id", "56", "--silent", ...extra], { stdio: ["ignore", "ignore", "pipe"] });
  let last = "";
  proc.stderr!.on("data", (d) => (last = (last + d).slice(0, 1500)));
  proc.on("exit", (code, signal) => signal !== "SIGTERM" && console.error(`anvil stopped by itself (${code ?? signal}): ${last}`));
  const client = createTestClient({ mode: "anvil", chain: bsc, transport: http(`http://127.0.0.1:${port}`, { timeout: 60_000 }), account: deployer })
    .extend(publicActions)
    .extend(walletActions);
  for (let i = 0; ; i++) {
    try {
      await client.getBlockNumber();
      break;
    } catch (e) {
      if (i > 60) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { client, stop: () => proc.kill() };
}

export type Client = Awaited<ReturnType<typeof startAnvil>>["client"];

/**
 * Asks for the receipt until it is there. viem asks again only when a new block
 * arrives, and here no block follows the one that holds the transaction.
 */
export async function mined(client: Client, hash: Hex) {
  for (let i = 0; i < 300; i++) {
    const r = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (r) return r;
    await new Promise((f) => setTimeout(f, 100));
  }
  throw new Error(`${hash} was not mined in 30 seconds`);
}

export async function deployTestContract(client: Client, file: string, name: string, args: unknown[] = []): Promise<Address> {
  const artifact = JSON.parse(readFileSync(`contracts/out/${file}.sol/${name}.json`, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  const hash = await client.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
  const receipt = await mined(client, hash);
  if (!receipt.contractAddress) throw new Error(`${name} not deployed`);
  return receipt.contractAddress;
}
export const deployFactory = (client: Client) => deployTestContract(client, "NestFactory", "NestFactory");
