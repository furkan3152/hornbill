# How Hornbill works

Some people keep savings in a **big wallet** and pay from a **small wallet**. Each refill stays on the chain, so whoever is paid from the small wallet can look one step back and find the savings. Hornbill refills the small wallet out of [Privacy Pools v2](https://docs.privacypools.com), 0xbow's shared pool on BNB Chain. A third wallet, the **refill wallet**, puts the money in. One step back, people then find the pool.

[What stays private, and what does not](privacy.md)

## The way of the money

| Step | What happens | What the chain records |
| --- | --- | --- |
| 1. Twelve words | The browser makes the refill wallet, an ordinary wallet of 12 words. | Nothing |
| 2. Fill it | Two plain payments from the big wallet: 11 to 250 USDT, and 0.001 BNB for fees. | Both wallets, amounts, time |
| 3. Into the pool | The refill wallet registers its keys, allows the pool's router the exact amount and deposits. It now owns a *note*, the pool's record of this money. | Refill wallet, its public keys, amount, time, number of the note |
| 4. Approval | 0xbow screens the deposit, [often within an hour, at most 7 days](https://docs.privacypools.com/protocol/asp/attestation-flow). | One number that stands for the list of approved deposits |
| 5. Refill | The browser proves that it owns an approved note, without saying which. 0xbow's relayer sends the proof, and the small wallet gets USDT. | Small wallet, amount, fee, time, number of the leftover note, and a number that marks the old note as spent. Not which deposit paid. |
| 6. Take it home | In private like a refill, or in public back to the refill wallet. | In private: as in step 5. In public: refill wallet and note. After a refill the note names that refill. |

[keeper.ts](../src/core/keeper.ts) runs these steps. Money enters or leaves the pool only after a button is pressed.

## What we use of the v2 SDK

| Feature | Code | What is special here |
| --- | --- | --- |
| Yield deposit in the SDK's own size: `sizeSharesForBudget`, `prepareYieldDeposit` | [flows.ts](../src/core/flows.ts) | The pool takes USDT in no other form. The spending limit is the SDK's own, because another one would mark our users: 54 of 57 other direct deposits had the same (23 December 2026). 0xbow [advises standard share amounts](https://docs.privacypools.com/concepts/yield-shares). Hornbill takes any sum, but no refill empties a deposit. |
| Relayed yield withdrawal: `prepareYieldWithdrawRelay` | [spend.ts](../src/core/spend.ts) | A round amount arrives and the fee comes on top. A small wallet with less than 0.00003 BNB gets some along. One note in, one note left over. |
| Public exit: `prepareRageQuit` | [flows.ts](../src/core/flows.ts) | Also works without 0xbow's index and relayer. It pays pool shares, which Hornbill turns into USDT. |
| Keystore: `registerKeystore` | [pool.ts](../src/core/pool.ts) | The keys are compared with the contract before every deposit and public exit. |
| Note discovery: `discoverNotes` | [spend.ts](../src/core/spend.ts) | Any device with the 12 words finds all earlier payments. If one cannot be read, there is no count. |
| Own index provider: [`withAspDataProvider`](https://docs.privacypools.com/sdk/pool-session-builder) | [pool.ts](../src/core/pool.ts) | It reads the public list whole and answers from it when the SDK asks about one note. A node is asked only about newer notes. |
| Own interactors: [`withRpcInteractor`, `withWalletInteractor`](https://docs.privacypools.com/sdk/pool-session-builder) | [nodes.ts](../src/core/nodes.ts), [pool.ts](../src/core/pool.ts) | Public nodes hear of the refill wallet, our server of the small one. The wallet behind the SDK can only register and exit in public. |
| Keys from the [documented payload](https://docs.privacypools.com/operations/derive-keys) | [pool.ts](../src/core/pool.ts) | Signed in the browser, without a prompt. The same words should open the same account in 0xbow's app. Nobody has tried that yet. |

## How your money is guarded

- **Fixed addresses.** All contracts stand in [config.ts](../src/core/config.ts). If the relayer names others, the account does not open. What the SDK builds is decoded and checked before the refill wallet signs it.
- **Terms before the proof.** Hornbill checks receiver, amount, fee and BNB in the relayer's signed terms. It refuses a fee above 0.1 USDT, or 0.5% if that is more. The proof then fixes receiver, amount and fee.
- **Written down first.** A payment is saved in the browser before its proof leaves. A second try uses the same note. The pool takes each note once, so at most one of the two goes through.
- **"Open" means open.** A payment is done when the chain shows that its proof spent the note and the USDT arrived. Until then no other private payment starts.
- **Pocket money.** Hornbill puts in at most 250 USDT, counting what is already there.
- **A rest stays.** A new payment leaves at least one share, a little more than 1 USDT. In 47 cases up to 23 December 2026, payments emptied a deposit exactly, which gives the owner away.

## How the count works

[crowd.ts](../src/core/crowd.ts) works out the big number on the home screen from the public record, which an attacker reads too:

1. A payment that empties a deposit exactly counts as its owner's, unless the whole record speaks against it.
2. All others are dealt out at random to wallets that had put in enough by then, up to 200 times.
3. After each deal it counts who else could still have paid all refills of this small wallet.
4. It shows how many of those came in after you, because most people pay soon after their deposit: within a day in 34 of these 47 cases.
5. Next to it stands how many of these have as little in the pool as Hornbill allows. A small payment is looked for behind small deposits first, and waiting does not help.

Below 5 the page tells you to wait, to take less or to use a new small wallet. From 5 on it says that some days more are better still, because [an attacker can know this page](attack.md#what-it-means-for-you). For 20 USDT on 23 December 2026 the number was 5 after 3 days and 9 after 14. On most days of the month before it was lower. It is an estimate. [We attacked made-up users](attack.md) to test it.

## What is new, and what is not

0xbow's own app already pays any receiver, exact amounts with the fee on top and BNB along. It has yield, public exits, payment links and [hints about round amounts](https://docs.privacypools.com/using/withdrawing-everything). A second account, filled by hand and connected there, gives the same separation.

New here:

- a deposit without a connected wallet and without prompts
- a stop before money moves, if the small wallet's history shows a payment with the big one ([pocket.ts](../src/core/pocket.ts))
- one count over all refills of a small wallet, with the waiting in it
- what others see, before and after
- who hears what, split and tested

## What was tested

On 24 December 2026 all unit tests passed, and so did three fork tests, which run the real code on a local copy of BNB Chain. [One](../test/fork-keeper.test.ts) walks the whole way with refills, [one](../test/fork-spend.test.ts) has a relayer that lies or stays silent, and [one](../test/fork-recover.test.ts) gets the money out [without Hornbill](recovery.md). A [browser test](../test/fork-browser.ts) then walks the built page in Chromium, from the front page to the way home, and once more while 0xbow's index and relayer do not answer.

- **Real:** the pool's contracts, the proofs, the relayer's signed terms, 0xbow's public list up to the copied block.
- **Played:** the money, 0xbow's approval, the relayer's own transaction, list entries for what happened on the copy, the small wallet's payment history, the gas price, old event logs.

Nobody has used Hornbill with real money or audited its code yet.

## Run it

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB
npm run dev
npm test
npm run test:fork  # asks live services
npm run test:browser
```

Node 22.18 or newer. The check of a small wallet's history needs an Alchemy endpoint in `BSC_RPC_URL`. The practice run and the tests do not.
