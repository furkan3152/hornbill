/**
 * The way to the money for the day when Hornbill's page is gone: npm run recover.
 * It asks for the 12 words on the terminal, keeps them nowhere, and does two
 * things: it takes everything out of the pool in public, and it sends away what
 * the refill wallet holds. Hornbill's server and the pool's relayer are never
 * asked, and nobody hears the address of a small wallet. See docs/recovery.md.
 */
import { access, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { type Hex, type Log, type PublicClient, formatEther, getAddress, isAddress, parseAbi, parseEventLogs } from "viem";
import { english } from "viem/accounts";
import { poolAbi } from "../src/core/abi.ts";
import { ASP_URL, POOL, PUBLIC_NODES } from "../src/core/config.ts";
import { readHistory } from "../src/core/history.ts";
import { type Keeper, createKeeper } from "../src/core/keeper.ts";
import { corrected, insides, openPool } from "../src/core/pool.ts";
import { connect } from "../src/core/tools.ts";
import { readable } from "../src/readable.ts";
import type { Kept } from "../src/store.ts";

export interface Places {
  /** A node that gives out old lists. With it the pool is read from BNB Chain itself, without it from the pool's public index. */
  own?: string;
  /** Without `own` the first one is asked for lists, and only the others about the refill wallet. */
  nodes: readonly string[];
  index: string;
}
export interface Talk {
  /** `hidden`: what is typed must not show. */
  ask(question: string, hidden?: boolean): Promise<string>;
  say(line: string): void;
}

const circuit = (name: string, file: string) => new URL(`../public/circuits/${name}/${file}`, import.meta.url);
const bytes = async (name: string, file: string) => new Uint8Array(await readFile(circuit(name, file)));
const circuits = { getWasm: (n: string) => bytes(n, "wasm"), getProvingKey: (n: string) => bytes(n, "zkey"), getVerificationKey: (n: string) => bytes(n, "vkey.json") };

/** Nobody answers here, and nothing leaves this computer. Taking money out needs no relayer. */
const NOBODY = "http://127.0.0.1:9";
const spentAbi = parseAbi(["function spentNullifiers(uint256) view returns (uint256)"]);

/** A keeper that forgets everything with the program, looks only when it is told to, and never asks who was paid. */
function keeper({ own, nodes, index }: Places, say: Talk["say"]) {
  let kept: Kept | null = null;
  // Who was paid and who paid in is nobody's business, so nobody is asked about it.
  const never = async () => Promise.reject(new Error("Nobody is asked about payments here."));
  const services = { asp: index, relayer: NOBODY };
  const tools = connect({
    ours: own ?? nodes[0]!,
    nodes: own ? [...nodes, own] : nodes.slice(1),
    services,
    circuits,
    store: { kept: () => kept, keep: (next) => void (kept = next), forget: () => void (kept = null), withLock: (_, work) => work() },
    pause: async () => {},
    receivers: never,
  });
  const { ways } = tools;
  const takenOut = new Set<string>();
  /** Every list that passes tells which notes were taken out, and which a payment left over. */
  const heed = (logs: Log[]) => {
    for (const l of parseEventLogs({ abi: poolAbi, logs })) {
      if (l.eventName === "Ragequit") takenOut.add(String(l.args.commitment));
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
    client: { ...tools.client, getLogs: never, getTransactionReceipt: never } as PublicClient,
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
      const pool = await openPool({ account, client: { ...client, getLogs } as unknown as PublicClient, ways, send: tools.send(account), circuits, services, exitOnly: !!read });
      // An exit of a moment ago is not in the index yet, and the SDK waits until the chain can no longer take it back.
      // So the lists that passed here count too, and again the pool itself confirms it.
      corrected(pool.session, {
        unread: new Map(),
        takenOut: () => [...takenOut],
        nullifierOf: insides.get(pool.session)!.nullifierOf,
        spentAt: (n) => (ways.home(n), client.readContract({ address: POOL.poolVault, abi: spentAbi, functionName: "spentNullifiers", args: [n] })),
      });
      return pool;
    },
  });
  k.stop();
  return { k, ways };
}

/** On one line or on twelve. A wrong word is named by its place, so that the words show nowhere. */
async function askWords(k: Keeper, { ask, say }: Talk) {
  for (;;) {
    say("Type the 12 words of your refill wallet. Nothing shows while you type.");
    const words: string[] = [];
    while (words.length < 12) words.push(...((await ask(`${words.length} of 12: `, true)).normalize("NFKD").toLowerCase().match(/[a-z]+/g) ?? []));
    const wrong = words.flatMap((w, i) => (english.includes(w) ? [] : [i + 1]));
    if (wrong.length === 0 && k.keep(words.join(" "))) return;
    say(wrong.length ? `Not a word that wallets use: number ${wrong.join(" and ")}. Check the spelling.\n` : `${k.view().trouble}\n`);
  }
}

const DOING: Record<string, string> = { proof: "Making the proof on this computer.", leave: "Taking the money out of the pool.", allow: "Allowing the pool's contract to take the shares.", redeem: "Turning the shares into USDT." };
/** Less than this is what a deposit and the last fee leave behind. */
const [CENT, DUST] = [10n ** 16n, 2n * 10n ** 13n];
const cut = (x: bigint, digits: number) => formatEther(x - (x % 10n ** BigInt(18 - digits)));

/** The whole conversation. Ends when the person has nothing more to do here. */
export async function recover({ ask, say }: Talk, places: Places): Promise<void> {
  const { k, ways } = keeper(places, say);
  let last: string | undefined;
  k.watch(() => {
    const step = k.view().job?.step;
    if (step && step !== last && DOING[step]) say(DOING[step]);
    last = step;
  });
  const yes = async () => (await ask('Type "yes" to go on: ')).trim().toLowerCase() === "yes";
  const trouble = () => `${k.view().trouble}${/not confirmed/.test(k.view().trouble!) ? ` It is the newest one on https://bscscan.com/address/${k.view().address}` : ""}`;

  async function takeOut(notes: Hex[]) {
    if (notes.length) {
      say("\nEveryone will see how much this refill wallet takes out of the pool, and when. It stays visible for ever.");
      // The rest that a payment left over is named in the public record of that payment.
      say(notes.every(ways.isHome) ? "No refill was paid from this money, so it shows none of your small wallets." : "Some of this money is the rest after a payment. So everyone will also see that this refill wallet made that payment. If it was a refill, they can follow it from your small wallet back to your big wallet.");
      if (!(await yes())) return;
    }
    say((await k.exit("all")) ? "Done. The money is in the refill wallet." : trouble());
  }

  /** `empty`: whether the pool is. As long as it may hold money, the BNB stays here to get it out. */
  async function sendAway(had: bigint, empty: boolean) {
    say("\nNot to a small wallet: everyone would see that it belongs to this refill wallet.");
    const to = (await ask("Address: ")).trim();
    if (!isAddress(to)) return say("This is not an address. Copy it again from your wallet app.");
    say(`\n${empty ? "Everything" : "The USDT"} in the refill wallet goes to\n${getAddress(to)}\nEveryone can see that, and nobody can take it back. Compare the address with the one in your wallet app, and be sure that it is no small wallet.`);
    if (!(await yes())) return;
    // Nobody was asked whom the pool has paid, so only the person can know.
    const all = await k.back(to, true);
    if (all) return say(empty ? "Done." : "The USDT is sent. The BNB stays here, because getting money out of the pool needs it.");
    // The USDT goes first, so it may have arrived all the same.
    const { usdt, shares } = k.view().loose!;
    say(`${had - usdt - shares > CENT ? "The USDT is sent. " : ""}${trouble()}`);
  }

  await askWords(k, { ask, say });
  say("\nLooking at BNB Chain.");
  await k.look();
  for (;;) {
    // A node that failed for a moment would leave old numbers on the screen.
    if (k.view().trouble) await k.look();
    const { address, loose, pool, rate } = k.view();
    say(`\nRefill wallet ${address}`);
    if (!loose) return say(trouble());
    const notes = pool ? [...pool.ready, ...pool.waiting, ...pool.refused] : [];
    const inside = notes.reduce((s, n) => s + n.shares, 0n);
    say(`In the wallet: ${cut(loose.usdt, 2)} USDT, ${cut(loose.bnb, 6)} BNB${loose.shares ? `, ${cut(loose.shares, 2)} ppUSDT (shares of the pool, one step away from USDT)` : ""}`);
    say(`In the pool: ${pool ? `${cut((inside * rate!) / 10n ** 18n, 2)} USDT` : `could not be read. ${trouble()} ${places.own ? "Or start again without BSC_RPC_URL." : "If it stays like this, docs/recovery.md tells how to read it with a node address of your own."}`}`);

    const empty = !!pool && !inside;
    const out = pool && inside + loose.shares > 0n;
    const here = loose.usdt + loose.shares > CENT || (empty && loose.bnb > DUST);
    if (!out && !here) return pool ? say("\nThere is nothing more to do here. If money is missing, see docs/recovery.md.") : undefined;
    say("");
    if (out) say(inside ? "1  Take everything out of the pool into the refill wallet, for everyone to see" : "1  Turn the shares into USDT");
    if (here) say(`2  Send ${empty ? "everything" : "the USDT"} in the refill wallet to another address`);
    const pick = (await ask("Type the number, or only Enter to stop: ")).trim();
    if (pick === "1" && out) await takeOut(notes.map((n) => n.commitment));
    else if (pick === "2" && here) await sendAway(loose.usdt + loose.shares, empty);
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
  await access(circuit("ragequit", "zkey")).catch(() => stop("The files for the proof are missing. Get them first: npm run circuits"));
  await recover(terminal(), { own: process.env.BSC_RPC_URL || undefined, nodes: PUBLIC_NODES, index: ASP_URL }).catch((e) => stop(readable(e)));
  process.exit(0);
}
