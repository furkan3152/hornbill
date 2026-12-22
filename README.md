# Hornbill

**Private money needs a private place to rest.** Hornbill is a savings app on BNB Chain built on [Privacy Pools v2](https://docs.privacypools.com). Live page: [hornbill.onrender.com](https://hornbill.onrender.com)

![The clearing, the mist and the hollow tree](docs/img/landing.png)

Savings are the balance you keep longest and add to from the same wallet. On a public chain every top-up tells everyone who ever paid you what you own.

In Hornbill your wallet sits in a **clearing**, where birdwatchers count what you have. You put USDT into Privacy Pools and fly into the **mist**, among the other birds. Later one bird leaves the mist and settles in a hollow tree. The watchers see that it happened; the chain does not say whose bird it was. That is your **nest**: a new address, never funded by your wallet, that holds a T-bill token, gold or Bitcoin and opens only with its own key.

A real hornbill walls itself into its nest and leaves a slit. The name also has a bill in it.

**Status: not open yet.** The nest contract is on BNB Chain mainnet, and the live page takes no deposits until we have walked the whole way with our own money. So far everything below has run against a fork of BNB Chain mainnet: real Privacy Pools contracts, real proofs, real relayer quotes and real swap routes, with no real money. Nothing has been audited. Built for the BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

## Why it needs Privacy Pools

| Without it | What goes wrong |
| --- | --- |
| A fresh wallet | Something has to fund it. That payment is the link, and every top-up repeats it. |
| A mixer | It hides the link but puts you in a crowd with stolen money, which token issuers can block. |
| An exchange | It hides you from the public, but holds your money and knows your name and every amount. |

Privacy Pools v2 is the piece that does all of it at once: you keep the keys, 0xbow screens what comes in, the deposit earns interest while it waits, and one relayed transaction buys the asset at an address your wallet never touched. Interest makes waiting cheap, and waiting is what makes the crowd bigger. Take the pool away and Hornbill is a public wallet with a nice picture.

## The steps

| Step | What happens | Privacy Pools v2 SDK |
| --- | --- | --- |
| **Put in** | USDT becomes ppUSDT, one of four fixed share amounts, and earns Aave interest | key derivation, keystore registration, yield deposit |
| **Wait in the mist** | 0xbow screens the deposit, up to 7 days, while others arrive | note discovery, association-set status, interest earned |
| **Nest** | One relayed transaction spends pool money, buys the asset and delivers it to the nest | withdraw-and-swap with a signed fee quote; the change stays in the pool as a new note |
| **Fly out privately** | A relayer pays out plain USDT to any address, so your wallet does not appear | relayed yield withdrawal, unwrapped to USDT |
| **Take back in public** | The way home when a deposit is refused, or when nothing else answers | ragequit, then redeem |
| **Take out of the nest** | The nest sells for USDT, or sends the token, to any address | none: Hornbill's own contract |

A **flight plan** splits one deposit into 2 to 12 buys, daily, weekly or monthly, over a careful, balanced or aggressive mix. Nothing is bought while the page is closed: when a flight is due, the app prepares it, shows you the price, and you confirm. Keys that could buy on their own would have to live on a server, and we do not want them. You can type a plan as a sentence; fixed rules in the page read it, and nothing is sent. The mixes are presets, not advice.

You can also swap one asset for another inside the nest.

![The app after a private purchase](docs/img/nest.png)

The picture is not decoration. There is one bird in the mist for every four wallets that have deposited, on your account page the mist is thick only when all three privacy checks pass for the smallest purchase, and the nest closes when something arrives in it.

## What stays private, and what does not

| | Anyone can see | What the chain does not prove |
| --- | --- | --- |
| **Put in** | your wallet, the amount, the time | what you do with it next |
| **Nest** | that someone in the pool bought, what, how much, and the nest's address | that it was you, though time and amount can point to you |
| **Hold** | what the nest holds, and that all of it belongs to one person | whose it is |
| **Take out** | the nest, the amount, the destination | your first wallet, unless you send it there |

What can still leak, and what the design does about it:

- **A small crowd.** On 22 Dec 2026, 51 wallets had ever deposited ppUSDT, and the pool held about 5,350 USDT. Before every purchase the app counts, from public data, how many others could have made it and every earlier purchase into the same nest, which it reads back from the chain, so a second device knows them too. It leaves out deposits already taken back, and says "Weak" or "Unknown" in plain words.
- **Amounts.** Deposits come in four fixed share amounts, as the Privacy Pools docs ask apps to do. That helps only once several people use the same one. So far nobody else has, so the first Hornbill deposits stand out, and the app shows the count next to each amount.
- **Two deposits at once.** A purchase paid from two deposits shows that on chain, so only wallets with two deposits can hide you. The app counts just those and says so.
- **Change.** A purchase leaves the rest as a new note. Taking that note back in public shows which purchase it came from and links your wallet to your nest. The app offers the private way out first and asks before the public one.
- **The services in between.** None of them gets your keys. 0xbow runs the screener and the relayer, so it could match your IP address across a deposit and a purchase. Our server and the node behind it answer for both your wallet and your nest. Running the app yourself with your own node removes those two, not 0xbow or LI.FI.
- **Cryptography.** The pool's proofs use BN254, which the Ethereum Foundation [said in December 2026](https://blog.ethereum.org/2026/12/06/bn254-security-warning) should be treated as insecure. A break would let someone forge a proof and take pooled money; [0xbow says](https://0xbow.io/blog/pqai-update-for-privacy-pools) it would not reveal past proofs, and is adding a second verifier. Money in a nest does not depend on it.

More in [THREAT_MODEL.md](THREAT_MODEL.md).

## How your money is guarded

- **The nest says no.** Every order carries the least that must arrive and where. [`Nest.sol`](contracts/src/Nest.sol) measures the balance before and after and undoes everything if it is short, whatever the swap service answered.
- **Prices come from somewhere else.** Quotes come from LI.FI. Bitcoin, gold, BNB and USDT are checked against Chainlink, and without a fresh price there is no trade. No feed on BNB Chain prices the T-bill token, so the app uses a fixed fund price near 100.5 USD, from two years of closes, times the share count that Ondo publishes on chain.
- **Nothing is taken on trust.** Contract addresses are fixed in the code, so a relayer cannot swap in another router. Swap instructions are decoded and must name the right receiver, tokens, amount and minimum. Relayer fees have a ceiling.
- **You see it first.** Every purchase, sale and private payout shows what you pay, the fees, what you should get and the least you will accept, before anything is signed.
- **Never twice.** An attempt is written down before it leaves. If the answer gets lost, a retry can only spend the same notes, and the pool accepts them once.
- **There is always a way out.** The nest opens with its file and passphrase alone, without a wallet, the pool or the relayer. If our courier is down, you sign the order and send it from another wallet.
- **The backup has to work.** A nest cannot be used until you have opened its saved file with your passphrase.

## The nest contract

[`Nest`](contracts/src/Nest.sol) moves tokens only with a hash-based signature: two-level LMS, called HSS in [RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), SHA-256 only, checked on chain by [`LMS.sol`](contracts/src/LMS.sol). No owner, no admin, no upgrade, no ordinary-key path. Its address is computed from the key, so assets can arrive before the contract exists, and it is deployed on its first use.

Each signature uses one of about a million leaves, drawn at random, and may never use it again. The contract marks a leaf as used even when the order fails, and the app writes it down before signing. So the same nest can be opened from two devices: with 50 signatures between them, the chance that any two share a leaf is about 1 in 850, and one repeat alone rarely gives a key away.

The key is random and unrelated to your wallet. It lives in a file you keep, encrypted with your passphrase (scrypt, AES-256-GCM). Lose the file or the passphrase and what is in the nest is gone.

This lock is of a kind quantum computers are not known to break. That covers the nest's own lock only: the tokens, BNB Chain and the pool use today's cryptography.

## What a nest can hold

| Token | Follows | Note |
| --- | --- | --- |
| [SGOVon](https://bscscan.com/token/0xc008c5F579ec1450F20099c39F587547e27c7523) | iShares 0-3 Month Treasury Bond ETF | A claim on Ondo, not on the bills. Trades on US working days, day and night |
| [XAUt](https://bscscan.com/token/0x21cAef8A43163Eea865baeE23b9C2E327696A3bf) | Gold | Sells a little under the gold price |
| [BTCB](https://bscscan.com/token/0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c) | Bitcoin | Binance-pegged |
| [WBNB](https://bscscan.com/token/0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c) | BNB | |

Ondo does not allow US persons or residents of a [list of other countries](https://docs.ondo.finance/ondo-stocks/eligibility.md), and in several more only professional or qualified investors may buy. The app asks you to confirm that you qualify.

## Run it

Needs Node.js 22.18 or newer. The proof files are 118 MB.

```sh
npm ci
npm run circuits   # downloads the Privacy Pools proof files and checks their SHA-256
npm run dev        # http://localhost:5173
```

The front page works as is. Opening an account needs a BNB Chain RPC that answers log queries: copy `.env.example` to `.env` and set `BSC_RPC_URL`. The fork tests need no key.

`npm run build && npm start` runs the production server ([`server.ts`](server.ts)); [`render.yaml`](render.yaml) describes the same for Render.

## Check it

```sh
npm test               # nest contract on a local chain, keys, plans, privacy checks, server
npm run test:contracts # LMS against the RFC 8554 vector, HSS, fuzzing
npm run test:fork      # deposits, purchases, private payout and attacks on a BNB Chain mainnet fork
npm run test:browser   # the whole path clicked through in Chromium
```

The fork tests stand in for two things a fork cannot have: the pool's approval of a brand-new deposit, and the relayer's own transaction, which is sent by impersonating it. Everything else is the live service. The T-bill route needs Ondo's market to be open, normally Sunday evening to Friday evening, New York time.

## Contracts on BNB Chain

| Contract | Address |
| --- | --- |
| `NestFactory` | [`0xbCa5414F5A69efbdaf46482a6425105420fDDBd3`](https://bscscan.com/address/0xbCa5414F5A69efbdaf46482a6425105420fDDBd3) |
| `Nest`, the code every nest runs | [`0x89ca4c7e4cA8eCfD9b2fE5E3f27E6B82ba0CA86a`](https://bscscan.com/address/0x89ca4c7e4cA8eCfD9b2fE5E3f27E6B82ba0CA86a) |

The source of both is [verified on Sourcify](https://repo.sourcify.dev/56/0xbCa5414F5A69efbdaf46482a6425105420fDDBd3) as an exact match. Neither has an owner.

## What is real, what is not finished

| Part | State |
| --- | --- |
| Deposit, note recovery, private purchase, private payout, ragequit | works on a mainnet fork; not yet done with real money |
| Nest, sale to USDT, swap in the nest, courier | works on a mainnet fork; contracts on mainnet, not yet used with real money |
| Flight plans | tested as rules and on a fork; no plan has run for real weeks |
| "Interest earned" line | reads the live feeds; not yet seen with a real deposit |
| Real users | none yet |
| Audit | none |

## Where to look

| Criterion | Where |
| --- | --- |
| Real-world usefulness | "Look up a wallet" and "Watch the story" on the front page |
| Use of v2 features | [`pool.ts`](src/core/pool.ts), [`flows.ts`](src/core/flows.ts), [`spend.ts`](src/core/spend.ts) |
| User experience | [`src/ui`](src/ui), [`src/scene`](src/scene); one screen, and the next step is lit. Buying and paying out privately need no BNB from you; putting in and taking back in public do |
| Privacy design | [`checks.ts`](src/core/checks.ts), [THREAT_MODEL.md](THREAT_MODEL.md) |
| Technical execution | [`contracts`](contracts/src), [`test`](test) |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, LI.FI for routes, OpenZeppelin `Clones`, viem, noble. The LMS signer, its test vectors and the digits of the pixel font come from my earlier project [Bondfire](https://github.com/furkan3152/bondfire); the Solidity verifier, the scene and everything else is new. Letters are [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans) (SIL OFL 1.1).

MIT licensed.
