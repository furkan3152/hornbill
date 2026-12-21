/**
 * Deploys VaultFactory to BNB Chain: `npm run deploy` prints what it would do
 * and its cost; `npm run deploy -- --send` does it. Needs DEPLOYER_KEY in the
 * environment or in .env.
 */
import { readFileSync } from "node:fs";
import { type Abi, type Hex, createPublicClient, createWalletClient, encodeDeployData, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";

try {
  process.loadEnvFile();
} catch {
  /* no .env */
}
if (!process.env.DEPLOYER_KEY) throw new Error("Set DEPLOYER_KEY.");
const account = privateKeyToAccount(process.env.DEPLOYER_KEY as Hex);
const transport = http(process.env.BSC_RPC_URL || undefined);
const client = createPublicClient({ chain: bsc, transport });
const { abi, bytecode } = JSON.parse(readFileSync("contracts/out/VaultFactory.sol/VaultFactory.json", "utf8")) as { abi: Abi; bytecode: { object: Hex } };
const data = encodeDeployData({ abi, bytecode: bytecode.object });
if ((await client.getChainId()) !== bsc.id) throw new Error("This RPC is not BNB Chain mainnet.");
const [gas, price, balance] = await Promise.all([client.estimateGas({ account: account.address, data }), client.getGasPrice(), client.getBalance({ address: account.address })]);
console.log(`from ${account.address} (${formatEther(balance)} BNB), ${gas} gas, about ${formatEther(gas * price)} BNB`);
if (process.argv.includes("--send")) {
  const hash = await createWalletClient({ account, chain: bsc, transport }).sendTransaction({ data, gas: (gas * 12n) / 10n });
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted: ${hash}`);
  console.log(`VaultFactory ${r.contractAddress}\ntx ${hash}`);
}
