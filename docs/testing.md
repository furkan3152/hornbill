# What we tested

[Back to the README](../README.md)

Overcoat moves people's money, so we tried hard to break it. This page says what we did, and gives a command for each claim.

## The tests

| What | How | Command |
| --- | --- | --- |
| **Rules, sentences, server** | 948 unit tests. [GitHub runs them](https://github.com/furkan3152/hornbill/actions) with every change | `npm test` |
| **The whole way on a copy of BNB Chain mainnet** | 21 tests with the pool's real contracts, real proofs and the relayer's signed terms: [refills and who is asked what](../test/fork-keeper.test.ts), [a relayer that lies or falls silent, and two devices at once](../test/fork-spend.test.ts), [the way out with the 12 words alone](../test/fork-recover.test.ts), [the seal](../test/fork-seal.test.ts), [the small test that invited people do with real money](../test/fork-small.test.ts) | `npm run test:fork` |
| **The built page on such a copy** | [One long walk](../test/fork-browser.ts) in Chromium, from the front page to the way home, and again while 0xbow's index and relayer do not answer | `npm run test:browser` |
| **Random use** | 600 random sequences of presses, broken lines, closed pages, second devices and a lying relayer in [a made-up world](../test/random.ts): nothing paid twice, nothing lost | `npm run test:random` |
| **The hiding itself** | [An attack on our own users](attack.md), 1,216 refills | `npm run attack` |
| **The repairs** | 80 tests, each run with its repair and without it | `npm run proof` |

On the copy, the money is played, and so are 0xbow's approval of the new deposit and the relayer's own transaction. Everything else is the real thing.

## With real money

On 25 December 2026 we walked the way once on BNB Chain mainnet, in the released app, with 15 USDT of our own:

| Time (UTC) | What | Transaction |
| --- | --- | --- |
| 04:56:24 | [The seal](seal.md) is set for the account | [0xdf5b…3475](https://bscscan.com/tx/0xdf5b6e5103f4b3975e8d374f799540f3061409adb61b71070222660f79503475) |
| 04:56:59 | 15 USDT go into the pool | [0x6692…da56](https://bscscan.com/tx/0x66921f023405bb48119e45e33be31836d88427743c314e9af1ed46cfa659da56) |
| 05:52:29 | 0xbow has approved the deposit, and its relayer pays 5 USDT to the small wallet, for a fee of 0.048 USDT | [0x9d50…578f](https://bscscan.com/tx/0x9d509c7543b599c494522cbcc6193e744cab49eb033a6f2a6beef7f717d0578f) |

It shows that the way works, not that it hid us. The refill came 55 minutes after the deposit, against the app's advice, and [so soon the first guess is nearly always right](attack.md). Later that day we also sent money from the pool and from the small wallet to one and the same address, which ties the two together for good. Don't copy that part.

## Six rounds of attack

On 25 December 2026 we took the released version six times and tried to break it: a server of ours that lies, silent nodes, a line that breaks at every step, two devices at once, clocks that are days off, other browser engines, screens from 280 to 3,840 pixels, the keyboard alone, and every sentence against the code. What a round found was repaired and released before the next one began.

| Round | Tested | Released after it | Reports | About money or privacy |
| --- | --- | --- | --- | --- |
| 1 | [0595ba9](https://github.com/furkan3152/hornbill/tree/0595ba9) | [28d756b](https://github.com/furkan3152/hornbill/tree/28d756b) | 81 | 3 |
| 2 | [28d756b](https://github.com/furkan3152/hornbill/tree/28d756b) | [4cf8616](https://github.com/furkan3152/hornbill/tree/4cf8616) | 59 | 8 |
| 3 | [4cf8616](https://github.com/furkan3152/hornbill/tree/4cf8616) | [2b208c2](https://github.com/furkan3152/hornbill/tree/2b208c2) | 52 | 9 |
| 4 | [2b208c2](https://github.com/furkan3152/hornbill/tree/2b208c2) | [7009654](https://github.com/furkan3152/hornbill/tree/7009654) | 53 | 8 |
| 5 | [7009654](https://github.com/furkan3152/hornbill/tree/7009654) | [429692d](https://github.com/furkan3152/hornbill/tree/429692d) | 36 | 3 |
| 6 | [429692d](https://github.com/furkan3152/hornbill/tree/429692d) | [c2dcff4](https://github.com/furkan3152/hornbill/tree/c2dcff4) | 28 | 4 |

Most reports were about wording, looks and trifles, and some are the same thing seen twice. A few could not be repaired in the app and stand in [the threat model](privacy.md) instead.

## Proof that the repairs hold

A test proves little if it would pass anyway. `npm run proof` therefore takes the version after each round, where the test passes, puts the program of before under it, and shows that the same test now fails. It needs the repo with its history (`git clone`), no key and no money, and takes about two minutes.

These are the ones about money. All 80 stand in [proof.json](../test/proof.json), each with its commit and its test.

| Round | What could have happened | Repaired in |
| --- | --- | --- |
| 2 | During one refill, a dishonest or hacked server of ours could have taken nearly all that was left of the deposit as a fee. | [9f19c26](https://github.com/furkan3152/hornbill/commit/9f19c26) |
| 2 | A node that named a false gas price could have made the refill wallet spend most of its little BNB on one step. | [9f19c26](https://github.com/furkan3152/hornbill/commit/9f19c26) |
| 2 | With a false gas price, our server could have made the page ask for 3.5 BNB for the network fees. | [9f19c26](https://github.com/furkan3152/hornbill/commit/9f19c26) |
| 3 | The app gave up a payment on the public list's word alone. With a false entry there, somebody could pay again and both could arrive. | [976df43](https://github.com/furkan3152/hornbill/commit/976df43) |
| 3 | When the relayer said no but sent the payment all the same, the page went on saying that nothing was sent. Pressing again could pay twice. | [976df43](https://github.com/furkan3152/hornbill/commit/976df43) |
| 3 | After a refill from one browser tab had arrived, a second tab could still offer the same refill, and pressing it could pay a second time. | [976df43](https://github.com/furkan3152/hornbill/commit/976df43) |
| 3 | Two swapped words among the 12 can open another, empty wallet. The page did not say that it was empty and led on to paying in. | [f94d8af](https://github.com/furkan3152/hornbill/commit/f94d8af) |
| 4 | With the same wallet on two devices, a refill turned away on one and then paid on the other could go out again from the first. | [66af424](https://github.com/furkan3152/hornbill/commit/66af424) |
| 4 | Whoever stopped the recovery script after a payment was handed over was not told that it may still arrive, and could pay it twice. | [9afb81d](https://github.com/furkan3152/hornbill/commit/9afb81d) |
| 6 | Whoever typed the words of their own wallet app got their savings opened as a refill wallet, and was offered to put all of it into the pool. | [c2dcff4](https://github.com/furkan3152/hornbill/commit/c2dcff4) |

## Not covered

An audit from outside, use by other people, real phones and Safari itself (we used its engine family, WebKitGTK), and 0xbow's live services under attack.
