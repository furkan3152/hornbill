import "./shims.ts";
import { run } from "./real.ts";
import type { Port } from "./wire.ts";

// A proof is made by several workers at once, which this one starts. A browser where it cannot leaves all of it to the page.
if (typeof Worker === "undefined") throw new Error("No workers in here.");
run(self as unknown as Port);
