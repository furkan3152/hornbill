# We attacked our own users

Overcoat refills a small wallet out of [Privacy Pools](https://docs.privacypools.com), a pool that many people share. The chain does not say whose money it was. But what went in and out is public, so somebody can guess which wallet put the money in. How often is their first suspect the right one?

- **The clock gives you away for a few days.** Who paid in last is suspected first. After an hour that is right in 98% of the cases, after a week in none of 60.
- **The amount gives you away for good.** 20 USDT come out of 50 sooner than out of 10,000. In our first version you could put in 250 USDT at most, and whatever the wait, the right wallet was among the first three suspects in 84% of the refills it let through.
- **So the app now attacks you before anybody else does.** Before every refill it puts everybody who could have sent it in order: by time, by amount, and by both. It shows the worst of your three places, "No. 6 or so on the watchers' list of suspects". While you are among the first three it asks you to wait, or to take less.
- **Whoever knows our rules still guesses well.** They cross out everybody outside our limits. That leaves 4 to 7 others today, and their first suspect is right in 44 to 72% of the cases. Only more people help against that.
- **The look of the wallet helps them too.** A refill wallet has sent four transactions: two to register, one to allow, one to deposit. On 24 December 2026 only 4 of the pool's 53 wallets had sent exactly four.

So today Overcoat hides you from people who look one step back, not from somebody who studies the whole pool. What they get is a guess, not a proof.

![How often an attacker finds the right wallet, in our first version and now. By the amount, the first suspect was right in 34% of the refills and is right in 0% now. The right one was among the first three in 84%, now in 7%.](img/attack.svg)

## How we did it

Nobody has refilled with real money yet, so we made 60 people up. Each puts money in, waits, and refills at some moment of the last 30 days. The people around them are the real ones: 106 deposits by 53 wallets and 130 payments out, as of 23 December 2026, 15:13 UTC.

The attacker works out who still had the money and puts the suspects in order. This is the [same code](../src/core/guess.ts) that runs in the app:

- **By the clock:** newest deposits first. How soon people pay shows in 47 cases where payments emptied a deposit exactly, so everyone sees whose they were. 34 came within a day. On these 47, each judged by the others, the clock is right in 57%.
- **By the amount:** smallest deposits first.
- **By both:** the two together.

In every pair of numbers, the first says how often the first suspect was the right one, the second how often the right one was among the first three.

## What came out

**20 USDT out of 500 USDT.** The last column says how often the app would have let it through.

| Waited about | By the clock | By the amount | By both | The app says go |
| --- | --- | --- | --- | --- |
| 1 hour | 98% / 100% | 3% / 78% | 97% / 100% | 2% |
| 1 day | 63% / 100% | 2% / 75% | 62% / 93% | 2% |
| 3 days | 23% / 68% | 0% / 72% | 33% / 92% | 12% |
| 5 days | 8% / 52% | 3% / 67% | 8% / 90% | 22% |
| 7 days | 0% / 25% | 2% / 65% | 0% / 73% | 37% |
| 14 days | 0% / 0% | 0% / 60% | 0% / 13% | 62% |

**What counts is how much you put in, compared with the others.** By the amount, after about a week:

| Put in | 5 USDT out | 10 | 20 | 50 | 100 |
| --- | --- | --- | --- | --- | --- |
| 50 USDT | 0% / 0% | 0% / 87% | 98% / 100% | | |
| 100 USDT | 0% / 0% | 0% / 87% | 90% / 98% | 90% / 100% | |
| 250 USDT | 0% / 0% | 0% / 32% | 35% / 90% | 35% / 90% | 65% / 100% |
| 500 USDT | 0% / 0% | 0% / 0% | 2% / 65% | 3% / 82% | 13% / 72% |
| 1,000 USDT | 0% / 0% | 0% / 0% | 0% / 0% | 0% / 0% | 0% / 12% |

So the limit went up from 250 to 1,000 USDT, and refills of 5 USDT came in. How often the app says go, after about one week / two weeks:

| Put in | 5 USDT out | 10 | 20 | 50 | 100 |
| --- | --- | --- | --- | --- | --- |
| 50 USDT | 10% / 47% | 8% / 10% | 0% / 0% | | |
| 100 USDT | 25% / 92% | 10% / 17% | 2% / 2% | 0% / 0% | |
| 250 USDT | 68% / 100% | 38% / 65% | 7% / 10% | 7% / 10% | 7% / 7% |
| 500 USDT | 87% / 100% | 83% / 100% | 37% / 62% | 33% / 57% | 15% / 38% |
| 1,000 USDT | 88% / 100% | 88% / 100% | 82% / 100% | 75% / 100% | 63% / 97% |

**All these refills together,** after one or two weeks:

| Which ones | Cases | By the clock | By the amount | By both |
| --- | --- | --- | --- | --- |
| Whenever people like | 2,640 | 0% / 12% | 19% / 45% | 9% / 44% |
| Our first version: up to 250 USDT, "wait until 5 came in" | 665 | 0% / 1% | 34% / 84% | 14% / 57% |
| Now: up to 1,000 USDT, No. 4 or further down | 1,227 | 0% / 4% | 0% / 7% | 0% / 11% |

**Somebody who has read this page** knows our limits, and that the app lets nobody through at once. They go by both, and leave out everybody who does not fit:

| Put in | Cases | First / among three | Others who fit |
| --- | --- | --- | --- |
| 50 USDT | 45 | 60% / 87% | 6.9 |
| 100 USDT | 88 | 72% / 88% | 6.0 |
| 250 USDT | 191 | 56% / 92% | 5.8 |
| 500 USDT | 537 | 62% / 94% | 5.1 |
| 1,000 USDT | 536 | 44% / 93% | 4.4 |

**Several refills belong together for everybody.** 30 people took 20 USDT a week out of 250 to 1,000 USDT, the first after about a week. After the first refill 4.0 others were likely, after the fourth 2.8. So take a new small wallet after two or three.

**Taking out everything at once** shows everyone who it was, in every case. The app always leaves about 1 USDT behind.

One small pool, one month: one standard error is up to 18 points in the first two tables, 11 in the one with 1,227 cases and 25 for somebody who knows our rules. 0% means that no case was found or that it rounds to nothing, not that it cannot happen.

## If more people like you came

We made up more people who use the app like ours in the month before, and attacked the same 60 again: 20 USDT out of 500, after about a week. In the third column somebody knows our limits and how long everybody waits. In the fourth somebody can open every account except [the sealed ones](seal.md), perhaps with a large quantum computer one day, and crosses all those out. **This is a simulation. These people do not exist yet**, and real ones would come and pay less evenly.

| More people in a month | By the amount | Knows our limits and how long we wait | Has opened all other accounts | The app says go | Others who fit |
| --- | --- | --- | --- | --- | --- |
| none | 2% / 65% | 75% / 100% | 100% / 100% | 37% | 4.5 |
| 5 | 0% / 0% | 47% / 97% | 12% / 68% | 87% | 9.1 |
| 10 | 0% / 0% | 23% / 93% | 0% / 22% | 97% | 13.7 |
| 25 | 0% / 0% | 13% / 72% | 0% / 0% | 98% | 27.3 |
| 50 | 0% / 0% | 2% / 15% | 0% / 0% | 100% | 50.0 |

Everybody who puts in a small sum hides the others who did.

## What it means for you

Put in many times what you take at once, and wait until the app says go. Then let some more days pass, as many as you like: somebody who knows the app looks first at those it has just told to go. Do not rely on Overcoat where a good guess would already hurt you.

## Why round sums in USDT

Refills are 5, 10, 20, 50 or 100 USDT. The pool counts in shares, and 0xbow's documents say that [a small menu of share amounts](https://docs.privacypools.com/concepts/yield-shares) hides better. We looked at what people do: none of the 106 USDT deposits and 5 of 133 payments out have a whole number of shares, while about a third of the payments are close to a round sum in USDT. So that is where the company is today. We look again when that changes.

## What this attack leaves out

IP addresses, what our server or 0xbow hears, the hour of the day, matching amounts in other wallets, and what the wallets do later. Each could make an attacker better.

## Do it again

```sh
npm run attack                                # the pool's record of now, and the look of its wallets
npm run attack -- test/fixtures/record.json   # the other numbers on this page
```

It takes about five minutes on four cores. The same record gives the same numbers. The code is [scripts/attack.ts](../scripts/attack.ts).
