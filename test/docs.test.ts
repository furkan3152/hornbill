/** The documents point into the code by line numbers, and those move with every change. They also say some things twice. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import type { Proof } from "../scripts/proof.ts";

const files = ["README.md", ...readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
const text = (file: string) => readFileSync(file, "utf8");
const links = files.flatMap((file) => [...text(file).matchAll(/\[([^\]]+)\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#([^)\s]+))?\)/g)].map(([, text, to, part]) => ({ file, text: text!, to: join(dirname(file), to!), part })));

it("every link in the documents leads to a file that is there", () => {
  expect(links.length).toBeGreaterThan(50);
  expect(links.filter((l) => !existsSync(l.to))).toEqual([]);
});

it("every link to a line leads to the thing that it names, or to a test", () => {
  const lines = links.filter((l) => /^L\d+$/.test(l.part ?? ""));
  expect(lines.length).toBeGreaterThan(5);
  const wrong = lines.filter(({ text, to, part }) => {
    const line = readFileSync(to, "utf8").split("\n")[Number(part!.slice(1)) - 1] ?? "";
    const names = [...text.matchAll(/`(\w+)`/g)].map((m) => m[1]!);
    return !(names.length ? names.some((n) => line.includes(n)) : line.startsWith("it("));
  });
  expect(wrong).toEqual([]);
});

it("every command that starts with a node address also stands there in the form that PowerShell takes", () => {
  const texts = [...files, "scripts/one-step-back.ts"].map((file) => ({ file, text: readFileSync(file, "utf8").replaceAll("\\n", "\n").replaceAll('\\"', '"') }));
  const commands = texts.flatMap(({ file, text }) => [...text.matchAll(/\b([A-Z_]{4,})=(https:\S+) (npm run [\w:]+)/g)].map(([, name, url, run]) => ({ file, text, other: `$env:${name}="${url}"; ${run}` })));
  expect(commands.length).toBeGreaterThan(2);
  expect(commands.filter((c) => !c.text.includes(c.other)).map(({ file, other }) => ({ file, other }))).toEqual([]);
});

it("says of real money only what stays true, whoever tries it first", () => {
  // The one that may say so is about the script that gets the money out.
  expect(files.filter((f) => /nobody has[^.|]*real money|real money[^.|]*\| none yet/i.test(text(f)))).toEqual(["docs/recovery.md"]);
});

it("counts the 9,500 wallets as the script draws them, after the others are left out", () => {
  const script = text("scripts/one-step-back.ts");
  expect(script.indexOf("const payers = ")).toBeGreaterThan(0);
  expect(script.indexOf("const sample = [...payers.values()]")).toBeGreaterThan(script.indexOf("const payers = "));
  expect(/left out .*drew 9,500/.test(text("README.md"))).toBe(true);
});

it("says wherever it tells of the warning about the curve that it is not only about quantum computers, and that it names this pool", () => {
  const told = files.flatMap((f) => text(f).split("\n").filter((l) => l.includes("bn254-security-warning")));
  expect(told.length).toBeGreaterThan(1);
  expect(told.filter((l) => !/ordinary computers/.test(l) || !/names Privacy Pools/.test(l))).toEqual([]);
});

it("tells the same in every document: how many wait longer than a month, and why methods of the SDK are wrapped", () => {
  const [, go] = /\| One a week \| (\d+)% \|/.exec(text("docs/attack.md"))!;
  expect(text("docs/privacy.md").includes(`${Math.round((100 - Number(go)) / 10)} in 10 over all sums`)).toBe(true);
  const [why] = /for privacy, [^:.]+ list of notes/.exec(text("docs/how-it-works.md"))!;
  expect(text("README.md").includes(why!)).toBe(true);
});

it("counts the findings that `npm run proof` shows, and names every one about money", () => {
  const { findings } = JSON.parse(text("test/proof.json")) as Proof;
  const page = text("docs/testing.md");
  expect(page).toContain(`| ${findings.length} tests, each run with its repair and without it |`);
  expect(findings.filter((f) => f.kind === "money" && !page.includes(`| ${f.round} | ${f.found} | [${f.repair}](https://github.com/furkan3152/hornbill/commit/${f.repair}) |`))).toEqual([]);
});
