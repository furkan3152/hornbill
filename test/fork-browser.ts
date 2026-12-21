/**
 * Clicks through the built app in Chromium on a BNB Chain mainnet fork: put in,
 * wait for approval, build a nest, buy T-bills, take them out through the
 * courier, then takes the rest back in public with one step cancelled halfway.
 * `npm run test:browser -- [screenshot folder]`
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { type Address, type Hex, createWalletClient, erc20Abi, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { build, preview } from "vite";
import { SGOV, USDT } from "../src/core/config.ts";
import { createSession, derivationPayload, deriveKeys, fetchRelayerDetails } from "../src/core/pool.ts";
import { deployFactory, startAnvil } from "./support/anvil.ts";
import { upstream } from "./support/upstream.ts";
import { ForkServices, localCircuits } from "./support/fork-pool.ts";

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const t0 = Date.now();
const log = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);

const a = await startAnvil(8653, ["--fork-url", (await upstream(8692)).url, "--no-rate-limit"]);
const client = a.client;
const fork = await ForkServices.start(client, 8653, 8654);
const courierKey = generatePrivateKey();
const user = privateKeyToAccount(generatePrivateKey());
await client.setBalance({ address: privateKeyToAccount(courierKey).address, value: parseEther("0.01") });
await client.setBalance({ address: user.address, value: parseEther("0.05") });
await client.setBalance({ address: WHALE, value: parseEther("1") });
await client.impersonateAccount({ address: WHALE });
await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [user.address, parseEther("80")] });
Object.assign(process.env, { VITE_VAULT_FACTORY: await deployFactory(client), VITE_ASP_URL: fork.services.asp, VITE_RELAYER_URL: fork.services.relayer, BSC_RPC_URL: fork.rpcUrl, COURIER_KEY: courierKey });
await build({ logLevel: "error", build: { outDir: "test-results/app", emptyOutDir: true } });
const server = await preview({ logLevel: "error", build: { outDir: "test-results/app" }, preview: { port: 8655, strictPort: true } });
log("app is up");

const wallet = createWalletClient({ account: user, chain: bsc, transport: http(fork.rpcUrl) });
const browser = await chromium.launch();
let failed = false;
let refuseApproval = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: shots ? 2 : 1 });
  page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 400)));
  page.on("pageerror", (e) => console.log("pageerror:", e.message.slice(0, 400)));
  await page.exposeFunction("walletRequest", async ({ method, params }: { method: string; params: any[] }) => {
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [user.address];
    if (method === "eth_chainId") return "0x38";
    if (method === "eth_signTypedData_v4") return user.signTypedData(JSON.parse(params[1]));
    if (method === "eth_sendTransaction") {
      const { to, data, value, gas } = params[0];
      if (refuseApproval && data.startsWith("0x095ea7b3")) throw new Error("User rejected the request.");
      return wallet.sendTransaction({ to, data, value: BigInt(value ?? 0), ...(gas ? { gas: BigInt(gas) } : {}) });
    }
    return client.request({ method, params } as never);
  });
  page.setDefaultTimeout(12_000);
  await page.addInitScript(`{
    const provider = { request: (r) => window.walletRequest(JSON.parse(JSON.stringify(r))), on() {}, removeListener() {} };
    const say = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "test", name: "Test wallet", icon: "" }, provider } }));
    window.addEventListener("eip6963:requestProvider", say);
  }`);
  const shot = (name: string) => (shots ? page.screenshot({ path: `${shots}/${name}.png`, }) : null);
  const press = (name: string | RegExp) => page.getByRole("button", { name }).click();

  const open = async () => {
    await press("Start saving");
    await press("Test wallet");
    await page.getByRole("checkbox").check();
  };

  await page.goto("http://127.0.0.1:8655/");
  await page.waitForTimeout(1500);
  await shot("1-landing");
  await press("Look up a wallet");
  await page.getByLabel("Wallet address").fill(user.address);
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByText("80.0000").waitFor();
  await shot("2-lookup");
  await press("Close");
  await press("Watch the story");
  for (let i = 0; i < 4; i++) await press("Next");
  await page.getByRole("heading", { name: "The nest" }).waitFor();
  await press("Start saving");
  await press("Test wallet");
  await page.getByRole("checkbox").check();
  await shot("3-open");
  await press("Sign and open");
  await page.getByText("where anyone can count it").waitFor();
  await shot("4-clearing");
  log("account open");
  await press(/^Put in/);
  await page.getByRole("radio", { name: /^50\.\d\d USDT/ }).check();
  await shot("5-put-in");
  await press(/^Put in 50/);
  await page.getByText("You are in the mist.").waitFor({ timeout: 40_000 });
  await shot("6-flying-in");
  await page.waitForTimeout(3000);
  await press("OK");
  await page.getByText("The pool is checking your deposit.").waitFor();
  await shot("7-mist");
  log("deposited");

  // The ASP's own part: it learns the label from the encrypted opening; here a second session of the same wallet tells it.
  const keys = deriveKeys(user.address, await user.signTypedData(derivationPayload(user.address)));
  const { session } = await createSession({ address: user.address, keys, rpcUrl: fork.rpcUrl, details: await fetchRelayerDetails(fork.services), wallet: { type: "viem", walletClient: wallet } as never, storage: { type: "memory" }, circuits: localCircuits, services: fork.services });
  await fork.approve((await session.exportAccount()).notes[0]!.label as Hex);
  await page.reload();
  await open();
  await press("Sign and open");
  await page.getByText("The pool has cleared your deposit.").waitFor({ timeout: 30_000 });
  log("approved, account reopened");

  await press(/^Nest/);
  await page.getByLabel(/^Passphrase/).fill("four plain words here");
  await page.getByLabel("Type it again").fill("four plain words here");
  await shot("8-build-nest");
  const file = page.waitForEvent("download");
  await press("Build my nest");
  log(`nest file ${(await file).suggestedFilename()}`);
  await press("I saved the file");
  await page.getByRole("radio", { name: /^25\.\d\d USDT$/ }).check();
  await page.getByText("I read this and want to go on now.").click();
  await shot("9-buy");
  await press("Buy T-bills privately");
  await page.getByText("Your T-bills are in the nest.").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(900);
  await shot("10-flying-to-nest");
  await page.waitForTimeout(3000);
  await press("OK");
  await shot("11-nest");
  log("T-bills are in the nest");

  await press(/^Take out/);
  const to = privateKeyToAccount(generatePrivateKey()).address;
  await page.getByRole("radio", { name: "The mist" }).check();
  await page.getByText("everyone can see it").waitFor();
  await page.getByText("This is what was left after you bought T-bills.").waitFor();
  if (await page.getByRole("button", { name: "Take back in public" }).isEnabled()) throw new Error("the link to the nest needs a yes first");
  await shot("12-back-warning");
  await page.getByRole("radio", { name: "The nest" }).check();
  await page.getByLabel("Send to").fill(user.address);
  await page.getByText("This is the wallet you deposited from").waitFor();
  await page.getByLabel("Send to").fill(to);
  await page.getByRole("radio", { name: "T-bill token" }).check();
  await page.getByLabel("Nest passphrase").fill("four plain words here");
  await shot("13-take-out");
  await page.locator("form").getByRole("button", { name: "Take out" }).click();
  await page.getByText(/^Sent to/).waitFor({ timeout: 30_000 });
  const got = await client.readContract({ address: SGOV, abi: erc20Abi, functionName: "balanceOf", args: [to] });
  if (got < parseEther("0.2")) throw new Error(`only ${got} arrived`);
  await page.waitForTimeout(2500);
  await shot("14-out");
  log(`took ${got} SGOVon wei out through the courier`);

  await press(/^Take out/);
  await page.getByText("I accept that my wallet and my nest will be linked for good.").click();
  refuseApproval = true;
  await press("Take back in public");
  await page.getByText("One step is left.", { exact: true }).waitFor({ timeout: 60_000 });
  await shot("15-one-step-left");
  refuseApproval = false;
  await press("Turn it into USDT");
  await page.getByText("The USDT is back in your wallet").waitFor({ timeout: 40_000 });
  const back = await client.readContract({ address: USDT, abi: erc20Abi, functionName: "balanceOf", args: [user.address] });
  if (back < parseEther("54")) throw new Error(`only ${back} USDT is back in the wallet`);
  log("took the rest back in public after a cancelled step");

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto("http://127.0.0.1:8655/");
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
  if (wide > 390) throw new Error(`the page is ${wide}px wide on a phone`);
  if (shots) await phone.screenshot({ path: `${shots}/16-phone.png`, fullPage: true });
  log("passed");
} catch (e) {
  failed = true;
  console.error(e);
  if (shots) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: `${shots}/failed.png`, fullPage: true });
}
await browser.close();
await server.close();
fork.stop();
a.stop();
process.exit(failed ? 1 : 0);
