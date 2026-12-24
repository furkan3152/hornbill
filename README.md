# Hornbill

**They see your pocket. Not your nest.**

You pay people from a small wallet. Hornbill refills it out of [Privacy Pools](https://docs.privacypools.com), so whoever looks one step back finds a pool that many people share and not your savings. Built with the Privacy Pools v2 SDK, on BNB Chain.

[![The practice run in nine pictures](docs/img/hornbill.gif)](https://hornbill.onrender.com)

**[Open the app](https://hornbill.onrender.com)** · [How it works](docs/how-it-works.md) · [What stays private](docs/privacy.md) · [The problem, measured](docs/problem.md)

BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

> **Status, 24 December 2026: in testing, no real money yet.** The whole path has run in a real browser on a copy of BNB Chain mainnet, with the real contracts and proofs. No mainnet deposit, no users and no audit so far.

## Try it in two minutes, without a wallet

1. [Open the app](https://hornbill.onrender.com) and press **Try it with play money**. You walk the whole way on the real screens. The people it counts are the ones who are really in the pool.
2. Press **What do they see?** and paste any wallet on BNB Chain. The page looks one step back, as anybody can.
3. **How it works** tells the story in five pictures. **Details and risks** says what Hornbill does not hide.

The free server sleeps when nobody visits, so the first load can take half a minute.

## The problem

Nobody carries their life savings to the market. With crypto, careful people copy that habit: a big wallet for savings, a small one to pay from. Then the small one runs empty and they refill it from the big one. That payment stays public for good. Whoever they pay can open the small wallet in a block explorer, look one step back and read the savings.

> "Why not pay from a wallet that has limited funds and keep the big wallet offline or something like that?" ([source](https://news.ycombinator.com/item?id=50829987))
>
> "How do you fund the small wallet? The big and small wallet appear correlated" ([source](https://news.ycombinator.com/item?id=50830112))
>
> Two people on Hacker News, 9 December 2026

On 23 and 24 December 2026 we drew 9,500 payments of 5 to 500 USDT on BNB Chain and looked who had last filled the wallet that paid:

- **4 in 10** of these wallets had last been filled from another personal wallet, and more than half of those by the same one twice or more within a month.
- Behind **1 in 13** stood a wallet with over $1,000 and at least ten times what the small one held. Most of these look like a business or a trader. Behind about **1 in 50** it looks like somebody's savings.

Wallets that pay often come up more easily. [How we measured and what it does not show](docs/problem.md). `npm run measure` does it again.

## What Hornbill does

| Step | You | Hornbill, with the Privacy Pools v2 SDK |
| --- | --- | --- |
| **1. Twelve words** | Write them on paper | Makes a **refill wallet** in your browser. No wallet to connect, no prompts |
| **2. Your small wallet** | Paste its address | Stops if it ever had a payment with your big wallet: that link stays for good, and refilling in private would change nothing |
| **3. Fill it** | Send USDT and a little BNB from any wallet app | `registerKeystore`, `prepareYieldDeposit`. Then 0xbow screens the money, often within an hour |
| **4. Wait a few days** | Nothing | Counts how many other people came in after you and could have sent this refill, and how many of them with a sum as small as yours. `discoverNotes` |
| **5. Refill** | Press once | The pool's relayer pays a round sum to the small wallet, with some BNB if it has none. `prepareYieldWithdrawRelay` |
| **6. Take it home** | Press once | In private like a refill, or in public if the pool or its relayer is down. `prepareRageQuit` |

[How it works, with links into the code](docs/how-it-works.md)

## Why Privacy Pools

Hornbill has no pool of its own and is nothing without this one. A private refill needs four things, and Privacy Pools v2 has them all:

| A private refill needs | Privacy Pools v2 |
| --- | --- |
| Other people to stand among | One USDT pool on BNB Chain, open to everybody and not only to our users |
| Money that was checked | 0xbow screens every deposit. Only an approved one can be paid out in private |
| Round sums to any address, with BNB for its first fee | The relayer does it all in one payment, and the refill wallet does not appear in it |
| A way out that needs nobody's yes | Whoever paid in can take the money back in public, also after a refusal |

[Which parts of the SDK we use, and for what](docs/how-it-works.md#what-we-use-of-the-v2-sdk)

## Why not something else?

| Way to refill | Hides your savings from people you pay | What it costs |
| --- | --- | --- |
| From the big wallet | No | The link stays for good |
| From an exchange | Yes | Fast and cheap, but a company knows you and every refill. If that is fine with you, do this |
| [OneKey's Private Send](https://help.onekey.so/en/articles/15388307-private-send) | Yes | A partner company moves the money, knows both wallets and takes a fee |
| [RAILGUN](https://docs.railgun.org/wiki/learn/railgun-deductions) | Yes, with far more USDT in its pool | 0.25% in and 0.25% out, and one more kind of wallet to learn |
| A second account in 0xbow's own app | Yes, the same pool | You look for old links, choose the day and judge the crowd yourself |
| **Hornbill** | Yes, from whoever looks one step back. Not from somebody who studies the whole pool, as long as it is this small | About 0.05 USDT a refill, days of waiting, new software |

The pool, the screening, the relayer and paying any address are 0xbow's work. New here is what happens around them: nothing to connect, a stop at old links, one honest count over all refills of a wallet, and a page that asks one party about your big wallet and another about your small one ([with two exceptions](docs/privacy.md#who-hears-what)).

## What stays private, and what does not

| | Everyone can see | The chain does not show |
| --- | --- | --- |
| **Fill** | Your big wallet paid the refill wallet, and what that put into the pool | What becomes of it |
| **Refill** | The pool paid your small wallet, how much and when | Whose money it was |

What can still give you away:

- **A small pool.** 53 wallets had put USDT into it by 23 December 2026, and about one new person a day comes in. So we [attacked our own made-up users](docs/attack.md). An hour after the deposit, the first guess by time is right in 97% of the cases, after a week in none. That is why the page counts first and tells you to wait.
- **Your small sum.** Waiting does not help against somebody who suspects the smallest deposits first: that guess is right in 7 of 10 cases, because few people put in so little.
- **Your new wallet.** The refill wallet has made four transactions and nothing else. Only 4 of the pool's 53 wallets looked like that on 24 December 2026, so somebody who looks them all up can pick yours out. Against this and against the small sum only one thing helps: more people like you.
- **Repeating it.** All refills of one small wallet belong together for everybody. After two or three, take a new one.
- **0xbow.** It checks the deposit and runs the only relayer, and it sees your IP address both times.
- **The maths behind the pool.** The Ethereum Foundation [said on 6 December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that the curve under the pool's proofs should be treated as insecure. A break could let somebody take pooled money. So Hornbill takes at most 250 USDT.

[Everything we know that can go wrong](docs/privacy.md), who hears what, and when not to use it. `npm run attack` repeats the attack on the public record of today.

## What works today

| Part | State |
| --- | --- |
| Front page, practice run, one step back | On the [site](https://hornbill.onrender.com) |
| Filling, refills, both ways home, opening on another device | Tested in a browser on a copy of BNB Chain mainnet |
| Getting money out [without Hornbill](docs/recovery.md) | Tested on the same copy |
| Real money, real users, audit | None yet |

On the copy, the pool's contracts, the proofs and the relayer's signed terms are the real ones. Played are the money, 0xbow's approval of the new deposit and the relayer's own transaction.

## Contracts on BNB Chain

Hornbill needs no contract of its own. These are 0xbow's, as named by its [SDK](https://docs.privacypools.com) and fixed in [config.ts](src/core/config.ts):

| Contract | Address |
| --- | --- |
| Pool vault | [`0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed`](https://bscscan.com/address/0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed) |
| Entrypoint | [`0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3`](https://bscscan.com/address/0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3) |
| Router for deposits and payouts | [`0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16`](https://bscscan.com/address/0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16) |
| Keystore | [`0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71`](https://bscscan.com/address/0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71) |
| ppUSDT, the pool's form of USDT | [`0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2`](https://bscscan.com/address/0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2) |

An earlier version of Hornbill moved savings into a vault with a hash-based lock. It is kept on the [`vault`](https://github.com/furkan3152/hornbill/tree/vault) branch and is not part of this entry.

## Run it

Needs Node.js 22.18 or newer.

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB, checked against their SHA-256
npm run dev        # http://localhost:5173
```

The front page and the practice run work as they are. For the rest, copy `.env.example` to `.env` and set `BSC_RPC_URL` to an Alchemy endpoint for BNB Chain. `npm run build && npm start` runs the production server, and [`render.yaml`](render.yaml) describes it for Render.

## Check it

```sh
npm test              # words, counting, limits, who is asked what, the server
npm run test:fork     # deposits, refills, a lying relayer and the ways out, on a copy of BNB Chain mainnet
npm run test:browser  # the whole path in Chromium (first: npx playwright install chromium)
npm run attack        # guesses who is behind a refill, with made-up users in the pool's real record (ten minutes)
npm run measure       # looks one step back from random paying wallets
npm run recover       # gets money out with the 12 words alone
```

## Folders

| Folder | What is in it |
| --- | --- |
| [`src/core`](src/core) | The refill wallet, the pool, the count, the guards. No interface code |
| [`src/ui`](src/ui), [`src/scene`](src/scene) | The screens and the forest |
| [`server`](server) | Serves the page and answers questions about the small wallet. It keeps nothing |
| [`scripts`](scripts) | Attack, measurement, recovery |
| [`test`](test), [`docs`](docs) | Tests and explanations |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, viem, scure-bip39, React. The digits of the pixel font come from my earlier project [Bondfire](https://github.com/furkan3152/bondfire). Letters are [Figtree](https://github.com/erikdkennedy/figtree) and [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans) (SIL OFL 1.1).

MIT licensed.
