# We attacked our own users

Overcoat refills a small wallet out of [Privacy Pools](https://docs.privacypools.com), a pool that many people share. The chain does not say whose money it was. But what went in and out is public, so somebody can guess which wallet put the money in. How often is their first suspect the right one?

- **The clock gives you away for a few days.** Who paid in last is suspected first. After an hour that is right in 98% of the cases, after a week in none of 60.
- **The amount gives you away for good.** 20 USDT come out of 50 sooner than out of 10,000. In our first version you could put in 250 USDT at most, and whatever the wait, the right wallet was among the first three suspects in 84% of the refills it let through.
- **So the app now attacks you before anybody else does.** Before every refill it puts everybody who could have sent it in order: by time, by amount, and by both. It takes the worst of your three places and says how many would be suspected before you. While those are fewer than 3 it asks you to wait, or to take less.
- **Whoever knows our rules still guesses well.** They cross out everybody outside our limits. That leaves 4 to 7 others today, and their first suspect is right in 43 to 72% of the cases. Only more people help against that.
- **The look of the wallet gives you away to them.** A refill wallet has sent four transactions: two to register, one to allow, one to deposit. On 24 December 2026 only 4 of the pool's 53 wallets had sent exactly four. Whoever also puts those first is right in 92% of the cases. Whoever has read our code, and looks at the seconds between the four as well, is right every time.
- **Whoever knows your savings wallet starts at the other end.** They see its deposit and look for the refill among the payments that came later. Few of those bring a round sum, and by our rules the first guess is right in 43% of the cases.
- **The first day gives you away as well.** Most people would refill on the day the app first says go. Somebody who expects that is right in 95% of the cases. On a random day among the 10 after it they are right in about two of three, among 21 in about half. So the app picks a random day.
- **One small wallet is mostly good for one refill.** All its refills belong together for everybody, and those who could have sent the first one become fewer with every week. The app says how many it expects to let through.

So today Overcoat hides you from people who look one step back, not from somebody who studies the whole pool. What they get is a guess, not a proof.

![How often an attacker finds the right wallet, in our first version and now. By the amount, the first suspect was right in 34% of the refills and is right in 0% now. The right one was among the first three in 84%, now in 7%.](img/attack.svg)

## How we did it

Overcoat has no users yet, so we made 60 people up. Each puts money in, waits, and refills at some moment of the last 30 days. The people around them are the real ones: 106 deposits by 53 wallets and 130 payments out, as of 23 December 2026, 15:13 UTC.

The attacker works out who still had the money, in one deposit large enough for the refill, and puts the suspects in order. This is the [same code](../src/core/guess.ts) that runs in the app:

- **By the clock:** newest deposits first. How soon people pay shows in 47 cases where payments emptied a deposit exactly, so everyone sees whose they were. 34 came within a day. On these 47, each judged by the others, the clock is right in 57%.
- **By the amount:** smallest deposits first.
- **By both:** the two together.

In every pair of numbers, the first says how often the first suspect was the right one, the second how often the right one was among the first three.

## What came out

**20 USDT out of 500 USDT.** The last column says how often the app would have let it through, that is, said go. Against the others it advises, and the person decides.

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
| 1,000 USDT | 0% / 0% | 0% / 0% | 0% / 0% | 0% / 0% | 0% / 22% |

So the limit went up from 250 to 1,000 USDT, and refills of 5 USDT came in. How often the app says go, after about one week / two weeks:

| Put in | 5 USDT out | 10 | 20 | 50 | 100 |
| --- | --- | --- | --- | --- | --- |
| 50 USDT | 10% / 47% | 8% / 10% | 0% / 0% | | |
| 100 USDT | 25% / 92% | 10% / 17% | 2% / 2% | 0% / 0% | |
| 250 USDT | 68% / 100% | 38% / 65% | 7% / 10% | 7% / 10% | 7% / 7% |
| 500 USDT | 87% / 100% | 83% / 100% | 37% / 62% | 33% / 57% | 15% / 38% |
| 1,000 USDT | 88% / 100% | 88% / 100% | 82% / 100% | 75% / 100% | 62% / 80% |

**All these refills together,** after one or two weeks:

| Which ones | Cases | By the clock | By the amount | By both |
| --- | --- | --- | --- | --- |
| Whenever people like | 2,640 | 0% / 13% | 19% / 46% | 9% / 45% |
| Our first version: up to 250 USDT, "wait until 5 came in" | 665 | 0% / 1% | 34% / 84% | 14% / 57% |
| Now: up to 1,000 USDT, at least 3 others suspected first | 1,216 | 0% / 4% | 0% / 7% | 0% / 11% |

The 0% in the "Now" row is what the app is built for: it advises against every refill where this same attacker would guess right. So the honest test is the next table.

**Somebody who has read this page** knows our limits, and that the app lets nobody through at once. They go by both, and leave out everybody who does not fit. These are the same 1,216 refills:

| Put in | Cases | First / among three | Others who fit |
| --- | --- | --- | --- |
| 50 USDT | 45 | 60% / 87% | 6.9 |
| 100 USDT | 88 | 72% / 88% | 6.0 |
| 250 USDT | 191 | 56% / 92% | 5.8 |
| 500 USDT | 367 | 54% / 95% | 4.9 |
| 1,000 USDT | 525 | 43% / 93% | 4.5 |
| Together | 1,216 | 51% / 93% | 5.0 |

These numbers depend strongly on the weeks we looked at. In the first five days of the month the first suspect was right in 99% of the refills, in the last five in 20%, probably because more wallets had come in by then. For a month that ended two weeks earlier it was 76% in all.

**Somebody who also looks at the wallets** guesses better still. They read how many transactions each wallet of the pool has sent, and put those first that have sent exactly four, as a refill wallet has that was filled once. We did this with the pool's record of 24 December 2026, 04:29 UTC. In the 1,214 refills that the app let through there, the first suspect was the right one in 92%: in 60% with 50 USDT in, in 96% with 1,000 USDT in. Among the first three it was 100%, rounded. The numbers of transactions are those of that day, not of the moment of each refill.

In 998 of the 1,214 cases no other wallet with four transactions could have sent the refill at all. In the other 216 the first suspect was right in 54%.

**Somebody who has read our code** can do more. The app sends its four transactions a few seconds apart, and today nobody else in the pool fits that and everything else. So they name the right wallet every time. We looked for a way out and found none that works alone. Extra transactions do not help: whoever goes by what a wallet did, and not only by how often, was still right in 87%, which is no proven gain over 92%, and whoever also looks at the seconds was still right every time. Longer pauses gave no gain that we could prove either. What helps is company: in the 24 days before 24 December 2026 seven other wallets started new and took the same four steps. Two of them still had money in the pool on that day and fitted our limits.

**Somebody who knows on which day people refill** does not need to know what your wallet looks like. For every wallet in the pool they can work out since when the app has been saying go, for they know its rules. Then they look first at those who would refill just now. For this test made-up people put in 100 to 1,000 USDT, one every second day, and looked at the app every day. We judged a refill on each day from the first go on. The attacker knows from how many days the date is picked:

| Refilled | Last 30 days | Last 10 days | Days since paying in |
| --- | --- | --- | --- |
| on the first day the app says go | 95% of 250 | 92% of 129 | 9 |
| on a random day among the 10 after it | 68% of 1,727 | 57% of 508 | 16 |
| on a random day among the 21 after it | 48% of 3,873 | 35% of 1,252 | 23 |

Each day of the record counts the same. The last column is for the last 30 days. In the middle row the app still said go on 70% of the random days, in the last one on 80%.

These are at most 39 made-up people, counted on many days and with several sums, so the numbers are less firm than the many cases suggest. A second set of people gave 85% for the first day and 49% for the 21 days. We left out refills below a fiftieth and above about a quarter of what was put in. Giving the attacker the time and the amount as well did not make them better.

So the app names a random day for the first refill of each small wallet: one of 10, and one of 21 while you have another one to pay from that was filled in the last month. In real life the first day is not always known, because nobody looks every day. While too few others are in, the app starts from an estimate instead, and when it is still too early on the day it named, it names another one. The test covers neither that part nor the later small wallets of one person, who has less in the pool by then and has refilled before. And whoever also counts transactions does not need the day.

**Somebody who knows your savings wallet**, for example because they pay into it, goes the other way. They see it fill the refill wallet and that one pay into the pool, and ask which later payment is the refill. In the same 1,216 cases 20.5 other payments could have come out of the deposit on average, and any guess among them is right in 7%. But only 3.5 of these brought exactly 5, 10, 20, 50 or 100 USDT, which makes it 27%. Whoever also leaves out those on which the app would have said wait has 2.5 others left:

| Put in | Cases | First / among three | Others left |
| --- | --- | --- | --- |
| 50 USDT | 45 | 76% / 100% | 0.5 |
| 100 USDT | 88 | 70% / 100% | 0.6 |
| 250 USDT | 191 | 51% / 100% | 1.5 |
| 500 USDT | 367 | 39% / 77% | 2.7 |
| 1,000 USDT | 525 | 35% / 69% | 3.2 |
| Together | 1,216 | 43% / 80% | 2.5 |

More wallets in the pool do not help against this, only more payments of such sums. A refill of the last five days is found in 80%, because few have followed it yet, one that is 10 to 30 days old in 24 to 27%.

**Several refills belong together for everybody.** 30 people took 20 USDT a week out of 250 to 1,000 USDT, the first after about a week. After the first refill 3.4 others were likely, after the fourth 2.5.

**Two small wallets can give you away too.** We gave 40 people with 500 or 1,000 USDT in two small wallets each, and one refill for each of them, about a month apart, both on a day on which the app says go. Whoever guesses that both belong together asks which wallet could have sent both and fits our rules both times. They named the right one first in 91% of 75 such pairs, and in four of five nobody else fitted at all. The pool's record does not tell them whether the guess is right: when the second refill came from somebody else, exactly one wallet fitted both times in 80% of 290 pairs, against 81% with one owner, and it was almost always the first of the two people. Another sum the second time does not help: 90% of 219 pairs. A week apart it was 34% and 32%, with two others left on average. The app does not count this. It warns of it in its list of limits.

**How many refills pass in a row?** 60 people put money in, each on another day, and looked at the app once a day, for 30 days at most or until the record ended. From the day on which it first said go they refilled one small wallet once a week, until it said stop. The app knew only what the record held on that day. They paid in 20 to 80 days before the record ended, when fewer people were in, so the app says go later here than in the table further up, and the README goes by this one. The first three numbers say for how many it had said go within 7, 14 and 30 days. The last says how many refills passed for these: the middle value, and in brackets the fewest and the most.

| Put in | 5 USDT out | 10 | 20 | 50 | 100 |
| --- | --- | --- | --- | --- | --- |
| 100 USDT | 27 / 52 / 83%, 1 (1 to 1) | 8 / 22 / 72%, 1 (1 to 1) | 0 / 0 / 18%, 1 (1 to 1) | 0% | |
| 250 USDT | 35 / 52 / 92%, 1 (1 to 1) | 20 / 45 / 78%, 1 (1 to 1) | 0 / 0 / 23%, 1 (1 to 1) | 0 / 0 / 23%, 1 (1 to 1) | 0 / 0 / 20%, 1 (1 to 1) |
| 500 USDT | 43 / 77 / 100%, 1 (1 to 2) | 43 / 75 / 100%, 1 (1 to 1) | 22 / 43 / 70%, 1 (1 to 1) | 20 / 43 / 70%, 1 (1 to 1) | 0 / 12 / 38%, 1 (1 to 1) |
| 1,000 USDT | 47 / 78 / 100%, 1 (1 to 4) | 47 / 77 / 100%, 1 (1 to 4) | 28 / 43 / 70%, 1 (1 to 3) | 27 / 43 / 70%, 1 (1 to 1) | 15 / 30 / 70%, 1 (1 to 1) |

Whoever comes in later could not have sent the first refill, and many of those ahead of you pay everything out within days. So the list only gets shorter. More days between two refills do not help. Fewer days do, and so does a better place at the start:

| All of these together | First refill within 30 days | Two or more refills pass | Three or more |
| --- | --- | --- | --- |
| One a week | 63% | 7% | 2% |
| One every two weeks | 63% | 9% | 0% |
| Two a week, three days apart | 63% | 23% | 2% |
| Two on the same day, every week | 63% | 38% | 2% |
| One a week, the first with at least 5 others suspected first | 38% | 46% | 20% |

With 500 USDT or more in, the app said go for 50 USDT as often as for 20. So take at once what you need for some weeks, and then a new small wallet. But the app does not see everything: until 24 December 2026 none of the pool's other payments was close to 50 USDT, so that sum hints at Overcoat.

Before each refill the app says how many it expects to let through. It counts as if you had begun that many weeks earlier, and wants one more person to hide you for each week. In the first row it promised one refill each time. In the last row it promised two or more in only 11 cases, and in 2 of them fewer passed.

The script is a little strict here. It does not count our own person among those who may have sent the pool's other payments. The app does, and so it lets some more through. We tried that once in a longer run: a second refill a week later passed in 16% of the cases instead of 7%, and the middle was one refill there too.

**When will the app say go?** On the first day it had a forecast in 37% of these cases. By the forecast day it said go in 82% of them, by twice the time in 96%. Where it had none, it still said go within 30 days in 46%. The day on your screen is picked from halfway to that forecast on, because the go often came much sooner. So it is often still too early then, and you get another day.

**Taking out everything at once** shows everyone who it was, in every case. So in private the app always leaves a rest: about 1 to 2 USDT of each deposit, even when you take out all you can.

**That rest hides nothing once all the others are home.** The refill, what went home and 1 to 2 USDT then add up to your deposit. In the 1,216 refills that the app let through, whoever knows our rules and does this sum named the right wallet every time, also when the money went to an address that nobody had seen before, and in 96% when it went home in two halves. That names the small wallet as well. When only 40 to 90% of it went home, the sum misled them, and they were right in 11%. So leave a good part in the pool, or take home a small one.

**A round sum put in gives you away too.** Only 8 of the 53 wallets had put in a multiple of 50 USDT, up to 1,000. In the same 1,216 cases, whoever knows our rules and looks at those first was right every time. When our people put in 7 to 23 USDT less than such a sum, this look was no help: 50% first and 93% among three in 1,161 cases, as by the rules alone. So the app names a sum that is not round, and another one each time.

**The sums that the app names can be known as well.** An earlier version named one between 441 and 559 USDT, as only 3 of the 53 wallets have put in, and whoever put those first was right in 100% of 364 cases, rounded. For refills of 20 it now names one between 400 and 990 USDT, as 10 wallets have put in: whoever puts those first is right in 53% of 442 cases and has the right one among the first three in 100%, against 47% and 93% by the rules alone. We did not test somebody who looks at the cents as well.

One small pool, one month: one standard error is up to 18 points in the first two tables, 11 in the one with 1,216 cases and 25 for somebody who knows our rules. 0% means that no case was found or that it rounds to nothing, not that it cannot happen.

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

Somebody who looks at the small wallets of all these people at once, and not at one alone, does somewhat better than the third column says. `npm run attack:more` works that out.

## What it means for you

Put in many times what you take at once, but no round sum, and refill on the day the app has picked, or on any later one on which it still says go. Take a new small wallet when the app says so, mostly after one refill. When money goes home, leave a good part in the pool. Do not rely on Overcoat where a good guess would already hurt you.

## Why round sums in USDT

Refills are 5, 10, 20, 50 or 100 USDT. The pool counts in shares, and 0xbow's documents say that [a small menu of share amounts](https://docs.privacypools.com/concepts/yield-shares) hides better. We looked at what people do: none of the 106 USDT deposits and 5 of the 130 payments out have a whole number of shares, while about a third of the payments are close to a round sum in USDT. So that is where the company is today. We look again when that changes.

## What this attack leaves out

IP addresses, what our server or 0xbow hears, matching amounts in other wallets, and what the wallets do later. Each could make an attacker better.

## Do it again

```sh
npm run attack                                # the pool's record of now, and the look of its wallets
npm run attack -- test/fixtures/record.json   # most of the other numbers on this page
npm run attack:days                           # on which day to refill
npm run attack:more -- test/fixtures/record.json   # round sums, sums that the app names, money home, two small wallets, the hour, all small wallets at once
npm run attack:forward -- test/fixtures/record.json   # from the savings wallet to the small one
```

The first two take about five minutes each on four cores, `attack:days` and `attack:forward` about ten, and `attack:more` an hour or longer. The same record gives the same numbers. The code is [scripts/attack.ts](../scripts/attack.ts), [scripts/attack-days.ts](../scripts/attack-days.ts), [scripts/attack-more.ts](../scripts/attack-more.ts) and [scripts/attack-forward.ts](../scripts/attack-forward.ts).

Some numbers on this page cannot be repeated from this repo. The pool's record of 24 December 2026 and the numbers of transactions on that day are not in it, because they hold real wallets, so the first command gives those of today. The code for the pauses, the extra transactions, the second set of people and the one longer run is not in it either. We measured these four before the app left out wallets that have no single deposit large enough. That changed the other numbers little, except for refills of 100 USDT out of 1,000.
