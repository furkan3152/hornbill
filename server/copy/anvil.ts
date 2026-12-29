import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { type Hex, createTestClient, http, publicActions, walletActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";

/** The program itself. The package starts it through another one, which would take memory and has to be stopped as well. */
function found() {
  const from = createRequire(import.meta.url).resolve("@foundry-rs/anvil/bin.mjs");
  const cpu = process.arch === "x64" ? "amd64" : process.arch;
  try {
    return [createRequire(from).resolve(`@foundry-rs/anvil-${process.platform}-${cpu}/bin/anvil${process.platform === "win32" ? ".exe" : ""}`)];
  } catch {
    return [process.execPath, from];
  }
}

/** Anvil's first default account. A public test key, never funded. */
const anyone = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

export async function startAnvil(port: number, extra: string[] = []) {
  const [program, ...more] = found();
  const proc: ChildProcess = spawn(program!, [...more, "--port", String(port), "--chain-id", "56", "--silent", ...extra], { stdio: ["ignore", "ignore", "pipe"] });
  let last = "";
  proc.stderr!.on("data", (d) => (last = (last + d).slice(0, 1500)));
  proc.on("exit", (code, signal) => signal !== "SIGTERM" && console.error(`anvil stopped by itself (${code ?? signal}): ${last}`));
  const client = createTestClient({ mode: "anvil", chain: bsc, transport: http(`http://127.0.0.1:${port}`, { timeout: 60_000 }), account: anyone })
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
  return { client, proc, stop: () => proc.kill() };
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
