/**
 * Does the app ever pay twice, or lose money? Here somebody presses its buttons in any
 * order on a bad day. Lines break in the middle of a payment, the relayer lies, pages are
 * closed and opened again, a second tab and a second device join in, and the phone sleeps
 * for days. Every sequence is drawn by lot and runs through the real code, in a made-up
 * world. See test/support/made-up-world.ts.
 *
 * After every step this compares what the page says, and what has happened, with that
 * world. At the end the person wants all of the money back, and in most sequences some of
 * the services never answer again.
 *
 *   npm run test:random                  takes one to two minutes
 *   npm run test:random -- 5000          so many sequences
 *   npm run test:random -- 5000 20001    so many, from this seed on
 *   npm run test:random -- show 17       one of them, step by step
 *
 * The same seed gives the same sequence. It needs no network, no key and no proof files.
 */
import { fork } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import type { Address } from "viem";
import { PP_USDT_ROUTER, REFILLS, type Refill, mostHome } from "../src/core/config.ts";
import type { PoolNote } from "../src/core/flows.ts";
import type { View } from "../src/core/keeper.ts";
import { sayNow, toFill } from "../src/ui/now.ts";
import { isEmpty } from "../src/ui/steps.tsx";
import { BAD_HABITS, FINE, HOMES, ONE, type Payment, type Press, type Proof, REFILL, SAVINGS, SMALL, Tab, WORDS, World, between, chance, later, moves, nameOf, pass, pick, reseed, same, seconds, sleep, text, time, usdt } from "./support/made-up-world.ts";

/** How many steps the person and the world take before the person wants everything back. */
const STEPS = 60;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CENT = usdt(0.01);

/** One payment that the person wants, however often a button is pressed for it. */
interface Wish {
  /** The person looks for its end on this page. */
  tab: Tab;
  to: Address;
  usdt: number;
  what: Press["what"];
  presses: Pressed[];
  /** Whoever presses once more after that wants another payment. */
  over: boolean;
}
interface Pressed extends Press {
  wish: Wish | null;
  /** Payments that were still open on the page when it began. */
  open: Proof[];
  /** Its own payments that the page shows as still open next to what it says at the end. The app may try twice within one press. Then the words are only about the second try. */
  shown: Proof[];
  /** The person's other wallets, as far as this browser knew them. */
  own: Address[];
  /** There was something in the refill wallet itself. */
  had: boolean;
}

const landed = (proofs: readonly Proof[]) => [...new Set(proofs)].filter((p) => p.landed);
const labels = (list: readonly Press[]) => list.map((p) => p.label).join(", ");
const all = ({ ready, waiting, refused }: NonNullable<View["pool"]>) => [...ready, ...waiting, ...refused];
const sum = (notes: readonly PoolNote[]) => notes.reduce((s, n) => s + n.shares, 0n);
/** What arrived, or what the relayer took, in USDT and at the price at which it was agreed. */
const agreed = (p: Proof, shares: bigint) => (shares * p.rate) / ONE;
/** While a phone sleeps between the agreement and the proof, the price rises a little. */
const about = (a: bigint, b: bigint) => a - b < b / 500n && b - a < b / 500n;

/** The page says that nothing of this press can ever arrive. */
const NOTHING_SENT = /nothing (else )?was sent/i;
/** The page says so of this moment. */
const NOT_MOVED = /Your money (has not moved|is still in the pool)/;

class Sequence {
  readonly world = new World();
  readonly pressed: Pressed[] = [];
  private readonly wishes: Wish[] = [];

  get tabs(): Tab[] {
    return this.world.devices.flatMap((d) => d.tabs);
  }
  open(device = this.world.devices[0]): Tab {
    const t = new Tab(device);
    this.world.tell(`${t.id} is opened on ${device.name}`);
    // The person still wants what a closed page has not brought.
    for (const w of this.wishes) if (w.tab.closed && w.tab.device === device) w.tab = t;
    this.watch(t);
    void t.keeper.look();
    return t;
  }
  async enterWords(t: Tab) {
    void t.keeper.keep(WORDS).then((kept) => void (kept && t.keeper.look()));
    await pass(4 * SECOND);
  }
  async look(t: Tab) {
    let over = false;
    void t.keeper.look().then(() => (over = true));
    await pass(15 * MINUTE, () => over || t.closed);
    if (!over && !t.closed) this.world.fail("a page hangs", "It is still reading after a quarter of an hour.");
  }

  /** A button is pressed. Mostly the person waits for the end, and sometimes goes on with something else. */
  async press(t: Tab, what: Press["what"], go: () => Promise<boolean>, { to, usdt: much, waits = chance(0.8) }: { to?: Address; usdt?: number; waits?: boolean } = {}) {
    const { world: w } = this;
    const v = t.keeper.view();
    // Without a wallet the page has no such button.
    if (!v.address) return;
    if (v.job) {
      let did: boolean | null = null;
      void go().then((d) => (did = d));
      await pass(1);
      if (did !== false) w.fail("a second command ran beside the first", `It was pressed during ${t.press?.label}.`);
      return;
    }
    const kept = t.device.kept();
    const press: Pressed = {
      what, to, usdt: much, tab: t, began: time.now, over: false, done: false, said: "", proofs: [], transactions: [], partners: [], shown: [], wish: null,
      label: `press ${this.pressed.length + 1} (${what}${much ? ` ${much} USDT` : ""}${to ? ` to ${nameOf(to)}` : ""})`,
      open: w.proofs.filter((p) => p.input === v.open?.input || p.input === kept?.attempt?.input),
      own: [REFILL, ...(kept?.payers ?? []), ...(kept?.homes ?? []), ...(kept?.small ?? []).flatMap((s) => (s.big ? [s.at, s.big] : [s.at]))],
      had: this.lies(),
    };
    this.pressed.push(press);
    t.press = press;
    w.tell(`${t.id} ${press.label}${v.open?.outputs ? `, while ${text(BigInt(v.open.usdt))} USDT to ${nameOf(v.open.to)} are still open` : ""}`);
    if (to && much && (what === "refill" || what === "home")) this.wants(press, to, much);
    void go().then((done) => this.finish(press, done), (e: unknown) => w.fail("a command broke", `${press.label}: ${String(e)}`));
    await pass(waits ? HOUR : between(100, MINUTE), () => press.over || t.closed);
    if (waits && !press.over && !t.closed) w.fail("a page hangs", `${press.label} is not over after an hour.`);
  }
  /** Something lies in the refill wallet itself. */
  private lies = () => this.world.usdt.of(REFILL) > 0n || this.world.bnb.of(REFILL) > 0n;

  /** The same button once more is the same wish, until the page has shown that it came true, or has told the person to look first. */
  private wants(press: Pressed, to: Address, much: number) {
    const { payments } = press.tab.keeper.view();
    let wish = this.wishes.find((x) => !x.over && x.tab === press.tab && x.what === press.what && same(x.to, to) && x.usdt === much);
    if (wish) {
      const last = wish.presses.at(-1)!;
      const arrived = landed(wish.presses.flatMap((p) => p.proofs)).some((p) => payments?.some((x) => x.hash === p.landed));
      const told = this.pressed.some((p) => p.tab.device === press.tab.device && p.began > last.began && /it may have gone through\. Look at your balances/.test(p.said));
      if (arrived || told) {
        wish.over = true;
        wish = undefined;
      }
    }
    if (!wish) this.wishes.push((wish = { tab: press.tab, to, usdt: much, what: press.what, presses: [], over: false }));
    wish.presses.push(press);
    press.wish = wish;
  }

  /** The page has said how it ended. Is that true? */
  private finish(press: Pressed, done: boolean) {
    const { world: w } = this;
    const { tab, what, wish, label } = press;
    const said = done ? "" : press.said;
    Object.assign(press, { over: true, done, said });
    if (tab.press === press) tab.press = null;
    w.tell(`${tab.id} ${label} ${done ? "is done" : `is not done. ${said}`}`);
    const moved = press.transactions.filter((t) => moves(t) && w.succeeded(t.hash));
    if (done && wish) {
      wish.over = true;
      const its = landed([...wish.presses.flatMap((p) => p.proofs), ...press.open.filter((p) => same(p.to, wish.to) && about(agreed(p, p.net), usdt(wish.usdt)))]);
      if (its.length === 0) w.fail("a payment was reported as done and did not arrive", `It was ${label}.`);
      if (its.length > 1) w.fail("paid twice for one wish", `${its.length} payments arrived when ${label} was done.`);
      for (const p of its) if (!same(p.to, wish.to) || !about(agreed(p, p.net), usdt(wish.usdt))) w.fail("another payment arrived than the one that was asked for", `${label} brought ${text(agreed(p, p.net))} USDT to ${nameOf(p.to)}.`);
    }
    if (done && !wish && !moved.length && (what !== "back" || (press.had && this.lies()))) w.fail("a step was reported as done and nothing has moved", `It was ${label}.`);
    if (done && what === "start" && !w.deposits.some((d) => moved.some((t) => t.hash === d.transaction))) w.fail("a deposit was reported as done and is not in the pool", `It was ${label}.`);
    if (/went through after all/.test(said)) {
      if (wish) wish.over = true;
      if (!landed(press.open).length) w.fail("a payment was reported as gone through and did not arrive", `The page said so after ${label}.`);
    }
  }

  /** Whether this press has moved money and the page did not show that it might. */
  private unshown = (p: Pressed) => landed(p.proofs).some((x) => !p.shown.includes(x)) || p.transactions.some((t) => moves(t) && this.world.succeeded(t.hash));

  /** Everything that must hold after every step. */
  hold() {
    const { world: w } = this;
    const missing = w.start - w.total() - w.fees;
    if (missing > usdt(0.001)) w.fail("money is missing", `${text(missing)} USDT are gone, and no fee explains it.`);
    for (const { presses } of this.wishes) {
      const its = landed(presses.flatMap((p) => p.proofs));
      if (its.length > 1) w.fail("paid twice for one wish", `${its.length} payments arrived for ${labels(presses)}.`);
    }
    for (const { proof: p } of w.payments) {
      const [fee, amount] = [agreed(p, p.fee), agreed(p, p.net)];
      const most = amount / 200n > usdt(0.1) ? amount / 200n : usdt(0.1);
      if (fee > most && !about(fee, most)) w.fail("the relayer got more than the app promises at most", `It took ${text(fee)} USDT for ${text(amount)} USDT.`);
    }
    for (const p of this.pressed) {
      if (NOTHING_SENT.test(p.said) && this.unshown(p)) w.fail("the page said that nothing was sent, and it arrived", `After ${p.label} it said “${p.said}”`);
      const tied = p.what === "refill" && landed(p.proofs).length > 0 && p.partners.find((a) => p.own.some((b) => same(a, b)) && !same(a, p.to!));
      if (tied) w.fail("a small wallet was filled that is tied to another one", `${p.label} went through, and the page knew of ${nameOf(tied)}.`);
    }
    for (const d of w.devices) {
      // While something is under way there, it is written down at the next moment.
      if (d.tabs.some((t) => t.press)) continue;
      const kept = d.kept();
      for (const p of w.proofs) {
        const mayLand = p.device === d && p.held && !w.notes.get(p.input)!.gone && w.takes(p);
        // Without outputs the app takes it for one that has never left this device.
        if (mayLand && !(kept?.attempt?.outputs && kept.attempt.input === p.input)) w.fail("a device has forgotten a payment that can still arrive", `It was made with ${p.press?.label}.`);
      }
      const deposit = w.transactions.find((t) => t.device === d && t.state === "may land" && t.nonce >= w.nonce && same(t.to, PP_USDT_ROUTER));
      if (deposit && kept?.deposit?.hash !== deposit.hash) w.fail("a device has forgotten a deposit that can still arrive", `It was sent with ${deposit.press?.label}.`);
    }
  }

  /** Whether the page has had time to see what happened last. */
  private settled = (ms = 4 * MINUTE) => time.now - this.world.changed > ms && time.now - time.woke > 2 * MINUTE;

  /** Compares everything that a page shows with the world, whenever it changes. */
  private watch(t: Tab) {
    const { world: w } = this;
    let { pool, payments, trouble } = t.keeper.view();
    const opened = time.now;
    t.keeper.watch(() => {
      if (t.closed) return;
      const v = t.keeper.view();
      this.checkPage(t, v, time.now - opened > 2 * MINUTE);
      const inside = w.inPool();
      if (v.pool !== pool && (pool = v.pool)) {
        const shown = sum(all(pool));
        if (shown === 0n && inside > 0n && this.settled()) w.fail("an empty pool is shown while money is in it", `${text(inside)} shares are in it.`);
        if (shown > inside && this.settled(20 * MINUTE) && !w.faults.index) w.fail("more is shown in the pool than there is", `${t.id} shows ${text(shown)} shares, and there are ${text(inside)}.`);
      }
      if (v.payments !== payments && (payments = v.payments)) {
        const its = (p: Payment) => payments!.find((x) => x.hash === p.hash);
        const lost = w.payments.find((p) => !its(p) && seconds() - p.time > 300 && time.now - time.woke > 2 * MINUTE);
        if (lost) w.fail("a payment is missing on the list", `${text(lost.usdt)} USDT to ${nameOf(lost.proof.to)} are not on it.`);
        const right = (p: Payment) => ((x) => !x || (x.to && same(x.to, p.proof.to) && x.usdt === p.usdt && x.shares === p.proof.shares))(its(p));
        if (payments.some((x) => !w.payments.some((p) => p.hash === x.hash)) || !w.payments.every(right)) w.fail("a payment stands on the list that was another one", `${t.id} shows it.`);
      }
      const press = v.by === "command" ? this.pressed.findLast((p) => p === t.press) : undefined;
      if (v.trouble && press) Object.assign(press, { said: v.trouble, shown: press.proofs.filter((p) => v.open?.outputs?.some((o) => same(o, p.rest))) });
      if (v.trouble !== trouble && (trouble = v.trouble)) {
        w.tell(`${t.id} says: ${trouble}`);
        if (press && NOT_MOVED.test(trouble) && this.unshown(press)) w.fail("the page said that nothing had moved, and something had", `During ${press.label} it said “${trouble}”`);
        const deposit = w.transactions.findLast((x) => x.device === t.device && same(x.to, PP_USDT_ROUTER));
        if (/deposit failed on BNB Chain/.test(trouble) && deposit && w.succeeded(deposit.hash)) w.fail("a deposit was reported as failed and is in the pool", `${t.id} said “${trouble}”`);
        if (/nothing in the pool to take out/.test(trouble) && t.press?.what === "exit all" && inside > 0n && this.settled()) w.fail("an empty pool is shown while money is in it", `${t.id} said “${trouble}”`);
      }
    });
  }
  /** The refill page, and the pages for somebody who has nothing in the pool. */
  private checkPage(t: Tab, v: View, looked: boolean) {
    const { world: w } = this;
    if (!v.address || !v.pool || !v.loose) return;
    const inside = w.inPool();
    const calm = this.settled();
    if (calm && inside > 0n && isEmpty(v)) w.fail("the page is closed for somebody who has money in the pool", `${text(inside)} shares are in it.`);
    if (!v.small.length || v.job?.what === "start") return;
    if (toFill(v) && (v.loose.shares > usdt(0.1) || (calm && inside > 0n))) w.fail("the page asks for the first deposit, and there is money already", `${text(inside)} shares are in the pool and ${text(v.loose.shares)} on their way out.`);
    for (const size of [REFILLS[0], 20] as const) {
      let page: ReturnType<typeof sayNow>;
      try {
        page = sayNow(v, { size, now: Date.now() / 1000 });
      } catch (e) {
        return w.fail("the page breaks", String(e));
      }
      const { title, text: words, next } = page;
      if (v.job) continue;
      if (!next && !/Still on its way|0xbow checks/.test(title)) w.fail("a page leads nowhere", `“${title}” has no button. ${words}`);
      if (calm && inside > ONE && /refill wallet is empty/.test(title)) w.fail("an empty pool is shown while money is in it", `The page says “${title}”, and ${text(inside)} shares are in it.`);
      if (looked && /^The payment failed/.test(title) && w.proofs.some((p) => p.landed && p.input === v.open!.input) && this.settled(20 * MINUTE) && !w.faults.index && !w.faults.nodes) w.fail("a payment was reported as failed, and it arrived", `The page still says “${title}”.`);
    }
  }

  async run(steps: readonly Step[], seed: number) {
    for (const [i, step] of steps.entries()) {
      // Every step has lots of its own. So a change in the app changes as little as possible of what comes later.
      reseed(seed * 1_000 + i);
      const t = this.tabs.length ? pick(this.tabs) : null;
      if (step in AROUND) await AROUND[step as keyof typeof AROUND](this);
      else if (t) await PERSON[step as keyof typeof PERSON](this, t, t.keeper.view());
      this.hold();
      if (this.world.wrong.length) return;
    }
    reseed(seed * 1_000 + steps.length);
    await this.settle();
    if (!this.world.wrong.length) await this.takeAllHome();
  }

  /** Everything works again, and nobody presses anything for an hour. Then the page has to be right to the last cent. */
  private async settle() {
    const { world: w } = this;
    w.tell("--- everything works again, and an hour passes");
    AROUND.heal(this);
    await pass(2 * MINUTE);
    await sleep(67 * MINUTE);
    await pass(MINUTE);
    for (const t of this.tabs) {
      t.closesIn = null;
      if (t.press) await pass(HOUR, () => !t.press);
      // The index is a little behind, and the relayer may still send something at the last moment.
      do {
        await pass(2 * MINUTE);
        await this.look(t);
        await this.look(t);
      } while (time.now - w.changed < 2 * MINUTE);
      this.compare(t);
    }
    this.hold();
  }
  private compare(t: Tab) {
    const { world: w } = this;
    const v = t.keeper.view();
    if (!v.address) return;
    const wrong = (what: string) => w.fail("the page is wrong after everything has settled", `${t.id} ${what}.${v.trouble ? ` It says “${v.trouble}”` : ""}`);
    const list = (notes: readonly { commitment: string; shares: bigint }[]) => notes.map((n) => `${n.commitment} ${n.shares}`).sort().join();
    const real = (...states: string[]) => list(w.live().filter((n) => states.includes(w.labels.get(n.label)!)));
    if (!v.pool) wrong("does not show what is in the pool");
    else if (list(v.pool.ready) !== real("approved") || list(v.pool.waiting) !== real("waiting", "asks for more") || list(v.pool.refused) !== real("refused")) wrong("shows other money in the pool than there is");
    if (v.loose?.usdt !== w.usdt.of(REFILL) || v.loose.bnb !== w.bnb.of(REFILL) || v.loose.shares !== w.loose.of(REFILL)) wrong("shows other money in the refill wallet than there is");
    if (v.payments?.length !== w.payments.length) wrong(`shows ${v.payments?.length ?? "no"} payments, and there were ${w.payments.length}`);
    if (v.sent && (w.nonce > v.sent.count || w.receipts.has(v.sent.hash))) wrong("still waits for a deposit that is not on its way any more");
    if (v.open?.outputs && w.notes.get(v.open.input)?.gone) wrong("still waits for a payment whose money has left the pool");
    if (v.job) wrong(`is still busy with ${v.job.what}`);
    if (v.trouble && v.by === "look") wrong("could not read everything");
  }

  /** The person follows the page until nothing is left, although some of the services may never answer again. */
  private async takeAllHome() {
    const { world: w } = this;
    const [index, relayer] = [chance(0.5), chance(0.5)];
    w.tell(`--- all of the money comes home${index ? ", and 0xbow's index never answers again" : ""}${relayer ? ", and the relayer never answers again" : ""}`);
    w.faults.index = index;
    if (relayer) w.faults.relayer = "is gone";
    const [device] = w.devices;
    let t = device.tabs[0];
    if (!t || chance(0.5)) {
      for (const old of device.tabs) old.close();
      t = this.open();
    }
    await pass(3 * SECOND);
    if (!device.kept()) await this.enterWords(t);
    const left = () => w.inPool() > 0n || w.usdt.of(REFILL) >= CENT || w.loose.of(REFILL) > 10n;
    const purse = () => [w.inPool(), w.usdt.of(REFILL), w.loose.of(REFILL)].join();
    /** Somebody who still wants it in private, as long as there is a way. */
    let discreet = !index && !relayer && chance(0.6);
    let [stuck, gifts, said] = [0, 0, ""];
    for (let tries = 0; tries < 24 && left(); tries++) {
      await this.look(t);
      const { keeper: k } = t;
      const v = k.view();
      // The page asks for a little BNB, and gets it.
      if (v.by === "command" && /too little BNB/.test(v.trouble ?? "") && gifts++ < 4) w.give(SAVINGS[0], REFILL, 0, 0.001);
      const before = purse();
      const most = Number(/enough for (\d+) USDT at most/.exec(said)?.[1] ?? (v.pool && v.rate ? mostHome(v.pool.ready, v.rate) : 0));
      const { open } = v;
      if (v.pool?.refused.length) await this.press(t, "exit refused", () => k.exit("refused"), { waits: true });
      else if (discreet && open?.outputs && !/Make a new small wallet|enough for \d+ USDT at most/.test(said)) await this.repeat(t, open, true);
      else if (discreet && most >= 1) await this.press(t, "home", () => k.home(HOMES[0], most, true, open), { to: HOMES[0], usdt: most, waits: true });
      else if (w.inPool() > 0n) await this.press(t, "exit all", () => k.exit("all"), { waits: true });
      else await this.press(t, "back", () => k.back(SAVINGS[0], true), { to: SAVINGS[0], waits: true });
      said = k.view().trouble ?? "";
      if (purse() !== before) {
        stuck = 0;
        continue;
      }
      if (discreet && ++stuck === 4 && w.inPool() > 0n) {
        w.fail("no way out in private, although everything works", `After four tries the page says “${said}”`);
        discreet = false;
      }
      await sleep(12 * MINUTE);
    }
    if (left()) w.fail("the money does not come out", `After 24 tries ${text(w.inPool())} shares are in the pool, and ${text(w.usdt.of(REFILL))} USDT and ${text(w.loose.of(REFILL))} shares in the refill wallet. The page says “${said}”`);
    w.tell("--- the relayer sends every proof that it has ever got once more");
    for (const p of w.proofs) if (p.held) w.pay(p);
    await pass(10 * SECOND);
    this.hold();
  }
  /** Tries the open payment once more, as the page advises. */
  async repeat(t: Tab, open: NonNullable<View["open"]>, waits?: boolean) {
    const much = Number(BigInt(open.usdt) / ONE);
    if (open.home) return this.press(t, "home", () => t.keeper.home(open.to, much, true, open), { to: open.to, usdt: much, waits });
    let to = t.device.kept()?.small.at(-1)?.at;
    if (waits && to && !same(to, open.to)) {
      void t.keeper.use((to = open.to));
      await pass(3 * SECOND);
    }
    if (to) await this.press(t, "refill", () => t.keeper.refill(much as Refill, waits, open), { to, usdt: much, waits });
  }
}

/** What the person does on an open page. */
const PERSON = {
  async enterWords(s, t, v) {
    if (!v.address) await s.enterWords(t);
  },
  async choose(_, t, v) {
    if (!v.address) return;
    // Mostly a clean one, for there is no private payment to the others.
    const at = chance(0.8) ? pick([SMALL[0], SMALL[0], SMALL[1]]) : pick(SMALL);
    t.world.tell(`${t.id} takes ${nameOf(at)}`);
    void t.keeper.use(at, chance(0.2) ? SAVINGS[0] : "").then((ok) => void (ok && t.keeper.look()));
    await pass(3 * SECOND);
  },
  start: (s, t) => s.press(t, "start", () => t.keeper.start()),
  async refill(s, t, v) {
    // The page offers none before it knows whom to pay, and what was paid already.
    if (!v.pool || !v.payments || (!v.small.length && chance(0.9))) return;
    const [much, anyway] = [pick<Refill>([20, ...REFILLS]), chance(0.25)];
    await s.press(t, "refill", () => t.keeper.refill(much, anyway, v.open), { to: t.device.kept()?.small.at(-1)?.at, usdt: much });
  },
  async again(s, t, v) {
    if (v.open) await s.repeat(t, v.open);
  },
  async home(s, t, v) {
    if (!v.pool) return;
    const most = v.rate ? mostHome(v.pool.ready, v.rate) : 30;
    const much = chance(0.4) ? most : Math.max(1, Math.floor(between(0, most)));
    const to = pick([HOMES[0], HOMES[0], HOMES[0], HOMES[1], ...SAVINGS, SMALL[1], REFILL]);
    // Nobody swears that a small wallet is none.
    const sure = to !== SMALL[1] && chance(0.5);
    if (much >= 1) await s.press(t, "home", () => t.keeper.home(to, much, sure, v.open), { to, usdt: much });
  },
  async back(s, t) {
    const to = pick([SAVINGS[0], SAVINGS[0], ...SAVINGS, HOMES[0], SMALL[0], REFILL]);
    const sure = to !== SMALL[0] && chance(0.6);
    await s.press(t, "back", () => t.keeper.back(to, sure), { to });
  },
  async exit(s, t, v) {
    const which = chance(0.5) ? "all" : "refused";
    if (which === "all" || v.pool?.refused.length) await s.press(t, `exit ${which}`, () => t.keeper.exit(which));
  },
  look: (s, t) => s.look(t),
  async other(_, t) {
    // The page draws the day of the next refill, or the person closes a message.
    if (chance(0.5)) t.keeper.hush();
    else void t.keeper.plan(seconds());
    await pass(SECOND);
  },
  async forget(_, t, v) {
    if (!v.address) return;
    let gone = false;
    void t.keeper.forget().then((ok) => (gone = ok));
    await pass(3 * SECOND);
    t.world.tell(`${t.id} ${gone ? "has forgotten the refill wallet" : "keeps the refill wallet"}`);
  },
  /** The page will be closed in the middle of whatever it does next. Often that is the worst moment, when money is just being sent. */
  closeSoon(_, t) {
    const sending = chance(0.4);
    t.closesIn = { sending, questions: sending ? 1 : 1 + Math.floor(between(0, 1) ** 1.5 * 90), heard: chance(0.6) };
  },
  /** Somebody who cannot wait ties the small wallet to the savings. */
  async payInTheOpen(_, t) {
    const at = t.device.kept()?.small.at(-1)?.at;
    if (at && chance(0.5)) t.world.give(SAVINGS[0], at, 20);
  },
} satisfies Record<string, (s: Sequence, t: Tab, v: View) => void | Promise<void>>;

/** What happens around the page. */
const AROUND = {
  async fill({ world: w }) {
    w.give(chance(0.85) ? SAVINGS[0] : SAVINGS[1], REFILL, pick([12, 13, 50, 100, 100, 250, 500, 1_000, 1_100, 2_300]), chance(0.95) ? 0.002 : 0);
    await pass(between(SECOND, 20 * SECOND));
  },
  async approve({ world: w }) {
    for (const [label, state] of w.labels) {
      if (state === "approved" || (state !== "waiting" && chance(0.7))) continue;
      w.labels.set(label, "approved");
      w.list++;
      w.tell("0xbow approves a deposit");
    }
    await pass(between(100, 70 * SECOND));
  },
  refuse({ world: w }) {
    const next = [...w.labels].find(([, state]) => state === "waiting");
    if (!next) return;
    w.labels.set(next[0], chance(0.7) ? "refused" : "asks for more");
    w.tell(`0xbow ${w.labels.get(next[0]) === "refused" ? "refuses a deposit" : "wants to know more about a deposit"}`);
  },
  takeBack({ world: w }) {
    const one = [...w.labels].find(([, state]) => state === "approved" && chance(0.5));
    if (!one) return;
    w.labels.set(one[0], "refused");
    w.list++;
    w.tell("0xbow takes an approval back");
  },
  /** Then the proofs that were made before are worth nothing. */
  approveOthers({ world: w }) {
    const approve = () => {
      w.list++;
      w.tell("0xbow approves a deposit of somebody else");
    };
    approve();
    if (chance(0.5)) later(between(SECOND, MINUTE), approve, true);
  },
  relayer({ world: w }) {
    w.faults.relayer = chance(0.2) ? "pays" : pick(BAD_HABITS);
    w.tell(`from now on the relayer ${w.faults.relayer}`);
  },
  fault({ world: { faults, tell }, world }) {
    const faultsOf: Partial<typeof FINE>[] = [
      ...[0.02, 0.1, 0.5, 1].map((nodes) => ({ nodes })), ...[3_000, 10_000].map((nodesBehind) => ({ nodesBehind })), { mempool: true }, { mempool: true }, { mempool: true },
      { index: true }, { index: true }, ...[60, 300, 800].map((indexBehind) => ({ indexBehind })), { listsUnread: true }, { listOutdated: true }, { listOutdated: true },
      { noRelayerThroughUs: true }, { partners: "some" }, { partners: "none" }, { receivers: true }, { receivers: true }, { storage: "full" }, { storage: "takes nothing longer" },
    ];
    const one = pick(faultsOf);
    Object.assign(faults, one);
    tell.call(world, `from now on there is a fault: ${JSON.stringify(one).slice(1, -1)}`);
  },
  heal({ world: w }) {
    Object.assign(w.faults, FINE);
    time.off = 0;
    w.tell("everything works again");
  },
  pause({ world: w }) {
    w.faults.paused = !w.faults.paused;
    w.tell(`the pool is ${w.faults.paused ? "paused" : "open again"}`);
  },
  /** Not in the middle of a payment, or nobody could say what should arrive. */
  loss(s) {
    if (!s.tabs.some((t) => t.press)) s.world.loss();
  },
  otherApp: ({ world: w }) => w.otherApp(),
  clock({ world: w }) {
    time.off = pick([1, -1]) * pick([1.5 * MINUTE, HOUR, DAY, 30 * DAY]);
    w.tell(`the clock of the devices is ${Math.abs(time.off) / MINUTE} minutes ${time.off > 0 ? "fast" : "slow"}`);
  },
  wait: () => pass(between(SECOND, 3 * MINUTE)),
  async sleep({ world: w }) {
    const ms = pick([MINUTE / 2, 10 * MINUTE, 12 * MINUTE, HOUR, DAY, 10 * DAY]);
    w.tell(`the devices sleep for ${ms / MINUTE} minutes`);
    await sleep(ms);
    await pass(2 * SECOND);
  },
  async reload(s) {
    const old = s.tabs.length ? pick(s.tabs) : null;
    old?.close("is loaded again");
    s.open(old?.device);
    await pass(between(100, 20 * SECOND));
  },
  async openTab(s) {
    if (s.world.devices[0].tabs.length < 3) s.open();
    await pass(between(100, 10 * SECOND));
  },
  async openDevice(s) {
    const [, second] = s.world.devices;
    if (!second.tabs.length) await s.enterWords(s.open(second));
  },
} satisfies Record<string, (s: Sequence) => void | Promise<void>>;

type Step = keyof typeof PERSON | keyof typeof AROUND;
/** How often each step comes up, next to the others. */
const OFTEN: Record<Step, number> = {
  refill: 24, again: 9, home: 11, exit: 5, back: 7, start: 9, choose: 5, look: 6, enterWords: 3, forget: 2, other: 2, closeSoon: 9, payInTheOpen: 1,
  fill: 7, approve: 9, refuse: 2, takeBack: 1, approveOthers: 4, relayer: 18, fault: 10, heal: 7, pause: 2, loss: 1, otherApp: 3, clock: 2, wait: 6, sleep: 6, reload: 5, openTab: 4, openDevice: 3,
};
/** Four kinds of sequences take turns. This is what comes up more or less often in each. */
const KINDS: readonly [string, Partial<typeof OFTEN>][] = [
  ["a little of everything", {}],
  ["many payments, several tabs and a bad relayer", { refill: 30, home: 14, again: 18, openTab: 6, relayer: 30, exit: 1, back: 2, start: 5, forget: 1, refuse: 0, takeBack: 0 }],
  ["many deposits, and approvals that come and go", { refill: 34, home: 16, start: 16, fill: 12, approve: 22, takeBack: 8, refuse: 4, approveOthers: 8, fault: 4, heal: 14, exit: 2, back: 1, forget: 0 }],
  ["many ways out, and trouble on BNB Chain", { exit: 9, back: 12, start: 16, fill: 10, approve: 12, fault: 14, pause: 5, loss: 3, otherApp: 7, clock: 5, openDevice: 4 }],
];
function draw(seed: number): Step[] {
  reseed(seed);
  const often = Object.entries({ ...OFTEN, ...KINDS[seed % KINDS.length]![1] }) as [Step, number][];
  const total = often.reduce((s, [, n]) => s + n, 0);
  const any = (): Step => {
    let at = between(0, total);
    return often.find(([, n]) => (at -= n) < 0)![0];
  };
  // Most people get as far as a first deposit before anything goes wrong. With a second one there is a choice of notes to pay from.
  const deposit: Step[] = ["fill", "start", "wait", "approve", "look"];
  const first: Step[] = ["openTab", "enterWords", "choose", ...(chance(0.85) ? deposit : []), ...(chance(0.5) ? deposit : [])];
  return [...first, ...Array.from({ length: STEPS - first.length }, any)];
}

interface Played {
  seed: number;
  counted: Record<"presses" | "payments" | "deposits" | "exits" | "closedMidway" | "lies", number>;
  wrong: World["wrong"];
  /** Everything that happened, line by line. */
  story: string[];
}
export async function play(seed: number): Promise<Played> {
  const s = new Sequence();
  await s.run(draw(seed), seed);
  for (const t of s.tabs) t.close();
  const { world: w } = s;
  return { seed, counted: { ...w.counted, presses: s.pressed.length, payments: w.payments.length, deposits: w.deposits.length, exits: w.exits.length }, wrong: w.wrong, story: w.story };
}

/** So many fit into about a minute on four cores. */
const USUAL = 600;
const USAGE = `npm run test:random                  takes one to two minutes
npm run test:random -- 5000          so many sequences
npm run test:random -- 5000 20001    so many, from this seed on
npm run test:random -- show 17       one of them, step by step`;
const explain = ({ seed, wrong }: Played) => `Seed ${seed}, ${KINDS[seed % KINDS.length]![0]}.\n${wrong.map((w) => `WRONG: ${w.what}. ${w.how}`).join("\n") || "Nothing went wrong."}`;

/** Plays all of them in a few processes. Each takes the next seed as soon as it is ready for one. */
async function playAll(many: number, first: number): Promise<Played[]> {
  const played: Played[] = [];
  let next = first;
  await Promise.all(Array.from({ length: Math.min(many, 3, Math.max(1, availableParallelism() - 1)) }, () => new Promise<void>((done, fail) => {
    const worker = fork(fileURLToPath(import.meta.url), ["worker"]);
    let seed: number;
    const go = () => (next < first + many ? worker.send((seed = next++)) : (worker.disconnect(), done()));
    worker.on("message", (one) => {
      played.push(one as Played);
      if (played.length % 100 === 0 && process.stderr.isTTY) process.stderr.write(`\r${played.length} of ${many} `);
      go();
    });
    worker.on("exit", (code) => code && fail(new Error(`Seed ${seed} broke off.`)));
    go();
  })));
  return played.sort((a, b) => a.seed - b.seed);
}

if (process.send && process.argv[2] === "worker") process.on("message", async (seed: number) => process.send!(await play(seed)));
else if (process.argv[1]?.endsWith("random.ts")) {
  const [a = String(USUAL), b = "1", more] = process.argv.slice(2);
  const show = a === "show";
  const [many, first] = [show ? 1 : Number(a), Number(b)];
  if (more !== undefined || (show && process.argv.length < 4) || !Number.isSafeInteger(many) || many < 1 || !Number.isSafeInteger(first) || first < 0) {
    console.error(USAGE);
    process.exit(2);
  }
  if (show) {
    const one = await play(first);
    console.log(`${one.story.join("\n")}\n\n${explain(one)}`);
    process.exit(one.wrong.length ? 1 : 0);
  }
  const played = await playAll(many, first).catch((e: Error) => {
    console.error(e.message);
    process.exit(1);
  });
  const count = (what: keyof Played["counted"]) => played.reduce((s, p) => s + p.counted[what], 0).toLocaleString("en-US");
  const bad = played.filter((p) => p.wrong.length);
  for (const p of bad.slice(0, 3)) console.log(`${explain(p)}\n\n${p.story.join("\n")}\n\nSee it again: npm run test:random -- show ${p.seed}\n`);
  console.log(`${played.length.toLocaleString("en-US")} random sequences, seeds ${first} to ${first + many - 1}
${count("presses")} presses of a button for money
${count("deposits")} deposits, ${count("payments")} payments out of the pool and ${count("exits")} exits in public
${count("closedMidway")} pages closed in the middle of something
${count("lies")} lies of the relayer
${bad.length ? `Something went wrong in ${bad.length}: seeds ${bad.slice(0, 20).map((p) => p.seed).join(", ")}${bad.length > 20 ? " and more" : ""}` : "nothing paid twice, nothing lost"}`);
  process.exit(bad.length ? 1 : 0);
}
