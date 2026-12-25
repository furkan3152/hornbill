# Overcoat

**They see your pocket. Not your savings.**

You pay people from a small wallet. Overcoat refills it out of a pool that many people share, [Privacy Pools v2](https://docs.privacypools.com) on BNB Chain. Whoever looks one step back finds the pool, not your savings. Before every refill it plays the attacker against you and tells you when it is too early.

**Why not from an exchange, or straight from the pool?** An exchange knows your name and every refill, and the pool pays out even when anybody can tell that it was you. Overcoat asks you to wait until they cannot tell at a glance.

**And in ten years?** The chain keeps the pool's encrypted notes for good, and a quantum computer may open the usual ones one day. Overcoat keeps the key to yours off the chain. [What that does, and what it does not](#and-years-later)

[![A snowy street at night. Somebody in an overcoat pays at a kiosk, and a torch follows the footprints back to the house where the savings are. The second time it only finds a crowd in the same coats.](docs/img/overcoat.gif)](https://hornbill.onrender.com)

**[Open the app](https://hornbill.onrender.com)** · [The problem, measured](docs/problem.md) · [How it works](docs/how-it-works.md) · [What stays private](docs/privacy.md) · [We attacked our own users](docs/attack.md) · [The seal](docs/seal.md)

BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

> **Status, 25 December 2026: in testing, and closed for real money.** The whole path has run in a real browser on a copy of BNB Chain mainnet, with the real contracts and proofs. No users and no audit so far. To see the real screens and not only the practice run, open [the app with `#test`](https://hornbill.onrender.com/#test). Do not put money in yet.

## Try it, without a wallet

1. [Open the app](https://hornbill.onrender.com) and press **Try it with play money**. You walk the whole way, among the people who are really in the pool.
2. **Look up a wallet** takes any wallet on BNB Chain and shows who filled it, as anybody can.
3. With Node.js: `npm ci && npm run circuits && npm run quantum` gets the pool's proof files (118 MB), makes a real deposit and a real refill on a copy of BNB Chain, and then attacks [the seal](docs/seal.md). The last step takes one to two minutes. It needs no key.

The free server sleeps when nobody visits, so the first load can take half a minute.

## The problem: one step back

Nobody carries their life savings to the market. With crypto, careful people copy that habit: a big wallet for savings, a small one to pay from. [BNB Chain](https://www.bnbchain.org/en/blog/moving-from-a-centralized-exchange-to-bnb-chain) and [Binance Academy](https://www.binance.com/en/academy/articles/hot-vs-cold-wallet-which-crypto-wallet-should-you-use) teach it. Then the small wallet runs empty, they refill it from their savings, and that payment stays public for good.

> "How do you fund the small wallet? The big and small wallet appear correlated"
>
> [Hacker News, 9 December 2026](https://news.ycombinator.com/item?id=50830112)

We drew 9,500 payments of 5 to 500 USDT on BNB Chain from 22 to 24 December 2026 and looked up who had last filled the wallet that paid. We left out exchanges, companies and very busy wallets, about half of all. Of the personal wallets that remained, **4 in 10** had last been filled from another personal wallet. Behind 1 in 13 stood one with over $1,000 and at least ten times as much, mostly a business or a trader. Behind about 1 in 50, counted on 7,000 of the payments, it looks like somebody's savings. For one whole day we estimate that some 2,000 wallets stood one step in front of what looks like savings. That is a small group: most of the others had an ordinary wallet behind them, the middle one with about 50 dollars. [How we measured, and what it does not show](docs/problem.md).

## What Overcoat does

| Step | You | Overcoat, with the Privacy Pools v2 SDK |
| --- | --- | --- |
| **1. Twelve words** | Write them on paper | Makes a **refill wallet** in your browser, and its pool keys from the words by hashes alone. No wallet to connect, no prompts |
| **2. Your small wallet** | Paste its address | Stops if it finds a payment between it and a wallet of yours that it knows, and leads you to a new account |
| **3. Pay in** | Send USDT and a little BNB from any wallet app | Registers a second key instead of the one that locks your notes, then `prepareYieldDeposit`. 0xbow checks the money, often within an hour |
| **4. Wait two to four weeks, or longer** | Nothing | Plays the attacker: lists everybody who could have sent this refill and says how many others would be suspected before you. While that is fewer than 3, it asks you to wait. Then it picks the day at random, because whoever knows the app looks at the first day it says go. Meanwhile the pool lends the USDT out through Aave, so your part is worth a little more every day |
| **5. Refill** | Press once | The pool's relayer pays a round sum to the small wallet, with some BNB if it has none. `prepareYieldWithdrawRelay`. All refills of one small wallet belong together, so mostly it then asks for a new one. With 500 USDT or more in, that one mostly gets ready while you pay from this one |
| **6. Take money out** | Press once | In private like a refill, or in public if the pool or its relayer is down. `prepareRageQuit` |

No contract of ours. The SDK is the published package, and five of its methods are wrapped at run time, so that nobody is asked about your notes. [How it works, with links into the code](docs/how-it-works.md)

## Does it hold? We attacked our own users

60 made-up people among the real ones refill, and [the attacker](scripts/attack.ts) orders the suspects by time, by amount and by both.

| Whose refill was it? | First suspect right | Among the first three |
| --- | --- | --- |
| 20 of 500 USDT, one hour after paying in | 98% | 100% |
| Refills to which the app says go, 1,216 cases | 0% | 4 to 11% |
| **The same, for somebody who knows the app's rules** | **43 to 72%** | **87 to 95%** |
| **Knowing the rules, and counting what each wallet has ever sent** | **60 to 96%** | **100%** |
| **Having read our code, and looking at the seconds between a wallet's transactions** | **100%** | **100%** |

The 0%, which is rounded, is what the app is built for: it advises against every refill where this attacker would guess right, and you decide. The lines below it are the honest test. Only 4 to 7 other people fit our rules today. For somebody who knows these rules the first suspect was right in 99% of the refills at the beginning of the month we looked at and in 20% at its end, probably because more wallets had come in. And a refill wallet has sent four transactions and nothing else, which gives it away to anybody who counts. So Overcoat hides you from whoever looks one step back, and not yet from somebody who studies the whole pool. [All numbers](docs/attack.md)

**On which day?** Somebody who knows the app looks for refills on the first day it says go, and was right in 95% of those. So the app picks a random day instead: one of 10 for the first small wallet, and one of 21 while there is a filled one to pay from. In our test of first refills they were then right in about two of three cases with 10 days, and in about half with 21. We did not test later small wallets, or the days that the app picks from an estimate while too few others are in.

**How long?** That depends on how much you put in. We let 60 made-up people look every day. With 500 USDT in, the app first said go for a refill of 5 within a week for 4 in 10, within two weeks for 8 in 10, and within 30 days for all. For a refill of 20 it was 2, 4 and 7 in 10. With 100 USDT in, it was 3, 5 and 8 in 10 for a refill of 5, and hardly anybody for 20. The random days come on top. So count on two to four weeks for a small refill, and often on more for a larger one.

## Why not something else?

| Way to refill | Hides your savings from people you pay | What it costs |
| --- | --- | --- |
| From the savings wallet | No | The link stays for good |
| From an exchange | Yes | Fast and cheap, but a company knows you and every refill. If that is fine with you, do this |
| [OneKey's Private Send](https://help.onekey.so/en/articles/15388307-private-send) | Yes | A partner company moves the money, knows both wallets and takes a fee |
| [RAILGUN](https://docs.railgun.org/wiki/learn/railgun-deductions) | Yes, with far more USDT in its pool | 0.25% in and 0.25% out, and one more kind of wallet to learn |
| A second account in 0xbow's own app | Yes, the same pool | You look for old links and judge the crowd yourself. [WenWithdraw](https://wenwithdraw.xyz) gives advice on the day. Its keys come from a signature, and the viewing key is published |
| **Overcoat** | Yes, from whoever looks one step back | About 0.05 USDT a refill, two to four weeks of waiting before the first, or longer, new software that nobody has audited |

The pool, the check, the relayer and paying any address are 0xbow's work. New here is what happens around them: nothing to connect, a stop at old links, an attack on yourself before every refill, a page that asks one party about your savings wallet and another about your small one, and [a seal for later](#and-years-later).

## What can still give you away

- **A small pool.** 53 wallets had put USDT into it by 23 December 2026, and about one new person a day comes in. Each new one hides you better.
- **Time and amount.** Put in many times what you take at once, but no round sum, and wait for the day the app names. At first it often cannot name one yet. When money goes home, leave a good part in the pool: a refill and all the rest add up to your deposit.
- **The look of the refill wallet.** It has sent four transactions and nothing else, a few seconds apart. Only 4 of the pool's 53 wallets had sent exactly four on 24 December 2026, and whoever knows our rules and counts them named the right one first in 92% of the cases. Whoever has read our code and looks at the seconds in between as well was right every time: today nobody else in the pool fits all of that. We tried extra transactions, and they did not help. More people who start with a new wallet would.
- **Repeating it.** All refills of one small wallet belong together for everybody, and whoever comes in later could not have sent the first. So most small wallets are good for one refill, and then the app asks you to take a new one. Take at once what you need for some weeks.
- **Two small wallets, one owner.** Whoever guesses rightly that two small wallets belong together can mostly name the owner. The pool's record does not tell them whether the guess is right. When two refills lay about a month apart, almost no other wallet in the pool fitted our rules both times. The app does not count this.
- **Whoever is asked.** Our server hears of the small wallet and every refill, and sees your IP address. It asks 0xbow for you, so 0xbow, which checks the deposit and runs the relayer, sees that address only when money goes home in private.
- **The maths behind the pool.** The Ethereum Foundation [said on 6 December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that the curve under the pool's proofs should be treated as insecure. A break could let somebody take pooled money. So Overcoat takes 1,000 USDT at most, and you should put in less if losing it would hurt.

[Everything we know that can go wrong](docs/privacy.md), who hears what, and when not to use it.

## And years later?

A chain forgets nothing. The pool leaves encrypted notes there that tie your deposit to your refills, and most accounts list the public half of the key to them next to it: 52 of the 52 registered USDT accounts on 24 December 2026. A large quantum computer could open those one day. So Overcoat makes its keys from the 12 words by hashes alone and never shows the chain the one that locks your notes.

We tried it on a copy of BNB Chain with every private key handed to the attacker: the usual account lay open, the sealed one did not. It protects the link and not the money, and it hides you only among others who sealed theirs, so today hardly at all. It is our own idea, and 0xbow has not reviewed it. [The seal](docs/seal.md)

## The judging lines, answered

| | Where to look |
| --- | --- |
| **Real-world usefulness** | [The problem, measured](docs/problem.md): 9,500 payments, who else has it, and what speaks against us. `npm run measure` does it again, [perhaps only with a free node key of your own](docs/problem.md#measure-again) |
| **Use of v2 features.** "Use the SDK correctly and creatively in the core product flow" | Deposit, withdrawal and yield are the product: [every feature and what is special about it](docs/how-it-works.md#what-we-use-of-the-v2-sdk). The seal is two of the SDK's own options, put together. [What we ran into in SDK 1.1.0](docs/how-it-works.md#what-we-ran-into-in-sdk-110) |
| **User experience.** "Make the private flow easy to complete" | No wallet to connect and nothing to sign in Overcoat: two payments from any wallet app, then one press per refill. [Try it with play money](https://hornbill.onrender.com) |
| **Privacy design.** "Explain what stays private, what could still leak, and how the design reduces exposure" | [What stays private](docs/privacy.md), [the attack](docs/attack.md) |
| **Technical execution** | [What was tested](docs/how-it-works.md#what-was-tested), and how to do it again below |

## What works today

| Part | State |
| --- | --- |
| Front page, practice run, "Look up a wallet" | On the [site](https://hornbill.onrender.com) |
| Filling, refills, both ways home, opening on another device | Tested in a browser on a copy of BNB Chain mainnet. On the site behind [`#test`](https://hornbill.onrender.com/#test) |
| Getting money out [without our site](docs/recovery.md) | With our script: tested on the same copy. With 0xbow's own app: should work by its documented format, not tried |
| Real money, real users, audit | None yet |

On the copy, the pool's contracts, the proofs and the relayer's signed terms are the real ones. Played are the money, 0xbow's approval of the new deposit and the relayer's own transaction.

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
npm test              # words, keys, the list of suspects, limits, who is asked what, the server
npm run test:fork     # deposits, refills, a lying relayer, the seal and the ways out, on a copy of BNB Chain mainnet
npm run quantum       # only the seal: an attacker with every private key (one to two minutes)
npm run test:browser  # the whole path in Chromium (first: npx playwright install chromium)
npm run attack        # guesses who is behind a refill (about five minutes)
npm run attack:days   # the same, by the day of the refill (about ten minutes)
npm run measure       # looks one step back from random paying wallets (the shared node key can be used up: see docs/problem.md)
npm run keys          # counts who has published a viewing key
npm run recover       # gets money out with the 12 words alone
```

The tests need no key. `test:fork`, `quantum`, `test:browser` and `recover` need the proof files from `npm run circuits`. `npm ci` brings the program that makes the copy of BNB Chain (Foundry's `anvil`).

## Folders

| Folder | What is in it |
| --- | --- |
| [`src/core`](src/core) | The refill wallet, the pool, the seal, the list of suspects, the guards. No interface code |
| [`src/threads`](src/threads) | Everything that takes time runs in workers, so the page never waits for it |
| [`src/ui`](src/ui), [`src/film`](src/film) | The screens and the street in the snow |
| [`server`](server) | Serves the page, answers questions about the small wallet, and asks the pool's index and relayer for it. It keeps nothing |
| [`scripts`](scripts) | Attack, measurement, recovery |
| [`test`](test), [`docs`](docs) | Tests and explanations |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, viem, scure-bip39, React. Letters are [Alfa Slab One](https://fonts.google.com/specimen/Alfa+Slab+One) drawn in points, and [Figtree](https://github.com/erikdkennedy/figtree) (both SIL OFL 1.1). The street is modelled, lit and filmed in Blender by scripts of our own.

MIT licensed. What others wrote keeps its own licence, and the built page contains some of it: snarkjs, circomlibjs and ffjavascript, which come with the SDK, are under GPL-3.0. `npm run build` puts the list of all packages with their licences into the page, at `/licenses.md`.
