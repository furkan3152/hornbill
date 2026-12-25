/**
 * Shows that the tests which guard what our own test rounds found are worth something. test/proof.json names for each
 * finding the test that came with its repair. This takes the code as it was after the round, where that test has to
 * pass, and then puts the program of before under it, where the same test has to fail. It needs this repo with its
 * whole history, and sends nothing anywhere.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface Proof {
  rounds: { round: number; before: string; after: string }[];
  findings: { round: number; kind: "money" | "privacy" | "dead end" | "wrong statement"; found: string; repair: string; file: string; test: string; fails: string }[];
}
/** A file can have two tests with the same name, in two groups. */
type Seen = Map<string, { passed: boolean; why: string }[]>;
/** The program of before can be so slow that a test of it never ends. */
const LONGEST = 600_000;

const root = fileURLToPath(new URL("..", import.meta.url));
/** What a visitor or the script of last resort runs. The tests and what they need stay as they were after the round. */
const PROGRAM = ["src", "server", "scripts", "index.html"];
const { rounds, findings } = JSON.parse(readFileSync(join(root, "test/proof.json"), "utf8")) as Proof;
const only = process.argv.slice(2).map(Number);

function unpack(commit: string, into: string, paths: string[] = []) {
  const tar = execFileSync("git", ["archive", commit, ...paths], { cwd: root, maxBuffer: 1 << 30 });
  execFileSync("tar", ["xf", "-", "-C", into], { input: tar });
}
/** Runs the named tests in a folder and says for each whether it passed, and if not, the first line of why. */
function run(at: string, wanted: Proof["findings"]): Seen {
  const names = wanted.map((f) => f.test.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const out = join(at, "seen.json");
  rmSync(out, { force: true });
  spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", ...new Set(wanted.map((f) => f.file)), "-t", `(${names.join("|")})$`, "--reporter=json", `--outputFile=${out}`], { cwd: at, timeout: LONGEST });
  if (!existsSync(out)) return new Map();
  const said = JSON.parse(readFileSync(out, "utf8")) as { testResults: { name: string; assertionResults: { title: string; status: string; failureMessages: string[] }[] }[] };
  const seen: Seen = new Map();
  for (const file of said.testResults)
    for (const t of file.assertionResults)
      if (t.status === "passed" || t.status === "failed") {
        const name = `${relative(at, file.name).replaceAll(sep, "/")} ${t.title}`;
        seen.set(name, [...(seen.get(name) ?? []), { passed: t.status === "passed", why: (t.failureMessages[0] ?? "").split("\n")[0]! }]);
      }
  return seen;
}

let [wrong, shown] = [0, 0];
for (const { round, before, after } of rounds) {
  const mine = findings.filter((f) => f.round === round);
  if (!mine.length || (only.length && !only.includes(round))) continue;
  const at = mkdtempSync(join(tmpdir(), "overcoat-proof-"));
  try {
    unpack(after, at);
    symlinkSync(join(root, "node_modules"), join(at, "node_modules"), "dir");
    if (existsSync(join(root, "public/circuits")) && !existsSync(join(at, "public/circuits"))) symlinkSync(join(root, "public/circuits"), join(at, "public/circuits"), "dir");
    const repaired = run(at, mine);
    for (const p of PROGRAM) rmSync(join(at, p), { recursive: true, force: true });
    unpack(before, at, PROGRAM);
    const broken = run(at, mine);
    console.log(`\nRound ${round}: ${before} before, ${after} after`);
    for (const f of mine) {
      const [now, then] = [repaired, broken].map((s) => s.get(`${f.file} ${f.test}`)).map((all) => all?.find((t) => !t.passed) ?? all?.[0]);
      shown++;
      const good = !!f.fails && !!now?.passed && !!then && !then.passed && then.why.includes(f.fails);
      if (!good) wrong++;
      console.log(`${good ? "  proved " : "  NOT    "} ${f.found}\n           ${f.file}: ${f.test}\n           after: ${now ? (now.passed ? "passes" : `fails, ${now.why}`) : "no such test"}. Before: ${then ? (then.passed ? "passes" : `fails, ${then.why.slice(0, 300)}`) : "no such test"}`);
    }
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}
console.log(!shown ? "There is nothing in test/proof.json for that." : wrong ? `\n${wrong} not proved.` : `\nAll ${shown} tests pass with the repair and fail without it.`);
process.exitCode = wrong || !shown ? 1 : 0;
