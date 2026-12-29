/** What somebody tells us about the app: what is written down, and what never is. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { secret } from "../src/secret.ts";

const WORDS = "legal winner thank year wave sausage worth useful legal winner thank yellow";
let lines: string[];
let POST: (r: Request) => Promise<Response>;
beforeEach(async () => {
  lines = [];
  vi.resetModules();
  vi.spyOn(console, "log").mockImplementation((l) => void lines.push(String(l)));
  ({ POST } = await import("../server/feedback.ts"));
});
afterEach(() => void vi.restoreAllMocks());
const send = (body: unknown, who = "1.2.3.4") => POST(new Request("http://localhost/api/feedback", { method: "POST", headers: { "x-client-ip": who }, body: typeof body === "string" ? body : JSON.stringify(body) }));

it("writes one line with the answers and nothing about who sent them", async () => {
  expect((await send({ clear: "yes", use: "maybe", text: "Nice.\nWhat is a pool?", play: true, name: "me" })).status).toBe(200);
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toMatch(/\n|1\.2\.3\.4|name/);
  expect(JSON.parse(lines[0]!.replace(/^feedback /, ""))).toEqual({ clear: "yes", use: "maybe", play: true, test: false, text: "Nice. What is a pool?" });
});

it("leaves out addresses, transactions and mail addresses", async () => {
  await send({ clear: "no", use: "no", text: `I sent 0x${"ab".repeat(20)} and ${"cd".repeat(32)}, write to me@example.org`, play: false });
  expect(lines[0]).toContain("I sent […] and […], write to […]");
});

it.each([WORDS, WORDS.toUpperCase().replaceAll(" ", ", "), `my words are\n${WORDS.split(" ").map((w, i) => `${i + 1}. ${w}`).join("\n")}`])("refuses the words of a wallet and writes nothing", async (text) => {
  expect(secret(text)).toBe(true);
  const r = await send({ clear: "yes", use: "yes", text });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/words of a wallet/);
  expect(lines).toEqual([]);
});

it("takes an ordinary sentence for what it is", () => {
  expect(secret("I like this one, but the step where you wait for the pool to say yes will take too long and I did not know what to do next")).toBe(false);
});

it.each(["", "[]", "null", { clear: "yes" }, { clear: "yes", use: "often" }, { clear: "yes", use: "no", text: 5 }, { clear: "yes", use: "no", text: "a".repeat(1001) }])("refuses anything else", async (body) => {
  expect((await send(body)).status).toBe(400);
  expect(lines).toEqual([]);
});

it("takes a few from one visitor, and goes on listening to others", async () => {
  const one = { clear: "yes", use: "yes", text: "" };
  for (let i = 0; i < 5; i++) expect((await send(one)).status).toBe(200);
  expect((await send(one)).status).toBe(429);
  expect((await send(one, "5.6.7.8")).status).toBe(200);
});
