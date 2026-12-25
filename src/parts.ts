/** The parts of this page that load when somebody first needs them, and why one does not. */

export const SILENT = "A service did not answer. Check your connection and try again in a minute.";
export const PART = "A part of this page did not load. Check your connection and try again in a minute.";
export const NEWER = "There is a newer version of this page.";
export const OLD = "This browser is too old for this page. Please update it.";

/** The youngest functions that the page and its workers cannot do without. Any other that is missing shows in the error. */
export const isOld = (e?: unknown) => e instanceof ReferenceError || !AbortSignal.timeout || (!!globalThis.document && !globalThis.HTMLDialogElement?.prototype.showModal);

/** A part that did not come, or came empty or cut off. Every browser has words of its own for it. */
export const isPart = (e: unknown) => (e instanceof TypeError && /module/i.test(e.message)) || (e instanceof SyntaxError && !/JSON/i.test(e.message));

/** Asks our own server why. After a release it no longer has the parts of the page before, and it gives each network so much a day. */
export async function why(e: unknown): Promise<string> {
  if (isOld(e)) return OLD;
  const get = (url: string) => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  try {
    const running = new URL(document.querySelector<HTMLScriptElement>("script[type=module]")!.src);
    const html = await (await get(running.origin)).text();
    // Whoever has to sign in to a network first gets a page of that network here.
    if (html.includes('<div id="root">') && !html.includes(running.pathname)) return NEWER;
    const part = await get(/https?:\S+/.exec((e as Error).message)?.[0] ?? running.href);
    if (!part.ok) return ((await part.json()) as { error?: string }).error ?? PART;
    void part.body?.cancel();
    return PART;
  } catch {
    return PART;
  }
}
