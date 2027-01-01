/** What a person reads when something goes wrong. */
import { ContractFunctionExecutionError, type Hex, createPublicClient, custom, erc20Abi, http } from "viem";
import { bsc } from "viem/chains";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Unconfirmed } from "../src/core/tx.ts";
import { OLD } from "../src/parts.ts";
import { readable } from "../src/readable.ts";

const A = "0x5555555555555555555555555555555555555555";
const DOWN = "BNB Chain did not answer. Try again in a minute.";
const REFUSED = "BNB Chain would not accept this step. Look at your balances, then try again.";
const PART = "A part of this page did not load. Check your connection and try again in a minute.";
const SERVICE = "A service did not answer. Check your connection and try again in a minute.";
const UNKNOWN = "Something went wrong. Look at your balances, then try again.";

afterEach(() => void vi.unstubAllGlobals());

/** Every way in which the app asks a node, on nodes that all answer the same. */
async function told(answer: () => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async () => answer());
  const node = http("https://node.test", { retryCount: 0 });
  // The app's own transport stands between viem and the node. See nodes.ts.
  const chain = createPublicClient({ chain: bsc, transport: custom({ request: node({}).request }, { retryCount: 0 }), batch: { multicall: true } });
  const asks = {
    read: () => chain.readContract({ address: A, abi: erc20Abi, functionName: "balanceOf", args: [A] }),
    balance: () => chain.getBalance({ address: A }),
    logs: () => chain.getLogs({ address: A }),
    simulate: () => chain.simulateContract({ address: A, abi: erc20Abi, functionName: "transfer", args: [A, 1n], account: A }),
    estimate: () => chain.estimateGas({ account: A, to: A, value: 1n }),
    send: () => chain.sendRawTransaction({ serializedTransaction: "0x02" as Hex }),
  };
  return Object.fromEntries(await Promise.all(Object.entries(asks).map(async ([name, ask]) => [name, readable(await ask().then(() => null, (e) => e))])));
}
const rpc = (code: number, message: string, data?: Hex) => () => Response.json({ jsonrpc: "2.0", id: 1, error: { code, message, data } });
const all = (text: string) => ({ read: text, balance: text, logs: text, simulate: text, estimate: text, send: text });

describe("a node that is cut off, busy or behind has refused nothing", () => {
  it.each<[string, () => Response | Promise<Response>]>([
    ["no line", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["503", () => new Response("busy", { status: 503 })],
    ["429", () => Response.json({ error: "slow down" }, { status: 429 })],
    ["limit exceeded", rpc(-32005, "limit exceeded")],
    ["too many requests, as an answer", rpc(429, "Too many requests")],
    ["header not found", rpc(-32000, "header not found")],
    ["missing trie node", rpc(-32000, "missing trie node 0c1b (path )")],
    ["internal error", rpc(-32603, "Internal error")],
    ["unavailable", rpc(-32002, "resource unavailable")],
    ["over the limit", rpc(-32016, "over rate limit")],
    ["a limit without its number", rpc(-32000, "rate limit reached")],
    ["too slow", rpc(-32000, "execution aborted (timeout = 5s)")],
  ])("%s", async (_, answer) => expect(await told(answer)).toEqual(all(DOWN)));

  it("nor when viem hides the broken line under a part of its own that did not load either", () => {
    const e = new ContractFunctionExecutionError(new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/ccip.js") as never, { abi: erc20Abi, functionName: "balanceOf", args: [A] });
    expect(readable(e)).toBe(DOWN);
  });
});

it.each<[string, () => Response]>([
  ["execution reverted", rpc(3, "execution reverted: too late", "0x")],
  ["execution reverted, in the words of an older node", rpc(-32000, "execution reverted")],
  ["execution reverted, told as an internal error", rpc(-32603, "execution reverted")],
])("a step that BNB Chain refuses is told as that: %s", async (_, answer) => expect(await told(answer)).toMatchObject({ read: REFUSED, simulate: REFUSED, estimate: REFUSED }));
it.each(["nonce too low", "replacement transaction underpriced"])("so is a payment that it will not take: %s", async (words) => expect(await told(rpc(-32000, words))).toMatchObject({ send: REFUSED, estimate: REFUSED }));

it("passes on what our own server says when it gives no more for a while", async () => {
  for (const text of ["Your network has asked BNB Chain too often today. Try again tomorrow.", "Many people have downloaded data from BNB Chain this month. Try again in 12 days."])
    for (const error of [text, { code: -32600, message: text }]) expect(await told(() => Response.json({ error }, { status: 429 }))).toEqual(all(text));
});

describe("a program's own words never reach a person", () => {
  const thrown = (f: () => unknown) => {
    try {
      return f();
    } catch (e) {
      return e;
    }
  };
  it.each<[string, unknown, string]>([
    ["a page where an answer should be, as in a hotel", thrown(() => JSON.parse("<html>")), SERVICE],
    ["an answer without anything in it", thrown(() => JSON.parse("")), SERVICE],
    ["no line", new TypeError("Failed to fetch"), SERVICE],
    ["too late", new DOMException("The operation was aborted due to timeout", "TimeoutError"), SERVICE],
    ["a part that did not come, in Chrome", new TypeError("Failed to fetch dynamically imported module: https://x.test/a.js"), PART],
    ["in Firefox", new TypeError("error loading dynamically imported module: https://x.test/a.js"), PART],
    ["in Safari", new TypeError("Importing a module script failed."), PART],
    ["a part that came empty", new SyntaxError("The requested module './day.js' does not provide an export named 'n'"), PART],
    ["something this browser does not have", thrown(() => (globalThis as any).eval("Workr")), OLD],
    ["a library", new Error("Invalid witness length"), UNKNOWN],
    ["a library with a class of its own", Object.assign(new Error("The tree is not ready."), { name: "TreeError" }), UNKNOWN],
    ["a library with a number", Object.assign(new Error("Nonsense."), { code: 7 }), UNKNOWN],
    ["nothing at all", undefined, UNKNOWN],
  ])("%s", (_, e, text) => expect(readable(e)).toBe(text));
});

describe("a browser that has WebAssembly switched off", () => {
  const off = "This browser has WebAssembly switched off, so it can neither read nor move what is in the pool. Your money has not moved. Open this page in another browser with your 12 words, or switch it on.";
  const missing = [
    new ReferenceError("WebAssembly is not defined"),
    new ReferenceError("Can't find variable: WebAssembly"),
    Object.assign(new Error("Failed to initialize Poseidon hash service: WebAssembly is not defined"), { name: "FailedToInitializePoseidon" }),
    new Error("The tree is not ready.", { cause: new ReferenceError("WebAssembly is not defined") }),
  ];
  it("is named as the reason, and the money is where it was", () => {
    vi.stubGlobal("WebAssembly", undefined);
    for (const e of missing) expect(readable(e)).toBe(off);
    expect(readable(new Error(off))).toBe(off);
    // It is not the reason for everything there.
    expect(readable(new TypeError("Failed to fetch"))).toBe(SERVICE);
    expect(readable(new Error("Invalid witness length"))).toBe(UNKNOWN);
  });
  it("is not blamed where it runs and only had too little room", () => expect(readable(new RangeError("WebAssembly.Memory(): could not allocate memory"))).toBe(UNKNOWN));
});

it("our own sentences pass as they are, also one that has come from another thread", () => {
  const own = new Unconfirmed("0x1").message;
  for (const text of [own, "“abc” is not one of the words that wallets use. Check its spelling.", DOWN, PART, SERVICE, UNKNOWN, REFUSED]) expect(readable(new Error(text))).toBe(text);
  expect(readable(new Unconfirmed("0x1"))).toBe(own);
  expect(readable(Object.assign(new Error("insufficient funds for gas * price + value"), { code: -32000 }))).toContain("too little BNB");
});

it("hears a node that did not answer through the SDK, which hands on only its words", () => {
  const wrapped = (text: string) => Object.assign(new Error(text), { name: "RegistrationCheckFailed" });
  for (const text of ["HTTP request failed.\n\nStatus: 502", "An internal error was received.", "The request took too long to respond.", "Missing or invalid parameters.\n\nDetails: missing trie node 0c1b"]) expect(readable(wrapped(text))).toBe(DOWN);
  for (const text of ["execution reverted: internal error", "no such account"]) expect(readable(wrapped(text))).toBe(UNKNOWN);
});
