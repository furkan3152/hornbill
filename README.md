# Overcoat

**They see your pocket. Not your savings.**

You pay people from a small wallet. Overcoat refills it out of a pool that many people share, [Privacy Pools v2](https://docs.privacypools.com) on BNB Chain. Whoever looks one step back finds the pool, not your savings. Before every refill it plays the attacker against you and tells you when it is too early.

The pool leaves encrypted notes on the chain that could still tie your two wallets together one day. Overcoat locks yours with a key that never goes there, so the keys that anybody can read do not open them, even if a quantum computer works out the private half of each. That hides you among the others who do the same, and today there are hardly any.

[![A snowy street at night. Somebody in an overcoat pays at a kiosk, and a torch follows the footprints back to the house where the savings are. The second time it only finds a crowd in the same coats.](docs/img/overcoat.gif)](https://hornbill.onrender.com)

**[Open the app](https://hornbill.onrender.com)** · [The problem, measured](docs/problem.md) · [How it works](docs/how-it-works.md) · [What stays private](docs/privacy.md) · [The seal](docs/seal.md) · [We attacked our own users](docs/attack.md)

BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

> **Status, 24 December 2026: in testing, and closed for real money.** The whole path has run in a real browser on a copy of BNB Chain mainnet, with the real contracts and proofs. No mainnet deposit, no users and no audit so far. To see the real screens and not only the practice run, open [the app with `#test`](https://hornbill.onrender.com/#test). Do not put money in yet.

## Try it, without a wallet

1. [Open the app](https://hornbill.onrender.com) and press **Try it with play money**. You walk the whole way on the real screens, among the people who are really in the pool.
2. **Look one step back** takes any wallet on BNB Chain and shows who filled it, as anybody can.
3. **Break the seal** gives an attacker the private key behind every public one and lets them open made-up accounts, usual and sealed ones.
4. With Node.js: `npm ci && npm run quantum` makes a real deposit and a real refill on a copy of BNB Chain and then attacks both accounts. It takes about a minute and needs no key.

The free server sleeps when nobody visits, so the first load can take half a minute.

## The problem has two halves

**Today: one step back.** Nobody carries their life savings to the market. With crypto, careful people copy that habit: a big wallet for savings, a small one to pay from. [BNB Chain](https://www.bnbchain.org/en/blog/moving-from-a-centralized-exchange-to-bnb-chain) and [Binance Academy](https://www.binance.com/en/academy/articles/hot-vs-cold-wallet-which-crypto-wallet-should-you-use) teach it. Then the small wallet runs empty, they refill it from the big one, and that payment stays public for good.

> "How do you fund the small wallet? The big and small wallet appear correlated"
>
> [Hacker News, 9 December 2026](https://news.ycombinator.com/item?id=50830112)

We drew 9,500 payments of 5 to 500 USDT on BNB Chain from 22 to 24 December 2026 and looked who had last filled the wallet that paid. We left out exchanges, companies and very busy wallets, about half of all. Of the personal wallets that remained, **4 in 10** had last been filled from another personal wallet. Behind 1 in 13 stood one with over $1,000 and at least ten times as much, mostly a business or a trader. Behind about 1 in 50 it looks like somebody's savings. [How we measured, and what it does not show](docs/problem.md).

**Later: the chain forgets nothing.** A refill through a privacy pool closes the first half. But the usual way leaves the answer on the chain all the same, encrypted, next to the public halves of the keys that open it. On 24 December 2026, **52 of the 52** registered wallets that had put USDT into this pool had published the public half of that key, as its documents say. With all its coins it was 97 of 136.

> "An adversary can record encrypted note data now and attempt to decrypt it as cryptanalytic capabilities improve."
>
> BNB Chain, [privacy white paper](https://bnbchain.ghost.io/content/files/2026/12/1207_BNB_Chain_Privacy_Whitepaper.pdf), December 2026, section 10

Money can move to new locks when that day comes. A secret that lies on the chain cannot be taken back. So the link has to be sealed when it is made.

## What Overcoat does

| Step | You | Overcoat, with the Privacy Pools v2 SDK |
| --- | --- | --- |
| **1. Twelve words** | Write them on paper | Makes a **refill wallet** in your browser, and its pool keys from the words by hashes alone. No wallet to connect, no prompts |
| **2. Your small wallet** | Paste its address | Stops if it finds a payment between it and a wallet of yours that it knows, and leads you to a new account |
| **3. Fill it** | Send USDT and a little BNB from any wallet app | Registers a second key instead of the one that locks your notes, then `prepareYieldDeposit`. 0xbow checks the money, often within an hour |
| **4. Wait a week or two** | Nothing | Plays the attacker: lists everybody who could have sent this refill and says how many look more suspicious than you. While that is fewer than 3, it asks you to wait. Meanwhile the pool lends the USDT out through Aave |
| **5. Refill** | Press once | The pool's relayer pays a round sum to the small wallet, with some BNB if it has none. `prepareYieldWithdrawRelay`. Mostly it then asks for a new small wallet, because all refills of one belong together |
| **6. Take it home** | Press once | In private like a refill, or in public if the pool or its relayer is down. `prepareRageQuit` |

No contract of ours. The SDK is the published package, and five of its methods are wrapped at run time, so that nobody is asked about your notes. [How it works, with links into the code](docs/how-it-works.md)

## Does it hold? We attacked it twice

**By guessing.** 60 made-up people among the real ones refill, and [the attacker](scripts/attack.ts) orders the suspects by time, by amount and by both.

| Whose refill was it? | First suspect right | Among the first three |
| --- | --- | --- |
| 20 of 500 USDT, one hour after paying in | 98% | 100% |
| Refills that the app lets through, 1,227 cases | 0% | 4 to 11% |
| **The same, for somebody who knows the app's rules** | **44 to 72%** | **87 to 95%** |
| **Knowing the rules, and counting what each wallet has ever sent** | **60 to 96%** | **100%** |

The 0%, which is rounded, is what the app is built for: it refuses every refill where this attacker would guess right. The lines below it are the honest test. Only 4 to 7 other people fit our rules today. And a refill wallet has sent four transactions and nothing else, which gives it away to anybody who counts. So Overcoat hides you from whoever looks one step back, and not yet from somebody who studies the whole pool. [All numbers](docs/attack.md)

How long you wait depends on how much you put in. A refill of 20 from 500 USDT was ready after a week in 4 of 10 cases and after two weeks in 6 of 10. From 100 USDT it almost never was, but a refill of 5 was, in 1 of 4 and in 9 of 10.

**By opening, with keys that nobody has today.** On a copy of BNB Chain, a usual account and a sealed one refill with real proofs. Then the attacker gets the private key behind every public one. The usual account lies open in three ways, the sealed one in none that we tried.

The limit: whoever could open everybody else's notes could cross those people out, and is left with those who sealed theirs. Alone it hides nothing from them, with ten others it holds. It protects the link and not the money. It is our own idea, and 0xbow has not reviewed it. [The seal](docs/seal.md)

## Why not something else?

| Way to refill | Hides your savings from people you pay | What it costs |
| --- | --- | --- |
| From the big wallet | No | The link stays for good |
| From an exchange | Yes | Fast and cheap, but a company knows you and every refill. If that is fine with you, do this |
| [OneKey's Private Send](https://help.onekey.so/en/articles/15388307-private-send) | Yes | A partner company moves the money, knows both wallets and takes a fee |
| [RAILGUN](https://docs.railgun.org/wiki/learn/railgun-deductions) | Yes, with far more USDT in its pool | 0.25% in and 0.25% out, and one more kind of wallet to learn |
| A second account in 0xbow's own app | Yes, the same pool | You look for old links, choose the day and judge the crowd yourself. Its keys come from a signature, and the viewing key is published |
| **Overcoat** | Yes, from whoever looks one step back | About 0.05 USDT a refill, a week or two of waiting, new software that nobody has audited |

The pool, the check, the relayer and paying any address are 0xbow's work. New here is what happens around them: nothing to connect, a stop at old links, an attack on yourself before every refill, a page that asks one party about your big wallet and another about your small one, and the seal.

## What can still give you away

- **A small pool.** 53 wallets had put USDT into it by 23 December 2026, and about one new person a day comes in. Each new one hides you better.
- **Time and amount.** Put in many times what you take at once, and wait until the app says go.
- **The look of the refill wallet.** It has sent four transactions and nothing else. Only 4 of the pool's 53 wallets looked like that on 24 December 2026, so whoever counts them guesses best of all: in our attack the first suspect was right in 92% of the cases. More people like you would change that, and nothing else we know.
- **Repeating it.** All refills of one small wallet belong together for everybody, and whoever comes in later could not have sent the first. So most small wallets are good for one refill, and then the app asks you to take a new one. Take at once what you need for some weeks.
- **Whoever is asked.** Our server hears of the small wallet and every refill, and sees your IP address. It asks 0xbow for you, so 0xbow, which checks the deposit and runs the relayer, sees that address only when money goes home in private.
- **The maths behind the pool.** The Ethereum Foundation [said on 6 December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that the curve under the pool's proofs should be treated as insecure. A break could let somebody take pooled money. So Overcoat takes 1,000 USDT at most, and you should put in less if losing it would hurt.

[Everything we know that can go wrong](docs/privacy.md), who hears what, and when not to use it.

## The judging lines, answered

| | Where to look |
| --- | --- |
| **Real-world usefulness** | [The problem, measured](docs/problem.md): 9,500 payments, who else has it, and what speaks against us. `npm run measure` does it again |
| **Use of v2 features.** "Use the SDK correctly and creatively in the core product flow" | Deposit, withdrawal and yield are the product: [every feature and what is special about it](docs/how-it-works.md#what-we-use-of-the-v2-sdk). The seal is two of the SDK's own options, put together. [What we ran into in SDK 1.1.0](docs/how-it-works.md#what-we-ran-into-in-sdk-110) |
| **User experience.** "Make the private flow easy to complete" | No wallet to connect and nothing to sign in Overcoat: two payments from any wallet app, then one press per refill. [Try it with play money](https://hornbill.onrender.com) |
| **Privacy design.** "Explain what stays private, what could still leak, and how the design reduces exposure" | [What stays private](docs/privacy.md), [the attack](docs/attack.md), [the seal](docs/seal.md) |
| **Technical execution** | [What was tested](docs/how-it-works.md#what-was-tested), and how to do it again below |

## What works today

| Part | State |
| --- | --- |
| Front page, practice run, one step back, breaking the seal | On the [site](https://hornbill.onrender.com) |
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

Needs Node.js 22.18 or newer.

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB, checked against their SHA-256
npm run dev        # http://localhost:5173
```

The front page and the practice run work as they are. For the rest, copy `.env.example` to `.env` and set `BSC_RPC_URL` to an Alchemy endpoint for BNB Chain: with it the server reads the history of a small wallet. `npm run build && npm start` runs the production server, and [`render.yaml`](render.yaml) describes it for Render.

## Check it

```sh
npm test              # words, keys, the list of suspects, limits, who is asked what, the server
npm run test:fork     # deposits, refills, a lying relayer, the seal and the ways out, on a copy of BNB Chain mainnet
npm run quantum       # only the seal: an attacker with every private key (about a minute)
npm run test:browser  # the whole path in Chromium (first: npx playwright install chromium)
npm run attack        # guesses who is behind a refill (about five minutes)
npm run measure       # looks one step back from random paying wallets
npm run keys          # counts who has published a viewing key
npm run recover       # gets money out with the 12 words alone
```

The tests need no key. `npm ci` brings the program that makes the copy of BNB Chain (Foundry's `anvil`).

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

MIT licensed.
