/**
 * Clicks through the built app in Chromium on a BNB Chain mainnet fork, served
 * by the production server: put in, wait for approval, build a vault and prove its
 * backup, buy, let a plan buy once, swap in the vault, take out through our
 * server, pay out privately, then take the rest back in public with one step
 * cancelled halfway.
 * `npm run test:browser -- [screenshot folder]`
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { type Address, type Hex, createWalletClient, erc20Abi, http, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { build } from "vite";
import { HEADERS } from "../server/headers.ts";
import { app } from "../server/index.ts";
import { ASSETS, SGOV, USDT } from "../src/core/config.ts";
import { createSession, openKeys, readRegistration } from "../src/core/pool.ts";
import { deployFactory, startAnvil } from "./support/anvil.ts";
import { upstream } from "./support/upstream.ts";
import { ForkServices, localCircuits } from "./support/fork-pool.ts";

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const WHALE: Address = "0xF977814e90dA44bFA03b6295A0616a897441aceC";
const t0 = Date.now();
const log = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);

const a = await startAnvil(8653, ["--fork-url", (await upstream(8692)).url, "--no-rate-limit", "--mixed-mining", "--block-time", "20"]);
const client = a.client;
const fork = await ForkServices.start(client, 8653, 8654);
const courierKey = generatePrivateKey();
const user = privateKeyToAccount(generatePrivateKey());
await client.setBalance({ address: privateKeyToAccount(courierKey).address, value: parseEther("0.01") });
await client.setBalance({ address: user.address, value: parseEther("0.05") });
await client.setBalance({ address: WHALE, value: parseEther("1") });
await client.impersonateAccount({ address: WHALE });
await client.writeContract({ account: WHALE, address: USDT, abi: erc20Abi, functionName: "transfer", args: [user.address, parseEther("330")] });
Object.assign(process.env, { VITE_NEST_FACTORY: await deployFactory(client), VITE_ASP_URL: fork.services.asp, VITE_RELAYER_URL: fork.services.relayer, BSC_RPC_URL: fork.rpcUrl, COURIER_KEY: courierKey });
await build({ logLevel: "error", build: { outDir: "test-results/app", emptyOutDir: true } });
// The fork's stand-in for the pool's services has an address of its own.
HEADERS["Content-Security-Policy"] = HEADERS["Content-Security-Policy"]!.replace("connect-src", `connect-src ${new URL(fork.services.asp).origin}`);
const { server } = await app(resolve("test-results/app"));
await new Promise<void>((r) => server.listen(8655, "127.0.0.1", r));
log("app is up");

const wallet = createWalletClient({ account: user, chain: bsc, transport: http(fork.rpcUrl) });
const browser = await chromium.launch();
let failed = false;
let refuseApproval = false;
const asked: string[] = [];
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
      asked.push(String(to).toLowerCase());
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
  // These routes work on the real chain but fail on a fork after a minute, because its prices stand still.
  await page.route("https://li.quest/**", (r) => r.continue({ url: r.request().url().replace("bitget", "bitget%2Cnordstern%2Cparaswap%2Csushiswap") }));
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${shots}/${name}.png` });
  };
  const press = (name: string | RegExp) => page.getByRole("button", { name }).click();

  /** The fork's market stands still while quotes are live, so a swap may miss. Then the app's own way on is used. */
  const lands = async () => {
    for (let i = 0; ; i++) {
      const line = page.locator(".hud-note, .told, [role=status]").filter({ hasText: /It is in the vault\.|It was handed over/ }).first();
      await line.waitFor({ timeout: 90_000 });
      if (/in the vault/.test((await line.textContent())!)) return;
      if (i === 3) throw new Error("four tries, and none landed on the fork");
      log("missed on the fork; trying the same again");
      await press("OK");
      await press(/^Vault/);
      await press("Look again");
      await press("Try the same again");
      await page.getByText("This repeats your last try").waitFor({ timeout: 30_000 });
      await press("Buy privately");
    }
  };
  /** On a fork the courier can be slow and the price can miss. Then the app's own way on is used: the same signed order, or a new price. */
  const settles = async (words: RegExp, at = page) => {
    for (let i = 0; ; i++) {
      const line = at.getByText(words).or(at.locator(".error")).first();
      await line.waitFor({ timeout: 90_000 });
      const said = (await line.textContent())!;
      if (words.test(said)) return;
      if (i === 3) throw new Error(`four tries, and the order did not land on the fork: ${said}`);
      if (said.includes("Ask for a new price")) {
        log("the price had moved; asking again");
        await at.getByRole("button", { name: /^See the price/ }).click();
        await at.getByLabel("Vault passphrase").fill(pass, { timeout: 30_000 });
        await at.getByRole("button", { name: "Sign and send" }).click();
        continue;
      }
      log("our server gave up; sending the same order again");
      await at.getByRole("button", { name: "Send it to our server again" }).click();
      await at.getByText("Sending it to our server").waitFor();
    }
  };
  const holds = (token: Address, owner: Address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
  const pass = "four plain words here";

  const open = async () => {
    await press("Start saving");
    await press("Test wallet");
    await page.getByRole("checkbox").check();
    await press("Sign and open");
  };

  await page.goto("http://127.0.0.1:8655/");
  await page.waitForTimeout(1500);
  await shot("1-landing");
  await press("Look up a wallet");
  await page.getByLabel("Wallet address").fill(user.address);
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByText("330.0000").waitFor();
  await shot("2-lookup");
  await press("Close");
  await press("See how it works");
  for (let i = 0; i < 4; i++) await press("Next");
  await page.getByRole("heading", { name: "Your savings sit in a separate vault" }).waitFor();
  await open();
  await page.getByText("where anyone can count it").waitFor({ timeout: 40_000 });
  await shot("3-wallet");
  log("account open");

  await press(/^Put in/);
  await page.getByRole("radio", { name: /^25\d\.\d\d USDT/ }).check();
  await press("Check it");
  await page.getByText("Leaves your wallet").waitFor();
  await shot("4-put-in");
  await press(/^Put in 25/);
  await page.getByText("Your USDT is in the pool.").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(3000);
  await press("OK");
  await page.getByText("The pool is checking your deposit.").waitFor();
  await shot("5-pool");
  log("deposited");

  // The ASP's own part: it learns the label from the encrypted opening; here a second session of the same wallet tells it.
  const send = async (): Promise<Hex> => { throw new Error("not used"); };
  const keys = await openKeys(user.address, (d) => user.signTypedData(d as never), { registered: await readRegistration(client, user.address) });
  const { session } = await createSession({ address: user.address, keys, chain: client, rpcUrl: fork.rpcUrl, send, circuits: localCircuits, services: fork.services });
  await fork.approve((await session.exportAccount()).notes[0]!.label as Hex);

  await press(/^Vault/);
  await page.getByLabel(/^Passphrase/).fill(pass);
  await page.getByLabel("Type it again").fill(pass);
  const saved = page.waitForEvent("download");
  await press("Build my vault");
  const file = await (await saved).path();
  await page.getByText("are the only way to what is in this vault").waitFor();
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.getByLabel("Vault passphrase").fill("not the right one");
  await press("Check my copy");
  await page.getByText("That passphrase does not open this vault.").waitFor({ timeout: 30_000 });
  await page.getByLabel("Vault passphrase").fill(pass);
  await shot("6-backup");
  await press("Check my copy");
  await page.getByText("When the pool has cleared your deposit").waitFor({ timeout: 30_000 });
  log("vault built and its copy opened");

  await page.reload();
  await open();
  await page.getByText("The pool has cleared your deposit.").waitFor({ timeout: 60_000 });
  log("approved, account reopened");
  const nest = (await page.evaluate("localStorage.getItem('hornbill:active')")) as Address;
  const wallet0 = asked.length;

  await press(/^Vault/);
  await page.getByRole("radio", { name: ASSETS.sgov.name }).check();
  await page.getByRole("radio", { name: /^25\.\d\d USDT/ }).check();
  await press("Check how private it is");
  await page.getByText("I read this and want to go on now.").click();
  await shot("7-checks");
  await press("See the price");
  await page.getByText("At the very least").waitFor({ timeout: 30_000 });
  await shot("8-review");
  await press("Buy privately");
  await lands();
  if ((await holds(SGOV, nest)) < parseEther("0.2")) throw new Error("the T-bill token is not in the vault");
  await page.waitForTimeout(3500);
  await shot("9-nest");
  await press("OK");
  log("bought privately");

  await press(/^Vault/);
  await press("Plan");
  await page.getByLabel("Say it in your words").fill("aggressive, 50 every week, 2 buys");
  await press("Read it");
  await page.getByText(/^Understood:/).waitFor();
  await shot("10-plan");
  await press("Next: how much, how often");
  await shot("10-plan-pace");
  await press("Check the plan");
  await shot("11-plan-check");
  await press("Save the plan");
  await press("See the price");
  await press("Buy privately");
  await lands();
  if ((await holds(ASSETS.btcb.address, nest)) === 0n) throw new Error("the plan's Bitcoin is not in the vault");
  await page.waitForTimeout(3500);
  await press("OK");
  await page.getByText(/^Next buy around .* 1 of 2 done\./).waitFor();
  await shot("12-plan-running");
  log("one buy of a plan went through, the next one waits");

  await press(/^Vault/);
  await press("Swap");
  await page.getByLabel("From").selectOption({ label: ASSETS.btcb.name });
  await page.getByRole("radio", { name: "Half" }).check();
  await page.getByLabel("Into").selectOption({ label: ASSETS.xaut.name });
  await shot("13-swap");
  await press(/^See the price for/);
  await page.getByLabel("Vault passphrase").fill(pass);
  await shot("14-swap-review");
  await press("Sign and send");
  await settles(/Swapped inside the vault\.|order went through/);
  if ((await holds(ASSETS.xaut.address, nest)) === 0n) throw new Error("no gold in the vault");
  await press("OK");
  log("swapped inside the vault");

  const to = privateKeyToAccount(generatePrivateKey()).address;
  await press(/^Take out/);
  await page.getByRole("radio", { name: /SGOVon$/ }).first().check();
  await page.getByLabel("Send to").fill(user.address);
  await page.getByText("This is the wallet you deposited from.").waitFor();
  if (await page.getByRole("button", { name: "See the price" }).isEnabled()) throw new Error("the link to the vault needs a yes first");
  await page.getByLabel("Send to").fill(to);
  await press("See the price");
  await page.getByText("has never sent anything").waitFor({ timeout: 30_000 });
  await page.getByLabel("Vault passphrase").fill(pass);
  await shot("15-take-out");
  await press("Sign and send");
  await settles(/^Sent to|order went through/);
  const got = await holds(USDT, to);
  if (got < parseEther("24")) throw new Error(`only ${got} USDT arrived`);
  await press("OK");
  log("sold and taken out through our server");

  // Another device, with no wallet, no pool and no relayer: the file and the passphrase are enough.
  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const bare = await other.newPage();
  bare.setDefaultTimeout(12_000);
  await bare.route(`${new URL(fork.services.asp).origin}/**`, (r) => r.abort());
  await bare.goto("http://127.0.0.1:8655/");
  await bare.getByRole("button", { name: "Start saving" }).click();
  await bare.getByRole("button", { name: "Open a vault file" }).click();
  await bare.locator('input[type="file"]').setInputFiles(file);
  await bare.getByLabel("Its passphrase").fill(pass);
  await bare.getByRole("button", { name: "Open this vault" }).click();
  await bare.getByRole("radio", { name: /XAUt$/ }).first().check({ timeout: 60_000 });
  await bare.getByRole("radio", { name: ASSETS.xaut.symbol, exact: true }).check();
  await bare.getByLabel("Send to").fill(to);
  await bare.getByRole("button", { name: "Check it" }).click();
  await bare.getByLabel("Vault passphrase").fill(pass, { timeout: 30_000 });
  if (shots) await bare.screenshot({ path: `${shots}/15-bare-nest.png` });
  await bare.getByRole("button", { name: "Sign and send" }).click();
  await settles(/^Sent to|order went through/, bare);
  if ((await holds(ASSETS.xaut.address, to)) === 0n) throw new Error("the gold did not leave the vault");
  await other.close();
  log("took gold out on another device, without a wallet or the pool");

  const friend = privateKeyToAccount(generatePrivateKey()).address;
  await press(/^Take out/);
  await press("Privately");
  await page.getByRole("radio", { name: /^25\.\d\d USDT/ }).check();
  await page.getByLabel("Send to").fill(friend);
  await press("See the fee");
  await page.getByText("Leaves the pool").waitFor({ timeout: 30_000 });
  await shot("16-pay-out");
  await press("Pay out privately");
  await page.getByText(/arrived at/).waitFor({ timeout: 90_000 });
  if ((await holds(USDT, friend)) < parseEther("24.9")) throw new Error("the private payout is short");
  if (asked.length !== wallet0) throw new Error("the wallet was asked for something after the deposit");
  await press("OK");
  log("paid out privately; the wallet has signed nothing since the deposit");

  await press(/^Take out/);
  await press("In public");
  await page.getByText("This is what was left after a purchase or a payment.").waitFor();
  if (await page.getByRole("button", { name: "Take back in public" }).isEnabled()) throw new Error("the link to the vault needs a yes first");
  await shot("17-back-warning");
  await page.getByText("will be linked for good.").click();
  refuseApproval = true;
  await press("Take back in public");
  await page.getByText("One step is left.", { exact: true }).waitFor({ timeout: 60_000 });
  refuseApproval = false;
  await press("Turn it into USDT");
  await page.getByText("The USDT is back in your wallet").waitFor({ timeout: 60_000 });
  const back = await holds(USDT, user.address);
  if (back < parseEther("225")) throw new Error(`only ${back} USDT is back in the wallet`);
  log("took the rest back in public after a cancelled step");

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto("http://127.0.0.1:8655/");
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
  if (wide > 390) throw new Error(`the page is ${wide}px wide on a phone`);
  if (shots) await phone.screenshot({ path: `${shots}/18-phone.png` });
  log("passed");
} catch (e) {
  failed = true;
  console.error(e);
  if (shots) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: `${shots}/failed.png`, fullPage: true });
}
await browser.close();
server.close();
fork.stop();
a.stop();
process.exit(failed ? 1 : 0);
