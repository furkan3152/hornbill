/**
 * A copy of BNB Chain has the pool's real contracts, but nobody of 0xbow stands
 * beside it. Whatever it lacks is played here: the pool's index, which knows the
 * live past and then what happens on the copy, the postman who writes the list of
 * approved deposits into the contract, and the account that the relayer sends
 * from. Contracts, proofs and the relayer's signed terms are the real ones. The
 * test network of the site and the fork tests both stand on this.
 */
import { PAYOUT_ROUTING_ABI, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { LeanIMT } from "@zk-kit/lean-imt";
import { type Address, type Hex, decodeAbiParameters, encodeAbiParameters, erc20Abi, getAbiItem, keccak256, numberToHex, parseAbi, parseEther, parseEventLogs, toHex } from "viem";
import { poolAbi } from "../../src/core/abi.ts";
import { ASP_URL, CHAIN_ID, POOL, PP_USDT_ROUTER, RELAYER_ADDRESS, RELAYER_URL } from "../../src/core/config.ts";
import { type Client, mined } from "./anvil.ts";

const ACCESS_ROUTER: Address = "0x40a6bC296D87f71Ab31Ca3Bfb50513441fBD5160";
const POSTMAN_ROLE: Hex = "0x67bf1f13d02b19255ab652c6b587de65b84296a60f6aee2d0db7817882a1270f";
const POSTMAN: Address = "0x00000000000000000000000000000000000a5b01";
/** Blocks that the index has not read yet. */
export const BEHIND = 2n;

const getJson = async (url: string) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`the live index answered ${res.status}`);
  return res.json() as Promise<any>;
};

interface Paid {
  block: bigint;
  time: bigint;
  from: Address;
  to: Address | null;
  hash: Hex;
  value: bigint;
  address: Address | null;
}

export class StandIns {
  protected client: Client;
  private anvil: string;
  /** The last block that is BNB Chain's own. */
  readonly forkBlock: bigint;
  private approved: bigint[] = [];
  constructor(client: Client, anvil: string, forkBlock: bigint) {
    [this.client, this.anvil, this.forkBlock] = [client, anvil, forkBlock];
  }

  /** Whether the live index has read as far as the copy. */
  async complete(): Promise<boolean> {
    return BigInt((await this.snapshot()).snapshotBlockNumber) >= this.forkBlock;
  }
  /** What the index says to one of its public questions. */
  async index(path: string): Promise<unknown> {
    if (path.includes("/leaves")) return this.list().then((live) => ({ ...live, leaves: [...live.leaves, ...this.approved.map(String)] }));
    if (path.includes("/event-snapshot/")) return this.snapshot();
    return getJson(ASP_URL + path);
  }
  /** The live relayer's own answer about its fee, signed by it. No payment ever goes there. */
  async terms(path: string, body: string): Promise<any> {
    if (path.endsWith("/withdrawal")) throw new Error("no payment of a copy goes to the live relayer");
    const r = await fetch(RELAYER_URL + path, { signal: AbortSignal.timeout(20_000), ...(body && { method: "POST", headers: { "content-type": "application/json" }, body }) });
    if (!r.ok) throw new Error(`relayer ${r.status}: ${await r.text()}`);
    return r.json();
  }

  private seen?: { old: Record<string, any>; upTo: bigint; more: Record<string, any[]> };
  private reading: Promise<unknown> = Promise.resolve();
  /** The index as it would stand by now: the live one cut at the block of the copy, and then what has happened here. The live one is about ten seconds behind the chain. */
  protected snapshot(): Promise<Record<string, any>> {
    const next = this.reading.then(() => this.readOn());
    this.reading = next.catch(() => {});
    return next;
  }
  private async readOn() {
    const cut = this.seen?.old ?? (await this.upToHere());
    // Right after the start the live one has not read as far as the copy yet. It is asked again then.
    if (!this.seen && BigInt(cut.snapshotBlockNumber) < this.forkBlock) return cut;
    this.seen ??= { old: cut, upTo: this.forkBlock, more: { deposits: [], transacts: [], ragequits: [], leaves: [], keystoreLeaves: [], notes: [] } };
    const { old, more } = this.seen;
    // Without the client's own memory of half a second, which would hide a block that has just been made.
    const to = (await this.client.getBlockNumber({ cacheTime: 0 })) - BEHIND;
    if (to > this.seen.upTo) {
      const found = await this.between(this.seen.upTo + 1n, to);
      for (const [kind, rows] of Object.entries(found)) more[kind]!.push(...rows);
      this.seen.upTo = to;
    }
    return { ...old, ...Object.fromEntries(Object.entries(more).map(([kind, rows]) => [kind, [...old[kind], ...rows]])), snapshotBlockNumber: String(this.seen.upTo) };
  }
  /** What the live index knew at the block of the copy. */
  private async upToHere() {
    const live = await getJson(`${ASP_URL}/${CHAIN_ID}/public/event-snapshot/payload?entrypoint=${POOL.entrypoint}`);
    return Object.fromEntries(Object.entries(live).map(([k, v]) => [k, Array.isArray(v) ? v.filter((r) => BigInt(r.blockNumber) <= this.forkBlock) : v])) as Record<string, any>;
  }
  private async between(from: bigint, to: bigint) {
    const all = await this.client.getLogs({ address: POOL.poolVault, fromBlock: from, toBlock: to });
    const logs = parseEventLogs({ abi: poolAbi, logs: all });
    const accounts = await this.client.getLogs({ address: POOL.keystore, event: parseAbi(["event LeafInserted(uint256 leaf, uint256 root, uint256 leafIndex)"])[0], fromBlock: from, toBlock: to });
    const next: Record<string, any[]> = { deposits: [], transacts: [], ragequits: [], leaves: [], keystoreLeaves: [], notes: [] };
    const at = async (l: { blockNumber: bigint; transactionHash: Hex; logIndex: number }) => ({ txHash: l.transactionHash, logIndex: l.logIndex, blockNumber: String(l.blockNumber), blockTimestamp: new Date(Number((await this.client.getBlock({ blockNumber: l.blockNumber })).timestamp) * 1000).toISOString() });
    for (const l of logs) {
      const row = { ...(await at(l)), asset: l.args.asset.toLowerCase() };
      if (l.eventName === "Deposited") {
        const { from: depositAddress } = await this.client.getTransaction({ hash: l.transactionHash });
        next.deposits!.push({ ...row, depositAddress, outputCommitment: String(l.args.outputCommitment), depositedValue: String(l.args.depositedValue), fee: "0" });
      }
      if (l.eventName === "Transacted") {
        next.transacts!.push({ ...row, outputCommitments: l.args.outputCommitments.map(String), nullifierHashes: l.args.nullifierHashes.map(String), caller: l.args.caller.toLowerCase(), withdrawnValue: String(l.args.withdrawnValue), relayFee: "0", encryptedPayload: null });
      }
      if (l.eventName === "Ragequit") next.ragequits!.push({ ...row, ragequitter: l.args.ragequitter.toLowerCase(), withdrawnValue: String(l.args.value), commitment: String(l.args.commitment), nullifierHash: String(l.args.nullifierHash), label: String(l.args.label) });
    }
    for (const l of parseEventLogs({ abi: parseAbi(["event LeavesInserted(uint256[] newLeaves, uint256 root, uint256 startIndex)"]), logs: all })) {
      const row = { ...(await at(l)), root: String(l.args.root), eventType: "inserted" };
      l.args.newLeaves.forEach((leaf, i) => next.leaves!.push({ ...row, leaf: String(leaf), leafIndex: String(Number(l.args.startIndex) + i) }));
    }
    for (const l of parseEventLogs({ abi: parseAbi(["event Note(bytes32 indexed hint, bytes data)"]), logs: all })) {
      next.notes!.push({ ...(await at(l)), hint: l.args.hint, ephemeralPubKey: l.args.data.slice(0, 66), encryptedPayload: `0x${l.args.data.slice(66)}` });
    }
    for (const l of accounts) next.keystoreLeaves!.push({ ...(await at(l)), leaf: String(l.args.leaf), leafIndex: String(l.args.leafIndex), root: String(l.args.root), eventType: "leaf_inserted" });
    return next;
  }

  /** BNB Chain as a node with full history would show it, for one question or several. */
  async chain(body: string) {
    const json = JSON.parse(body);
    return Array.isArray(json) ? Promise.all(json.map((j) => this.answer(j))) : this.answer(json);
  }
  /**
   * The public nodes behind the copy refuse log queries on old blocks. The pool's
   * list of accounts is served from the index's copy; every other old query is
   * answered as empty.
   */
  private async answer(json: any) {
    const says = (result: unknown) => ({ jsonrpc: "2.0", id: json.id, result });
    // A local chain asks for 1 gwei more than BNB Chain does.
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

  private payments: Paid[] = [];
  private countedTo: bigint | null = null;
  private counting: Promise<unknown> = Promise.resolve();
  /** Every payment on the copy, read once. */
  private async allPaid() {
    const from = (this.countedTo ?? this.forkBlock) + 1n;
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    if (head < from) return;
    const found: Paid[] = [];
    const times = new Map<bigint, bigint>();
    for (let n = from; n <= head; n++) {
      const b = await this.client.getBlock({ blockNumber: n, includeTransactions: true });
      times.set(n, b.timestamp);
      for (const t of b.transactions) if (t.value > 0n) found.push({ block: n, time: b.timestamp, from: t.from, to: t.to, hash: t.hash, value: t.value, address: null });
    }
    const logs = await this.client.getLogs({ event: getAbiItem({ abi: erc20Abi, name: "Transfer" }), fromBlock: from, toBlock: head });
    // Another contract may use the name for something else.
    for (const l of logs) if (l.args.from && l.args.to) found.push({ block: l.blockNumber, time: times.get(l.blockNumber)!, from: l.args.from, to: l.args.to, hash: l.transactionHash, value: l.args.value ?? 0n, address: l.address });
    this.payments.push(...found);
    this.countedTo = head;
  }
  /** The paid node's index of payments, for the ones made on the copy. */
  private async transfers({ toAddress, fromAddress }: { toAddress?: Address; fromAddress?: Address }) {
    const read = this.counting.then(() => this.allPaid());
    this.counting = read.catch(() => {});
    await read;
    const is = (a: string | null, b?: string) => b === undefined || a?.toLowerCase() === b.toLowerCase();
    return this.payments
      .filter((r) => is(r.from, fromAddress) && is(r.to, toAddress))
      .sort((a, b) => Number(b.block - a.block))
      .map((r) => ({ from: r.from.toLowerCase(), to: r.to?.toLowerCase(), hash: r.hash, category: r.address ? "erc20" : "external", metadata: { blockTimestamp: new Date(Number(r.time) * 1000).toISOString() }, rawContract: { value: numberToHex(r.value), address: r.address?.toLowerCase() ?? null } }));
  }

  async toAnvil(json: unknown) {
    return (await fetch(this.anvil, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) })).json() as Promise<any>;
  }

  private async oldAccounts(from: bigint, to: bigint, topics: Hex[][]) {
    const inserted = keccak256(toHex("LeafInserted(uint256,uint256,uint256)"));
    if (topics?.length && !topics.flat().includes(inserted)) return [];
    const known = (await this.snapshot()).keystoreLeaves as any[];
    const rows = known.filter((r) => BigInt(r.blockNumber) >= from && BigInt(r.blockNumber) <= to && BigInt(r.blockNumber) <= this.forkBlock);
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
  /** 0xbow's list of approved deposits, as it was when it was first asked for. The real one goes on growing, and the contract on the copy does not hear of that. */
  private list() {
    this.live ??= getJson(`${ASP_URL}/association-set/leaves?chainId=${CHAIN_ID}&entrypoint=${POOL.entrypoint}`).catch((e) => ((this.live = undefined), Promise.reject(e)));
    return this.live!;
  }

  /** Approves a deposit made on the copy and publishes the new root, as the ASP's postman would. */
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
  /** The same, tried out first, as the live relayer does: one that would fail is turned away. */
  async pay(p: any): Promise<Hex> {
    const call = await this.relayed(p);
    await this.client.simulateContract(call);
    const hash = await this.client.writeContract(call);
    if ((await mined(this.client, hash)).status !== "success") throw new Error("the payment reverted");
    return hash;
  }
  protected async relayed(p: any) {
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
