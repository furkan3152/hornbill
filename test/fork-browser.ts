/**
 * Walks through the built app in Chromium on a fork of BNB Chain, served by the
 * production server: the practice run, twelve words, a small wallet that is tied
 * to the big one and one that is not, two plain payments in, a refill against the
 * page's advice, another one after the page was closed, what strangers find then,
 * some of it home again from a phone that has nothing but the words, and the rest
 * on the day when the pool's index and its relayer are both gone. What the pages
 * asked, and whom, is written down on the way and read before that day.
 * `npm run test:browser -- [screenshot folder]`
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { type Page, chromium, devices } from "playwright";
import { encode } from "uqr";
import { formatEther, isAddressEqual, parseEther, parseEventLogs, toHex } from "viem";
import { build } from "vite";
import { HEADERS } from "../server/headers.ts";
import { app } from "../server/index.ts";
import { poolAbi } from "../src/core/abi.ts";
import { POOL, PP_USDT } from "../src/core/config.ts";
import { payee } from "../src/core/payout.ts";
import { openKeys } from "../src/core/pool.ts";
import { fetchPublicRecord } from "../src/core/record.ts";
import { accountOf } from "../src/core/words.ts";
import { leaks } from "./support/hidden.ts";
import { world } from "./support/world.ts";

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const t0 = Date.now();
const log = (m: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);
const check = (yes: boolean, what: string) => {
  if (!yes) throw new Error(what);
};

const w = await world(8653);
const { fork, client, usdt } = w;
Object.assign(process.env, { VITE_RELAYER_URL: fork.services.home, VITE_PUBLIC_NODES: fork.node });
await build({ logLevel: "error", build: { outDir: "test-results/app", emptyOutDir: true } });
// The fork's stand-ins have an address of their own.
HEADERS["Content-Security-Policy"] = HEADERS["Content-Security-Policy"]!.replace("connect-src", `connect-src ${new URL(fork.node).origin}`);
const { server } = await app(resolve("test-results/app"));
await new Promise<void>((r) => server.listen(8657, "127.0.0.1", r));
const SITE = "http://127.0.0.1:8657/";
/** The proof files that our server was asked for, in the order of the questions. Each one tells it the time. */
const files: string[] = [];
server.on("request", (r) => r.url!.startsWith("/circuits/") && files.push(r.url!));
log("app is up");

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const browser = await chromium.launch();
const broken: string[] = [];
/** What the pages asked, and whom. The relayer hears from a page only when money goes home in private, and the index never. */
const PLACES = { ours: `${SITE}api/`, node: fork.node, relayer: fork.services.home };
const heard: Record<keyof typeof PLACES, string[]> = { ours: [], node: [], relayer: [] };
const strangers = new Set<string>();
/** Every request and every line of the console. */
const said: string[] = [];
let n = 0;
/** One screen, with the few things that every step needs. */
async function open(o: Parameters<typeof browser.newContext>[0]) {
  const page = await (await browser.newContext(o)).newPage();
  page.setDefaultTimeout(15_000);
  page.on("console", (m) => said.push(m.text()));
  // Chromium complains by itself when somebody does not answer.
  page.on("console", (m) => m.type() === "error" && !fork.down && broken.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => broken.push(e.message.slice(0, 300)));
  page.context().on("request", (r) => {
    const url = r.url();
    said.push(`${url} ${r.postData() ?? ""}`);
    for (const who of Object.keys(PLACES) as (keyof typeof PLACES)[]) if (url.startsWith(PLACES[who])) return void heard[who].push(`${url} ${r.postData() ?? ""}`.toLowerCase());
    if (!url.startsWith(SITE) && /^http/.test(url)) strangers.add(new URL(url).host);
  });
  const press = (name: string, at: Pick<Page, "getByRole"> = page) => at.getByRole("button", { name, exact: true }).click();
  const title = (name: string, timeout?: number) => page.getByRole("heading", { name, exact: true }).waitFor({ timeout });
  const sees = (text: string | RegExp, timeout?: number) => page.getByText(text).first().waitFor({ timeout });
  /** Every picture is also a look at whether the page fits. */
  const shot = async (name: string) => {
    const [wide, has] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth] as const);
    check(wide <= has, `${name}: the page is ${wide} wide on a screen of ${has}`);
    if (!shots) return;
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${shots}/${String(++n).padStart(2, "0")}-${name}.png` });
  };
  return { page, press, title, sees, shot };
}
/** The open page looks again, as it does after a change in another tab. */
const look = (page: Page) => page.evaluate(() => void dispatchEvent(new StorageEvent("storage")));
/** Watches the screen while something heavy runs. Says afterwards how long it stood still at the most, in milliseconds. */
async function screen(page: Page) {
  const watch = await page.evaluateHandle(() => {
    const seen = {
      longest: 0,
      last: performance.now(),
      over: false,
      frame(now: number) {
        seen.longest = Math.max(seen.longest, now - seen.last);
        seen.last = now;
        if (!seen.over) requestAnimationFrame(seen.frame);
      },
    };
    seen.frame(seen.last);
    return seen;
  });
  return () => watch.evaluate((seen) => ((seen.over = true), Math.round(Math.max(seen.longest, performance.now() - seen.last))));
}

let failed = false;
try {
  const big = await w.rich("8155");
  const [old, small, reserve] = [w.someone().address, w.someone().address, w.someone().address];
  await w.pay(big, old, "40");
  const desk = await open({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: shots ? 2 : 1 });
  const { page, press, title, sees, shot } = desk;
  const start = await client.getBlockNumber();
  const loaded: string[] = [];
  page.on("response", (r) => loaded.push(new URL(r.url()).pathname));
  await page.goto(SITE);
  await title("They see your pocket. Not your savings.");
  await shot("front");

  await press("Questions and risks");
  await press("Later");
  await press("Try to break it");
  await press("Open them all");
  await title("12 of 12 lie open. The 3 sealed ones do not.", 40_000);
  const ways = await page.locator(".ways-in tbody tr").evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent)));
  check(JSON.stringify(ways) === JSON.stringify([...Array(3).fill(["12 of 12", "none"]), ["–", "1 in 3"]]), `the attack ended otherwise: ${JSON.stringify(ways)}`);
  await shot("sealed");
  await press("Close");
  log("the attack ran in the browser: every usual account opened three ways, the sealed ones in none");

  await press("Look up a wallet");
  await page.getByLabel("Look behind any wallet on BNB Chain").fill(old);
  await press("Look");
  await sees(`Holds 8,115.00 in USDT and USDC`);
  await sees(short(big.address));
  await shot("one-step-back");
  log("looked one step back from a wallet that was filled the usual way");

  await press("Try it with play money", page.getByRole("dialog"));
  await title("Your refill wallet");
  await press("Go on");
  await press("The one I use now");
  await title("That one is tied to you");
  await press("Use a new one");
  await press("Send both (play money)");
  await press("Put 500 play USDT into the pool");
  // Mostly one press leads to the drawn day. When too few others are in by then, the page names another one.
  const ready = page.getByRole("heading", { name: "Good to go", exact: true });
  // It counts real people in the pool, so on some days it names a smaller sum that hides better.
  let sum = 20;
  const smaller = page.getByRole("button", { name: /^Take \d+ instead$/ });
  for (let i = 0; i < 8 && !(await ready.isVisible()); i++) {
    if (await smaller.isVisible()) {
      sum = Number((await smaller.innerText()).match(/\d+/)![0]);
      await smaller.click();
    } else await page.getByRole("button", { name: /^Skip (a day|a week|\d+ days)$/ }).click();
    await page.waitForTimeout(500);
    await page.getByRole("heading", { name: /^(Good to go|Too (early|easy to pick out)|Come back (tomorrow|in \d+ days))$/ }).waitFor({ timeout: 30_000 });
  }
  await ready.waitFor({ timeout: 30_000 });
  await press(`Refill ${sum} USDT`);
  await title(`${sum} USDT arrived`, 30_000);
  await page.locator(".places", { hasText: `In your small wallet${sum}.00 USDT` }).waitFor({ timeout: 30_000 });
  await press("What do they see?");
  await sees("Refilled by Overcoat");
  await shot("practice-end");
  // The back button of a phone closes one thing after the other and stays on the page.
  await page.goBack();
  await title(`${sum} USDT arrived`);
  await page.goBack();
  await title("They see your pocket. Not your savings.");
  check(page.url() === new URL(SITE).href, `the back button led to ${page.url()}`);
  check(loaded.some((p) => p.includes("/play.worker")) && !loaded.some((p) => /circuits|real/.test(p)), `play money loaded something else: ${loaded}`);
  log("practice run done");

  for (const l of Object.values(heard)) l.length = 0;
  await press("Refill a wallet");
  await title("Your refill wallet");
  await shot("twelve-words");
  const words = (await page.locator(".twelve li").allTextContents()).join(" ");
  const D = accountOf(words).address;
  await press("I wrote them down");
  for (let i = 0; i < 3; i++) {
    const q = await page.getByRole("heading", { name: /^Which is word number/ }).textContent();
    const right = words.split(" ")[Number(/\d+/.exec(q!)![0]) - 1]!;
    if (i === 0) {
      await page.locator(".answers button").filter({ hasNotText: new RegExp(`^${right}$`) }).first().click();
      await sees("Compare your paper with the words again.");
      await shot("quiz");
    }
    await page.locator(".answers button").filter({ hasText: new RegExp(`^${right}$`) }).first().click();
  }
  await title("Where should the refills go?");
  // Whoever has nothing in it yet gets to the words as well, to read them again or to make room for another wallet.
  await press("My 12 words");
  await press("Show my 12 words");
  await page.locator("dialog .twelve li").first().waitFor();
  check((await page.locator("dialog .twelve li").allTextContents()).join(" ") === words, "other words than before");
  await page.keyboard.press("Escape");
  await page.getByLabel("Address of the small wallet").fill(old);
  await press("Check it");
  await page.getByLabel(/^It has had payments before/).fill(big.address);
  await shot("small-wallet");
  await press("Check it");
  await title("That one is tied to you");
  await shot("tied");
  await press("Use a new one");
  await page.getByLabel("Address of the small wallet").fill(small);
  await press("Check it");
  await title("Pay in from your savings");
  check((await page.locator(".address").textContent())!.replace(/\s/g, "") === D, "another address than the one of the words");
  const dots = await page.getByRole("img", { name: /^The address as a code/ }).locator("path").getAttribute("d");
  check(encode(D, { ecc: "M", border: 0 }).data.every((row, y) => row.every((on, x) => on === dots!.includes(`M${x} ${y}h`))), "the code is not that address");
  await shot("fill");
  await w.pay(big, D, "5");
  await sees("5.00 USDT arrived", 30_000);
  await w.pay(big, D, "95");
  await w.payBnb(big, D, "0.001");
  await sees("100.00 USDT arrived", 30_000);
  await sees("0.0010 BNB arrived");
  check(await page.getByRole("button", { name: "Put 100 USDT into the pool" }).isDisabled(), "it goes on without the risks being ticked");
  await page.getByRole("checkbox").check();
  await shot("filled");
  const early = files.join();
  check(files.length === 6 && files.every((f) => /deposit|ragequit/.test(f)), `not the files for a deposit and a public exit: ${files}`);
  const stood = await screen(page);
  await press("Put 100 USDT into the pool");
  await title("Your money joins the crowd");
  await page.waitForTimeout(1_500);
  await shot("going-in");
  await title("0xbow checks your money", 180_000);
  const still = await stood();
  check(still < 1_000, `the screen stood still for ${still} ms during the deposit`);
  await shot("checking");
  check(files.join() === early, `our server was asked for a proof file during the deposit: ${files}`);
  log(`two plain payments in, and the refill wallet put them into the pool. The screen never stood still for more than ${still} ms`);

  // The pool's own part. A second device with the same words tells the test which deposit it is.
  const twin = w.browser();
  await twin.keep(words);
  await twin.look();
  const deposit = twin.view().pool!.waiting[0]!;
  await fork.approve(deposit.label);
  await look(page);
  await sees(/You would stand out/, 60_000);
  await shot("too-early");
  await press("Refill now anyway");
  await title("You would be easy to pick out");
  await shot("too-early-asks");
  const paying = await screen(page);
  await press("Refill anyway");
  await page.waitForTimeout(6_000);
  await shot("refilling");
  await page.locator(".places", { hasText: "In your small wallet20.00 USDT" }).waitFor({ timeout: 120_000 });
  await page.waitForTimeout(2_000);
  await shot("refilled");
  const waited = await paying();
  check(waited < 1_000, `the screen stood still for ${waited} ms during the refill`);
  check((await usdt(small)) >= parseEther("20"), "the small wallet got less than 20 USDT");
  log(`first refill, against the page's advice. The screen never stood still for more than ${waited} ms`);

  await page.reload();
  await press("My refill wallet");
  await page.getByRole("button", { name: "Change", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("radio", { name: "10", exact: true }).check();
  // Nobody has come in since, so this small wallet hides no better than before.
  await title("Time for a new small wallet", 60_000);
  await shot("new-pocket");
  await press("Refill this one anyway");
  await press("Refill anyway");
  // The page is closed during the proof. Nothing has left it, so everything is as before.
  await sees("Working out the proof on your device", 60_000);
  await page.reload();
  await press("My refill wallet");
  await page.getByRole("button", { name: "Change", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("radio", { name: "10", exact: true }).check();
  // Then it is handed over, the relayer keeps silent, and the page is closed again. The same payment can be tried again, and pays once.
  fork.relays = "not at all";
  await press("Refill this one anyway");
  await press("Refill anyway");
  await sees("Waiting for BNB Chain", 90_000);
  await page.reload();
  await press("My refill wallet");
  await title("Still on its way", 60_000);
  fork.relays = "well";
  await shot("still-on-its-way");
  await press("Try the same again");
  await press("Refill anyway");
  await page.locator(".places", { hasText: "In your small wallet30.00 USDT" }).waitFor({ timeout: 120_000 });
  await press("What do they see?");
  await title("Looked up just now, as anybody can");
  await page.locator(".trail .shut", { hasText: "Privacy Pools" }).waitFor({ timeout: 30_000 });
  await shot("what-they-see");
  await page.keyboard.press("Escape");
  log("second refill, tried again after the page was closed in the middle of it; one step back stands the pool");

  const phone = await open({ ...devices["Pixel 7"] });
  await phone.page.goto(SITE);
  await phone.shot("phone-front");
  await phone.press("Refill a wallet");
  await phone.title("Your refill wallet");
  await phone.shot("phone-words");
  await phone.press("I already have one");
  await phone.page.getByLabel(/^The 12 words/).fill(words);
  await phone.press("Open");
  await phone.page.getByRole("button", { name: "Take that one again" }).click({ timeout: 60_000 });
  await phone.shot("phone-small");
  await phone.press("Check it");
  await phone.page.getByLabel(/^It has had payments before/).fill(big.address);
  await phone.press("Check it");
  await phone.page.locator(".places", { hasText: "In your small wallet30.00 USDT" }).waitFor({ timeout: 60_000 });
  await phone.shot("phone-home");
  await phone.press("Take money out");
  await phone.page.getByLabel("To which address").fill(reserve);
  await phone.page.getByLabel(/^How much/).fill("40");
  await phone.shot("phone-take-home");
  await phone.press("Take out 40 USDT");
  await phone.page.getByRole("dialog").waitFor({ state: "detached", timeout: 120_000 });
  check((await usdt(reserve)) >= parseEther("40"), "less than 40 USDT came home");
  log("a phone with the words alone took 40 USDT home in private");

  // From the first word until here, nobody was told about both sides.
  const inPool = await Promise.all([...new Set((await client.getLogs({ address: POOL.poolVault, fromBlock: start })).map((l) => l.transactionHash))].map((hash) => client.getTransactionReceipt({ hash })));
  const notes = (l: typeof inPool) => l.flatMap((r) => [r.transactionHash as string, ...parseEventLogs({ abi: poolAbi, eventName: "Transacted", logs: r.logs }).flatMap((t) => t.args.outputCommitments.map((n) => toHex(n)))]);
  const [own, refills, home] = [(r: (typeof inPool)[number]) => isAddressEqual(r.from, D), (r: (typeof inPool)[number]) => payee(r.logs).to === small, (r: (typeof inPool)[number]) => payee(r.logs).to === reserve].map((is) => inPool.filter(is)) as [typeof inPool, typeof inPool, typeof inPool];
  check([own, refills, home].map((l) => l.length).join() === "1,2,1", `found ${own.length} payments of the refill wallet, ${refills.length} refills and ${home.length} way home`);
  const put = [D, big.address, deposit.commitment, deposit.label, toHex(deposit.shares), ...notes(own)];
  const near = [...put, reserve, ...notes(home)];
  const far = [small, ...notes(refills)];
  const LIST = `${PLACES.ours}payouts `;
  const named = (who: keyof typeof heard, l: string[]) => l.filter((a) => heard[who].some((q) => !q.startsWith(LIST) && (q.includes(a.replace(/^0x0*/, "").toLowerCase()) || q.includes(BigInt(a).toString()))));
  // The relayer has to know whom it pays.
  const told = { ours: named("ours", near), node: named("node", far), relayer: named("relayer", [...put, ...far]) };
  check(Object.values(told).flat().length === 0, `somebody heard too much: ${JSON.stringify(told)}`);
  const asked = { ours: named("ours", [small]), node: named("node", [D]), relayer: named("relayer", [reserve]) };
  check(Object.values(asked).flat().length === 3, `the question itself is wrong, only these were found: ${JSON.stringify(asked)}`);
  // Who got the payments was asked for everybody's at once, never for one of them.
  const everybody = (await fetchPublicRecord(fork.services)).spends.filter((p) => p.asset === PP_USDT.toLowerCase()).map((p) => p.hash);
  const lists = heard.ours.filter((q) => q.startsWith(LIST)).map((q) => JSON.parse(q.slice(LIST.length)).hashes as string[]);
  check(lists.length > 0 && lists.every((l) => l.length > 100 && l.every((h, i) => h === everybody[i])), `asked about chosen payments: ${lists.map((l) => l.length)}`);
  check(strangers.size === 0, `the page talked to ${[...strangers]}`);
  log(`nobody was told about both sides (asked: ${Object.entries(heard).map(([who, l]) => `${who} ${l.length}`).join(", ")}; lists of ${lists.map((l) => l.length).join(", ")})`);

  // The worst day: the pool's index and its relayer do not answer, and the page is opened anew.
  fork.down = "both";
  // Our server still has the index's last answer for a few seconds.
  await fork.settle();
  await phone.page.reload();
  await phone.press("Try it with play money");
  await phone.sees("The pool's public index did not answer.");
  await phone.page.waitForTimeout(4_000);
  check(await phone.page.getByText("The pool's public index did not answer.").isVisible(), "the front page talks over its own error");
  await phone.press("My refill wallet");
  await phone.title("Your refill wallet", 60_000);
  await phone.sees("The pool's public index did not answer. Try again in a minute.", 60_000);
  await phone.shot("phone-nobody-answers");
  await phone.press("Take money out");
  await phone.page.getByRole("checkbox").check();
  await phone.shot("phone-in-public");
  await phone.press("Take it out in public");
  await phone.page.getByLabel("To your savings wallet").fill(big.address, { timeout: 180_000 });
  await phone.page.getByLabel(/^Your earlier payments could not be read/).check();
  const before = await usdt(big.address);
  await phone.shot("phone-send-back");
  await phone.page.getByRole("button", { name: /^Send back/ }).last().click();
  await phone.page.getByRole("dialog").waitFor({ state: "detached", timeout: 60_000 });
  const back = (await usdt(big.address)) - before;
  check(back > parseEther("29"), `only ${formatEther(back)} USDT went back`);
  log("with nobody left but BNB Chain, the rest went home in public");

  // The way out in public has read BNB Chain itself, so it is known that the pool is empty, and the BNB goes along.
  check((await client.getBalance({ address: D })) < parseEther("0.00002"), "BNB stayed behind");
  fork.down = null;
  await phone.sees("Nothing of yours is in the pool now.", 60_000);
  await phone.shot("phone-empty");
  check(named("ours", near).length === 0, "our own server heard of the refill wallet");
  await phone.press("Take money out");
  await phone.press("12 words");
  await phone.page.getByRole("checkbox").check();
  await phone.press("Forget them in this browser");
  await phone.title("They see your pocket. Not your savings.");
  check((await phone.page.evaluate("localStorage.length")) === 0, "something was left in this browser");
  log("the pool answers again and is empty, and the phone forgot the words");

  said.push(await w.written());
  check((await leaks(said.join("\n"), words)).length === 0, "the words or a key that has to stay on the device got out");
  check(said.join("\n").includes((await openKeys(accountOf(words), null)).second.viewingPublicKey.slice(2)), "the search looks in the wrong place");
  log("the words, the seal and the hidden keys stand in no request, in no line of the console and not on the chain");

  check(broken.length === 0, `the page complained: ${broken.join(" | ")}`);
  log("passed");
} catch (e) {
  failed = true;
  console.error(e);
  console.error("the page said:", broken);
  if (shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: `${shots}/failed-${i}.png` });
}
await browser.close();
server.close();
w.stop();
process.exit(failed ? 1 : 0);
