/** The nest contract seen from the browser: its address, the order an owner signs, and the signature. */
import { type Address, type Hex, encodeAbiParameters, encodeFunctionData, erc20Abi, getContractAddress, hexToBytes, keccak256, parseAbi, toBytes, toHex, zeroAddress } from "viem";
import type { LmsKey } from "./lms.ts";

const ORDER = [
  "struct Call { address to; uint256 value; bytes data; }",
  "struct Gain { address token; address holder; uint256 least; }",
  "struct Order { Call[] calls; Gain[] gains; uint256 gas; uint256 deadline; }",
] as const;
const ERRORS = [
  "event Executed(uint32 indexed leaf, bytes32 indexed digest)",
  "event Failed(uint32 indexed leaf, bytes32 indexed digest, bytes reason)",
  "error Expired()",
  "error LeafAlreadyUsed(uint32 leaf)",
  "error InvalidSignature()",
  "error NotEnoughGas()",
  "error TooLittleArrived(address token, address holder, uint256 gained, uint256 least)",
] as const;

export const nestAbi = parseAbi([
  ...ORDER,
  "function used(uint32 leaf) view returns (bool)",
  "function key() view returns (bytes16 id, bytes32 root)",
  "function digest(Order order) view returns (bytes32)",
  "function execute(Order order, bytes sig) returns (bool done)",
  "function run(Call[] calls, Gain[] gains)",
  ...ERRORS,
]);

export const factoryAbi = parseAbi([
  ...ORDER,
  "function implementation() view returns (address)",
  "function nestOf(bytes16 id, bytes32 root) view returns (address)",
  "function deploy(bytes16 id, bytes32 root) returns (address)",
  "function deployAndExecute(bytes16 id, bytes32 root, Order order, bytes sig) returns (bool done)",
  ...ERRORS,
]);

export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}
/** `holder` must gain at least `least` of `token`, or nothing happens. The contract checks it. */
export interface Gain {
  token: Address;
  holder: Address;
  least: bigint;
}
export interface Order {
  calls: readonly Call[];
  gains: readonly Gain[];
  gas: bigint;
  deadline: bigint;
}
/** The most gas an order may ask for. The courier sends none that asks for more. */
export const MAX_ORDER_GAS = 2_500_000n;
/** Stands for BNB in a Gain. */
export const BNB = zeroAddress;

export interface NestKey {
  id: Hex;
  root: Hex;
}

const DOMAIN = keccak256(toBytes("Hornbill.Nest.v1"));

export function nestKey(key: LmsKey): NestKey {
  const pk = key.publicKey();
  return { id: toHex(pk.slice(8, 24)), root: toHex(pk.slice(24, 56)) };
}

const keyWords = ({ id, root }: NestKey) => encodeAbiParameters([{ type: "bytes16" }, { type: "bytes32" }], [id, root]).toLowerCase() as Hex;
/** The code a nest has once it is built (OpenZeppelin clone with immutable args). */
export function nestCode(factory: Address, key: NestKey): Hex {
  // The factory creates its implementation in the constructor, as its first contract.
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  return `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3${keyWords(key).slice(2)}`;
}

/** Computes the nest address offline, exactly as NestFactory.nestOf does. */
export function nestAddress(factory: Address, key: NestKey): Address {
  const code = nestCode(factory, key).slice(2);
  const bytecode: Hex = `0x61${(code.length / 2).toString(16).padStart(4, "0")}3d81600a3d39f3${code}`;
  return getContractAddress({ opcode: "CREATE2", from: factory, salt: `0x${"00".repeat(32)}`, bytecode });
}

/**
 * Tries calls exactly as the nest would run them, without a signature: only the
 * nest may call its own `run`, and a test call may name the nest as its sender.
 * The code goes along because the nest may not be built yet. `probe` returns the
 * key when the node really used that code, and `known` is what it must return.
 */
export function rehearsal(factory: Address, key: NestKey, calls: readonly Call[], gains: readonly Gain[]) {
  const nest = nestAddress(factory, key);
  const as = { account: nest, to: nest, stateOverride: [{ address: nest, code: nestCode(factory, key) }] };
  return {
    run: { ...as, data: encodeFunctionData({ abi: nestAbi, functionName: "run", args: [calls, gains] }) },
    probe: { ...as, data: encodeFunctionData({ abi: nestAbi, functionName: "key" }) },
    known: keyWords(key),
  };
}

const tuple = (...types: string[]) => types.map((type) => ({ type }));
export function orderDigest(nest: Address, chainId: number, o: Order): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "tuple", components: [{ type: "tuple[]", components: tuple("address", "uint256", "bytes") }, { type: "tuple[]", components: tuple("address", "address", "uint256") }, { type: "uint256" }, { type: "uint256" }] },
      ] as never,
      [DOMAIN, BigInt(chainId), nest, [o.calls.map((c) => [c.to, c.value, c.data]), o.gains.map((g) => [g.token, g.holder, g.least]), o.gas, o.deadline]] as never,
    ),
  );
}

export function signOrder(key: LmsKey, leaf: number, nest: Address, chainId: number, o: Order): Hex {
  return toHex(key.signHSS(leaf, hexToBytes(orderDigest(nest, chainId, o))));
}

export const transferCall = (token: Address, to: Address, amount: bigint): Call => ({ to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) });
export const approveCall = (token: Address, spender: Address, amount: bigint): Call => ({ to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }) });
