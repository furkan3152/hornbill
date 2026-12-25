/**
 * The way to the money for the day when our page is gone: npm run recover.
 * It asks for the 12 words on the terminal, keeps them nowhere, and offers four
 * things: money out of the pool in private, everything out of it in public, away
 * with what the refill wallet holds, and the key that opens the account in 0xbow's
 * own app. Our server is never asked, the pool's relayer only for a payment
 * in private, and nobody hears the address of a small wallet. See docs/recovery.md.
 */
import { access, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { type Address, type Hex, type Log, type PublicClient, formatEther, getAddress, isAddress, parseEventLogs } from "viem";
import { english } from "viem/accounts";
import { poolAbi } from "../src/core/abi.ts";
import { ASP_URL, PUBLIC_NODES, RELAYER_URL, mostHome } from "../src/core/config.ts";
import { readHistory } from "../src/core/history.ts";
import { type Keeper, createKeeper } from "../src/core/keeper.ts";
import { corrected, insides, openKeys, openPool, readRegistration } from "../src/core/pool.ts";
import { accountKeyOf } from "../src/core/seal.ts";
import { connect } from "../src/core/tools.ts";
import { accountOf } from "../src/core/words.ts";
import { readable } from "../src/readable.ts";
import { inMemory } from "../src/shelf.ts";
import { storeOn } from "../src/store.ts";

export interface Places {
  /** A node that gives out old lists. With it the pool is read from BNB Chain itself, without it from the pool's public index. */
  own?: string;
  /** Without `own` the first one is asked for lists, and only the others about the refill wallet. */
  nodes: readonly string[];
  index: string;
  /** Hands over payments in private. Without it there are none. */
  relayer?: string;
  /** The folder with the proof files. Without it the one that npm run circuits fills. */
  files?: URL;
}
export interface Talk {
  /** `hidden`: what is typed must not show. */
  ask(question: string, hidden?: boolean): Promise<string>;
  say(line: string): void;
}

const FILES = new URL("../public/circuits/", import.meta.url);
/** What each way out of the pool is proven with. A payment in private always takes one note and leaves one. */
const [IN_PUBLIC, IN_PRIVATE] = ["ragequit", "transact_1x1"];
/** The files for one of them that are not there. */
async function missing(way: string, files = FILES): Promise<string[]> {
  const needs = ["wasm", "zkey"].map((f) => `${way}/${f}`);
  const there = await Promise.all(needs.map((f) => access(new URL(f, files)).then(() => true, () => false)));
  return needs.filter((_, i) => !there[i]);
}

/** Nobody answers here, and nothing leaves this computer. Taking money out in public needs no relayer. */
const NOBODY = "http://127.0.0.1:9";

/** A keeper that forgets everything with the program, looks only when it is told to, and never asks who was paid. */
function keeper({ own, nodes, index, relayer = NOBODY, files = FILES }: Places, say: Talk["say"]) {
  const bytes = async (name: string, file: string) => new Uint8Array(await readFile(new URL(`${name}/${file}`, files)));
  const circuits = { getWasm: (n: string) => bytes(n, "wasm"), getProvingKey: (n: string) => bytes(n, "zkey"), getVerificationKey: (n: string) => bytes(n, "vkey.json") };
  /** While a payment in private is made. Only then is the chain asked about a payment. */
  let paying = false;
  // Who was paid and who paid in is nobody's business, so nobody is asked about it.
  const never = async () => Promise.reject(new Error("Nobody is asked about payments here."));
  // There are no refills here. What leaves in private goes home.
  const services = { asp: index, relayer: NOBODY, home: relayer };
  const tools = connect({
    ours: own ?? nodes[0]!,
    nodes: own ? [...nodes, own] : nodes.slice(1),
    services,
    circuits,
    store: { ...storeOn(inMemory()), withLock: (_, work) => work() },
    pause: async () => {},
    receivers: never,
  });
  const { ways } = tools;
  const takenOut: { commitment: string; nullifier: string }[] = [];
  /** Every list that passes tells which notes were taken out, and which a payment left over. */
  const heed = (logs: Log[]) => {
    for (const l of parseEventLogs({ abi: poolAbi, logs })) {
      if (l.eventName === "Ragequit") takenOut.push({ commitment: String(l.args.commitment), nullifier: String(l.args.nullifierHash) });
      // These name a payment, so they are asked about where nobody hears the refill wallet's address.
      if (l.eventName === "Transacted") ways.away(...l.args.outputCommitments.filter((n) => !ways.isHome(n)));
    }
    return logs;
  };
  // It has to listen from the first list on: the SDK asks about a note as soon as it finds one.
  const heard = { ...tools.client, getLogs: async (q: never) => heed(await tools.client.getLogs(q)) } as unknown as PublicClient;
  let history: Promise<PublicClient | void> | null = null;
  const k = createKeeper({
    ...tools,
    client: { ...tools.client, getLogs: never, getTransactionReceipt: (q: { hash: Hex }) => (paying ? tools.client.getTransactionReceipt(q) : never()) } as PublicClient,
    async open(account) {
      if (own && !history) {
        say("Reading the pool's whole history from BNB Chain. This can take several minutes.");
        history = readHistory(heard, (percent) => say(`${percent}% read.`)).catch(() => say("The node in BSC_RPC_URL did not give out old lists, so the pool's public index is asked."));
      }
      const read = await history;
      const client = read ?? heard;
      // A list of the public exits in one block goes to the nodes that know the refill wallet, and most of those give out
      // no lists. The newest one can be that short by chance, so the block before it is asked for as well.
      const getLogs = async (q: { fromBlock: bigint; toBlock: bigint }) => {
        const fromBlock = q.fromBlock === q.toBlock ? q.fromBlock - 1n : q.fromBlock;
        return (await client.getLogs({ ...q, fromBlock } as never)).filter((l) => l.blockNumber! >= q.fromBlock);
      };
      const pool = await openPool({ account, client: { ...client, getLogs } as unknown as PublicClient, ways, send: tools.send(account), circuits, services, exitOnly: !!read && !paying });
      // An exit of a moment ago is not in the index yet, and the SDK waits until the chain can no longer take it back.
      // So the lists that passed here count too.
      corrected(pool.session, { unread: new Map(), takenOut: () => takenOut, nullifierOf: insides.get(pool.session)!.nullifierOf });
      return pool;
    },
  });
  k.stop();
  return {
    k,
    ways,
    client: tools.client,
    async pay(to: string, usdt: number) {
      paying = true;
      return k.home(to, usdt, true).finally(() => (paying = false));
    },
  };
}

/** On one line or on twelve. A wrong word is named by its place, so that the words show nowhere. */
async function askWords(k: Keeper, { ask, say }: Talk) {
  for (;;) {
    say("Type the 12 words of your refill wallet. Nothing shows while you type.");
    const words: string[] = [];
    while (words.length < 12) words.push(...((await ask(`${words.length} of 12: `, true)).normalize("NFKD").toLowerCase().match(/[a-z]+/g) ?? []));
    const wrong = words.flatMap((w, i) => (english.includes(w) ? [] : [i + 1]));
    if (wrong.length === 0 && (await k.keep(words.join(" ")))) return;
    say(wrong.length ? `Not a word that wallets use: number ${wrong.join(" and ")}. Check the spelling.\n` : `${k.view().trouble}\n`);
  }
}

const PROVING = "Making the proof on this computer.";
const DOING: Record<string, string> = { proof: PROVING, leave: "Taking the money out of the pool.", allow: "Allowing the pool's contract to take the shares.", redeem: "Turning the shares into USDT.", quote: "Asking the relayer for its terms.", prove: PROVING, send: "Handing the payment to the relayer.", wait: "Waiting for BNB Chain." };
/** Less than this is what a deposit and the last fee leave behind. */
const [CENT, DUST] = [10n ** 16n, 2n * 10n ** 13n];
const cut = (x: bigint, digits: number) => formatEther(x - (x % 10n ** BigInt(18 - digits)));

/** The whole conversation. Ends when the person has nothing more to do here. */
export async function recover({ ask, say }: Talk, places: Places): Promise<void> {
  const { k, ways, client, pay } = keeper(places, say);
  let last: string | undefined;
  k.watch(() => {
    const step = k.view().job?.step;
    if (step && step !== last && DOING[step]) say(DOING[step]);
    last = step;
  });
  const yes = async () => (await ask('Type "yes" to go on: ')).trim().toLowerCase() === "yes";
  function trouble() {
    const { address, trouble } = k.view();
    // The page looks again by itself. This does not.
    const here = trouble!.replace(/\S+ keeps looking\.|It looks again in a few seconds\./, 'Leave this window open, and type "look" in a few minutes.');
    return `${here}${/not confirmed|last step may still/.test(here) ? ` It is the newest one on https://bscscan.com/address/${address}` : ""}`;
  }
  /** What else may help when the pool could not be read. */
  function instead() {
    if (!places.own) return "If it stays like this, docs/recovery.md tells how to read it with a node address of your own.";
    // The index is asked only when that node has no old lists. Without the node it would be the same index.
    if (/public index/.test(trouble())) return "The node in BSC_RPC_URL did not give out old lists either. So wait for the index, or start again with the address of another node: see docs/recovery.md.";
    return "Or start again without BSC_RPC_URL.";
  }

  /** Null, and says why, when it is not one. */
  async function askAddress(): Promise<Address | null> {
    const to = (await ask("Address: ")).trim();
    if (isAddress(to)) return getAddress(to);
    say("This is not an address. Copy it again from your wallet app.");
    return null;
  }

  async function payHome(most: number) {
    say("\nThe pool pays it out like a refill, so the chain does not say whose money it was. 0xbow's relayer hears the address, the amount and your IP address. A new address is best. Not a small wallet: the nodes that this script asks would hear that it belongs to this refill wallet.");
    const to = await askAddress();
    if (!to) return;
    const usdt = Number(await ask("How much, in whole USDT: "));
    if (!Number.isInteger(usdt) || usdt < 1 || usdt > most) return say(`At most ${most} at once, and at least 1. About 1 to 2 USDT of each deposit stay behind: a payment that empties a deposit shows whose it was.`);
    say(`\n${usdt} USDT go out of the pool to\n${to}\nNobody can take that back. Compare the address with the one in your wallet app.`);
    if (!(await yes())) return;
    say((await pay(to, usdt)) ? "Done." : trouble());
  }

  async function showKey() {
    say("\n0xbow's app calls it an account key. With it that app opens this account, shows its payments and pays out in private. So whoever has the key can take what is in the pool. Nobody has tried it there yet.");
    if (!(await yes())) return;
    const account = accountOf((await k.words())!);
    const on = await readRegistration(client, account.address);
    if (!on) return say("\nThis refill wallet has no account in the pool yet, so there is no key.");
    const { secret, sealed } = await openKeys(account, on);
    say(`\n${accountKeyOf(account.address, secret)}`);
    if (sealed) say("\nThe app will say that this account can spend but not receive in private yet, and ask for its owner wallet. Do not connect it there: that would write the key to your payments on the chain, for good.");
  }

  async function takeOut(notes: Hex[], which: "all" | "refused" = "all") {
    if (notes.length) {
      say("\nEveryone will see how much this refill wallet takes out of the pool, and when. It stays visible for ever.");
      // The rest that a payment left over is named in the public record of that payment.
      const rests = notes.filter((n) => !ways.isHome(n)).length;
      if (!rests) say("No refill was paid from this money, so it shows none of your small wallets.");
      else say(`Some of this money is the rest after ${rests > 1 ? `payments from ${rests} deposits. Each deposit names the last payment from it. So everyone will also see that this refill wallet made those payments, and so all addresses that got these payments get tied to each other.` : "a payment. So everyone will also see that this refill wallet made that payment."} If it was a refill, they can follow it from your small wallet back to your savings wallet.`);
      if (!(await yes())) return;
    }
    say((await k.exit(which)) ? "Done. The money is in the refill wallet." : trouble());
  }

  /** `empty`: whether the pool is. As long as it may hold money, the BNB stays here to get it out. */
  async function sendAway(had: bigint, empty: boolean) {
    say("\nNot to a small wallet: everyone would see that it belongs to this refill wallet.");
    const to = await askAddress();
    if (!to) return;
    say(`\n${empty ? "Everything" : "The USDT"} in the refill wallet goes to\n${to}\nEveryone can see that, and nobody can take it back. Compare the address with the one in your wallet app, and be sure that it is no small wallet.`);
    if (!(await yes())) return;
    // Nobody was asked whom the pool has paid, so only the person can know.
    const all = await k.back(to, true);
    const { usdt, shares, bnb } = k.view().loose!;
    if (all) return say(!empty ? "The USDT is sent. The BNB stays here, because getting money out of the pool needs it." : bnb > DUST ? 'The USDT is sent. The BNB stays here, because the pool\'s public index does not yet bear out that nothing of yours is left in the pool. Type "look" in a few minutes and send it then. If it stays like this, docs/recovery.md tells how to read the chain itself.' : "Done.");
    // The USDT goes first, so it may have arrived all the same.
    say(`${had - usdt - shares > CENT ? "The USDT is sent. " : ""}${trouble()}`);
  }

  await askWords(k, { ask, say });
  say("\nLooking at BNB Chain.");
  await k.look();
  for (;;) {
    // A node that failed for a moment would leave old numbers on the screen.
    // What a command ran into has been said by now, so what stands there afterwards is news.
    if (k.view().trouble) {
      k.hush();
      await k.look();
    }
    const { address, loose, pool, rate, open, by } = k.view();
    say(`\nRefill wallet ${address}`);
    if (!loose) return say(trouble());
    const notes = pool ? [...pool.ready, ...pool.waiting, ...pool.refused] : [];
    const inside = notes.reduce((s, n) => s + n.shares, 0n);
    say(`In the wallet: ${cut(loose.usdt, 2)} USDT, ${cut(loose.bnb, 6)} BNB${loose.shares ? `, ${cut(loose.shares, 2)} ppUSDT (shares of the pool, one step away from USDT)` : ""}`);
    say(`In the pool: ${pool ? `${cut((inside * rate!) / 10n ** 18n, 2)} USDT` : `could not be read. ${trouble()} ${instead()}`}`);
    if (pool && by) say(`${trouble()}${by === "look" ? " Until then these numbers may be old." : ""}`);

    const empty = !!pool && !inside;
    const out = pool && inside + loose.shares > 0n;
    const here = loose.usdt + loose.shares > CENT || (empty && loose.bnb > DUST);
    if (pool && !out && !here) return say("\nThere is nothing more to do here. If money is missing, see docs/recovery.md.");
    if (open?.outputs) say(`A payment of ${formatEther(BigInt(open.usdt))} USDT out of it has not shown up yet.`);
    if (pool?.waiting.length) say("0xbow is still checking some of it. Until then that part can leave the pool only in public.");
    if (pool?.refused.length) say("0xbow has refused some of it. That part can leave the pool only in public.");
    let most = pool && places.relayer ? mostHome(pool.ready, rate!) : 0;
    const lacks = most ? await missing(IN_PRIVATE, places.files) : [];
    if (lacks.length) {
      most = 0;
      say(`The proof files for a payment in private are missing: ${lacks.join(", ")}. To get them, stop here, type "npm run circuits" and start again.`);
    }
    say("");
    if (most) say("1  Take money out of the pool in private, to an address you type");
    if (out) say(inside ? "2  Take everything out of the pool into the refill wallet, for everyone to see" : "2  Turn the shares into USDT");
    if (here) say(`3  Send ${empty ? "everything" : "the USDT"} in the refill wallet to another address, for everyone to see`);
    say("4  Show the key that opens this account in 0xbow's own app");
    // The rest can stay in, so that nobody sees what was paid from it.
    const only = pool && pool.refused.length > 0 && pool.refused.length < notes.length;
    if (only) say("5  Take only the refused part out of the pool into the refill wallet, for everyone to see");
    const pick = (await ask('Type the number, "look" to look again, or only Enter to stop: ')).trim();
    if (pick === "1" && most) await payHome(most);
    else if (pick === "2" && out) await takeOut(notes.map((n) => n.commitment));
    else if (pick === "5" && only) await takeOut(pool.refused.map((n) => n.commitment), "refused");
    else if (pick === "3" && here) await sendAway(loose.usdt + loose.shares, empty);
    else if (pick === "4") await showKey().catch((e) => say(readable(e)));
    else if (!pick) return;
    else await k.look();
  }
}

/** This terminal. It shows what is typed only while a question is open whose answer may show. */
export function terminal(): Talk {
  let shown = false;
  const rl = createInterface({ input: process.stdin, output: new Writable({ write: (text, _, done) => (shown && process.stdout.write(text), done()) }), terminal: true, historySize: 0 });
  for (const end of ["SIGINT", "close"]) rl.on(end, () => process.exit(130));
  // Pasted words may arrive as several lines at once.
  const early: string[] = [];
  let answer: ((line: string) => void) | null = null;
  rl.on("line", (line) => {
    if (!answer) return void early.push(line);
    answer(line);
    answer = null;
  });
  return {
    say: (line) => console.log(line),
    async ask(question, hidden = false) {
      if (!hidden) {
        early.length = 0;
        rl.write(null, { ctrl: true, name: "u" });
        shown = true;
        rl.setPrompt(question);
        rl.prompt();
      } else if (!early.length) process.stdout.write(question);
      const line = early.shift() ?? (await new Promise<string>((r) => (answer = r)));
      shown = false;
      if (hidden && !early.length) process.stdout.write("\n");
      return line;
    },
  };
}

if (process.argv[1]?.endsWith("recover.ts")) {
  const stop = (why: string) => (console.error(why), process.exit(1));
  if (process.argv.length > 2) stop("Type nothing behind the command. Your computer keeps a list of past commands, and the words must not stand there. The script asks for them.");
  if (!process.stdin.isTTY) stop("Start this in a terminal window: it takes the words from the keyboard only.");
  const lacks = await missing(IN_PUBLIC);
  if (lacks.length) stop(`Proof files are missing: ${lacks.join(", ")}. Get them first: npm run circuits`);
  await recover(terminal(), { own: process.env.BSC_RPC_URL || undefined, nodes: PUBLIC_NODES, index: ASP_URL, relayer: RELAYER_URL }).catch((e) => stop(readable(e)));
  process.exit(0);
}
