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
import { PAYOUT_ROUTING_ABI, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { LeanIMT } from "@zk-kit/lean-imt";
import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters, erc20Abi, getAbiItem, keccak256, numberToHex, parseAbi, parseEther, parseEventLogs, toHex } from "viem";
import { poolAbi } from "../../src/core/abi.ts";
import { ASP_URL, CHAIN_ID, POOL, PP_USDT_ROUTER, RELAYER_ADDRESS, RELAYER_URL } from "../../src/core/config.ts";
import type { Services } from "../../src/core/record.ts";
import { type Client, mined } from "./anvil.ts";

const ACCESS_ROUTER: Address = "0x40a6bC296D87f71Ab31Ca3Bfb50513441fBD5160";
const POSTMAN_ROLE: Hex = "0x67bf1f13d02b19255ab652c6b587de65b84296a60f6aee2d0db7817882a1270f";
const POSTMAN: Address = "0x00000000000000000000000000000000000a5b01";
/** Blocks that the index has not read yet. */
const BEHIND = 2n;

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
const getJson = async (url: string) => (await fetch(url)).json() as Promise<any>;

/** Our own server, as its page would ask it. The node has no path of its own here. */
async function ourServer(req: IncomingMessage, body: string, res: ServerResponse) {
  const { api } = await import("../../server/index.ts");
  const url = `/api${req.url!.slice("/ours".length) || "/rpc"}`;
  const same = { method: req.method, url, headers: { ...req.headers, "sec-fetch-site": "same-origin" }, socket: req.socket };
  await api(url.split("?")[0]!, Object.assign(Readable.from([Buffer.from(body)]), same) as never, res);
}

export class ForkServices {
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
  private approved: bigint[] = [];
  private client: Client;
  private anvil: string;
  private forkBlock: bigint;

  private constructor(client: Client, anvil: string, base: string, forkBlock: bigint) {
    [this.client, this.anvil, this.forkBlock] = [client, anvil, forkBlock];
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
      const r = await fetch(RELAYER_URL + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body } : {});
      if (!r.ok) throw new Error(`relayer ${r.status}: ${await r.text()}`);
      const said = await r.json();
      return this.lie ? this.lie(url, said) : said;
    }
    if (path.includes("/leaves")) return this.list().then((live) => ({ ...live, leaves: [...live.leaves, ...this.approved.map(String)] }));
    const live = await getJson(ASP_URL + path);
    // The live index runs ahead of the fork, so it is cut at the fork block. What happened on the fork itself follows.
    const old = (rows: { blockNumber: string }[]) => rows.filter((r) => BigInt(r.blockNumber) <= this.forkBlock);
    if (path.includes("/event-snapshot/")) return this.snapshot(Object.fromEntries(Object.entries(live).map(([k, v]) => [k, Array.isArray(v) ? old(v) : v])));
    return live;
  }

  /** The index as it would stand by now. The live one is about ten seconds behind the chain. */
  private async snapshot(old: Record<string, any>) {
    const from = this.forkBlock + 1n;
    // Without the client's own memory of half a second, which would hide a block that has just been made.
    const to = (await this.client.getBlockNumber({ cacheTime: 0 })) - BEHIND;
    if (to < from) return { ...old, snapshotBlockNumber: String(this.forkBlock) };
    const all = await this.client.getLogs({ address: POOL.poolVault, fromBlock: from, toBlock: to });
    const logs = parseEventLogs({ abi: poolAbi, logs: all });
    const accounts = await this.client.getLogs({ address: POOL.keystore, event: parseAbi(["event LeafInserted(uint256 leaf, uint256 root, uint256 leafIndex)"])[0], fromBlock: from, toBlock: to });
    const next = { ...old, deposits: [...old.deposits], transacts: [...old.transacts], ragequits: [...old.ragequits], leaves: [...old.leaves], keystoreLeaves: [...old.keystoreLeaves], notes: [...old.notes] };
    const at = async (l: { blockNumber: bigint; transactionHash: Hex; logIndex: number }) => ({ txHash: l.transactionHash, logIndex: l.logIndex, blockNumber: String(l.blockNumber), blockTimestamp: new Date(Number((await this.client.getBlock({ blockNumber: l.blockNumber })).timestamp) * 1000).toISOString() });
    for (const l of logs) {
      const row = { ...(await at(l)), asset: l.args.asset.toLowerCase() };
      if (l.eventName === "Deposited") {
        const { from: depositAddress } = await this.client.getTransaction({ hash: l.transactionHash });
        next.deposits.push({ ...row, depositAddress, outputCommitment: String(l.args.outputCommitment), depositedValue: String(l.args.depositedValue), fee: "0" });
      }
      if (l.eventName === "Transacted") {
        next.transacts.push({ ...row, outputCommitments: l.args.outputCommitments.map(String), nullifierHashes: l.args.nullifierHashes.map(String), caller: l.args.caller.toLowerCase(), withdrawnValue: String(l.args.withdrawnValue), relayFee: "0", encryptedPayload: null });
      }
      if (l.eventName === "Ragequit") next.ragequits.push({ ...row, ragequitter: l.args.ragequitter.toLowerCase(), withdrawnValue: String(l.args.value), commitment: String(l.args.commitment), nullifierHash: String(l.args.nullifierHash), label: String(l.args.label) });
    }
    for (const l of parseEventLogs({ abi: parseAbi(["event LeavesInserted(uint256[] newLeaves, uint256 root, uint256 startIndex)"]), logs: all })) {
      const row = { ...(await at(l)), root: String(l.args.root), eventType: "inserted" };
      l.args.newLeaves.forEach((leaf, i) => next.leaves.push({ ...row, leaf: String(leaf), leafIndex: String(Number(l.args.startIndex) + i) }));
    }
    for (const l of parseEventLogs({ abi: parseAbi(["event Note(bytes32 indexed hint, bytes data)"]), logs: all })) {
      next.notes.push({ ...(await at(l)), hint: l.args.hint, ephemeralPubKey: l.args.data.slice(0, 66), encryptedPayload: `0x${l.args.data.slice(66)}` });
    }
    for (const l of accounts) next.keystoreLeaves.push({ ...(await at(l)), leaf: String(l.args.leaf), leafIndex: String(l.args.leafIndex), root: String(l.args.root), eventType: "leaf_inserted" });
    return { ...next, snapshotBlockNumber: String(to) };
  }

  /** BNB Chain as a node with full history would show it, for one question or several. */
  private async chain(body: string) {
    const json = JSON.parse(body);
    return Array.isArray(json) ? Promise.all(json.map((j) => this.answer(j))) : this.answer(json);
  }
  /**
   * The public nodes behind the fork refuse log queries on old blocks. The pool's
   * list of accounts is served from the index's copy; every other old query is
   * answered as empty.
   */
  private async answer(json: any) {
    const says = (result: unknown) => ({ jsonrpc: "2.0", id: json.id, result });
    // A local fork asks for 1 gwei more than BNB Chain does.
    if (json.method === "eth_gasPrice") return says(numberToHex(50_000_000n));
    if (json.method === "alchemy_getAssetTransfers") return says({ transfers: await this.transfers(json.params[0]) });
    if (json.method === "eth_getLogs") {
      const q = json.params[0];
      const first = this.forkBlock + 1n;
      if (q.fromBlock?.startsWith("0x") && BigInt(q.fromBlock) < first) {
        const old = q.address.toLowerCase() === POOL.keystore.toLowerCase() ? await this.oldAccounts(BigInt(q.fromBlock), q.toBlock.startsWith("0x") ? BigInt(q.toBlock) : this.forkBlock, q.topics) : [];
        if (q.toBlock.startsWith("0x") && BigInt(q.toBlock) < first) return says(old);
        q.fromBlock = numberToHex(first);
        const now = await this.toAnvil(json);
        return { ...now, result: [...old, ...now.result] };
      }
    }
    return this.toAnvil(json);
  }

  /** The paid node's index of payments, for the ones made on the fork. */
  private async transfers({ toAddress, fromAddress }: { toAddress?: Address; fromAddress?: Address }) {
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    const rows: { block: bigint; from: Address; to: Address | null; hash: Hex; value: bigint; address: Address | null }[] = [];
    const logs = await this.client.getLogs({ event: getAbiItem({ abi: erc20Abi, name: "Transfer" }), args: { from: fromAddress, to: toAddress }, fromBlock: this.forkBlock + 1n, toBlock: head });
    for (const l of logs) rows.push({ block: l.blockNumber, from: l.args.from!, to: l.args.to!, hash: l.transactionHash, value: l.args.value ?? 0n, address: l.address });
    const is = (a: string | null, b?: string) => b === undefined || a?.toLowerCase() === b.toLowerCase();
    const times = new Map<bigint, bigint>();
    for (let n = this.forkBlock + 1n; n <= head; n++) {
      const b = await this.client.getBlock({ blockNumber: n, includeTransactions: true });
      times.set(n, b.timestamp);
      for (const t of b.transactions) if (t.value > 0n && is(t.from, fromAddress) && is(t.to, toAddress)) rows.push({ block: n, from: t.from, to: t.to, hash: t.hash, value: t.value, address: null });
    }
    return rows
      .sort((a, b) => Number(b.block - a.block))
      .map((r) => ({ from: r.from.toLowerCase(), to: r.to?.toLowerCase(), hash: r.hash, category: r.address ? "erc20" : "external", metadata: { blockTimestamp: new Date(Number(times.get(r.block)) * 1000).toISOString() }, rawContract: { value: numberToHex(r.value), address: r.address?.toLowerCase() ?? null } }));
  }

  private async toAnvil(json: unknown) {
    return (await fetch(this.anvil, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) })).json() as Promise<any>;
  }

  private accounts: Promise<any[]> | null = null;
  private async oldAccounts(from: bigint, to: bigint, topics: Hex[][]) {
    const inserted = keccak256(toHex("LeafInserted(uint256,uint256,uint256)"));
    if (topics?.length && !topics.flat().includes(inserted)) return [];
    this.accounts ??= getJson(`${ASP_URL}/${CHAIN_ID}/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}`).then((s) => s.keystoreLeaves);
    const rows = (await this.accounts).filter((r) => BigInt(r.blockNumber) >= from && BigInt(r.blockNumber) <= to && BigInt(r.blockNumber) <= this.forkBlock);
    return rows.map((r, i) => ({
      address: POOL.keystore,
      topics: [inserted],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [BigInt(r.leaf), BigInt(r.root), BigInt(r.leafIndex)]),
      blockNumber: numberToHex(BigInt(r.blockNumber)),
      blockHash: keccak256(numberToHex(BigInt(r.blockNumber))),
      transactionHash: keccak256(numberToHex(BigInt(r.leaf))),
      transactionIndex: "0x0",
      logIndex: numberToHex(i),
      removed: false,
    }));
  }

  /** Lets the index read everything that happened until now, and our server forget what the index said before. On the live chain that takes about ten seconds. */
  async settle() {
    await this.client.mine({ blocks: Number(BEHIND) });
    await new Promise((r) => setTimeout(r, 6_000));
  }

  private live?: Promise<{ leaves: string[] }>;
  /** 0xbow's list of approved deposits, as it was when it was first asked for. The real one grows while a test runs, and the fork's contract does not hear of that. */
  private list() {
    this.live ??= getJson(`${ASP_URL}/association-set/leaves?chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`).catch((e) => ((this.live = undefined), Promise.reject(e)));
    return this.live!;
  }

  /** Approves a deposit made on the fork and publishes the new root, as the ASP's postman would. */
  async approve(label: Hex) {
    await this.settle();
    const poseidon = await PoseidonHashService.create();
    const hash = (...x: bigint[]) => BigInt(poseidon.hash(x.map((v) => numberToHex(v))) as Hex);
    this.approved.push(hash(BigInt(label)));
    const live = await this.list();
    const { root } = new LeanIMT<bigint>(hash, [...live.leaves.map(BigInt), ...this.approved]);
    const inner = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [POSTMAN_ROLE, 0n]));
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [POSTMAN, inner]));
    await this.client.setStorageAt({ address: ACCESS_ROUTER, index: slot, value: toHex(1, { size: 32 }) });
    await this.client.setBalance({ address: POSTMAN, value: parseEther("1") });
    await this.client.impersonateAccount({ address: POSTMAN });
    const tx = await this.client.writeContract({ account: POSTMAN, address: POOL.aspRegistry, abi: parseAbi(["function updateASPRoot(uint256,bytes)"]), functionName: "updateASPRoot", args: [root, `0x1220${"00".repeat(32)}`] });
    const r = await mined(this.client, tx);
    if (r.status !== "success") throw new Error("updateASPRoot reverted");
  }

  /** The relayer's own account, which sends what it relays. */
  private async relayer(): Promise<Address> {
    await this.client.impersonateAccount({ address: RELAYER_ADDRESS });
    await this.client.setBalance({ address: RELAYER_ADDRESS, value: parseEther("1") });
    return RELAYER_ADDRESS;
  }

  /** A withdrawal of yield shares: the router redeems them and pays the recipient in USDT. */
  async relay(p: any): Promise<Hex> {
    return this.client.writeContract(await this.relayed(p));
  }
  private async relayed(p: any) {
    if (p.processorAddress.toLowerCase() !== PP_USDT_ROUTER.toLowerCase()) throw new Error(`no such processor: ${p.processorAddress}`);
    return {
      account: await this.relayer(),
      address: PP_USDT_ROUTER,
      abi: parseAbi(["function withdrawToUnderlying((uint256[2],uint256[2][2],uint256[2],uint256[][]),(address,bytes),(bytes32,bytes)[],uint256) payable returns (uint256,uint256)"]),
      functionName: "withdrawToUnderlying",
      args: [proofArgs(p), [PP_USDT_ROUTER, p.signedFeeCommitment.data], p.noteData.map((x: any) => [x.hint, x.data]), BigInt(p.minUnderlyingOut)],
      value: (decodeAbiParameters(PAYOUT_ROUTING_ABI, p.signedFeeCommitment.data)[0] as { nativeGas: bigint }).nativeGas,
      gas: 8_000_000n,
    } as never;
  }
}

/** PoolVault groups the signals as [nullifiers, commitments, then one group per remaining signal]; Groth16 on BN254 swaps each G2 pair. */
function proofArgs(p: any) {
  const { pi_a, pi_b, pi_c, publicSignals: sig } = p.proof;
  const n = p.inputNullifierNumber as number;
  const m = p.outputCommitmentNumber as number;
  const ints = (l: Hex[]) => l.map(BigInt);
  return [ints(pi_a.slice(0, 2)), [ints([pi_b[0][1], pi_b[0][0]]), ints([pi_b[1][1], pi_b[1][0]])], ints(pi_c.slice(0, 2)), [sig.slice(0, n), sig.slice(n, n + m), ...sig.slice(n + m).map((x: Hex) => [x])].map(ints)];
}
