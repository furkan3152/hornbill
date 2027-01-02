# What stays private, and what does not

[Back to the README](../README.md)

Overcoat hides one thing: that your small wallet and your savings wallet belong together. Everybody still sees that the savings wallet fills the refill wallet, that the refill wallet puts money into the pool, and what the small wallet gets and pays. [How Overcoat works](how-it-works.md) shows step by step what the chain records.

## Who could find the link, and how

| Who looks | What they find today |
| --- | --- |
| **Somebody you pay**, who opens your small wallet and looks one step back | The pool, not your savings wallet |
| **Somebody who studies the whole pool**, and goes by time and amount | A list of suspects. The app asks you to wait until at least 3 others on it would be suspected before you. In [our attack](attack.md) the first suspect was the right one in 0% of 1,216 such refills, rounded, and the right one was among the first three in 4 to 11% |
| **The same, who also knows our rules** | A good guess. Only 4 to 7 others fit these rules today, and the first suspect was right in 43 to 72% |
| **The same, who also counts what each wallet has sent** | Mostly you. A refill wallet has sent four transactions and nothing else, and few others look like that. The first suspect was right in 60 to 96% |
| **The same, who has read our code** and looks at the seconds between these four | You. Today nobody else in the pool fits all of that |
| **Somebody who knows your savings wallet**, and looks for the small one | A short list. They see the deposit, and few payments out of the pool bring exactly 5, 10, 20, 50 or 100 USDT. Whoever also knows our rules named the right small wallet first [in 43% of our cases](attack.md), and among the first three in 80% |
| **0xbow** | It sees every deposit, and which refills come from Overcoat, because they come from our server. While we have few users, it can guess well |
| **Whoever else serves you:** public nodes, our server | [A part each](#who-hears-what). Our server can make a good guess from the time, and whoever runs it could [test the guess](#who-hears-what) |
| **Somebody who can work out private keys** from public ones, perhaps one day with a large quantum computer | Every note but the [sealed](seal.md) ones, and ours are. But they can cross out all the others, and are left with the few who seal theirs. Alone, the seal hides nothing from them |
| **Whoever has your 12 words or your browser** | Everything, and the money |

So today Overcoat hides you from people who look one step back, and not from somebody who studies the whole pool. Every new wallet in the pool makes that better.

## Who hears what

Your browser asks one side about the refill wallet and the savings wallet, and the other side about the small wallet ([nodes.ts](../src/core/nodes.ts)). A [fork test](../test/fork-keeper.test.ts) on a local copy of BNB Chain writes down what each is asked during a deposit, two refills and a private way home, then searches the lists.

| Who | Hears | In the test, nothing about |
| --- | --- | --- |
| Public nodes, free access points to the chain | IP address, refill wallet, savings wallet, deposit, money that goes home | small wallet, refills |
| Our server, its hosts Render and Cloudflare, and its node company Alchemy, which does not get your IP address | IP address, small wallet, refills | refill wallet, savings wallet, deposit and its size, money that goes home |
| 0xbow's public index, which only our server asks | when somebody wants the pool's lists | any wallet, deposit or payment of yours |
| 0xbow's relayer, asked by our server for a refill | small wallet, amount | refill wallet, savings wallet, deposit, money that goes home |
| 0xbow's relayer, asked by your browser when money goes home in private | IP address, address that gets the money, amount | small wallet, refills, refill wallet, deposit |

When our node company gives us no more for a while, our server asks a public node about the small wallet instead. That node then hears of it, with our server's address and not yours. It is none of the nodes that your browser asks about the refill wallet.

Our server asks 0xbow in its own name. It passes on neither your IP address nor anything else that your browser says about itself ([pool.ts](../server/pool.ts), checked in [a test of its own](../test/server.test.ts)). It can refuse a refill but not change one: the proof fixes the receiver and the amount. The most that a dishonest server could take is the relayer's fee, up to 0.1 USDT, or 0.5% if that is more. It could also say that a refill has arrived when it has not. Your own wallet app shows what is true, and the public way out still brings the money home.

Your browser finds your payments by itself in the pool's public list. To learn who got them, it asks our server about everybody's payments at once, so that question does not say which are yours.

The lists leave two things out. The nodes and 0xbow can tell that it is Overcoat that asks. And our server sees when your page is open, and that it asks more often while money moves. So it can guess the moment of a deposit or a payment.

**Whoever runs our server could also test a guess.** Before each refill your browser asks it which wallets had payments with the small one, compares them with yours on your device, and stops if one of yours is among them. A dishonest server could put wallets that it suspects on that list. If the refill then stops, one of them is yours, and you read that the two had a payment with each other, which is not true. If it goes on, none of them is, and your screen shows nothing of it. One list can name many wallets, and only 53 had put USDT into the pool by 24 December 2026. So our server is not told your refill wallet, but it could find out. The same goes for its hosts, and for its node company, whose answer it passes on. A stranger cannot do it: anybody can make a coin that claims a payment between any two wallets, so only payments in USDT, USDC and BNB count. If you read of such a payment and know of none, look at the small wallet in a block explorer before you believe it.

If a public node compares notes with our server, the split is gone. After a private payment home the same goes for 0xbow and our server. Two things tell more by themselves:

- **Home in private.** The relayer has to know whom it pays, and our server must not hear that. So your browser asks the relayer itself, and 0xbow sees the address that gets the money next to your IP address. A new address keeps your savings wallet out of it.
- **"What do they see?"** Our server hears the wallet you type and the wallets that filled it.

**On the testnet** nothing is private. All questions, and the test transactions too, go to our own server, where the copy of BNB Chain runs. 0xbow's relayer hears the address of the test wallet when it is asked for its fee. The test wallet is kept apart from a real one in your browser. Never send real money to it.

## What can still give you away

The numbers are from 23 and 24 December 2026.

| What | How much it matters | What Overcoat does | What you can do |
| --- | --- | --- | --- |
| **Small pool** | A lot. 53 wallets made its 106 USDT deposits in 109 days. | Attacks you before every refill and says how many would be suspected before you. While that is fewer than 3, it asks you to wait or to take less. | Follow it. |
| **Time** | A lot at the start. In [our attack on made-up users](attack.md) the newest deposit was the right first guess in 98% of the cases after an hour, after a week in none of 60. | Puts the others in order by time, as a watcher would, and asks you to wait. Then it picks the day at random, because whoever knows the app looks at the first day it says go. | Count on two to four weeks between the deposit and the first refill, and come back on the day the app names. At first it often cannot name one yet, and it can take longer: in our longer test 3 in 10 had no go within 30 days for a refill of 20 out of 500 USDT, 8 in 10 for 20 out of 100, and nearly 4 in 10 over all sums. |
| **Amount** | A lot, however long you wait. 20 USDT come out of 50 sooner than out of 10,000. | Puts the others in order by amount too. Takes up to 1,000 USDT, so that you can put in many times what you take. Leaves a rest, because a payment that empties a deposit names its owner. | Take little at once, compared with what you put in. |
| **A round sum put in** | A lot, to whoever knows our rules. The chain shows what a deposit cost, and only 8 of the 53 wallets have put in a multiple of 50 USDT. Whoever put those first [was right every time](attack.md). | When you pay in, it names a sum that is not round, another one each time, between 400 and 990 USDT for refills of 20. Whoever knows this range [gains little](attack.md) from it. The list ignores all this. | Send a sum like 487.36 USDT, not 500. |
| **The look of the refill wallet** | A lot, until more people use Overcoat. It has sent four transactions: two to register, one to allow, one to deposit. Only 4 of the pool's 53 wallets had sent exactly four. The app sends them seconds apart, and nobody else fits that too. The list ignores this. | Little. It pays the network fee in the way that is most common among the wallets of the pool that take these steps one by one, which alone changes none of our numbers today. | Do not use it where a good guess would hurt you. |
| **Habits** | Some. Each refill is 5, 10, 20, 50 or 100 USDT, and only 6 of 94 other plain payments were exactly 10, 20, 50 or 100. So the sum hints at Overcoat. The list ignores this too. | Picks the day at random, and leaves the hour to you. | Change the hour. |
| **Several refills of one small wallet** | More with each. Everyone sees them together, and whoever comes in later could not have sent the early ones. | Counts them together, and asks for a new small wallet when waiting no longer helps, mostly after one refill. | Take at once what you need for some weeks, then a new one. |
| **Several small wallets of one owner** | A lot, to whoever guesses rightly that they belong together. When two refills lay about a month apart, almost no other wallet in the pool fitted our rules both times, whether the sums were equal or not. The pool's record does not tell whether the guess is right, but paying the same people from both may. | Nothing. It does not count this. | Do not pay the same people from both. |
| **A payment that takes the place of another** | A lot, to whoever passes them on. When a payment has not shown up and you pay somebody else instead, both spend the same note. So 0xbow's relayer can tell that both receivers are yours, and so can our server when both are refills. The chain shows only the one that went through. | Never does it by itself. | Wait, or try the same one again. |
| **A payment between the two wallets** | Everything, for good. | Compares the small wallet's history with the wallets of yours it knows, on your device, and stops. It misses a link over a third wallet, payments in any coin but USDT, USDC and BNB, and payments after the last refill. | Use a new account. Never pay from one to the other. |
| **Money that goes home** | A lot. If 100 USDT went in and 70 come back to the same wallet, everyone can guess where 30 went. And a new address does not help when all of it comes out: the refill and the payment home then add up to the deposit, but for 1 to 2 USDT, and that [names your small wallet](attack.md) as well. | Advises a new address, and fills in a small sum. | Let it go home to an address that never had a payment with either wallet, and leave a good part in the pool. |
| **Public exit after a refill** | Everything, for good. 0xbow can [withdraw an approval](https://docs.privacypools.com/introduction/v1-vs-v2), and then no other way out is left. | Warns before. | Go home in private while you can. |
| **Your wallet app** | A lot, if it holds both wallets. Its company may know both. | Does not connect to it. | Use two apps. |
| **One exchange address** | A lot. If both wallets pay into your address at an exchange, everyone sees it. | Does not notice. | Pay in from one of them only. |
| **IP address at 0xbow** | Little, unless money goes home soon after a refill: then the time alone can tie the two together. It sees yours only when money goes home in private, next to the address that gets the money. | Asks for the pool's lists and for refills through our server. If that does not work, it says so and does not ask 0xbow itself. | Leave days between a refill and money home, or change the network in between. Let the money go home to a new address. |
| **IP address at our server** | A lot, if somebody keeps a list. It hears of the small wallet and of every refill, and it sees when your page is open. With fewer than two USDT deposits a day in December, that points at yours. The same goes for its hosts Render and Cloudflare. | Names neither the refill wallet nor the deposit there. Loads the proof files for a deposit when the wallet opens, not when the money goes in, and never at the moment 0xbow approves it. Our code writes no log, except what you send through "Give feedback" (without your address), and the hosts may. | Use another network. Or run the page [on your own computer](how-it-works.md#run-it): then our server hears nothing, and 0xbow and your node company see that computer's address. Do that with a node key of your own: without one, that computer asks a public node about the small wallet too, and cannot check its history at all. |
| **Notes on the chain** | Perhaps later. Each refill writes its leftover note there, encrypted, and inside is the mark of your deposit. In an account made the usual way, a [large enough quantum computer](https://0xbow.io/blog/pqai-update-for-privacy-pools) could open it one day. | [Seals it](seal.md): the key that would open it is never shown. That hides you among the sealed accounts only, and there are few. | Hide nothing here that must stay hidden for decades. |
| **What 0xbow plans** | Not yet. It [has announced](https://0xbow.io/blog/pqai-update-for-privacy-pools) a second check of every proof. "In this first version, your device sends the private details of each transaction, encrypted, to a TEE", a closed-off part of a processor. | Uses the SDK of today, which sends no such thing. | Read this page again when that comes. |
| **This browser** | Everything, to whoever can open it. Words and wallets lie there in plain text. | Can forget them. | Lock your device. |

## When not to use it

- A company may know every refill: withdraw from an exchange. That is faster, cheaper and hides better from strangers.
- You pay one person once: pay straight from the pool.
- You need the money today: approval can take 7 days, and a refill on the first day points at you.
- It is more than pocket money: Overcoat puts in 1,000 USDT at most, and less is wiser.

## What you trust

- **0xbow.** It can refuse a deposit, and refuse or delay a payment, but not redirect one: [the proof fixes the receiver](https://docs.privacypools.com/introduction/threat-model). Without 0xbow, Overcoat has only the public exit left, and that needs BNB in the refill wallet.
- **The pool's contracts.** On 24 December 2026 any two of the four owners of [one multisig wallet](https://bscscan.com/address/0xd563affc5ccA233514426e725c2d0b12C516a3e6) could replace the vault, the entrypoint, the keystore and the approval list, without a waiting time. Whoever replaces the vault can take what is in it. The pool can also be paused. Then it takes no money and makes no payment, and only the way out in public still works, which shows whose money it was. Overcoat asks before each deposit and each payment, says so and sends nothing.
- **Aave.** It holds the USDT behind the pool's shares. A loss there is your loss.
- **The pool's proofs.** They rest on the curve BN254 and on a [setup](https://docs.privacypools.com/introduction/threat-model) whose secrets had to be destroyed. Whoever breaks the curve or kept the secrets could take the pool's money. The Ethereum Foundation said on 6 December 2026 that the curve [should be treated as insecure](https://blog.ethereum.org/2026/12/06/bn254-security-warning), "including against classical, non-quantum attackers", so also against ordinary computers. It names Privacy Pools among those that depend on the curve and tells users to look there for guidance. It advises the users of another pool on it "to calmly withdraw their funds in the coming weeks". [0xbow answers](https://0xbow.io/blog/pqai-update-for-privacy-pools) that "an attack isn't practical today, but the margin is shrinking". On 31 December 2026 it [stopped new deposits into its older v1 pools](https://0xbow.io/blog/pqai-update-privacy-pools-v1-deposits-frozen-v2-migration-live), after an Ethereum researcher had urged people to leave every pool on this curve. For v2 it is building a second check of every proof, and until that is live "the same risk applies to funds in v2". Overcoat leaves money in the pool for weeks, so it stays closed for other people's money meanwhile. The seal does not change this: it guards the link, not the money.
- **The browser and our page.** Whoever has the 12 words has the money and can read every refill. A hacked server could send a page that takes them.
- **Our code.** It is new. Nobody has audited it, and it has no users yet.
