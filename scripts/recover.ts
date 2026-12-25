/**
 * The way to the money for the day when our page is gone: npm run recover.
 * It asks for the 12 words on the terminal, keeps them nowhere, and offers up to
 * five things: money out of the pool in private, everything out of it in public, only
 * the refused part out in public, away with what the refill wallet holds, and the key
 * that opens the account in 0xbow's own app. Our server is never asked, the pool's
 * relayer only for a payment in private, and nobody hears the address of a small
 * wallet. See docs/recovery.md.
 */
import { access, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { type Address, type Hex, type Log, type PublicClient, decodeFunctionData, erc20Abi, formatEther, getAddress, isAddress, parseEventLogs } from "viem";
import { english } from "viem/accounts";
import { poolAbi } from "../src/core/abi.ts";
import { ASP_URL, PUBLIC_NODES, RELAYER_URL, USDT, mostHome } from "../src/core/config.ts";
import type { PoolNote, PoolNotes } from "../src/core/flows.ts";
import { readHistory } from "../src/core/history.ts";
import { type Keeper, createKeeper } from "../src/core/keeper.ts";
import { corrected, insides, openKeys, openPool, readRegistration } from "../src/core/pool.ts";
import { accountKeyOf } from "../src/core/seal.ts";
import { connect } from "../src/core/tools.ts";
import type { Send } from "../src/core/tx.ts";
import { type RefillWallet, accountOf, wordsIn } from "../src/core/words.ts";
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
  /** Hears what has to be said to somebody who stops, at whatever moment. */
  atStop?(last: () => string | null): void;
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
  /** While a payment in private is made. */
  let paying = false;
  /** The USDT that this window has sent away. A balance does not tell: another window may do that too. */
  let went = 0n;
  const send = (account: RefillWallet): Send => async (tx, onSent) => {
    const hash = await tools.send(account)(tx, onSent);
    if (tx.to === USDT) went = decodeFunctionData({ abi: erc20Abi, data: tx.data as Hex }).args![1] as bigint;
    return hash;
  };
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
  let alone = false;
  const k = createKeeper({
    ...tools,
    send,
    // The chain is asked only about what this window has sent or paid, however long ago. The nodes that hear of it know the refill wallet.
    client: { ...tools.client, getLogs: never, getTransactionReceipt: (q: { hash: Hex }) => (paying || ways.isHome(q.hash) ? tools.client.getTransactionReceipt(q) : never()) } as PublicClient,
    async open(account) {
      if (own && !history) {
        say("Reading the pool's whole history from BNB Chain. This can take several minutes.");
        history = readHistory(heard, (percent) => say(`${percent}% read.`)).catch(() => say("The node in BSC_RPC_URL did not give out old lists, so the pool's public index is asked."));
      }
      const read = await history;
      alone = !!read;
      const client = read ?? heard;
      // A list of the public exits in one block goes to the nodes that know the refill wallet, and most of those give out
      // no lists. The newest one can be that short by chance, so the block before it is asked for as well.
      const getLogs = async (q: { fromBlock: bigint; toBlock: bigint }) => {
        const fromBlock = q.fromBlock === q.toBlock ? q.fromBlock - 1n : q.fromBlock;
        return (await client.getLogs({ ...q, fromBlock } as never)).filter((l) => l.blockNumber! >= q.fromBlock);
      };
      const pool = await openPool({ account, client: { ...client, getLogs } as unknown as PublicClient, ways, send: send(account), circuits, services, exitOnly: !!read && !paying });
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
    /** The pool was read from BNB Chain, so nobody was asked what 0xbow has approved or refused. */
    alone: () => alone,
    async pay(to: string, usdt: number) {
      paying = true;
      return k.home(to, usdt, true).finally(() => (paying = false));
    },
    /** The USDT goes first, so it may be gone also when a later step fails. */
    async back(to: string) {
      went = 0n;
      const done = await k.back(to, true);
      return { done, went };
    },
  };
}

/** On one line or on twelve. A wrong word is named by its place, so that the words show nowhere. */
async function askWords(k: Keeper, { ask, say }: Talk) {
  for (;;) {
    say("Type the 12 words of your refill wallet. Nothing shows while you type.");
    const words: string[] = [];
    while (words.length < 12) words.push(...wordsIn(await ask(`${words.length} of 12: `, true)));
    // The keeper says how many there are.
    const wrong = words.length > 12 ? [] : words.flatMap((w, i) => (english.includes(w) ? [] : [i + 1]));
    if (wrong.length === 0 && (await k.keep(words.join(" ")))) return;
    say(wrong.length ? `${wrong.length > 1 ? "Not words that wallets use: numbers" : "Not a word that wallets use: number"} ${wrong.join(", ").replace(/, (\d+)$/, " and $1")}. Check the spelling.\n` : `${k.view().trouble}\n`);
  }
}

const PROVING = "Making the proof on this computer.";
const DOING: Record<string, string> = { proof: PROVING, leave: "Taking the money out of the pool.", allow: "Allowing the pool's contract to take the shares.", redeem: "Turning the shares into USDT.", quote: "Asking the relayer for its terms.", prove: PROVING, send: "Handing the payment to the relayer.", wait: "Waiting for BNB Chain." };
/** Less than this is what a deposit and the last fee leave behind. */
const [CENT, DUST] = [10n ** 16n, 2n * 10n ** 13n];
const inPool = (p: PoolNotes) => [...p.ready, ...p.waiting, ...p.refused];
const inside = (p: PoolNotes) => inPool(p).reduce((s, n) => s + n.shares, 0n);
const cut = (x: bigint, digits: number) => formatEther(x - (x % 10n ** BigInt(18 - digits)));

/** The whole conversation. Ends when the person has nothing more to do here. */
export async function recover({ ask, say, atStop }: Talk, places: Places): Promise<void> {
  const { k, ways, client, alone, pay, back } = keeper(places, say);
  let last: string | undefined;
  /** Where a payment goes that nobody has seen arrive yet. One that takes its place adds an address: either of the two may arrive. */
  let under: Address[] = [];
  k.watch(() => {
    const { job, open } = k.view();
    under = open?.outputs ? [...new Set([...under, open.to])] : [];
    const step = job?.step;
    if (step && step !== last && DOING[step]) say(DOING[step]);
    last = step;
  });
  /** Whoever starts again finds nothing of it here, and could pay twice. */
  const mayArrive = () => (under.length ? `The payment to ${under.join(" or ")} may still arrive. Look there before you pay again.` : null);
  atStop?.(mayArrive);
  const yes = async () => (await ask('Type "yes" to go on: ')).trim().toLowerCase() === "yes";
  /** The choice that turns the shares in the wallet into USDT and leaves the rest where it is. */
  const lastStep = () => {
    const { pool } = k.view();
    return pool && !inside(pool) ? "choice 2 turns it into USDT." : "choice 3 turns it into USDT and sends it to an address that you type.";
  };
  function trouble() {
    const { address, trouble } = k.view();
    // The look after a command takes its words away once it knows how the step has ended.
    const here = (trouble ?? "This step has gone through by now, or another one of this wallet has taken its place. Look at it before you go on.")
      // The page looks again by itself. This does not.
      .replace(/\S+ keeps looking\.|It looks again in a few seconds\./, 'Leave this window open, and type "look" in a few minutes.')
      .replace("turn it into USDT.", lastStep());
    const newest = !trouble || /^It was sent|gone through in place of/.test(here) ? "It is" : /not confirmed|last step may still|whether it went out/.test(here) ? "If it went out, it is" : "";
    return `${here}${newest && ` ${newest} the newest one on https://bscscan.com/address/${address}`}`;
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
    if (await pay(to, usdt)) return say("Done.");
    const { trouble: why, open } = k.view();
    // The look after it knows more than these words, and whoever pays again now pays twice.
    if (open || (why && !/handed over/.test(why))) return say(trouble());
    say(`BNB Chain shows by now what became of your last payment. Look at the address that it went to before you go on.${/Nothing else/.test(why ?? "") ? " Nothing else was sent." : ""}`);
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

  async function takeOut(notes: PoolNote[], which: "all" | "refused" = "all") {
    if (notes.length) {
      say("\nEveryone will see how much this refill wallet takes out of the pool, and when. It stays visible for ever.");
      // The rest that a payment left over is named in the public record of that payment.
      const rests = notes.filter((n) => n.time !== n.since || !ways.isHome(n.commitment)).length;
      if (!rests) say("No refill was paid from this money, so it shows none of your small wallets.");
      else say(`Some of this money is the rest after ${rests > 1 ? `payments from ${rests} deposits. Each deposit names the last payment from it. So everyone will also see that this refill wallet made those payments, and so all addresses that got these payments get tied to each other.` : "a payment. So everyone will also see that this refill wallet made that payment."} If it was a refill, they can follow it from your small wallet back to your savings wallet.`);
      if (!(await yes())) return;
    }
    say((await k.exit(which)) ? "Done. The money is in the refill wallet." : trouble());
  }

  /** `empty`: whether the pool is. As long as it may hold money, the BNB stays here to get it out. */
  async function sendAway(shares: bigint, empty: boolean) {
    say("\nNot to a small wallet: everyone would see that it belongs to this refill wallet.");
    const to = await askAddress();
    if (!to) return;
    say(`\n${empty ? "Everything" : "The USDT"} in the refill wallet goes to\n${to}\n${shares ? "The shares are turned into USDT first. " : ""}Everyone can see that, and nobody can take it back. Compare the address with the one in your wallet app, and be sure that it is no small wallet.`);
    if (!(await yes())) return;
    // Nobody was asked whom the pool has paid, so only the person can know.
    const { done, went } = await back(to);
    const why = done ? "" : trouble();
    const sent = went > CENT && !/been sent/.test(why) ? "The USDT is sent. " : "";
    if (!done) return say(`${sent}${why}`);
    say(!empty ? `${sent}The BNB stays here, because getting money out of the pool needs it.` : k.view().loose!.bnb > DUST ? `${sent}The BNB stays here, because the pool's public index does not yet bear out that nothing of yours is left in the pool. Type "look" in a few minutes and send it then. If it stays like this, docs/recovery.md tells how to read the chain itself.` : "Done.");
  }

  /** How many minutes old the numbers may be. Both sides are asked: the node for lists, and the ones that know the refill wallet. A clock that is late does not hide one that is behind the other. */
  async function age(): Promise<number> {
    const newest = () => client.getBlock().then((b) => [Number(b.timestamp)], () => []);
    // Not at once, or both would go to the same side.
    const times = [...(await newest()), ...(await ways.atHome(newest))];
    return Math.round((Math.max(Date.now() / 1000, ...times) - Math.min(...times)) / 60);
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
    const notes = pool ? inPool(pool) : [];
    const held = pool ? inside(pool) : 0n;
    say(`In the wallet: ${cut(loose.usdt, 2)} USDT, ${cut(loose.bnb, 6)} BNB${loose.shares ? `, ${cut(loose.shares, 2)} ppUSDT (shares of the pool, one step away from USDT)` : ""}`);
    say(`In the pool: ${pool ? `${cut((held * rate!) / 10n ** 18n, 2)} USDT` : `could not be read. ${trouble()} ${instead()}`}`);
    if (pool && by) say(`${trouble()}${by === "look" ? " Until then these numbers may be old." : ""}`);
    const minutes = by ? 0 : await age();
    if (minutes > 1) say(`These numbers may be ${minutes} minutes old, without the money that came later: a node is behind BNB Chain, or the clock of this computer is wrong. Type "look" in a few minutes.`);

    const empty = !!pool && !held;
    const out = pool && held + loose.shares > 0n;
    const here = loose.usdt + loose.shares > CENT || (empty && loose.bnb > DUST);
    if (pool && !out && !here && !by && minutes < 2 && !under.length) return say("\nThere is nothing more to do here. If money is missing, see docs/recovery.md.");
    if (open?.outputs) say(`A payment of ${formatEther(BigInt(open.usdt))} USDT out of it has ${open.failed ? "failed on BNB Chain" : "not shown up yet"}.`);
    if (pool?.waiting.length && alone()) say("This was read from BNB Chain alone, which does not say what 0xbow has approved. So the money in the pool can leave only in public here. For a payment in private, start again without BSC_RPC_URL.");
    else if (pool?.waiting.length) say("0xbow is still checking some of it. Until then that part can leave the pool only in public.");
    if (pool?.refused.length) say("0xbow has refused some of it. That part can leave the pool only in public.");
    let most = pool && places.relayer ? mostHome(pool.ready, rate!) : 0;
    const lacks = most ? await missing(IN_PRIVATE, places.files) : [];
    if (lacks.length) {
      most = 0;
      say(`The proof files for a payment in private are missing: ${lacks.join(", ")}. To get them, stop here, type "npm run circuits" and start again.`);
    }
    say("");
    if (most) say("1  Take money out of the pool in private, to an address you type");
    if (out) say(held ? "2  Take everything out of the pool into the refill wallet, for everyone to see" : "2  Turn the shares into USDT");
    if (here) say(`3  ${loose.shares ? "Turn the shares into USDT and send" : "Send"} ${empty ? "everything" : "the USDT"} in the refill wallet to another address, for everyone to see`);
    say("4  Show the key that opens this account in 0xbow's own app");
    // The rest can stay in, so that nobody sees what was paid from it.
    const only = pool && pool.refused.length > 0 && pool.refused.length < notes.length;
    if (only) say("5  Take only the refused part out of the pool into the refill wallet, for everyone to see");
    const pick = (await ask('Type the number, "look" to look again, or only Enter to stop: ')).trim();
    if (pick === "1" && most) await payHome(most);
    else if (pick === "2" && out) await takeOut(notes);
    else if (pick === "5" && only) await takeOut(pool.refused, "refused");
    else if (pick === "3" && here) await sendAway(loose.shares, empty);
    else if (pick === "4") await showKey().catch((e) => say(readable(e)));
    else if (pick) await k.look();
    else return void (mayArrive() && say(`\n${mayArrive()}`));
  }
}

/** This terminal. It shows what is typed only while a question is open whose answer may show. */
export function terminal(): Talk {
  let shown = false;
  const output = new Writable({ write: (text, _, done) => (shown && process.stdout.write(text), done()) });
  // Without the width of the window a question that wraps would be drawn in the wrong place.
  Object.defineProperty(output, "columns", { get: () => process.stdout.columns });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  let last: () => string | null = () => null;
  for (const end of ["SIGINT", "close"])
    rl.on(end, () => {
      const words = last();
      if (words) console.log(`\n${words}`);
      process.exit(130);
    });
  // Ctrl-Z would give the keyboard back to a terminal that shows what is typed.
  rl.on("SIGTSTP", () => {});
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
    atStop: (words) => void (last = words),
    async ask(question, hidden = false) {
      if (!hidden) {
        early.length = 0;
        // Drawn without the question before it. Otherwise this one would begin as many lines higher as that one took.
        rl.setPrompt("");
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
