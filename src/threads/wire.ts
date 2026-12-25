/**
 * Between the page and its workers. The page only draws. Whatever takes a slow
 * phone longer than a moment runs in another thread and answers from there, so
 * nothing on the screen ever waits for it.
 */
import type { Keeper, View } from "../core/keeper.ts";
import { SILENT } from "../parts.ts";

/** A worker, the page as a worker sees it, or one end of a channel. */
export interface Port {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: "message", hear: (e: MessageEvent) => void): void;
  start?(): void;
  close?(): void;
}
/** The same functions in another thread: every answer is a promise. */
export type Far<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never };
export type FarKeeper<K extends Keeper = Keeper> = Pick<K, "view" | "watch"> & Far<Omit<K, "view" | "watch">>;

interface Call {
  call: number;
  name: string;
  args: unknown[];
}
interface Answer {
  answer: number;
  value?: unknown;
  /** One sentence. A class of errors does not survive the way. */
  error?: string;
}

/** A door is handed over and not copied. */
const doors = (l: unknown[]) => l.filter((x): x is MessagePort => x instanceof MessagePort);
const hear = (port: Port, fn: (data: any) => void) => {
  port.addEventListener("message", ({ data }) => fn(data));
  port.start?.();
};

/** Lets the other side call the functions of `target`. `say` puts what went wrong into words. */
export function serve(port: Port, target: object, say: (e: unknown) => string = (e) => (e as Error).message): void {
  const run = async ({ name, args }: Call) => {
    if (!Object.hasOwn(target, name)) throw new Error(`Nobody here knows “${name}”.`);
    return (target as Record<string, (...a: unknown[]) => unknown>)[name]!(...args);
  };
  hear(port, (data?: Call) => {
    if (!data?.call) return;
    const answer = (a: Omit<Answer, "answer">) => port.postMessage({ answer: data.call, ...a } satisfies Answer, doors([a.value]));
    run(data).then((value) => answer({ value }), (e) => answer({ error: say(e) }));
  });
}

/** The functions that are served on the other side. */
export function reach<T extends object>(port: Port): Far<T> {
  const waiting = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  let calls = 0;
  hear(port, (data?: Answer) => {
    const call = data && waiting.get(data.answer);
    if (!call) return;
    waiting.delete(data.answer);
    if (data.error === undefined) call.done(data.value);
    else call.fail(new Error(data.error));
  });
  const ask = (name: string) => (...args: unknown[]) =>
    new Promise((done, fail) => {
      waiting.set(++calls, { done, fail });
      port.postMessage({ call: calls, name, args } satisfies Call, doors(args));
    });
  // Whoever waits for this object itself must not take it for a promise.
  return new Proxy({}, { get: (_, name) => (typeof name === "string" && name !== "then" ? ask(name) : undefined) }) as Far<T>;
}

/** Shows every change of the keeper on the other side, before the answer of the command that made it. */
export function serveKeeper(port: Port, { view, watch, ...commands }: Keeper, say?: (e: unknown) => string): void {
  const show = () => port.postMessage({ view: view() }, []);
  watch(show);
  serve(port, commands, say);
  show();
}

/** Ready once the first view is here. */
export async function reachKeeper<K extends Keeper = Keeper>(port: Port): Promise<FarKeeper<K>> {
  const watchers = new Set<() => void>();
  const far = reach<Omit<K, "view" | "watch">>(port);
  let view: View | undefined;
  await new Promise<void>((ready) =>
    hear(port, (data?: { view?: View }) => {
      if (!data?.view) return;
      view = data.view;
      ready();
      for (const fn of watchers) fn();
    }),
  );
  const near: Pick<Keeper, "view" | "watch"> = {
    view: () => view!,
    watch(fn) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
  };
  // As long as the door is open, both sides keep the whole run.
  const stop = () => (far as Far<Pick<Keeper, "stop">>).stop().finally(() => port.close?.());
  return new Proxy({ ...near, stop }, { get: (own, name) => own[name as "view"] ?? far[name as keyof typeof far] }) as FarKeeper<K>;
}

/** So long nothing may be heard of a worker, or of the server. */
const PATIENCE = 20_000;
/** Whether the file of a worker that was started at `since` is here. A browser that does not tell is taken for one that still loads it. */
const loaded = (since: number) => performance.getEntriesByType("resource").some((r) => r.startTime >= since && r.name.includes("worker"));
const answers = async () => {
  try {
    return !!(await fetch(location.origin, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(PATIENCE) }));
  } catch {
    return false;
  }
};

/**
 * Starts a worker. Its first word says that it runs. A browser that is too old for
 * it does the same work in the page: slower to the hand, and just as right.
 */
export function start(make: () => Worker, here: () => Promise<(port: MessagePort) => void>): Promise<Port> {
  return new Promise((done, fail) => {
    let up = false;
    const since = performance.now();
    const inPage = (worker?: Worker) => {
      if (up) return;
      up = true;
      worker?.terminate();
      here().then((run) => {
        const { port1, port2 } = new MessageChannel();
        run(port1);
        done(port2);
      }, fail);
    };
    /** Its file may take minutes on a slow line, so that alone is no reason to give up. */
    const watch = async (worker: Worker) => {
      while (!up) {
        const mute = loaded(since);
        await new Promise((r) => setTimeout(r, PATIENCE));
        if (up) return;
        if (mute) return inPage(worker);
        if (loaded(since) || (await answers()) || up) continue;
        up = true;
        worker.terminate();
        fail(new Error(SILENT));
      }
    };
    try {
      const worker = make();
      worker.addEventListener("message", () => ((up = true), done(worker)), { once: true });
      worker.addEventListener("error", () => inPage(worker));
      void watch(worker);
    } catch {
      inPage();
    }
  });
}
