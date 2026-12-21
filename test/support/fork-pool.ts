/**
 * Stand-ins for the off-chain services on a local BNB Chain fork, served over
 * HTTP so the app under test is the production code. The ASP and the relayer are
 * the live ones except where a fork cannot use them: our own deposits are
 * approved here, and the relayer's transaction is sent by impersonating it.
 * Contracts, proofs, relayer quotes and LI.FI routes are real.
 */
import { type IncomingMessage, createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { PoseidonHashService, RELAY_SWAP_ROUTING_ABI, type RelayerChainDetails } from "@0xbow/privacy-pools-v2-sdk";
import { LeanIMT } from "@zk-kit/lean-imt";
import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters, keccak256, numberToHex, parseAbi, parseEther, toHex } from "viem";
import { ASP_URL, CHAIN_ID, POOL, RELAYER_URL } from "../../src/core/config.ts";
import { fetchRelayerDetails } from "../../src/core/pool.ts";
import type { Client } from "./anvil.ts";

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
    if (url.startsWith("/rpc")) return this.rpc(body);
    if (url.startsWith("/relayer/")) {
      if (url.endsWith("/relay-swap")) return { txHash: await this.relaySwap(JSON.parse(body)) };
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

  /** The public RPC refuses log queries on old blocks, and the app has no need of them. */
  private async rpc(body: string) {
    const json = JSON.parse(body);
    const first = this.forkBlock + 1n;
    for (const r of Array.isArray(json) ? json : [json]) {
      if (r.method !== "eth_getLogs") continue;
      for (const k of ["fromBlock", "toBlock"]) if (r.params[0][k]?.startsWith("0x") && BigInt(r.params[0][k]) < first) r.params[0][k] = numberToHex(first);
    }
    const res = await fetch(this.anvil, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    return res.json();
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
    const r = await this.client.waitForTransactionReceipt({ hash: tx, pollingInterval: 100 });
    if (r.status !== "success") throw new Error("updateASPRoot reverted");
  }

  private async relaySwap(p: any) {
    const from = this.details.relayerAddress as Address;
    await this.client.impersonateAccount({ address: from });
    await this.client.setBalance({ address: from, value: parseEther("1") });
    const { pi_a, pi_b, pi_c, publicSignals: sig } = p.proof;
    const n = p.inputNullifierNumber as number;
    const m = p.outputCommitmentNumber as number;
    // PoolVault groups the signals as [nullifiers, commitments, then one group per remaining signal]; Groth16 on BN254 swaps each G2 pair.
    const proof = [pi_a.slice(0, 2), [[pi_b[0][1], pi_b[0][0]], [pi_b[1][1], pi_b[1][0]]], pi_c.slice(0, 2), [sig.slice(0, n), sig.slice(n, n + m), ...sig.slice(n + m).map((x: Hex) => [x])].map((g) => g.map(BigInt))];
    return this.client.writeContract({
      account: from,
      address: POOL.relaySwaps,
      abi: parseAbi(["function executeUnwrapped((uint256[2],uint256[2][2],uint256[2],uint256[][]),(address,bytes),(bytes32,bytes)[],address)"]),
      functionName: "executeUnwrapped",
      args: [proof as never, [POOL.relaySwaps, p.signedSwapCommitment.data], p.noteData.map((x: any) => [x.hint, x.data]), this.details.yield![0]!.zap as Address],
      value: (decodeAbiParameters(RELAY_SWAP_ROUTING_ABI, p.signedSwapCommitment.data)[0] as { nativeGas: bigint }).nativeGas,
      gas: 8_000_000n,
    } as never);
  }
}
