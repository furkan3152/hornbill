/** /factory.html: puts the nest contract on BNB Chain from any wallet. No key ever leaves the wallet. */
import { formatEther } from "viem";
import { FACTORY_ADDRESS, deployFactoryCall } from "./core/factory.ts";
import "./style.css";
import { type Wallet, chain, connect, findWallets, readable, sender } from "./wallet.ts";

const says = document.getElementById("says")!;
const wallets = document.getElementById("wallets")!;
const link = document.getElementById("address") as HTMLAnchorElement;
link.textContent = FACTORY_ADDRESS;
link.href = `https://bscscan.com/address/${FACTORY_ADDRESS}`;

const there = async () => !!(await chain.getCode({ address: FACTORY_ADDRESS }));
async function look() {
  if (await there()) {
    says.textContent = "It is on BNB Chain. Nothing is left to do here.";
    wallets.replaceChildren();
    return;
  }
  const [gas, price] = await Promise.all([chain.estimateGas(deployFactoryCall), chain.getGasPrice()]);
  says.textContent = `It is not on BNB Chain yet. Putting it there costs about ${Number(formatEther(gas * price)).toFixed(5)} BNB. Choose a wallet to do it.`;
  findWallets(show);
}
function show(list: Wallet[]) {
  wallets.replaceChildren(
    ...list.map((w) => {
      const b = document.createElement("button");
      b.className = "go";
      b.textContent = w.name;
      b.onclick = () => void put(w);
      return b;
    }),
  );
}
async function put(w: Wallet) {
  for (const b of wallets.querySelectorAll("button")) b.disabled = true;
  try {
    const from = await connect(w);
    if (!(await there())) {
      says.textContent = "Confirm one transaction in your wallet, then wait a few seconds.";
      await sender(w.provider, from)(deployFactoryCall);
    }
    await look();
  } catch (e) {
    says.textContent = readable(e);
    for (const b of wallets.querySelectorAll("button")) b.disabled = false;
  }
}
look().catch((e) => (says.textContent = readable(e)));
