# Overcoat

**They see your pocket. Not your savings.**

Refill the wallet you pay with, without showing where your savings are. Overcoat sends the money through [Privacy Pools v2](https://docs.privacypools.com) on BNB Chain, and before every refill it plays the attacker against you and tells you when it is too early.

[![The card of Overcoat, three times. The usual way: savings of 5,000 USDT lie open behind a pocket of 20. With Overcoat: the pool stands between the two, and the eye on the savings is shut. Then a refill that is ready: enough others would be suspected first.](docs/img/card.png)](https://hornbill.onrender.com)

**[Open the app](https://hornbill.onrender.com)** · [The problem, measured](docs/problem.md) · [How it works](docs/how-it-works.md) · [What stays private](docs/privacy.md) · [We attacked our own users](docs/attack.md) · [What we tested](docs/testing.md)

BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

## Try it, without a wallet

1. **[Testnet](https://hornbill.onrender.com/?testnet)**, about a minute: press **Start**, **Put test money in**, then **Refill**. A deposit and a refill, with real proofs and the pool's real contracts; only the money is not real. It is our own copy of BNB Chain, since Privacy Pools v2 has no official testnet there. We approve each deposit within a minute in 0xbow's place, and we send refills in the relayer's place, on terms the live relayer has signed. A copy lasts until the server restarts, then everybody begins anew.
2. **[Play money](https://hornbill.onrender.com)**, half a minute: here days can be skipped, so you see the moment when enough others are in the pool. They are the wallets that are really in it.
3. **Look up a wallet** takes any wallet on BNB Chain and shows who filled it, as anybody can.
4. With Node.js: `npm ci && npm run circuits && npm run quantum` gets the pool's proof files (118 MB), makes a real deposit and a real refill on a copy of BNB Chain, and then attacks [the seal](docs/seal.md). The last step takes one to two minutes and needs no key.

**Status, 2 January 2027:** the whole path has run with our own money on BNB Chain mainnet: [15 USDT into the pool](https://bscscan.com/tx/0x66921f023405bb48119e45e33be31836d88427743c314e9af1ed46cfa659da56), and after 0xbow's approval [a refill of 5 USDT](https://bscscan.com/tx/0x9d509c7543b599c494522cbcc6193e744cab49eb033a6f2a6beef7f717d0578f). [What that run shows, and what not](docs/testing.md#with-real-money). For everybody else's money the app is still closed, because nobody from outside has audited it, and because of [a warning about the pool's proofs](#what-stays-private-and-what-can-still-leak). Its real screens are behind [`#test`](https://hornbill.onrender.com/#test), for invited testers. There it takes 20 USDT at most, and nothing at all once the pool's code is another one than we tested.

## The problem: one step back

![A snowy street at night. Somebody in an overcoat pays at a kiosk, and a torch follows the footprints back to the house where the savings are. The second time it only finds a crowd in the same coats.](docs/img/overcoat.gif)

Nobody carries their life savings to the market. With crypto, careful people copy that habit: a big wallet for savings, a small one to pay from. [BNB Chain](https://www.bnbchain.org/en/blog/moving-from-a-centralized-exchange-to-bnb-chain) and [Binance Academy](https://www.binance.com/en/academy/articles/hot-vs-cold-wallet-which-crypto-wallet-should-you-use) teach it. Then the small wallet runs empty, they refill it from their savings, and that payment stays public for good.

> "How do you fund the small wallet? The big and small wallet appear correlated"
>
> [Hacker News, 9 December 2026](https://news.ycombinator.com/item?id=50830112)

We measured it on BNB Chain, from 22 to 24 December 2026. We looked at wallets that had just paid 5 to 500 USDT, left out exchanges, companies and very busy ones, drew 9,500 of the others and looked up who had last filled them. For **4 in 10** it was another personal wallet, and for about 1 in 50, counted on 7,000 of them, one that looks like somebody's savings. That is an estimated 2,000 wallets on one whole day. [How we measured, and what it does not show](docs/problem.md)

## What Overcoat does

Three places, always in the same order: **savings**, **pool**, **pocket**. You put much in, wait until enough others are there, and take a little out whenever the pocket is empty. With test money the page does steps 1 and 2 for you.

| Step | You | Overcoat, with the Privacy Pools v2 SDK |
| --- | --- | --- |
| **1. Twelve words** | Write them on paper | Makes a **refill wallet** in your browser. No wallet to connect, no prompts |
| **2. Your small wallet** | Paste its address | Stops if it finds a payment between it and a wallet of yours that it knows |
| **3. Pay in** | Send USDT and a little BNB from any wallet app | Puts the USDT into the pool, where Aave lends it out. 0xbow checks the money, often within an hour |
| **4. Wait** | Nothing, mostly for two to four weeks, or longer | Lists everybody who could have sent this refill and counts how many would be suspected before you. While that is fewer than 3, it asks you to wait. Then it picks the day at random |
| **5. Refill** | Press once | The pool's relayer pays a round sum to the small wallet, with some BNB if it has none, for about 0.05 USDT |
| **6. Take money out** | Press once | In private like a refill, or in public if the pool or its relayer is down |

**Why not from an exchange, or straight from the pool?** An exchange knows your name and every refill, and the pool pays out even when anybody can tell that it was you. Overcoat asks you to wait until they cannot tell at a glance. [Compared with other ways](docs/how-it-works.md#compared-with-other-ways)

## What we use of Privacy Pools v2

| Part of the flow | From the SDK |
| --- | --- |
| **Deposit with yield** | `sizeSharesForBudget`, `prepareYieldDeposit` |
| **Refill and private way home** | `getWithdrawalQuote`, `prepareYieldWithdrawRelay`, for an exact sum with BNB along |
| **Public way home** | `prepareRageQuit`, which works without 0xbow's index and relayer |
| **Any device with the 12 words** | `discoverNotes` |
| **The seal** | `prepareRegisterKeystore` without a viewing key, then `encodeSetViewingKey` |
| **Who is asked what** | `withAspDataProvider`, `withRpcInteractor`, `withWalletInteractor` |

Overcoat needs no contract of its own and uses the published package. Five of its methods are wrapped at run time: for privacy, for the second key and for a correct list of notes. [Every feature, and what we ran into in SDK 1.1.0](docs/how-it-works.md#what-we-use-of-the-v2-sdk)

## What stays private, and what can still leak

Everyone sees that your savings wallet filled the refill wallet, that this one put money into the pool, and that the pool paid your small wallet. The chain does not say that the two ends belong together.

We [attacked our own users](docs/attack.md) to see how well that holds: 60 made-up people refill among the real ones, and a program orders the suspects.

| Whose refill was it? | First suspect right |
| --- | --- |
| One hour after paying in | 98% |
| **When the app says go**, 1,216 refills | **0%**, rounded |
| When the app says go, for somebody who knows its rules | 43 to 72% |
| The same, also counting what each wallet has ever sent | 60 to 96% |

So Overcoat hides you from whoever looks one step back, and not yet from somebody who studies the whole pool: whoever had read our code and looked at the seconds between a wallet's transactions was right every time. Every new wallet in the pool makes it better. On 23 December 2026 there were 53.

| What could leak | How the design reduces it |
| --- | --- |
| **Time and amount** | Waits until others are likelier, picks the day at random, suggests a sum that is not round, leaves a part in the pool |
| **Old payments between your wallets** | Checks for them before any money moves |
| **Several refills of one small wallet** | Counts them together, and leads you to a new small wallet, mostly after one |
| **Whoever is asked** | Public nodes hear of the refill wallet, our server of the small one. Our server sees your IP address and asks 0xbow for you |

The money itself also carries risk. The Ethereum Foundation [said on 6 December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that the curve under many proof systems should be treated as insecure, also against ordinary computers, and it names Privacy Pools. On 31 December 0xbow [stopped new deposits into its older pools](https://0xbow.io/blog/pqai-update-privacy-pools-v1-deposits-frozen-v2-migration-live) and wrote that the same risk applies to v2 until its second check of every proof is live. Overcoat leaves money in the pool for weeks, so this weighs more here than in an app that only passes through. That is why it takes 1,000 USDT at most, and why it stays closed for other people's money for now. [The whole threat model](docs/privacy.md)

## And years later?

A chain forgets nothing. The pool leaves encrypted notes there that tie your deposit to your refills, and 52 of the 52 registered USDT accounts listed the public half of the key to them on 24 December 2026. A large quantum computer could open those one day. Overcoat makes its keys from the 12 words by hashes alone and never shows the chain the one that locks your notes.

On a copy of BNB Chain we handed the attacker every private key: the usual account lay open, the sealed one did not. It protects the link and not the money, and it hides you only among others who seal theirs. It is our own idea, and 0xbow has not reviewed it. [The seal](docs/seal.md)

## Where to look, by judging line

| | |
| --- | --- |
| **Real-world usefulness** | [The problem, measured](docs/problem.md) on 9,500 wallets. `npm run measure` does it again |
| **Use of v2 features** | Deposit, withdrawal and yield are the product: [every feature](docs/how-it-works.md#what-we-use-of-the-v2-sdk) |
| **User experience** | One card from the first page to the last: savings, pool, pocket, and one button. No wallet to connect and nothing to sign. [Try it](https://hornbill.onrender.com) |
| **Privacy design** | [What stays private, what can leak](docs/privacy.md), and [the attack on our own users](docs/attack.md) |
| **Technical execution** | [What we tested](docs/testing.md), with a command that proves it |

## Contracts on BNB Chain

Overcoat needs no contract of its own. These are 0xbow's, as named by [its documents](https://docs.privacypools.com/deployments/bnb) and fixed in [config.ts](src/core/config.ts):

| Contract | Address |
| --- | --- |
| Pool vault | [`0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed`](https://bscscan.com/address/0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed) |
| Entrypoint | [`0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3`](https://bscscan.com/address/0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3) |
| Router for deposits and payouts | [`0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16`](https://bscscan.com/address/0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16) |
| Keystore | [`0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71`](https://bscscan.com/address/0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71) |
| ppUSDT, the pool's form of USDT | [`0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2`](https://bscscan.com/address/0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2) |

## Run it

Needs Node.js 22.18 or newer. The repo and the site still carry the project's first name, Hornbill.

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB, checked against their SHA-256
npm run dev        # http://localhost:5173
```

The front page and the practice run work as they are. For the rest, copy `.env.example` to `.env` and set `BSC_RPC_URL` to an Alchemy endpoint for BNB Chain: with it the server reads the history of a small wallet. If your plan has more than the 30 million units a month of a free one, set `BSC_RPC_UNITS` too. Without it the server asks a public node about the small wallet too, and cannot check its history at all. `npm run build && npm start` runs the production server on http://localhost:3000, and [`render.yaml`](render.yaml) describes it for Render.

## Check it

```sh
npm test              # the rules and sentences of the app, and the server
npm run test:fork     # the whole way on a copy of BNB Chain mainnet, with a lying relayer and the ways out
npm run test:browser  # the same in Chromium (first: npx playwright install chromium)
npm run quantum       # the seal against an attacker with every private key
npm run attack        # guesses who is behind a refill (about five minutes)
npm run proof         # takes our repairs back one round at a time and shows that their tests fail
npm run recover       # gets money out with the 12 words alone, without our site
```

The tests need no key. The fork tests, `quantum`, `test:browser` and `recover` need the proof files from `npm run circuits`. `npm ci` brings the program that makes the copy of BNB Chain (Foundry's `anvil`).

## Folders

| Folder | What is in it |
| --- | --- |
| [`src/core`](src/core) | The refill wallet, the pool, the seal, the list of suspects, the guards. No interface code |
| [`src/threads`](src/threads) | Everything that takes time runs in workers, so the page never waits for it |
| [`src/ui`](src/ui), [`src/film`](src/film) | The screens and the street in the snow |
| [`server`](server) | Serves the page, answers questions about the small wallet, and asks the pool's index and relayer for it. It keeps nothing but the answers people send as feedback |
| [`scripts`](scripts) | Attack, measurement, recovery |
| [`test`](test), [`docs`](docs) | Tests and explanations |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, viem, scure-bip39, React. Letters are [Alfa Slab One](https://fonts.google.com/specimen/Alfa+Slab+One) drawn in points, and [Figtree](https://github.com/erikdkennedy/figtree) (both SIL OFL 1.1). The street is modelled, lit and filmed in Blender by scripts of our own.

MIT licensed. What others wrote keeps its own licence, and the built page contains some of it: snarkjs, circomlibjs and ffjavascript, which come with the SDK, are under GPL-3.0. `npm run build` puts the list of all packages with their licences into the page, at `/licenses.md`.
