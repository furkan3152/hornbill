/** The page and its workers: the page only draws, everything else answers from another thread. */
import { afterEach, expect, test, vi } from "vitest";
import type { Keeper, View } from "../src/core/keeper.ts";
import { reach, reachKeeper, serve, serveKeeper, start } from "../src/threads/wire.ts";

const open: MessagePort[] = [];
const pair = () => {
  const { port1, port2 } = new MessageChannel();
  open.push(port1, port2);
  return [port1, port2] as const;
};
afterEach(() => open.splice(0).forEach((p) => p.close()));

test("a function on the other side answers with a promise, and big numbers arrive as they are", async () => {
  const [here, there] = pair();
  serve(there, { half: (n: bigint) => n / 2n, last: async (l: number[]) => l.at(-1) });
  const far = reach<{ half(n: bigint): bigint; last(l: number[]): Promise<number> }>(here);
  expect(await far.half(10n ** 30n)).toBe(5n * 10n ** 29n);
  expect(await far.last([1, Infinity])).toBe(Infinity);
});

test("each call gets its own answer, also when a later one is faster", async () => {
  const [here, there] = pair();
  const done: Record<string, (v: string) => void> = {};
  serve(there, { wait: (name: string) => new Promise<string>((r) => (done[name] = r)) });
  const far = reach<{ wait(name: string): Promise<string> }>(here);
  const [a, b] = [far.wait("a"), far.wait("b")];
  await vi.waitFor(() => expect(done.b).toBeDefined());
  done.b!("second");
  expect(await b).toBe("second");
  done.a!("first");
  expect(await a).toBe("first");
});

test("what goes wrong there arrives as a sentence, in the words of that side", async () => {
  const [here, there] = pair();
  const fail = () => { throw Object.assign(new Error("0xdeadbeef reverted"), { code: 3 }); };
  serve(there, { fail }, () => "BNB Chain did not answer. Try again in a minute.");
  await expect(reach<{ fail(): void }>(here).fail()).rejects.toThrow(/^BNB Chain did not answer\. Try again in a minute\.$/);
});

test("only what is served can be called", async () => {
  const [here, there] = pair();
  serve(there, { hello: () => "hello" });
  await expect(reach<{ hello(): string; toString(): string; constructor(): void }>(here).constructor()).rejects.toThrow("constructor");
});

test("a door of its own can be handed over with a call and with an answer", async () => {
  const [here, there] = pair();
  serve(there, {
    async ask(door: MessagePort) {
      open.push(door);
      const [mine, yours] = pair();
      const twice = 2 * (await reach<{ number(): number }>(door).number());
      serve(mine, { twice: () => twice });
      return yours;
    },
  });
  const [mine, yours] = pair();
  serve(mine, { number: () => 21 });
  const door = await reach<{ ask(door: MessagePort): Promise<MessagePort> }>(here).ask(yours);
  open.push(door);
  expect(await reach<{ twice(): number }>(door).twice()).toBe(42);
});

/** As much of a keeper as shows what the page sees of it. */
function keeper() {
  let view = { address: null, rate: 1n } as unknown as View;
  const watchers = new Set<() => void>();
  const patch = (p: Partial<View>) => ((view = { ...view, ...p }), watchers.forEach((f) => f()));
  const self = {
    view: () => view,
    watch: (f: () => void) => (watchers.add(f), () => void watchers.delete(f)),
    keep: (words: string) => (patch({ address: words as never }), true),
    refill: async () => (patch({ rate: 2n }), await null, patch({ trouble: "Too little is left." }), false),
    stop: () => watchers.clear(),
  };
  return { self: self as unknown as Keeper, patch, watchers };
}

test("a keeper there is watched and used from here like one that runs here", async () => {
  const [here, there] = pair();
  const k = keeper();
  serveKeeper(there, k.self);
  const far = await reachKeeper(here);
  // The first view is there before anybody can look.
  expect(far.view()).toEqual({ address: null, rate: 1n });
  expect(far.view()).toBe(far.view());
  const seen: unknown[] = [];
  const leave = far.watch(() => seen.push(far.view().trouble ?? far.view().rate));
  // What a command has changed can be seen by the time it answers.
  expect(await far.keep("0x1")).toBe(true);
  expect(far.view().address).toBe("0x1");
  expect(await far.refill(20)).toBe(false);
  expect(seen).toEqual([1n, 2n, "Too little is left."]);
  // And what changes without a command.
  k.patch({ rate: 3n });
  await vi.waitFor(() => expect(far.view().rate).toBe(3n));
  leave();
  await far.keep("0x2");
  expect(seen).toHaveLength(4);
  await far.stop();
  expect(k.watchers.size).toBe(0);
});

/** A browser's Worker, as far as `start` uses it. */
class Fake extends EventTarget {
  sent: unknown[] = [];
  gone = false;
  postMessage(m: unknown) { this.sent.push(m); }
  terminate() { this.gone = true; }
  says(type: string, data?: unknown) { this.dispatchEvent(Object.assign(new Event(type), { data })); }
}

test("work starts in a worker", async () => {
  const w = new Fake();
  const here = vi.fn();
  const port = start(() => w as unknown as Worker, here);
  w.says("message", "up");
  expect(await port).toBe(w);
  expect(here).not.toHaveBeenCalled();
});

test("where no worker starts, the same work runs on the page itself", async () => {
  const run = (port: MessagePort) => serve(port, { hello: () => "hello" });
  const broken = new Fake();
  const port = start(() => broken as unknown as Worker, async () => run);
  broken.says("error");
  expect(await reach<{ hello(): string }>(await port).hello()).toBe("hello");
  expect(broken.gone).toBe(true);
  // An old browser may refuse at once.
  const other = await start(() => { throw new TypeError("no workers"); }, async () => run);
  expect(await reach<{ hello(): string }>(other).hello()).toBe("hello");
  open.push(...([await port, other] as MessagePort[]));
});

test("a worker that has started and stumbles later is not started again", async () => {
  const w = new Fake();
  const here = vi.fn();
  const port = start(() => w as unknown as Worker, here);
  w.says("message", "up");
  await port;
  w.says("error");
  await Promise.resolve();
  expect([here.mock.calls.length, w.gone]).toEqual([0, false]);
});
