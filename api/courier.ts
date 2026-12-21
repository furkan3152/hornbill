/**
 * Sends a vault's signed instruction to BNB Chain, so the owner's everyday
 * wallet never touches the vault. It cannot change what was signed: the vault
 * checks the LMS signature. If the courier is down, anyone can send the same
 * instruction from any wallet.
 */
import { type Address, type Hex, createPublicClient, createWalletClient, erc20Abi, http, isAddress, isHex, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { SGOV, factory } from "../src/core/config.ts";
import { type Call, factoryAbi } from "../src/core/vault.ts";

const MAX_GAS = 3_000_000n;
const MAX_CALLS = 4;
/** Below this a vault is dust, and serving it would only drain the courier. */
const MIN_BONDS = parseEther("0.02");
const PER_HOUR = 12;

const seen = new Map<string, number[]>();
function allowed(who: string) {
  const now = Date.now();
  const recent = (seen.get(who) ?? []).filter((t) => now - t < 3_600_000);
  seen.set(who, [...recent, now]);
  return recent.length < PER_HOUR;
}

const no = (status: number, error: string) => Response.json({ error }, { status });

function parse(b: any) {
  const calls = b?.calls;
  const ok =
    isHex(b?.id) && b.id.length === 34 && isHex(b?.root) && b.root.length === 66 && isHex(b?.sig) && b.sig.length === 2 + 2508 * 2 && /^\d{1,12}$/.test(b?.deadline) &&
    Array.isArray(calls) && calls.length > 0 && calls.length <= MAX_CALLS &&
    calls.every((c) => isAddress(c?.to, { strict: false }) && isHex(c?.data) && c.data.length < 40_000 && /^\d{1,30}$/.test(c?.value));
  if (!ok) return null;
  return { id: b.id as Hex, root: b.root as Hex, sig: b.sig as Hex, deadline: BigInt(b.deadline), calls: calls.map((c): Call => ({ to: c.to as Address, value: BigInt(c.value), data: c.data as Hex })) };
}

export async function POST(req: Request): Promise<Response> {
  const secret = process.env.COURIER_KEY;
  const address = factory();
  if (!secret || !address) return no(503, "The courier is not running.");
  if (!allowed(req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown")) return no(429, "Too many requests. Try again in an hour, or send it from another wallet.");
  const p = parse(await req.json().catch(() => null));
  if (!p) return no(400, "This is not a vault instruction.");

  const transport = http(process.env.BSC_RPC_URL || undefined);
  const client = createPublicClient({ chain: bsc, transport });
  const account = privateKeyToAccount(secret as Hex);
  try {
    const vault = await client.readContract({ address, abi: factoryAbi, functionName: "vaultOf", args: [p.id, p.root] });
    if ((await client.readContract({ address: SGOV, abi: erc20Abi, functionName: "balanceOf", args: [vault] })) < MIN_BONDS) return no(400, "This vault holds too little to serve.");
    const call = { account, address, abi: factoryAbi, functionName: "deployAndExecute", args: [p.id, p.root, p.calls, p.deadline, p.sig] } as const;
    // Runs the whole instruction first; one that would fail is never sent.
    const gas = await client.estimateContractGas(call);
    if (gas > MAX_GAS) return no(400, "This instruction needs too much gas.");
    const hash = await createWalletClient({ account, chain: bsc, transport }).writeContract({ ...call, gas: (gas * 13n) / 10n });
    return Response.json({ hash });
  } catch (e) {
    const reason = /Expired|LeafAlreadyUsed|InvalidSignature|insufficient funds/.exec(String((e as Error).message))?.[0];
    return no(422, reason === "insufficient funds" ? "The courier has run out of gas money. Send it from another wallet." : `BNB Chain refused the instruction${reason ? ` (${reason})` : ""}.`);
  }
}
