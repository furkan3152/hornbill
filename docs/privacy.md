# What stays private, and what does not

Hornbill hides one thing from people who read the chain: that your small wallet and your big wallet belong together. How well that works depends on how many others use the pool, and on you. It does not hide the refill wallet, which the big wallet fills in the open, or what the small wallet gets and pays. And whoever runs our server sees your IP address next to your small wallet and can make a good guess. 0xbow, which screens the deposits and runs the only relayer, sees your IP address only when money goes home in private. It can still guess by time and amount, like everybody who reads the chain.

[How Hornbill works](how-it-works.md) explains the words and shows what each step leaves on the chain.

## Who hears what

The browser asks one side about the refill wallet and the big one, and the other side about the small one ([nodes.ts](../src/core/nodes.ts)). A [fork test](../test/fork-keeper.test.ts) on a local copy of BNB Chain writes down what each is asked during a deposit, two refills and a private way home, then searches the lists.

| Who | Hears | In the test, nothing about |
| --- | --- | --- |
| Public nodes, free access points to the chain | IP address, refill wallet, big wallet, deposit, money that goes home | small wallet, refills |
| Our server, its hosts Render and Cloudflare, and its node company Alchemy, which does not get your IP address | IP address, small wallet, refills | refill wallet, big wallet, deposit and its size, money that goes home |
| 0xbow's public index, which only our server asks | when somebody wants the pool's lists | any wallet, deposit or payment of yours |
| 0xbow's relayer, asked by our server for a refill | small wallet, amount | refill wallet, big wallet, deposit, money that goes home |
| 0xbow's relayer, asked by your browser when money goes home in private | IP address, address that gets the money, amount | small wallet, refills, refill wallet, deposit |

Our server asks 0xbow in its own name. It passes on neither your IP address nor anything else that your browser says about itself ([pool.ts](../server/pool.ts), checked in [a test of its own](../test/server.test.ts)). It can refuse a refill but not change one: the proof fixes the receiver and the amount. The most that a dishonest server could take is the relayer's fee, up to 0.1 USDT, or 0.5% if that is more.

Your browser finds your payments by itself in the pool's public list. To learn who got them, it asks our server about everybody's payments at once, so that question does not say which are yours.

The lists leave two things out. The nodes and 0xbow can tell that it is Hornbill that asks. And our server sees when your page is open, and that it asks more often while money moves. So it can guess the moment of a deposit or a payment.

If a public node compares notes with our server, the split is gone. After a private payment home the same goes for 0xbow and our server. Two things tell more by themselves:

- **Home in private.** The relayer has to know whom it pays, and our server must not hear that. So your browser asks the relayer itself, and 0xbow sees the address that gets the money next to your IP address. A new address keeps your big wallet out of it.
- **"What do they see?"** Our server hears the wallet you type and the wallets that filled it.

## What can still give you away

The numbers are from 23 December 2026.

| What | How much it matters | What Hornbill does | What you can do |
| --- | --- | --- | --- |
| **Small pool** | A lot. 53 wallets made its 106 USDT deposits in 109 days. | Counts who else could have sent your refills. Below 5 it asks you to wait or to take less. | Follow it. |
| **Time** | A lot at the start. In [our attack on made-up users](attack.md) the newest deposit was the right first guess in 97% of the cases after an hour, in none after a week. | Counts only people who came in after you, and asks you to wait. | Leave days between deposit and refill, and some more once the page counts 5. |
| **A small sum** | A lot, however long you wait. Few people put in as little as Hornbill allows, so whoever suspects the smallest deposits first was right in about 70%. | Says how many of the others have as little in the pool as Hornbill allows. Leaves a rest, because a payment that empties a deposit names its owner. | Do not rely on it where a good guess would hurt you. |
| **The look of the refill wallet** | A lot, until more people use Hornbill. It has sent four transactions: two to register, one to allow, one to deposit. On 24 December 2026 only 4 of the pool's 53 wallets had sent exactly four. The count ignores this. | Nothing. | Do not rely on it where a good guess would hurt you. |
| **Habits** | Some. Each refill is 10, 20, 50 or 100 USDT, and 6 of 94 other plain payments had such a sum. So it shows that Hornbill made it. The count ignores this too. | Nothing. | Change days and hours. |
| **Several refills of one small wallet** | More with each. Everyone sees them together, and whoever comes in later could not have sent the early ones. | Counts them together, and asks for a new small wallet when waiting no longer helps. | Follow it. |
| **A payment between the two wallets** | Everything, for good. | Compares the small wallet's history with the wallets of yours it knows, on your device, and stops. It misses a link over a third wallet, and payments after the last refill. | Use a new account. Never pay from one to the other. |
| **What comes back to the big wallet** | A lot. If 100 USDT went in and 70 come back to the same wallet, everyone can guess where 30 went. | Advises a new address. | Let it go home to an address that never had a payment with either wallet. |
| **Public exit after a refill** | Everything, for good. 0xbow can [withdraw an approval](https://docs.privacypools.com/introduction/v1-vs-v2), and then no other way out is left. | Warns before. | Go home in private while you can. |
| **Your wallet app** | A lot, if it holds both wallets. Its company may know both. | Does not connect to it. | Use two apps. |
| **One exchange address** | A lot. If both wallets pay into your address at an exchange, everyone sees it. | Does not notice. | Pay in from one of them only. |
| **IP address at 0xbow** | Little, unless money goes home soon after a refill: then the time alone can tie the two together. It sees yours only when money goes home in private, next to the address that gets the money. | Asks for the pool's lists and for refills through our server. If that does not work, it says so and does not ask 0xbow itself. | Leave days between a refill and money home, or change the network in between. Let the money go home to a new address. |
| **IP address at our server** | A lot, if somebody keeps a list. It hears of the small wallet and of every refill, and it sees when your page is open. With fewer than two USDT deposits a day in December, that points at yours. The same goes for its hosts Render and Cloudflare. | Names neither the refill wallet nor the deposit there. Loads the proof files for a deposit when the wallet opens, not when the money goes in. Our code writes no log, the hosts may. | Use another network. Or run the page [on your own computer](how-it-works.md#run-it): then our server hears nothing, and 0xbow sees that computer's address. |
| **Notes on the chain** | Perhaps later. Each refill writes its leftover note there, encrypted. The [public half of the key](https://docs.privacypools.com/concepts/keys) is listed next to your refill wallet. A [large enough quantum computer](https://0xbow.io/blog/pqai-update-for-privacy-pools) could work out the secret half and see whose refill it was. | Nothing. | Hide nothing here that must stay hidden for decades. |
| **This browser** | Everything, to whoever can open it. Words and wallets lie there in plain text. | Can forget them. | Lock your device. |

## When not to use it

- A company may know every refill: withdraw from an exchange. That is faster, cheaper and hides better from strangers.
- You pay one person once: pay straight from the pool.
- You need the money today: approval can take 7 days, and a refill on the first day points at you.
- It is more than pocket money: Hornbill stops at 250 USDT.

## What you trust

- **0xbow.** It can refuse a deposit, and refuse or delay a payment, but not redirect one: [the proof fixes the receiver](https://docs.privacypools.com/introduction/threat-model). Without 0xbow, Hornbill has only the public exit left, and that needs BNB in the refill wallet.
- **The pool's contracts.** On 24 December 2026 any two of the four owners of [one multisig wallet](https://bscscan.com/address/0xd563affc5ccA233514426e725c2d0b12C516a3e6) could replace the vault, the entrypoint, the keystore and the approval list, without a waiting time. Whoever replaces the vault can take what is in it.
- **Aave.** It holds the USDT behind the pool's shares. A loss there is your loss.
- **The pool's proofs.** They rest on the curve BN254 and on a [setup](https://docs.privacypools.com/introduction/threat-model) whose secrets had to be destroyed. Whoever breaks the curve or kept the secrets could take the pool's money. The Ethereum Foundation said on 6 December 2026 that the curve [should be treated as insecure](https://blog.ethereum.org/2026/12/06/bn254-security-warning). [0xbow answers](https://0xbow.io/blog/pqai-update-for-privacy-pools) that an attack is not practical today.
- **The browser and our page.** Whoever has the 12 words has the money and can read every refill. A hacked server could send a page that takes them.
- **Our code.** It is new. Nobody has audited it or used it with real money yet.
