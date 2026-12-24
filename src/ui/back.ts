import { useEffect, useRef } from "react";

/** What the back button closes. Without `close` it stays open: something is running. */
export interface Level {
  close?: () => void;
}
interface Window {
  history: Pick<History, "state" | "pushState" | "go">;
  /** Hears the back button. */
  hear(pop: () => void): void;
  /** Once everything that opens or closes now has done so. */
  later(f: () => void): void;
}
/**
 * The back button of a phone closes what is open, the last thing first, instead of
 * leaving the page. For that the browser's history gets one entry for each of them.
 */
export function levels({ history, hear, later }: Window) {
  const open: Level[] = [];
  let [soon, going] = [false, false];
  const deep = () => Number((history.state as { level?: number } | null)?.level ?? 0);
  const settle = () => {
    soon = false;
    if (going) return;
    for (let n = deep() + 1; n <= open.length; n++) history.pushState({ level: n }, "");
    if (deep() <= open.length) return;
    going = true;
    history.go(open.length - deep());
  };
  const change = () => {
    if (!soon) later(settle);
    soon = true;
  };
  hear(() => {
    if (!going && deep() < open.length) open.at(-1)!.close?.();
    going = false;
    change();
  });
  return (level: Level) => {
    open.push(level);
    change();
    return () => {
      open.splice(open.indexOf(level), 1);
      change();
    };
  };
}

const enter = globalThis.document && levels({ history, hear: (pop) => addEventListener("popstate", pop), later: (f) => setTimeout(f) });
/** For whatever lies over the page. */
export function useBack(close?: () => void) {
  const level = useRef<Level>({});
  level.current.close = close;
  useEffect(() => enter?.(level.current), []);
}
