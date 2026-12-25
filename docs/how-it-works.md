# How Overcoat works

[Back to the README](../README.md)

Some people keep most of their money in a **savings wallet** and pay from a **small wallet**. Each refill stays on the chain, so whoever is paid from the small wallet can look one step back and find the savings. Overcoat refills the small wallet out of [Privacy Pools v2](https://docs.privacypools.com), 0xbow's shared pool on BNB Chain. A third wallet, the **refill wallet**, puts the money in. One step back, people then find the pool.

## The way of the money

| Step | What happens | What the chain records |
| --- | --- | --- |
| 1. Twelve words | The browser makes the refill wallet, an ordinary wallet of 12 words. | Nothing |
| 2. Pay in | Two plain payments from the savings wallet: 12 to 1,000 USDT, and 0.001 BNB for fees. | Both wallets, amounts, time |
| 3. Into the pool | Four transactions of the refill wallet, some seconds apart: it registers, lists its second key, allows the pool's router the exact amount, and deposits. It now owns a *note*, the pool's record of this money. | Refill wallet, the second key, amount, time, number of the note |
| 4. Approval | 0xbow screens the deposit, [often within an hour, at most 7 days](https://docs.privacypools.com/protocol/asp/attestation-flow). | One number that stands for the list of approved deposits |
| 5. Refill | The browser proves that it owns an approved note, without saying which. 0xbow's relayer sends the proof, and the small wallet gets USDT. | Small wallet, amount, fee, time, a number that marks the old note as spent, and the leftover note, locked. Not which deposit paid. |
| 6. Take money out | In private like a refill, or in public back to the refill wallet. | In private: as in step 5. In public: refill wallet and note. After a refill the note names that refill. |

[keeper.ts](../src/core/keeper.ts) runs these steps. Money enters or leaves the pool only after a button is pressed.

## What we use of the v2 SDK

| Feature | Code | What is special here |
| --- | --- | --- |
| Yield deposit in the SDK's own size: `sizeSharesForBudget`, `prepareYieldDeposit` | [flows.ts](../src/core/flows.ts) | The pool takes USDT in no other form. The spending limit is the SDK's own, because another one would mark our users: 54 of 57 other direct deposits had the same (23 December 2026). |
| Relayed yield withdrawal: `prepareYieldWithdrawRelay` | [spend.ts](../src/core/spend.ts) | A round amount arrives and the fee comes on top. A small wallet with less than 0.00003 BNB gets some along. One note in, one note left over. If the list of approved deposits changes meanwhile, the same note is proved once more. |
| Public exit: `prepareRageQuit` | [flows.ts](../src/core/flows.ts) | Also works without 0xbow's index and relayer. It pays pool shares, which Overcoat turns into USDT. |
| Keys: `CryptoService.deriveKeysFromSignature` | [seal.ts](../src/core/seal.ts), [pool.ts](../src/core/pool.ts) | It gets 65 bytes that come from the 12 words by hashes alone, where a wallet's signature would go. The same 65 bytes have the documented form of an [account key](https://docs.privacypools.com/using/account-key-sessions) for 0xbow's app, but nobody has tried them there yet. |
| Keystore: `prepareRegisterKeystore` without a viewing key, then `encodeSetViewingKey` | [pool.ts](../src/core/pool.ts) | The list gets a second key instead of the one that locks our notes. [Why](seal.md) |
| Note discovery: `discoverNotes`, `withNoteDiscoveryService` | [pool.ts](../src/core/pool.ts) | Any device with the 12 words finds all earlier payments. A second look, with the second key, finds what others paid in private. |
| Own index provider: [`withAspDataProvider`](https://docs.privacypools.com/sdk/pool-session-builder) | [pool.ts](../src/core/pool.ts) | It reads the public list whole and answers from it when the SDK asks about one note, so nobody hears which note is ours. When an account opens, the list has to match the newest root in the pool's contract. One with a note missing is refused. |
| Own interactors: [`withRpcInteractor`, `withWalletInteractor`](https://docs.privacypools.com/sdk/pool-session-builder) | [nodes.ts](../src/core/nodes.ts), [pool.ts](../src/core/pool.ts) | Public nodes hear of the refill wallet, our server of the small one. The wallet behind the SDK can only register and exit in public. |
| Proof files: `withCircuitArtifacts` | [circuits.ts](../src/core/circuits.ts) | Compared with the fingerprints in 0xbow's list before they are used. |

The published package is used as it is: version 1.1.0, the newest on npm on 24 December 2026. Five of its methods are wrapped at run time, for privacy, for the second key and for a correct list of notes: [which ones, and why](#what-we-ran-into-in-sdk-110). We do not use transfers, swaps, payment requests or claim links: none of them makes this one step better.

## What we ran into in SDK 1.1.0

[pool.ts](../src/core/pool.ts) puts a function of its own around five methods of the SDK:

| Method | Why |
| --- | --- |
| [`scanCatchAll`](../src/core/pool.ts#L140) | It searches with the second key as well, because others seal their payments to that one. |
| [`readContract`](../src/core/pool.ts#L221) | It answers out of the public record whether a note is spent and when it was made, so that no node hears which notes are ours. Only the time of a note that is too new for the record is asked for. |
| [`getLogsPaginated`](../src/core/pool.ts#L237) | It reads the pool's newest events from where the record ends. A search that starts at the block of one's own payment points to that payment. |
| [`getNoteEvents`](../src/core/pool.ts#L304) | It loads the whole public record for each look at the notes, so that all answers come out of the same copy. |
| [`exportAccount`](../src/core/pool.ts#L391) | It corrects the list of notes in the two cases below. |

The first four belong to our design and correct nothing. In the two cases the SDK is careful on purpose, and tries again at the next look. What we missed is a way for an app to notice. The line numbers are those of `dist/index.js`, and [a test](../test/sdk.test.ts) shows both cases on the bare package.

**A note can be missing without an error.** When no node says when a note was made, `discoverNotes` leaves the note out and returns as usual (lines 5494 to 5518, after three tries in lines 6941 to 6963). The log says so (line 5550), and the sync cursor stays at the block of the note (lines 5565 to 5573). An app that looks at neither shows an account without this money. It would help if the answer named the missing notes. [Test](../test/sdk.test.ts#L62), [`corrected`](../src/core/pool.ts#L389): there is no list until every note has its time.

**A public exit can stay uncounted.** When the index names an exit, the SDK believes it only after a node has shown the event in that block (lines 6441 to 6479). This is a choice, and its comment gives a good reason: a wrong index must not take a note away (lines 6156 to 6185). But the free nodes that we use forget old blocks within the hour, and as long as none of them shows the block, the note counts as money that can be spent. The index also names the nullifier of the note. Before the exit only the owner can work that number out, so when it is the right one, the note is gone, by an exit or by a payment. That could be enough to stop counting it. [Test](../test/sdk.test.ts#L77), [`corrected`](../src/core/pool.ts#L389).

## How your money is guarded

- **Fixed addresses.** All contracts stand in [config.ts](../src/core/config.ts). If the relayer names others, the account does not open. What the SDK builds is decoded and checked before the refill wallet signs it.
- **Terms before the proof.** Overcoat checks receiver, amount, fee and BNB in the relayer's signed terms. It refuses a fee above 0.1 USDT, or 0.5% if that is more. The proof then fixes receiver, amount and fee.
- **Written down first.** A payment is saved in the browser before its proof leaves. A second try uses the same note. The pool takes each note once, so at most one of the two goes through.
- **"Open" means open.** A payment is done when the chain shows that its proof spent the note and the USDT arrived. Until then another one can only take its place: it spends the same note, so at most one of the two goes through.
- **A limit.** Overcoat puts in at most 1,000 USDT, counting what is already there. A lower limit would hide less, because whoever knows it leaves out everybody who put in more.
- **A rest stays.** A new payment leaves at least one share, a little more than 1 USDT. In 47 cases up to 23 December 2026, payments emptied a deposit exactly, which gives the owner away.

## How the list of suspects works

Before every refill the page does what a watcher would do, with the same public record. [guess.ts](../src/core/guess.ts):

1. **Who could it have been?** Everybody who had enough in the pool for all refills of this small wallet, and for each of them one deposit that was large enough, because a refill spends one note. Nobody can see who joined notes inside the pool, so whoever did is not counted. A payment that empties a deposit exactly counts as its owner's. All others are dealt out at random, up to 200 times, to wallets that had the money ([crowd.ts](../src/core/crowd.ts)).
2. **Who first?** Three lists: by time, because most people pay soon after their deposit; by amount, because a small payment comes out of little money sooner than out of much; and by both.
3. **Where do you stand?** The page takes the list where you stand highest and shows how many stand before you: "6 others would be suspected before you".
4. **Is that enough?** While fewer than three do, it asks you to wait or proposes a smaller refill, and it estimates how long the wait may take. It takes for granted that as many people come in as in the last month.
5. **On which day?** Whoever knows the app can work out on which day it first says go, and most people would refill right then. So for the first refill of each small wallet the page picks one of the 10 days after it at random, and one of 21 while you have another one to pay from that was filled in the last month ([day.ts](../src/core/day.ts)). The day stays until it has come. While too few others are in, it draws around the day that is likely. If it is still too early then, it names another one.
6. **How long does a small wallet last?** All its refills count together, and whoever comes in later could not have sent the first one. So after the first refill waiting mostly no longer helps, and the page leads you to a new small wallet. It does not count that whoever guesses rightly that two small wallets have one owner [can mostly name that owner](attack.md).

This is an estimate, and somebody who knows these rules [guesses better](attack.md). We attacked made-up users to test it.

## Nothing waits for it

A practice run counts thousands of possible histories, and a proof takes a processor some seconds. None of that runs where the page is drawn. The page sends a question to a [worker](../src/threads) and goes on. In a browser that cannot start one, the same code runs in the page. The street is a set of short films that are ready when they arrive, so no device has to work them out. A slow one shows fewer pictures, and then one that stands still.

## What is new, and what is not

0xbow's own app already pays any receiver, exact amounts with the fee on top and BNB along. It has yield, public exits, payment links and [hints about round amounts](https://docs.privacypools.com/using/withdrawing-everything). A second account, filled by hand and connected there, gives the same separation today.

New here:

- a deposit without a connected wallet and without prompts
- a stop before money moves, if the small wallet's history shows a payment with your savings wallet ([pocket.ts](../src/core/pocket.ts))
- an attack on yourself before every refill, over all refills of a small wallet, with the waiting in it
- what others see, before and after
- who hears what, split and tested
- an account whose notes are locked with a key that is never shown

## What was tested

On 25 December 2026 all unit tests passed, and so did four fork tests, which run the real code on a local copy of BNB Chain:

- [the whole way](../test/fork-keeper.test.ts) with refills, and a search through everything that each side was asked
- [a relayer](../test/fork-spend.test.ts) that lies, stays silent or loses its answer, a list of approved deposits that changes in the middle, and two devices at once
- [the way out](../test/fork-recover.test.ts) with the 12 words alone, [without Overcoat](recovery.md)
- [the seal](../test/fork-seal.test.ts), attacked with every private key

A [browser test](../test/fork-browser.ts) then walks the built page in Chromium, from the front page to the way home, and once more while 0xbow's index and relayer do not answer.

- **Real:** the pool's contracts, the proofs, the relayer's signed terms, 0xbow's public list up to the copied block.
- **Played:** the money, 0xbow's approval, the relayer's own transaction, list entries for what happened on the copy, the small wallet's payment history, the gas price, old event logs.

Nobody has used Overcoat with real money or audited its code yet.

## Run it

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB
npm run dev
npm test
npm run test:fork  # asks live services
npm run test:browser
```

Node 22.18 or newer. The practice run and the tests need no key. For the rest, set `BSC_RPC_URL` to an Alchemy endpoint of your own, and `BSC_RPC_UNITS` to the units your plan has in a month if it is not the free one. Without it the server asks a public node about the small wallet too, and cannot check its history at all.
