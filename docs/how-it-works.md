# How it works

[Back to the README](../README.md). In the code a vault is called `Nest`, and the part of our server that sends its orders is called `courier`.

## How your money is guarded

- **The vault says no.** Every order carries the least that must arrive and where. [`Nest.sol`](../contracts/src/Nest.sol) measures the balance before and after and undoes everything if it is short, whatever the swap service answered.
- **Prices come from somewhere else.** Quotes come from LI.FI. Bitcoin, gold, BNB and USDT are checked against Chainlink, and without a fresh price there is no trade. No feed on BNB Chain prices the T-bill token, so the app uses a fixed fund price near 100.5 USD, from two years of closes, times the share count that Ondo publishes on chain.
- **Nothing is taken on trust.** Contract addresses are fixed in the code, so a relayer cannot swap in another router. Swap instructions are decoded and must name the right receiver, tokens, amount and minimum. Relayer fees have a ceiling.
- **You see it first.** Every purchase, sale and private payout shows what you pay, the fees, what you should get and the least you will accept, before anything is signed. If a purchase price runs out in between, the app accepts a new minimum up to 0.1% lower; beyond that it asks you again.
- **Never twice.** An attempt is written down before it leaves. If the answer gets lost, a retry can only spend the same notes, and the pool accepts them once.
- **There is always a way out.** The vault opens with its file and passphrase alone, without a wallet, the pool or the relayer. If our server cannot send orders, for example because it is out of BNB, you sign the order and send it from another wallet. If the whole server is down, you run your own copy of the app first.
- **The backup has to work.** A vault cannot be used until you have opened its saved file with your passphrase.

## The vault contract

[`Nest`](../contracts/src/Nest.sol) moves tokens only with a hash-based signature: two-level LMS, called HSS in [RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), SHA-256 only, checked on chain by [`LMS.sol`](../contracts/src/LMS.sol). No owner, no admin, no upgrade, no ordinary-key path. Its address is computed from the key, so assets can arrive before the contract exists, and it is deployed on its first use.

Each signature uses one of about a million leaves, drawn at random, and may never use it again. The contract marks a leaf as used even when the order fails, and the app writes it down before signing. So the same vault can be opened from two devices: with 50 signatures between them, the chance that any two share a leaf is about 1 in 850, and one repeat alone rarely gives a key away.

The key is random and unrelated to your wallet. It lives in a file you keep, encrypted with your passphrase (scrypt, AES-256-GCM). Lose the file or the passphrase and what is in the vault is gone.

This lock is of a kind quantum computers are not known to break. That covers the vault's own lock only: the tokens, BNB Chain and the pool use today's cryptography.

## What a vault can hold

| Token | Follows | Note |
| --- | --- | --- |
| [SGOVon](https://bscscan.com/token/0xc008c5F579ec1450F20099c39F587547e27c7523) | iShares 0-3 Month Treasury Bond ETF | A claim on Ondo, not on the bills. Trades on US working days, day and night |
| [XAUt](https://bscscan.com/token/0x21cAef8A43163Eea865baeE23b9C2E327696A3bf) | Gold | Sells a little under the gold price |
| [BTCB](https://bscscan.com/token/0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c) | Bitcoin | Binance-pegged |
| [WBNB](https://bscscan.com/token/0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c) | BNB | |

Ondo does not allow US persons or residents of a [list of other countries](https://docs.ondo.finance/ondo-stocks/eligibility.md), and in several more only professional or qualified investors may buy. The app asks you to confirm that you qualify.

## Buying plans

A plan splits one deposit into 2 to 12 buys, daily, weekly or monthly, over a careful, balanced or aggressive mix. The mixes are presets, not advice.

Nothing is bought while the page is closed. When a buy is due, the app prepares it, shows you the price, and you confirm. Keys that could buy on their own would have to live on a server, and we do not want them.

You can type a plan as a sentence. Fixed rules in the page read it ([`plan.ts`](../src/core/plan.ts)); nothing is sent, and no AI is involved.

A plan can also bring the next buy forward when the price is 10% below its 30-day middle. In our test on past prices this did not lower the average price for Bitcoin or BNB, and the app says so next to the switch.

## The picture is a reading

There is one bird over the water for every four wallets that have deposited. On your account page the mist is thick only when all three privacy checks pass for the smallest purchase. The hole in the tree closes when something arrives in your vault.

A real hornbill walls itself into its nest and leaves a slit. The name also has a bill in it.
