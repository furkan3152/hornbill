# "How do you fund the small wallet?"

[Back to the README](../README.md)

User problem report, 24 December 2026. Every link and quote was checked that day. The measurements are our own: totals only, never an address.

## The problem

Many people keep most of their money in a **savings wallet** and pay from a **small wallet**. When the small one is empty, they refill it from their savings. That refill stays public. Whoever is paid from the small wallet can look one step back and may stand in front of the savings.

## The habit is taught, the catch is not

> "A common setup is a hardware wallet for savings you rarely touch and a hot wallet for day-to-day activity."
>
> BNB Chain, [Moving From a Centralized Exchange to BNB Chain](https://www.bnbchain.org/en/blog/moving-from-a-centralized-exchange-to-bnb-chain), 30 June 2026

> "It's essential to create and use multiple wallets – one for holding your investments and another for daily activities. You can top up the latter as needed […]"
>
> A guide on BNB Chain's [DappBay](https://dappbay.bnbchain.org/topic/125-adopting-web3-standards), 7 June 2023. Its reason is safety

> "Store roughly 90% or more of your crypto in cold storage. Keep the rest in a hot wallet for everyday activity. Move funds between the two as needed."
>
> [Binance Academy](https://www.binance.com/en/academy/articles/hot-vs-cold-wallet-which-crypto-wallet-should-you-use), updated 25 June 2026

None of the wallet and exchange guides that we opened warns that this filling ties the two wallets together. An article on ethereum.org does: "The standard defense is spreading your activity across several addresses, and most experienced users do. It helps less than it may seem. Fund two addresses from the same source, or let them pay each other once, and to anyone running cluster analysis they collapse into a single entity." ([2 July 2026](https://ethereum.org/latest/next-great-wallet-private/), about Ethereum)

## A conversation about this step

Hacker News, 9 December 2026, under a story about a French bill against privacy coins. Somebody writes that [anyone you pay can look up your balance](https://news.ycombinator.com/item?id=50828592). Another asks [why not pay from a small wallet and keep the big one offline](https://news.ycombinator.com/item?id=50829987). The answers:

> "How do you fund the small wallet? The big and small wallet appear correlated" ([source](https://news.ycombinator.com/item?id=50830112))
>
> "if there's a big wallet that is only ever paying out to this one small wallet, it's pretty easy to deduce that's your wallet, too." ([source](https://news.ycombinator.com/item?id=50830207))
>
> "The big exchanges […] create new wallets, withdraw from the exchange into those." ([source](https://news.ycombinator.com/item?id=50830350))

Their way out leads through a company. None of them is known to use BNB Chain.

Five years earlier, on the same site: "I need to set up another wallet and then get funding into it in a way that isn't linked to my main wallet. That involves either giving cash to an exchange or sending the money through a tumbler." ([28 August 2021](https://news.ycombinator.com/item?id=28337816), about Bitcoin)

## Others who name it

| Who | What they say |
| --- | --- |
| A founder of Ethereum | "The main challenge is how to send funds from one's "main account" to these different addresses without linking them […]" ([18 October 2018](https://ethresear.ch/t/3842/2)). "Make send-to-self privacy-preserving by default" ([11 April 2025](https://ethereum-magicians.org/t/23459/1)) |
| The founder of Binance, asked about somebody whose wallet was looked up by the person they had paid | "This is another problem with crypto payments. Short term, using a CEX avoids it (but the CEX will have that info). Long term, need a proper privacy solution." ([18 December 2025](https://x.com/cz_binance/status/2001721575998095732)) |
| BNB Chain | "Once someone connects a wallet to a person or business, they may be able to follow its balances, regular payments and relationships with other wallets." ([14 December 2026](https://www.bnbchain.org/en/blog/introducing-bnb-chains-privacy-whitepaper-public-settlement-private-books)). It plans a separate chain with confidential payments [for the second half of 2027](https://crypto.news/bnb-chain-privacy-whitepaper-new-layer-1-2027-launch/) |
| Researchers from KU Leuven | "This separation is only effective if the addresses remain unlinked. Once two addresses are associated, their histories can be combined, allowing external parties to infer the user's overall asset ownership […]" ([PoPETs 2026](https://petsymposium.org/popets/2026/popets-2026-0094.pdf)) |

None of them speaks about Overcoat.

**One step back is a ready-made function.** Nansen's guide for finding related wallets puts the [first funder](https://docs.nansen.ai/guides/templates/use-case-3-identifying-related-wallets-at-scale) in its highest class of confidence, on BNB Chain too. And on a mixer on BNB Chain, the rule "a direct transfer means the same owner" alone cut the crowd that a user could hide in [by 35 to 37% in three of four pools](https://arxiv.org/pdf/2201.09035).

Among 29,283 posts that our search words found, 54 people say that whoever they pay can see what they own, and 25 that filling a second wallet ties both together. That is a count, not a survey. We found no complaint about it in 33,047 app reviews. The posts and the reviews are not in this repo.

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

**How many wallets is that?** We also read every plain USDT payment of one whole day, the 24 hours up to 24 December 2026, 16:16 UTC: 1.2 million payments of 5 to 500 USDT by 490,000 wallets. The rules above leave 244,000 of these. We drew 3,500 of them, each with the same chance, looked back one to two days, and drew 4,000 others to check. This time we also left out whoever paid into an address that was emptied into a collecting wallet the same day, as an exchange does with its customers' deposits.

| What whoever they pay can see | Wallets that day, estimated |
| --- | --- |
| another personal wallet, one step back. Small wallets that only pass money on do not count | 27,000 (23,000 to 31,000) |
| what looks like savings, one step back | about 2,200 |
| what looks like savings, at once, because they pay straight out of it | 5,600 (4,800 to 6,500) |

So **at least 20,000 wallets** had just been filled from another personal one on that day, and a few thousand showed whoever they paid what looks like savings. The first two rows are low, because older fillings are missing. The last group needs a small wallet first. On eight other days in the four weeks before there were 0.8 to 1.1 times as many paying wallets.

**Most of the wallets one step back hold little.** The middle one holds about 50 USD and has sent 100 transactions, and 1 in 4 holds over 1,000 USD. But anybody can read what they hold and whom they paid.

**Most of these large wallets are probably not savings.** In the runs of 2,000 the middle one held 5,600 to 11,600 USD, had sent 350 to 800 transactions and paid 33 to 52 others in eight days, like an employer or a trader. Savings look more like the last row.

## What people do today

| Way | What strangers find one step back | Price |
| --- | --- | --- |
| Refill from the savings wallet | The savings wallet | The link stays. |
| Withdraw from an exchange | The exchange. Faster, cheaper and hides better than a small pool. | It holds the money and knows your name and every refill. |
| OneKey's [Private Send](https://help.onekey.so/en/articles/15388307-private-send), which [its guide](https://onekey.so/blog/ecosystem/multi-wallet-opsec-no-kyc-traders/) names for this step | A wallet of the company that pays out | It knows both wallets, takes a fee and may ask who you are. |
| RAILGUN | [Its contract](https://docs.railgun.org/wiki/learn/helpful-links). On 24 December it held about 260,000 USDT on BNB Chain, this pool 4,460. | [0.25% in, 0.25% out](https://docs.railgun.org/wiki/learn/railgun-deductions), [an hour's wait](https://docs.railgun.org/wiki/assurance/private-proofs-of-innocence), a wallet app that supports it. |
| Privacy Pools in 0xbow's app | The pool. It pays any address [an exact amount and can bring gas money](https://docs.privacypools.com/using/relayer-fees-and-exact-amounts). | You connect a wallet and sign. Old links, waiting and the sum of several refills are yours to judge. The notes are locked with a key that the chain lists. |
| Pay the other person from the pool | Not even the small wallet | Works for an address, not for apps that want a wallet. |

A second account in 0xbow's app, filled with a plain send, gives the same separation today, by hand.

## Who needs it, and who does not

- **Many people do not care enough.** Asked what would make them pay with stablecoins, 19% of 3,845 crypto holders named privacy and 30% lower fees ([BVNK and YouGov](https://www.bvnk.com/utility), report of February 2026, page 42). In an experiment at MIT, students who said that they cared more about privacy [behaved like the others](https://www.gsb.stanford.edu/insights/pizza-over-privacy-paradox-digital-age).
- **An exchange already solves it for some.** About one in ten new wallets on BNB Chain gets its first money [straight from Binance](https://bitquery.io/investigations/binance-withdrawal-halt), a rough figure from October 2026. Whoever looks back there finds the exchange.
- **We found no ordinary user of BNB Chain who complains about it.** The voices above come from elsewhere or from people who build.

So this is for a smaller group: people who keep their savings in a wallet of their own, pay strangers, and would rather not tell a company. For them it has to be easy, or they will not do it either.

## What this evidence does not show

- Who owns the wallet one step back. It may be an employer or a friend.
- People. We count wallets, and one person can have several.
- Who was paid. About 1 in 4 of the wallets in the count of one day paid into an address that was emptied into a collecting wallet the same day. The script does not notice when such an address has only one customer, so these are among the 4 in 10 too.
- A clean sample. In a check of our own, whose code is not in this repo, 22 in 100 drawn wallets passed all they got to one address, as a deposit address does. Without them no share moves by more than 4.5 points. And 1 in 10 of those left out for their receiver did not. Some may be people who paid a busy shop.
- Theft. We found none proven to start from this trail. This is about privacy, not about protection from violence.
- All that a wallet owns. We count seven coins and BNB.
- Other times. All draws come from 22 to 24 December and overlap by many hours. The first one used an earlier script with the same rules. The code for the count of one whole day is not in this repo.

## Measure again

```
npm ci
npm run measure            # 500 wallets, about five minutes
npm run measure -- 2000    # the full run, about ten minutes
```

The script asks NodeReal about past transfers, with the key that NodeReal publishes for everybody to share. That key has a limit for each month. On 25 December 2026 it was used up, and then the script says so and stops. A free key of your own from [NodeReal](https://nodereal.io) should do, but we have not tried one:

```sh
NODEREAL_URL=https://bsc-mainnet.nodereal.io/v1/YOUR_KEY npm run measure
```

In PowerShell on Windows it is `$env:NODEREAL_URL="https://bsc-mainnet.nodereal.io/v1/YOUR_KEY"; npm run measure`.
