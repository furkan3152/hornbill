/** What the pool's SDK expects from Node. The bundler's plugin gives it to the page only, so a worker loads this before anything else. */
import { Buffer } from "buffer";
import process from "process";

Object.assign(globalThis, { Buffer, process, global: globalThis });
