/**
 * Stand-ins for everybody the browser talks to, on a local fork of BNB Chain and
 * over HTTP, so the app under test is the production code. The pool's index and
 * the relayer are the live ones except where a fork cannot use them: our own
 * deposits are approved here, and the relayer's transaction is sent from its
 * account by the test. Contracts, proofs and the relayer's quotes are real, and
 * so is the code of our own server, which asks the index and the relayer
 * for the browser. Whatever each of them is told is written down in `heard`.
 */
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { numberToHex } from "viem";
import { StandIns } from "../../server/copy/stand-ins.ts";
import type { Services } from "../../src/core/record.ts";
import type { Client } from "./anvil.ts";

const circuit = (path: string) =>
  readFile(`public/circuits/${path}`).then((b) => new Uint8Array(b), (cause) => {
    throw new Error("The files for the proof are missing. Get them first: npm run circuits", { cause });
  });
export const localCircuits = {
  getWasm: (n: string) => circuit(`${n}/wasm`),
  getProvingKey: (n: string) => circuit(`${n}/zkey`),
  getVerificationKey: (n: string) => circuit(`${n}/vkey.json`),
};

const read = async (req: IncomingMessage) => {
  let body = "";
  for await (const c of req) body += c;
  return body;
};

/** Our own server, as its page would ask it. The node has no path of its own here. */
async function ourServer(req: IncomingMessage, body: string, res: ServerResponse) {
  const { api } = await import("../../server/index.ts");
  const url = `/api${req.url!.slice("/ours".length) || "/rpc"}`;
  const same = { method: req.method, url, headers: { ...req.headers, "sec-fetch-site": "same-origin" }, socket: req.socket };
  await api(url.split("?")[0]!, Object.assign(Readable.from([Buffer.from(body)]), same) as never, res);
}

export class ForkServices extends StandIns {
  /** The node that we pay for. Only its server knows this address. */
  readonly paid: string;
  /** Our own server, with its real code. */
  readonly ours: string;
  /** Any public node. */
  readonly node: string;
  /** Where a browser asks for the index and the relayer: at our server, and straight for money that goes home. */
  readonly services: Services;
  /** Asked straight, as by a program on somebody's own computer. */
  readonly direct: Services;
  /** Every question as it arrived. 0xbow hears `asp` and `relayer` from our server, and `direct` from the person's own device. */
  readonly heard = { ours: [] as string[], node: [] as string[], asp: [] as string[], relayer: [] as string[], direct: [] as string[] };
  /** Who does not answer: the relayer, or the pool's index as well. */
  down: "relayer" | "both" | null = null;
  /** What happens to a payment that is handed to the relayer: it is sent, sent without an answer, or put aside. */
  relays: "well" | "without a word" | "not at all" = "well";
  /** The pool gets a new list of approved deposits once, right before the relayer tries the next payment out, or right before it sends it. */
  newList: "before it looks" | "before it sends" | null = null;
  /** Payments put aside. */
  readonly aside: any[] = [];
  /** Changes what the relayer says. */
  lie: ((path: string, said: any) => any) | null = null;
  stop = () => {};

  private constructor(client: Client, anvil: string, base: string, forkBlock: bigint) {
    super(client, anvil, forkBlock);
    this.paid = `${base}/paid`;
    this.ours = `${base}/ours`;
    this.node = `${base}/node`;
    const relayer = `${base}/direct/relayer`;
    this.direct = { asp: `${base}/direct/asp`, relayer, home: relayer };
    this.services = { asp: `${this.ours}/asp`, relayer: `${this.ours}/relayer`, home: relayer };
  }

  static async start(client: Client, anvilPort: number, port: number) {
    const base = `http://127.0.0.1:${port}`;
    Object.assign(process.env, { BSC_RPC_URL: `${base}/paid`, ASP_URL: `${base}/asp`, RELAYER_URL: `${base}/relayer` });
    const fork = new ForkServices(client, `http://127.0.0.1:${anvilPort}`, base, await client.getBlockNumber());
    const server = createServer(async (req, res) => {
      for (const h of ["origin", "headers", "methods"]) res.setHeader(`access-control-allow-${h}`, "*");
      res.setHeader("content-type", "application/json");
      if (req.method === "OPTIONS") return res.end();
      try {
        const body = await read(req);
        const at = (Object.keys(fork.heard) as (keyof ForkServices["heard"])[]).find((who) => req.url!.startsWith(`/${who}`));
        if (at) fork.heard[at].push(`${req.url} ${body}`.toLowerCase());
        if (at === "ours") return await ourServer(req, body, res);
        const said = await fork.handle(req.url!, body);
        if (said === null) return res.writeHead(504).end("{}");
        res.end(JSON.stringify(said));
      } catch (e) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: (e as Error).message }));
      }
    });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    fork.stop = () => server.close();
    return fork;
  }

  /** Null: no answer. */
  private async handle(url: string, body: string): Promise<unknown> {
    if (url === "/paid") return this.chain(body);
    if (url.startsWith("/node")) {
      const { method, params } = JSON.parse(body);
      if (method === "eth_getLogs" && BigInt(params[0].toBlock) - BigInt(params[0].fromBlock) >= 5_000n) throw new Error("exceed maximum block range: 5000");
      return this.chain(body);
    }
    const service = url.replace(/^\/direct/, "");
    const who = service.startsWith("/relayer") ? "relayer" : "asp";
    const path = service.slice(who.length + 1);
    if (this.down === "both" || this.down === who) return null;
    if (who === "relayer") {
      if (path.endsWith("/withdrawal")) {
        const p = JSON.parse(body);
        if (this.relays === "not at all") return this.aside.push(p), null;
        const { newList } = this;
        this.newList = null;
        if (newList) await this.approve(numberToHex(BigInt(p.proof.publicSignals[0]) >> 8n));
        if (newList === "before it looks") await this.client.simulateContract(await this.relayed(p));
        const txHash = await this.relay(p);
        return this.relays === "well" ? { txHash } : null;
      }
      const said = await this.terms(path, body);
      return this.lie ? this.lie(url, said) : said;
    }
    return this.index(path);
  }
}
