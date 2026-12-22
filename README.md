# Hornbill

Save in US Treasury bills, out of sight. Live page: [hornbill.onrender.com](https://hornbill.onrender.com)

![The clearing, the mist and the hollow tree](docs/img/landing.png)

Your wallet sits in a **clearing**. Birdwatchers stand there all day, and anyone can be one: they see what you have and where it goes. Put USDT into a shared private pool and you fly into the **mist**, among the other birds. Later one bird leaves the mist and settles in a hollow tree. The watchers see that it happened, not whose bird it was. That is your **nest**: it holds Treasury bills, and because savings sit for years, it opens only with a signature type that quantum computers are not known to break.

A real hornbill walls itself into its nest and leaves a slit. The name also has a bill in it.

**Status: not open yet.** The live page opens accounts but takes no deposits. Everything below runs against a fork of BNB Chain mainnet: real Privacy Pools contracts, real proofs, real relayer quotes and real swap routes, with no real money. Nothing has been audited. Built for the BNB Privacy Hackathon, track _Privacy Pools: Private Payments, Swaps, and Yield_.

## The three steps

| Step                | What happens                                                                                        | Privacy Pools v2 SDK                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Put in**          | USDT goes into the pool as ppUSDT and earns Aave interest while it hides                            | key derivation, keystore registration, yield deposit, interest earned             |
| **Wait in the mist** | The pool screens the deposit (up to 7 days) while other people's deposits pile up around it         | note discovery, association-set status, ragequit ("Take back in public")          |
| **Nest**            | One relayed transaction spends the pool money, buys [SGOVon] and delivers it to your vault          | relayed withdraw-and-swap with a signed fee quote, change note back into the pool |
| **Take out**        | The vault sells for USDT, or sends the token, to any address you name                               | none: this is Hornbill's own contract                                             |

[SGOVon]: https://bscscan.com/token/0xc008c5F579ec1450F20099c39F587547e27c7523

SGOVon is Ondo's token for the iShares 0-3 Month Treasury Bond ETF. It is not offered to US persons, and the app asks you to confirm you are not one.

![The app after a private purchase: T-bills in the nest, the rest still in the mist](docs/img/nest.png)

The picture is not decoration. There is one bird in the mist for every four wallets that have deposited, the mist is thick only when all three privacy checks pass, and the nest closes when T-bills arrive.

## What stays private, and what does not

|                 | Anyone can see                                                                    | Nobody can see from the chain              |
| --------------- | --------------------------------------------------------------------------------- | ------------------------------------------ |
| **Put in**      | your wallet, the amount, the time                                                 | what you do with it next                   |
| **Buy T-bills** | that someone in the pool bought them, how many, the vault's address               | that it was you                            |
| **Hold**        | that the address is a Hornbill vault, once it is first used, and what it holds   | whose it is                                |
| **Take out**    | the vault, the amount, the destination                                            | your first wallet, unless you send it there |

What can still leak, and what the design does about it:

- **Timing and amounts.** The pool is small: 51 wallets had deposited ppUSDT by 21 Dec 2026. Before every purchase the app counts, from public data, how many others could be behind it, and says "Weak" or "Unknown" in plain words when that is so. Deposits come in four fixed share amounts. That helps only once several people use the same one: so far nobody else in the pool has, so an early Hornbill deposit stands out, and the app shows the count next to each amount.
- **Taking back the change.** Buying T-bills leaves the rest as a new note in the pool. Taking that note back in public shows it came from that purchase, and so links your wallet to your nest. The app says so and asks before it does it.
- **Your own wallet touching the vault.** That would undo everything, so vault withdrawals are sent by a small courier that cannot change what you signed. The app warns if you withdraw to the wallet you deposited from.
- **The services in between.** None of them sees your keys. The relayer and the swap API see your IP address and the purchase you ask for, with the nest's address. Our RPC proxy and the BNB Chain node behind it answer for both your wallet and your nest, so they could link the two. Running the app yourself with your own node removes that; a VPN hides only the IP address.
- **A future quantum computer.** Only the vault is built for that. The pool uses today's cryptography (BN254 proofs, X25519 encryption), so old links could be uncovered some day. The money in the vault would still be locked.

More in [THREAT_MODEL.md](THREAT_MODEL.md).

## The vault

[`BondVault`](contracts/src/BondVault.sol) moves tokens only with an LMS signature ([RFC 8554](https://www.rfc-editor.org/rfc/rfc8554), SHA-256 only), checked on chain by [`LMS.sol`](contracts/src/LMS.sol). It has no owner, no admin, no upgrade and no ordinary-key path. Its address is computed from the key, so T-bills can arrive before the vault exists, and it is deployed on its first withdrawal. A first withdrawal used 1.1 million gas on the fork with a sale to USDT, and later ones about 0.34 million.

LMS keys may sign only once per leaf. The contract refuses used leaves, and the app takes a leaf before it signs, so a failed transaction wastes one instead of reusing it. Each device keeps to its own eighth of the leaves, which gives a vault 128 signatures or more and keeps the first device and a restored one apart. Two restored copies can still land in the same eighth, so take money out from one device at a time.

The key is random and unrelated to your wallet. It lives in a file you download, encrypted with your passphrase (scrypt, AES-256-GCM). Lose the file or the passphrase and the T-bills are gone.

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
npm test               # vault contract on a local chain, vault file, leaves, privacy checks, server endpoints
npm run test:contracts # LMS against the RFC 8554 vector, plus fuzzing
npm run test:fork      # the whole path on a BNB Chain mainnet fork (about 40 s)
npm run test:browser   # the same path clicked through in Chromium
```

The fork tests stand in for two things a fork cannot have: the pool's approval of a brand-new deposit, and the relayer's own transaction, which is sent by impersonating it. Everything else is the live service. They need US market hours for the T-bill route.

## What is real, what is not finished

| Part                                                            | State                                                             |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| Deposit, note recovery, private purchase, ragequit              | works on a mainnet fork; not yet done with real money             |
| Vault, sale to USDT, courier                                    | works on a mainnet fork; contract not deployed to mainnet         |
| "Interest earned" line                                          | reads the live feeds; not yet seen with a real deposit            |
| Real users                                                      | none yet                                                          |
| Audit                                                           | none                                                              |

## Where to look

| Criterion             | Where                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real-world usefulness | "Look up a wallet" and "Watch the story" on the front page                                                                                                  |
| Use of v2 features    | [`pool.ts`](src/core/pool.ts), [`flows.ts`](src/core/flows.ts)                                                                                               |
| User experience       | [`src/ui`](src/ui), [`src/scene`](src/scene); three buttons, one of them lit: the next step. No gas needed after the deposit                                                                                  |
| Privacy design        | [`checks.ts`](src/core/checks.ts), [THREAT_MODEL.md](THREAT_MODEL.md)                                                                                       |
| Technical execution   | [`contracts`](contracts/src), [`fork-pool.test.ts`](test/fork-pool.test.ts), [`fork-browser.ts`](test/fork-browser.ts)                                      |

## Built on

[Privacy Pools v2 SDK](https://docs.privacypools.com) by 0xbow, LI.FI for routes, OpenZeppelin `Clones`, viem, noble. The LMS signer, its test vectors and the digits of the pixel font come from my earlier project [Bondfire](https://github.com/furkan3152/bondfire); the Solidity verifier, the scene and everything else is new. Letters are [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans) (SIL OFL 1.1).

MIT licensed.
