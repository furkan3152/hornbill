import "./shims.ts";
import { run } from "./play.ts";
import type { Port } from "./wire.ts";

run(self as unknown as Port);
