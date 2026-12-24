# We attacked our own users

Hornbill refills a small wallet out of [Privacy Pools](https://docs.privacypools.com), a pool that many people share. The chain does not say whose money it was. But what went in and out is public, so somebody can guess which wallet put the money in. How often is their first suspect the right one?

- **By the clock, waiting helps.** With the newest deposits suspected first, the right one comes first in 97% of the cases after an hour, in 10% after about 5 days and in none of 60 after a week.
- **By the size, it hardly does.** With the smallest deposits suspected first, it comes first in about 70%, after an hour as after two weeks. Hornbill takes small deposits, and this pool holds few of them.
- **By the look of the wallet, it does not.** A refill wallet has sent four transactions: two to register, one to allow, one to deposit. On 24 December 2026 only 4 of the pool's 53 wallets had sent exactly four, and one had sent fewer. Until more people use Hornbill, whoever looks the wallets up can pick yours out.

So today Hornbill hides you from people who look one step back, not from somebody who studies the whole pool. What they get is a guess, not a proof. The other numbers rest on the record up to 23 December, 15:13 UTC.

![How often an attacker's first suspect is the right wallet, by days between deposit and refill. By the clock it falls from 97% to 0%, by the size it stays near 70%.](img/attack.svg)

## How we did it

Nobody has refilled with real money yet, so we made 60 people up. Each puts in 50 to 250 USDT, waits, and refills once, at some moment of the last 30 days. The people around them are the real ones: 106 deposits by 53 wallets, 130 payments out.

The attacker works out who still had the money, with the [code behind the app's count](../src/core/crowd.ts), and puts the suspects in order:

- **By the clock:** newest deposits first. How soon people pay shows in 47 cases where payments emptied a deposit exactly, so everyone sees whose they were. 34 came within a day. On these 47, each judged by the others, the clock is right in 57%.
- **By the size:** smallest deposits first, because 20 USDT come out of 100 sooner than out of 10,000.

## What came out

One refill of 20 USDT. Each pair says how often the right one came first / was among the first three. The last column counts others who came in later and could have paid, seen from today.

| Waited about | By the clock | By the size | By both | Others |
| --- | --- | --- | --- | --- |
| 1 hour | 97% / 100% | 72% / 93% | 98% / 100% | 0.0 |
| 1 day | 60% / 97% | 72% / 93% | 80% / 95% | 0.6 |
| 3 days | 27% / 75% | 72% / 93% | 65% / 92% | 1.8 |
| 5 days | 10% / 52% | 72% / 93% | 48% / 92% | 2.6 |
| 7 days | 0% / 27% | 72% / 93% | 38% / 88% | 3.3 |
| 14 days | 0% / 0% | 68% / 93% | 3% / 67% | 5.6 |

One small pool, one month: one standard error is up to 16 points, so a number here or in the simulation can be 30 points off.

**Why the size works.** With those who were there before, about 10 others were likely, but only about one of them had always put in 11 to 250 USDT, as Hornbill does. In the last five days there were about three, and the right one came first in 30%. Out of a deposit of 50 USDT the right one always came first, out of 250 USDT in 33%.

The next table has only refills made when the app showed 5 others or more. In its last column somebody has read these files, goes by the size, leaves out everyone outside our limits and puts those last whom the app told to wait.

| Refill | Cases | By the clock | By the size | Knows our rules |
| --- | --- | --- | --- | --- |
| 10 USDT | 107 | 0% / 1% | 0% / 62% | 0% / 83% |
| 20 USDT | 89 | 0% / 1% | 60% / 84% | 75% / 96% |
| 50 USDT | 68 | 0% / 1% | 37% / 79% | 62% / 94% |
| 100 USDT | 38 | 0% / 3% | 50% / 100% | 76% / 100% |

These are fewer cases: one standard error is up to 22 points in the last two columns. For 10 USDT, somebody with even less money always came first. That is luck, not protection.

**Several refills.** 30 people refilled 20 USDT a week. After the first refill 3.8 others were likely, after the fourth 2.7. By the size the right one nearly always came first.

**Taking out everything at once** shows everyone who it was, in every case.

## If more people like you came

We made up more people. They put in 50 to 250 USDT at some moment of the month before, wait about 7 days and take 20 USDT a week, three times at most. Then we attacked the same 60 again, after 7 days. In the third column somebody knows our limits and how long everybody waits. **This is a simulation. These people do not exist yet**, and real ones would come and pay less evenly.

| More people in a month | By the size | Knows how long people wait | The app shows 5 or more |
| --- | --- | --- | --- |
| none | 72% / 93% | 92% / 100% | 43% |
| 5 | 17% / 52% | 67% / 98% | 67% |
| 10 | 12% / 32% | 52% / 95% | 85% |
| 25 | 2% / 20% | 28% / 75% | 100% |
| 50 | 2% / 10% | 20% / 43% | 100% |

Everybody who puts in a small sum hides the others who did.

## What it means for you

Wait until the app shows five people. For 20 USDT that was so after two weeks in 73% of the cases. Then let some more days pass, as many as you like: somebody who knows the app looks first at those it has just told to go. Do not rely on Hornbill where a good guess would already hurt you.

## What this attack leaves out

IP addresses, what our server or 0xbow hears, the hour of the day, Hornbill's four round sums (6 of 94 other plain payments had one of them), matching amounts in other wallets, and what the wallets do later. Each could make an attacker better.

## Do it again

```sh
npm run attack                                # the pool's record of now, and the look of its wallets
npm run attack -- test/fixtures/record.json   # the other numbers on this page
```

It takes about ten minutes. The same record gives the same numbers. The code is [scripts/attack.ts](../scripts/attack.ts).
