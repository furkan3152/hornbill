/**
 * Stand-ins for the two off-chain services on a local fork: the ASP approves
 * our own deposit, and the relayer's transaction is sent by impersonation.
 * Contracts, proofs, relayer quotes and LI.FI routes are the real ones.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { RELAY_SWAP_ROUTING_ABI, HttpASPDataProvider, PoseidonHashService, RelayerInteractor, relayerInfoFromDetails, AddressSchema, type RelayerChainDetails } from "@0xbow/privacy-pools-v2-sdk";
import { LeanIMT } from "@zk-kit/lean-imt";
import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters, keccak256, numberToHex, parseAbi, parseEther, toHex } from "viem";
import { ASP_URL, CHAIN_ID, POOL, RELAYER_URL } from "../../src/core/config.ts";
import type { Client } from "./anvil.ts";

const ACCESS_ROUTER: Address = "0x40a6bC296D87f71Ab31Ca3Bfb50513441fBD5160";
const POSTMAN_ROLE: Hex = "0x67bf1f13d02b19255ab652c6b587de65b84296a60f6aee2d0db7817882a1270f";
const POSTMAN: Address = "0x00000000000000000000000000000000000a5b01";

export const localCircuits = {
  getWasm: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/wasm`)),
  getProvingKey: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/zkey`)),
  getVerificationKey: async (n: string) => new Uint8Array(await readFile(`public/circuits/${n}/vkey.json`)),
};

/** Events before the fork come from the ASP; asking the public RPC for them would fail, so log queries start at the fork. */
export function logProxy(port: number, anvilPort: number, forkBlock: bigint) {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = JSON.parse(body);
    for (const r of Array.isArray(json) ? json : [json]) {
      if (r.method !== "eth_getLogs") continue;
      const f = r.params[0];
      if (f.fromBlock?.startsWith("0x") && BigInt(f.fromBlock) <= forkBlock) f.fromBlock = numberToHex(forkBlock + 1n);
      if (f.toBlock?.startsWith("0x") && BigInt(f.toBlock) <= forkBlock) f.toBlock = numberToHex(forkBlock + 1n);
    }
    const up = await fetch(`http://127.0.0.1:${anvilPort}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    res.setHeader("content-type", "application/json");
    res.end(await up.text());
  });
  return new Promise<() => void>((resolve) => server.listen(port, "127.0.0.1", () => resolve(() => server.close())));
}

export class ForkServices {
  private approved: Hex[] = [];
  constructor(private client: Client, private details: RelayerChainDetails, private forkBlock: bigint) {}

  /** Publishes a root that contains the real set plus this label, as the ASP's postman would. */
  async approve(label: Hex) {
    const poseidon = await PoseidonHashService.create();
    this.approved.push(poseidon.hash([label]) as Hex);
    const root = this.tree(await this.leaves(), poseidon).root;
    const inner = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [POSTMAN_ROLE, 0n]));
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [POSTMAN, inner]));
    await this.client.setStorageAt({ address: ACCESS_ROUTER, index: slot, value: toHex(1, { size: 32 }) });
    await this.client.setBalance({ address: POSTMAN, value: parseEther("1") });
    await this.client.impersonateAccount({ address: POSTMAN });
    const hash = await this.client.writeContract({ account: POSTMAN, address: POOL.aspRegistry, abi: parseAbi(["function updateASPRoot(uint256,bytes)"]), functionName: "updateASPRoot", args: [root as bigint, `0x1220${"00".repeat(32)}`] });
    const r = await this.client.waitForTransactionReceipt({ hash, pollingInterval: 100 });
    if (r.status !== "success") throw new Error("updateASPRoot reverted");
    this.root = numberToHex(root);
  }

  private root?: Hex;
  private http = { get: async (url: string) => (await fetch(url)).json() } as never;
  private real = new HttpASPDataProvider({ aspUrl: ASP_URL, chainId: CHAIN_ID, entrypointAddress: POOL.entrypoint, httpClient: this.http } as never);
  private leaves = async () => [...((await this.real.getLeaves()) as Hex[]), ...this.approved];
  private tree(leaves: Hex[], p: PoseidonHashService) {
    return new LeanIMT<bigint>((a, b) => BigInt(p.hash([numberToHex(a), numberToHex(b)]) as Hex), leaves.map(BigInt));
  }

  asp() {
    const { approved, real } = this;
    const self = this;
    return new Proxy(real, {
        get(target, prop) {
          if (prop === "getLeaves") return self.leaves;
          if (prop === "getRoot") return async () => self.root ?? target.getRoot();
          // The live snapshot runs ahead of the fork; pinned, the SDK reads everything newer from the fork itself.
          if (prop === "getEventSnapshot") return async () => ({ ...(await target.getEventSnapshot()), snapshotBlockNumber: numberToHex(self.forkBlock) });
          if (prop === "getNoteEvents") return async (from: Hex, to: Hex) => ({ ...(await target.getNoteEvents(from, to)), lastSyncedBlock: numberToHex(self.forkBlock) });
          if (prop === "getLabelStatus") return async (l: Hex) => ({ status: approved.some((a) => BigInt(a) === BigInt(l)) ? "approved" : "pending" });
          const v = target[prop as keyof typeof target] as unknown;
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
  }

  relayerInteractor() {
    const { client, details } = this;
    const post = async (url: string, body: unknown) => {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return r.json();
    };
    const relayer = new RelayerInteractor({ relayers: [relayerInfoFromDetails({ url: RELAYER_URL, name: "0xbow" }, details)], addressSchema: AddressSchema, httpClient: { get: async (u: string) => (await fetch(u)).json(), post } } as never);
    relayer.relaySwap = (async (_info: unknown, p: any) => {
      const from = details.relayerAddress as Address;
      await client.impersonateAccount({ address: from });
      await client.setBalance({ address: from, value: parseEther("1") });
      const { pi_a, pi_b, pi_c } = p.proof.proof;
      const n = p.inputNullifierNumber as number;
      const m = p.outputCommitmentNumber as number;
      const sig = p.proof.publicSignals as Hex[];
      // PoolVault groups the signals as [nullifiers, commitments, then one group per remaining signal]; Groth16 on BN254 swaps each G2 pair.
      const proof = [pi_a.slice(0, 2), [[pi_b[0][1], pi_b[0][0]], [pi_b[1][1], pi_b[1][0]]], pi_c.slice(0, 2), [sig.slice(0, n), sig.slice(n, n + m), ...sig.slice(n + m).map((x) => [x])].map((g) => g.map(BigInt))];
      const hash = await client.writeContract({
        account: from,
        address: POOL.relaySwaps,
        abi: parseAbi(["function executeUnwrapped((uint256[2],uint256[2][2],uint256[2],uint256[][]),(address,bytes),(bytes32,bytes)[],address)"]),
        functionName: "executeUnwrapped",
        args: [proof as never, [POOL.relaySwaps, p.signedSwapCommitment.data], p.noteData.map((n: any) => [n.hint, n.data]), details.yield![0]!.zap as Address],
        value: (decodeAbiParameters(RELAY_SWAP_ROUTING_ABI, p.signedSwapCommitment.data)[0] as { nativeGas: bigint }).nativeGas,
        gas: 8_000_000n,
      } as never);
      return hash;
    }) as never;
    return relayer;
  }
}
