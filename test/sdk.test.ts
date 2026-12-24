/**
 * What we ran into in SDK 1.1.0, shown on the package as it is on npm: a session from
 * its own builder, with a made-up node and index, and one note that is really sealed.
 * `corrected` in src/core/pool.ts works around both. If a newer version fails here,
 * look whether that is still needed.
 */
import { CryptoService, EvmAddressFieldConverter, EvmNoteDiscoveryService, NoteComputationService, PoolSessionBuilder, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { type Hex, numberToHex } from "viem";
import { expect, it } from "vitest";
import { ASP_PUBLIC_KEY, CHAIN_ID, POOL, PP_USDT } from "../src/core/config.ts";
import { deriveKeys } from "../src/core/pool.ts";
import { accountOf } from "../src/core/words.ts";

const { address, seal } = accountOf("test test test test test test test test test test test junk");
const keys = deriveKeys(address, seal);
const cryptoService = new CryptoService();
const hashService = await PoseidonHashService.create();
const notes = new NoteComputationService({ hashService, cryptoService });

const secret = { noteSecret: cryptoService.generateSecret(), value: "0x64", tokenId: PP_USDT, label: numberToHex(7n, { size: 32 }) } as const;
const { hint, data } = notes.generateNoteData(secret as never, keys.viewingPublicKey as never) as unknown as { hint: Hex; data: Hex };
const txHash = numberToHex(1n, { size: 32 });
const made = { hint, ephemeralPubKey: data.slice(0, 66), encryptedPayload: `0x${data.slice(66)}`, blockNumber: "0x10", txHash };
const { commitment } = new EvmNoteDiscoveryService({ hashService, cryptoService, noteComputationService: notes, addressFieldConverter: new EvmAddressFieldConverter() }).scanCatchAll([made] as never, keys.viewingPrivateKey, address)[0]!;
const HEAD = "0x100";
const forgot = async (): Promise<never> => {
  throw new Error("header not found");
};

/** `time`: what the node says when it is asked when the note was made. `exits`: the public exits in the index. `logs`: the node's own records of them. */
async function session({ time = async (): Promise<bigint> => 1_700_000_000n, exits = [] as object[], logs = async (): Promise<object[]> => [] }) {
  const warned: string[] = [];
  const quiet = () => {};
  const node = {
    getBlockNumber: async () => HEAD,
    getFinalizedBlockNumber: async () => ({ status: "finalized", blockNumber: HEAD }),
    readContract: ({ functionName }: { functionName: string }) => (functionName === "commitments" ? time() : forgot()),
    getLogsPaginated: ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => (fromBlock === toBlock ? logs() : []),
  };
  const index = {
    getNoteEvents: async () => ({ events: [made], lastSyncedBlock: HEAD }),
    // The payment that made the note, so that it counts as money that can be spent.
    getEventSnapshot: async () => ({ snapshotBlockNumber: HEAD, deposits: [], transacts: [{ outputCommitments: [commitment], nullifierHashes: [], blockNumber: "0x10" }], ragequits: exits, leaves: [], keystoreLeaves: [] }),
    getLeaves: forgot, getRoot: forgot, getLabelStatus: forgot, getASPPublicKey: forgot,
  };
  const builder = PoolSessionBuilder.fromConfig({
    chainId: CHAIN_ID, rpcUrl: "http://127.0.0.1:9", ownerAddress: address, protocolKeys: keys, aspPublicKey: ASP_PUBLIC_KEY, deploymentBlock: "0x1", persistentStorage: { type: "memory" },
    deployment: { poolAddress: POOL.poolVault, entrypointAddress: POOL.entrypoint, keystoreAddress: POOL.keystore, aspRegistryAddress: POOL.aspRegistry, relaySwapsAddress: POOL.relaySwaps },
    logger: { debug: quiet, info: quiet, error: quiet, warn: (text: string) => void warned.push(text) } as never,
  });
  builder.withCircuitArtifacts({} as never).withRelayerInteractor({} as never).withRpcInteractor(node as never).withAspDataProvider(index as never);
  return { sdk: await builder.create(), warned };
}
async function looked(o: Parameters<typeof session>[0]) {
  const s = await session(o);
  await s.sdk.discoverNotes();
  return s;
}

const listed = async ({ sdk }: Awaited<ReturnType<typeof session>>) => (await sdk.exportAccount()).notes.map((n) => [n.commitment, n.status]);

it("leaves a note out when no node says when it was made, without an error", async () => {
  expect(await listed(await looked({}))).toEqual([[commitment, "ACTIVE"]]);
  let silent = true;
  const s = await session({ time: async () => (silent ? forgot() : 1_700_000_000n) });
  // No error, and no word about it in the answer.
  expect(await s.sdk.discoverNotes()).toEqual([]);
  expect(await listed(s)).toEqual([]);
  expect(s.warned).toContain("Commitments without an on-chain timestamp; retrying next scan");
  // The next look starts at the block of the note again, and finds it if a node answers by then.
  expect((await s.sdk.exportAccount()).syncCursor).toBe(made.blockNumber);
  silent = false;
  await s.sdk.discoverNotes();
  expect(await listed(s)).toEqual([[commitment, "ACTIVE"]]);
});

it("counts a note as money to spend after its public exit, as long as no node shows the block of the exit", async () => {
  // Only the owner can work out this number before the exit shows it. The index names it, and here it is the right one.
  const nullifierHash = notes.computeNullifier(keys.privateNullifyingKey, commitment);
  const exits = [{ commitment, nullifierHash, blockNumber: "0x20", txHash }];
  const log = { eventName: "Ragequit", blockNumber: "0x20", transactionHash: txHash, args: { ragequitter: address, asset: PP_USDT, commitment: BigInt(commitment), nullifierHash: BigInt(nullifierHash), label: 7n } };
  expect(await listed(await looked({ exits, logs: async () => [log] }))).toEqual([[commitment, "EXITED"]]);
  for (const logs of [forgot, async () => []]) expect(await listed(await looked({ exits, logs }))).toEqual([[commitment, "ACTIVE"]]);
});
