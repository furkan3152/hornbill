import { type Address, type Hex, encodeAbiParameters, encodeFunctionData, erc20Abi, getContractAddress, hexToBytes, keccak256, parseAbi, toBytes, toHex } from "viem";
import { LEAVES, type LmsKey } from "./lms.ts";

export const vaultAbi = parseAbi([
  "struct Call { address to; uint256 value; bytes data; }",
  "function nextLeaf() view returns (uint32)",
  "function key() view returns (bytes16 id, bytes32 root)",
  "function digest(Call[] calls, uint256 deadline) view returns (bytes32)",
  "function execute(Call[] calls, uint256 deadline, bytes sig)",
  "event Executed(uint32 indexed leaf, bytes32 indexed digest)",
  "error Expired()",
  "error LeafAlreadyUsed(uint32 leaf, uint32 nextLeaf)",
  "error InvalidSignature()",
]);

export const factoryAbi = parseAbi([
  "struct Call { address to; uint256 value; bytes data; }",
  "function implementation() view returns (address)",
  "function vaultOf(bytes16 id, bytes32 root) view returns (address)",
  "function deploy(bytes16 id, bytes32 root) returns (address)",
  "function deployAndExecute(bytes16 id, bytes32 root, Call[] calls, uint256 deadline, bytes sig)",
  "error Expired()",
  "error LeafAlreadyUsed(uint32 leaf, uint32 nextLeaf)",
  "error InvalidSignature()",
]);

export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}

export interface VaultKey {
  id: Hex;
  root: Hex;
}

const DOMAIN = keccak256(toBytes("Unlisted.BondVault.v1"));

export function vaultKey(key: LmsKey): VaultKey {
  const pk = key.publicKey();
  return { id: toHex(pk.slice(8, 24)), root: toHex(pk.slice(24, 56)) };
}

/** Computes the vault address offline, exactly as VaultFactory.vaultOf does (OpenZeppelin clone with immutable args). */
export function vaultAddress(factory: Address, { id, root }: VaultKey): Address {
  // The factory creates its implementation in the constructor, as its first contract.
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const args = encodeAbiParameters([{ type: "bytes16" }, { type: "bytes32" }], [id, root]).slice(2);
  const length = (45 + args.length / 2).toString(16).padStart(4, "0");
  const bytecode: Hex = `0x61${length}3d81600a3d39f3363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3${args}`;
  return getContractAddress({ opcode: "CREATE2", from: factory, salt: `0x${"00".repeat(32)}`, bytecode });
}

export function vaultDigest(vault: Address, chainId: number, calls: readonly Call[], deadline: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }] },
        { type: "uint256" },
      ],
      [DOMAIN, BigInt(chainId), vault, calls.map((c) => [c.to, c.value, c.data] as const), deadline],
    ),
  );
}

export function signCalls(key: LmsKey, leaf: number, vault: Address, chainId: number, calls: readonly Call[], deadline: bigint): Hex {
  if (leaf >= LEAVES) throw new Error("This vault key has no signatures left.");
  return toHex(key.sign(leaf, hexToBytes(vaultDigest(vault, chainId, calls, deadline))));
}

export function transferCall(token: Address, to: Address, amount: bigint): Call {
  return { to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) };
}
