/** The documents point into the code by line numbers, and those move with every change. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

const files = ["README.md", ...readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
const links = files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/\[([^\]]+)\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#([^)\s]+))?\)/g)].map(([, text, to, part]) => ({ file, text: text!, to: join(dirname(file), to!), part })));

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
