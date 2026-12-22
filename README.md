# Hornbill

**Anyone who knows your wallet address can see how much you own. Hornbill moves your savings through a shared pool into a separate vault that is not openly tied to your wallet.**

![Hornbill's front page](docs/img/landing.png)

**[Open the app](https://hornbill.onrender.com)** · [How it works](docs/how-it-works.md) · [Threat model](docs/threat-model.md) · [Vault contract](https://bscscan.com/address/0xbCa5414F5A69efbdaf46482a6425105420fDDBd3)

BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

> **Status, 22 December 2026: not open for money yet.** The vault contract is on BNB Chain mainnet. The full path has run only on a fork, a local copy of BNB Chain mainnet, with no real money. No mainnet deposit, no users and no audit so far.

## Try it in one minute, without a wallet

1. [Open the app](https://hornbill.onrender.com) and press **See how it works**: five short pictures.
2. Press **Look up a wallet**, then **Try one of Binance’s**. That is what a stranger sees of any wallet, yours too.
3. Press **Details and risks** for what stays visible.

The free server sleeps when nobody visits, so the first load can take a minute.

## The problem

Maya keeps savings in USDT. On Friday she splits a dinner bill and sends a friend 20 USDT. From that day the friend can open a block explorer and see her whole balance, and every time she adds to it. So can anyone that friend shows it to.

A new wallet does not fix this: she has to fill it from the old one, and that payment is the link. Savings make it worse, because she tops up again and again.

(Maya is an example, not a user.)

## What Hornbill does

| Step | What you do | What Privacy Pools v2 does | Code |
| --- | --- | --- | --- |
| **1. Put in** | Move USDT from your wallet into the pool | Yield deposit: USDT becomes ppUSDT and earns Aave interest. `prepareYieldDeposit` | [`flows.ts`](src/core/flows.ts) |
| **2. Wait** | Nothing. It often takes an hour, 7 days at most | 0xbow screens the deposit; the SDK finds your notes and their status. `discoverNotes`, `yieldFor().earned` | [`pool.ts`](src/core/pool.ts) |
| **3. Buy** | Pick T-bill tokens, gold, Bitcoin or BNB | One relayed transaction leaves the pool, swaps and delivers to your vault. Your wallet signs nothing. `relayWithdrawAndSwap` | [`spend.ts`](src/core/spend.ts) |
| **4. Take out** | Sell or send from the vault, to any address | Not used: this is Hornbill's own [contract](contracts/src/Nest.sol) | [`exit.ts`](src/core/exit.ts) |

Two more ways out of the pool: a private payout in USDT (`prepareYieldWithdrawRelay`), and taking a deposit back in public if it is refused or a service is down (`prepareRageQuit`). You can also spread buys over weeks with a [plan](docs/how-it-works.md#buying-plans).

![The app after a private purchase, on the fork](docs/img/vault.png)

## Why it needs Privacy Pools

| Instead of it | What goes wrong |
| --- | --- |
| A new wallet | Something has to fill it, and that payment points back to you |
| A mixer | Your money sits with stolen money, which token issuers can block |
| An exchange | It holds your money and knows your name and every amount |

Privacy Pools screens deposits, leaves the keys with you and pays interest while you wait. Waiting is what makes the crowd bigger. Without the pool, Hornbill would be an ordinary public wallet.

**Why a separate vault?** The pool cannot hold T-bill tokens, gold or Bitcoin. The vault can, and it opens only with its own key, which has nothing to do with your wallet.

## What stays private, and what does not

| | Everyone can see | The chain does not show |
| --- | --- | --- |
| **Put in** | your wallet, the amount, the time | what you do with it next |
| **Buy** | that someone in the pool bought, what, how much, and the vault's address | that it was you |
| **Hold** | what the vault holds, and that it all belongs to one person | whose it is |
| **Take out** | the vault, the amount, the destination | your first wallet, unless you send it there |

What can still give you away, and what we do about it:

- **A small crowd.** About 50 wallets had ever deposited ppUSDT by 22 December 2026. Amount and time can point to you. Before each purchase the app counts, from public data, how many others could have made it, and says "Weak" when it is few.
- **Unusual amounts.** Deposits come in four fixed sizes. That helps only once several people use the same one, so the first Hornbill users stand out.
- **The services.** 0xbow, our server and its node could match your IP address across steps. None of them gets your keys. Running the app yourself removes our server, not 0xbow.
- **BN254.** The Ethereum Foundation [said in December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that this curve, which the pool's proofs use, should be treated as insecure. A break could let someone take money that is in the pool. [0xbow says](https://0xbow.io/blog/pqai-update-for-privacy-pools) past proofs would not be revealed, and is adding a second verifier. The vault does not use BN254: its lock is a hash-based signature.

Everyone who could try, and what each one learns: [threat model](docs/threat-model.md).

## What works today

| Part | State |
| --- | --- |
| Front page, wallet lookup, public pool data | live |
| Vault contract | on mainnet, source [verified](https://repo.sourcify.dev/56/0xbCa5414F5A69efbdaf46482a6425105420fDDBd3), not yet used with real money |
| Deposit, private purchase, private payout, public way back | tested on a mainnet fork |
| Sale, swap and withdrawal from the vault | tested on a mainnet fork |
| Buying plans | tested on a fork; none has run for real weeks |
| Real users, audit | none |

On the fork the pool contracts, proofs, relayer quotes and swap routes are the real ones. Two things are stood in for: the pool's approval of a new deposit, and the relayer's own transaction.

## For the judges

| Criterion | Where to look |
| --- | --- |
| Real-world usefulness, 30% | [The problem](#the-problem); **Look up a wallet** in the app |
| Use of v2 features, 25% | [What Hornbill does](#what-hornbill-does): yield deposit, screening status, interest, withdraw-and-swap, private payout, ragequit |
| User experience, 20% | One screen, three buttons, and the next step is lit. After the deposit, buying and paying out need no wallet signature and no BNB |
| Privacy design, 15% | [What stays private](#what-stays-private-and-what-does-not); the checks in [`checks.ts`](src/core/checks.ts); [threat model](docs/threat-model.md) |
| Technical execution, 10% | [`contracts`](contracts), [`test`](test), and how [money is guarded](docs/how-it-works.md#how-your-money-is-guarded) |

## Contracts on BNB Chain

| Contract | Address |
| --- | --- |
| Vault factory, `NestFactory` | [`0xbCa5414F5A69efbdaf46482a6425105420fDDBd3`](https://bscscan.com/address/0xbCa5414F5A69efbdaf46482a6425105420fDDBd3) |
| Vault code, `Nest` | [`0x89ca4c7e4cA8eCfD9b2fE5E3f27E6B82ba0CA86a`](https://bscscan.com/address/0x89ca4c7e4cA8eCfD9b2fE5E3f27E6B82ba0CA86a) |

Neither has an owner or an upgrade path.

## Run it

Needs Node.js 22.18 or newer. The proof files are 118 MB.

```sh
npm ci
npm run circuits   # downloads the Privacy Pools proof files and checks their SHA-256
npm run dev        # http://localhost:5173
```

The front page works as is. Opening an account needs a BNB Chain RPC that answers log queries: copy `.env.example` to `.env` and set `BSC_RPC_URL`. The fork tests need no key.

`npm run build && npm start` runs the production server ([`server/index.ts`](server/index.ts)); [`render.yaml`](render.yaml) describes the same for Render.

## Check it

```sh
npm test               # vault contract on a local chain, keys, plans, privacy checks, server
npm run test:contracts # LMS against the RFC 8554 vector, HSS, fuzzing
npm run test:fork      # deposits, purchases, private payout and attacks on a BNB Chain mainnet fork
npm run test:browser   # the whole path clicked through in Chromium
```

The fork tests stand in for two things a fork cannot have: the pool's approval of a brand-new deposit, and the relayer's own transaction, which is sent by impersonating it. Everything else is the live service. The T-bill route needs Ondo's market to be open, normally Sunday evening to Friday evening, New York time.

## Folders

| Folder | What is in it |
| --- | --- |
| [`src/core`](src/core) | pool, purchases, privacy checks, vault keys, plans; no interface code |
| [`src/ui`](src/ui), [`src/scene`](src/scene) | the screens and the forest |
| [`contracts`](contracts) | the vault and its tests |
| [`server`](server) | serves the page, reads the chain, and sends signed vault orders |
| [`test`](test) | unit, local-chain, fork and browser tests |
| [`docs`](docs) | how it works, threat model |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, LI.FI for routes, OpenZeppelin `Clones`, viem, noble. The LMS signer, its test vectors and the digits of the pixel font come from my earlier project [Bondfire](https://github.com/furkan3152/bondfire); everything else was built for this hackathon. Letters are [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans) (SIL OFL 1.1).

MIT licensed.
