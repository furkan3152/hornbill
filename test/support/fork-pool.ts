/**
 * Stand-ins for the off-chain services on a local BNB Chain fork, served over
 * HTTP so the app under test is the production code. The ASP and the relayer are
 * the live ones except where a fork cannot use them: our own deposits are
 * approved here, and the relayer's transaction is sent by impersonating it.
 * Contracts, proofs, relayer quotes and LI.FI routes are real.
 */
import { type IncomingMessage, createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { PAYOUT_ROUTING_ABI, PoseidonHashService, RELAY_SWAP_ROUTING_ABI, type RelayerChainDetails } from "@0xbow/privacy-pools-v2-sdk";
import { LeanIMT } from "@zk-kit/lean-imt";
import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters, keccak256, numberToHex, parseAbi, parseEther, toHex } from "viem";
import { ASP_URL, CHAIN_ID, POOL, PP_USDT_ROUTER, PP_USDT_ZAP, RELAYER_URL } from "../../src/core/config.ts";
import { fetchRelayerDetails } from "../../src/core/pool.ts";
import { type Client, mined } from "./anvil.ts";

const ACCESS_ROUTER: Address = "0x40a6bC296D87f71Ab31Ca3Bfb50513441fBD5160";
const POSTMAN_ROLE: Hex = "0x67bf1f13d02b19255ab652c6b587de65b84296a60f6aee2d0db7817882a1270f";
const POSTMAN: Address = "0x00000000000000000000000000000000000a5b01";

export const localCircuits = {
  getWasm: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/wasm`)),
  getProvingKey: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/zkey`)),
  getVerificationKey: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/vkey.json`)),
};

const read = async (req: IncomingMessage) => {
  let body = "";
  for await (const c of req) body += c;
  return body;
};
const getJson = async (url: string) => (await fetch(url)).json() as Promise<any>;

export class ForkServices {
  readonly rpcUrl: string;
  readonly services: { asp: string; relayer: string };
  stop = () => {};
  private approved: bigint[] = [];

  private constructor(private client: Client, private anvil: string, base: string, private details: RelayerChainDetails, private forkBlock: bigint) {
    this.rpcUrl = `${base}/rpc`;
    this.services = { asp: `${base}/asp`, relayer: `${base}/relayer` };
  }

  static async start(client: Client, anvilPort: number, port: number) {
    const fork = new ForkServices(client, `http://127.0.0.1:${anvilPort}`, `http://127.0.0.1:${port}`, await fetchRelayerDetails(), await client.getBlockNumber());
    const server = createServer(async (req, res) => {
      for (const h of ["origin", "headers", "methods"]) res.setHeader(`access-control-allow-${h}`, "*");
      res.setHeader("content-type", "application/json");
      if (req.method === "OPTIONS") return res.end();
      try {
        res.end(JSON.stringify(await fork.handle(req.url!, await read(req))));
      } catch (e) {
        console.error(`${req.url}: ${(e as Error).message.slice(0, 800)}`);
        res.statusCode = 500;
        res.end(JSON.stringify({ error: (e as Error).message }));
      }
    });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    fork.stop = () => server.close();
    return fork;
  }

  private async handle(url: string, body: string): Promise<unknown> {
    if (url.startsWith("/rpc") || url.startsWith("/api/rpc")) return this.rpc(body);
    if (url.startsWith("/relayer/")) {
      if (url.endsWith("/relay-swap")) return { txHash: await this.relaySwap(JSON.parse(body)) };
      if (url.endsWith("/withdrawal")) return { txHash: await this.relayWithdrawal(JSON.parse(body)) };
      const r = await fetch(RELAYER_URL + url.slice("/relayer".length), body ? { method: "POST", headers: { "content-type": "application/json" }, body } : {});
      if (!r.ok) throw new Error(`relayer ${r.status}: ${await r.text()}`);
      return r.json();
    }
    const path = url.slice("/asp".length);
    const live = await getJson(ASP_URL + path);
    if (path.includes("/leaves")) return { ...live, leaves: [...live.leaves, ...this.approved.map(String)] };
    // The live index runs ahead of the fork; cut at the fork block, the SDK reads everything newer from the fork itself.
    const old = (rows: { blockNumber: string }[]) => rows.filter((r) => BigInt(r.blockNumber) <= this.forkBlock);
    if (path.includes("/event-snapshot/")) return { ...Object.fromEntries(Object.entries(live).map(([k, v]) => [k, Array.isArray(v) ? old(v) : v])), snapshotBlockNumber: String(this.forkBlock) };
    if (path.includes("/note-events")) return { ...live, events: old(live.events), lastSyncedBlock: numberToHex(this.forkBlock) };
    return live;
  }

  /**
   * The public RPC refuses log queries on old blocks. The pool's list of
   * accounts is served from the index's copy, as a node with full history would
   * from the chain; every other old query is answered as empty.
   */
  private async rpc(body: string) {
    const json = JSON.parse(body);
    if (json.method === "eth_getLogs") {
      const q = json.params[0];
      const first = this.forkBlock + 1n;
      if (q.fromBlock?.startsWith("0x") && BigInt(q.fromBlock) < first) {
        const old = q.address.toLowerCase() === POOL.keystore.toLowerCase() ? await this.oldAccounts(BigInt(q.fromBlock), q.toBlock.startsWith("0x") ? BigInt(q.toBlock) : this.forkBlock, q.topics) : [];
        if (q.toBlock.startsWith("0x") && BigInt(q.toBlock) < first) return { jsonrpc: "2.0", id: json.id, result: old };
        q.fromBlock = numberToHex(first);
        const now = await this.toAnvil(json);
        return { ...now, result: [...old, ...now.result] };
      }
    }
    return this.toAnvil(json);
  }

  private async toAnvil(json: unknown) {
    return (await fetch(this.anvil, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) })).json() as Promise<any>;
  }

  private accounts: Promise<any[]> | null = null;
  private async oldAccounts(from: bigint, to: bigint, topics: Hex[][]) {
    const inserted = keccak256(toHex("LeafInserted(uint256,uint256,uint256)"));
    if (!topics?.flat().includes(inserted)) return [];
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

  /** Approves a deposit made on the fork and publishes the new root, as the ASP's postman would. */
  async approve(label: Hex) {
    const poseidon = await PoseidonHashService.create();
    const hash = (...x: bigint[]) => BigInt(poseidon.hash(x.map((v) => numberToHex(v))) as Hex);
    this.approved.push(hash(BigInt(label)));
    const live = await getJson(`${ASP_URL}/association-set/leaves?chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`);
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
    const from = this.details.relayerAddress as Address;
    await this.client.impersonateAccount({ address: from });
    await this.client.setBalance({ address: from, value: parseEther("1") });
    return from;
  }

  private async relaySwap(p: any) {
    return this.client.writeContract({
      account: await this.relayer(),
      address: POOL.relaySwaps,
      abi: parseAbi(["function executeUnwrapped((uint256[2],uint256[2][2],uint256[2],uint256[][]),(address,bytes),(bytes32,bytes)[],address)"]),
      functionName: "executeUnwrapped",
      args: [proofArgs(p), [POOL.relaySwaps, p.signedSwapCommitment.data], p.noteData.map((x: any) => [x.hint, x.data]), PP_USDT_ZAP],
      value: (decodeAbiParameters(RELAY_SWAP_ROUTING_ABI, p.signedSwapCommitment.data)[0] as { nativeGas: bigint }).nativeGas,
      gas: 8_000_000n,
    } as never);
  }

  /** A withdrawal of yield shares: the router redeems them and pays the recipient in USDT. */
  private async relayWithdrawal(p: any) {
    if (p.processorAddress.toLowerCase() !== PP_USDT_ROUTER.toLowerCase()) throw new Error(`no such processor: ${p.processorAddress}`);
    return this.client.writeContract({
      account: await this.relayer(),
      address: PP_USDT_ROUTER,
      abi: parseAbi(["function withdrawToUnderlying((uint256[2],uint256[2][2],uint256[2],uint256[][]),(address,bytes),(bytes32,bytes)[],uint256) payable returns (uint256,uint256)"]),
      functionName: "withdrawToUnderlying",
      args: [proofArgs(p), [PP_USDT_ROUTER, p.signedFeeCommitment.data], p.noteData.map((x: any) => [x.hint, x.data]), BigInt(p.minUnderlyingOut)],
      value: (decodeAbiParameters(PAYOUT_ROUTING_ABI, p.signedFeeCommitment.data)[0] as { nativeGas: bigint }).nativeGas,
      gas: 8_000_000n,
    } as never);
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
