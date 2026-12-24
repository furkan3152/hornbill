# "How do you fund the small wallet?"

User problem report, 24 December 2026. Every link and quote was checked that day. The measurements are our own: totals only, never an address.

## The problem

Many people keep savings in a **big wallet** and pay from a **small wallet**. When the small one is empty, they refill it from the big one. That refill stays public. Whoever is paid from the small wallet can look one step back and may stand in front of the big one.

## A conversation about this step

Hacker News, 9 December 2026, under a story about a French bill against privacy coins. Somebody writes that [anyone you pay can look up your balance](https://news.ycombinator.com/item?id=50828592). Another asks [why not pay from a small wallet and keep the big one offline](https://news.ycombinator.com/item?id=50829987). The answers:

> "How do you fund the small wallet? The big and small wallet appear correlated" ([source](https://news.ycombinator.com/item?id=50830112))
>
> "if there's a big wallet that is only ever paying out to this one small wallet, it's pretty easy to deduce that's your wallet, too." ([source](https://news.ycombinator.com/item?id=50830207))
>
> "The big exchanges […] create new wallets, withdraw from the exchange into those." ([source](https://news.ycombinator.com/item?id=50830350))

Their way out leads through a company. None of them is known to use BNB Chain.

## Others who name it

| Who | What they say |
| --- | --- |
| A founder of Ethereum | "The main challenge is how to send funds from one's "main account" to these different addresses without linking them […]" ([18 October 2018](https://ethresear.ch/t/3842/2)). "Make send-to-self privacy-preserving by default" ([11 April 2025](https://ethereum-magicians.org/t/23459/1)) |
| An article on ethereum.org | "Fund two addresses from the same source, or let them pay each other once, and to anyone running cluster analysis they collapse into a single entity." ([2 July 2026](https://ethereum.org/latest/next-great-wallet-private/)) |
| BNB Chain | "Paying for a coffee shouldn't reveal your salary, savings and spending history." Plans a separate chain with confidential payments for the second half of 2027. ([14 December 2026](https://crypto.news/bnb-chain-privacy-whitepaper-new-layer-1-2027-launch/)) |

Among 29,283 posts that our search words found, 54 people say that whoever they pay can see what they own, and 25 that filling a second wallet ties both together. That is a count, not a survey. We found no complaint about it in 33,047 app reviews.

## What we measured on BNB Chain

[one-step-back.ts](../scripts/one-step-back.ts) draws random payments of 5 to 500 USDT from the last 24 hours, one per wallet, and looks up who sent the payer the last USDT that was enough for it, at most eight days back.

It leaves out 47 to 54% of the paying wallets: those on two public lists of exchange wallets or paying one of them, those with 10,000 transactions or more, and those whose receiver got USDT from four or more wallets in six random stretches of 4.5 minutes. That is how a company empties its customers' deposit addresses.

A **personal wallet** is no contract, on neither list and below 10,000 transactions. A **large wallet** holds over 1,000 USD, ten times the payment and ten times the small wallet.

| Of the drawn wallets | Seven draws, 9,500 wallets | Six runs of 2,000, two of them a check |
| --- | --- | --- |
| last filled from another personal wallet | 42%, 4 in 10 | 40.1 to 44.5% |
| of those, by the same one twice or more in 30 days | 56% | 55 to 57% |
| one step back stands a large wallet | 7.6%, 1 in 13 | 5.9 to 8.4% |
| one that paid fewer than ten others in eight days | 2.0% of 7,000, 1 in 50 | 1.5 to 2.6% in five of them |

19 times out of 20, chance moves a run of 2,000 by no more than 4.8 points in the first row, 3.9 in the second and 1.7 in the others. Wallets that pay often are drawn more easily. Counted by wallet instead, the two check runs give 31 and 36% for the first row, 4.6 and 7.6% for the third.

**Most of these large wallets are probably not savings.** In the runs of 2,000 the middle one held 5,600 to 11,600 USD, had sent 350 to 800 transactions and paid 33 to 52 others in eight days, like an employer or a trader. Savings look more like the last row.

## What people do today

| Way | What strangers find one step back | Price |
| --- | --- | --- |
| Refill from the big wallet | The big wallet | The link stays. |
| Withdraw from an exchange | The exchange. Faster, cheaper and hides better than a small pool. | It holds the money and knows your name and every refill. |
| OneKey's [Private Send](https://help.onekey.so/en/articles/15388307-private-send), which [its guide](https://onekey.so/blog/ecosystem/multi-wallet-opsec-no-kyc-traders/) names for this step | A wallet of the company that pays out | It knows both wallets, takes a fee and may ask who you are. |
| RAILGUN | [Its contract](https://docs.railgun.org/wiki/learn/helpful-links). On 24 December it held about 260,000 USDT on BNB Chain, this pool 4,460. | [0.25% in, 0.25% out](https://docs.railgun.org/wiki/learn/railgun-deductions), [an hour's wait](https://docs.railgun.org/wiki/assurance/private-proofs-of-innocence), a wallet app that supports it. |
| Privacy Pools in 0xbow's app | The pool. It pays any address [an exact amount and can bring gas money](https://docs.privacypools.com/using/relayer-fees-and-exact-amounts). | You connect a wallet and sign. Old links, waiting and the sum of several refills are yours to judge. |
| Pay the other person from the pool | Not even the small wallet | Works for an address, not for apps that want a wallet. |

A second account in 0xbow's app, filled with a plain send, gives the same separation as Hornbill, by hand.

## What this evidence does not show

- Who owns the wallet one step back. It may be an employer or a friend.
- A clean sample. In a check of our own, whose code is not in this repo, 22 in 100 drawn wallets passed all they got to one address, as a deposit address does. Without them no share moves by more than 4.5 points. And 1 in 10 of those left out for their receiver did not. Some may be people who paid a busy shop.
- Theft. We found none proven to start from this trail. This is about privacy, not about protection from violence.
- All that a wallet owns. We count seven coins and BNB.
- Other times. All draws come from 22 to 24 December and overlap by many hours. The first one used an earlier script with the same rules.

## Measure again

```
npm install
npm run measure            # 500 wallets, about five minutes
npm run measure -- 2000    # the full run, about ten minutes
```

It needs no key of your own.
