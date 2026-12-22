# Threat model

[Back to the README](../README.md). In the code a vault is called `Nest` and our server's sending part `courier`.

What Hornbill protects, from whom, and where that ends.

## Goal

Someone who knows your everyday wallet can see that you put money into the pool. They should not learn that you have a vault, or what is in it. Someone who looks at a vault should not learn whose it is. And no service in between should be able to take your money.

## Who could try

| Observer | Sees | Cannot | Left over |
| --- | --- | --- | --- |
| Anyone reading the chain | deposits (wallet, amount, time), purchases (amount, time, vault), what each vault holds and pays out | read which deposit paid for which purchase | can guess from time and amount when few people use the pool |
| 0xbow as screener | the opening of each deposit, and your IP address while the app is open. After 7 days without an answer the app asks about that deposit by its label, unless the public list of cleared deposits already has it | see purchases or vaults by deposit, or freeze money | can refuse a deposit, or withdraw its approval later. If that happens to change from a purchase, the only way out is public and links your wallet to your vault |
| 0xbow as relayer | the purchase or payout it sends, with its destination, and your IP address. It gets the same when you only ask for a price | change the destination or the amount: the proof commits to them. The app refuses fees above its ceiling | can refuse service, can log. **One company runs both**, so it could match your IP address and timing across the two |
| LI.FI (swap routes) | the vault's address, the amount, where you send the money, and your IP address when you buy, sell or swap, also when you only ask for a price | take a sale or deliver less than the least you accepted: the app decodes the instruction and the vault checks what arrived | can log, can offer no route. **It publishes swaps by app name**, with hash, amount and addresses. Bitcoin, gold and BNB purchases go under the name all Privacy Pools apps share, and swaps in the vault go without a name. T-bill purchases go under "hornbill", because LI.FI offers none under the shared name, so **anyone can list those** |
| Hornbill's server | your IP address, the public data you read, and signed orders | sign, change an order, or read keys and notes | **can link your wallet and your vault**: it answers for both. Running the app yourself removes this, but your own server then needs a wallet with BNB, and that wallet is tied to the vault on chain. Never fund it from the wallet you deposit with. It also gives you the page, so a hacked server could give you a bad one |
| Its hosts, Render and Cloudflare | the same traffic, before our code does | the same | the same. Our code logs no requests; the hosts may |
| The BNB Chain node behind it | the same reads, coming from our server | the same | **can link them too**. Only your own node removes this |
| BscScan | the links you open there, with your IP address | anything else | can log |
| Someone holding your device | the encrypted vault file, the vault's address, which one-time keys it has used and, while an order is open, where it sends the money and how much | open the vault without the passphrase | can guess a weak passphrase; sees that you have a vault |
| Someone with your wallet key, or a fake site where you signed the same message | your pool notes and what they paid for | open the vault | could take what is in the pool and link your wallet to your vault |
| Whoever breaks BN254 | the same as anyone | open a vault; learn from old proofs who made them, according to 0xbow | could forge a proof and take money that is still in the pool |
| A future quantum computer | everything above, recorded for good | forge a vault's signature, as far as is known today | could open the pool's encrypted notes and so uncover old links, and could forge the ordinary keys of wallets, of BNB Chain and of the tokens' own administrators |

## Rules the design follows

- Pool keys come from one wallet signature, stay in the tab's memory, and are never stored or sent. On first use the wallet signs twice; a wallet that signs differently each time would lose its money, so it is refused. Before every deposit the keys are compared with the ones registered on chain.
- The vault key is random. It does not come from a wallet signature, because whoever forges that signature would have it.
- Your wallet never sends a transaction to a vault. The relayer sends the purchase, our server sends the order.
- Every order says the least that must arrive and where. The contract checks it.
- Addresses of the pool, its router, the tokens and the swap contract are fixed in the code. No service can name another.
- A trade needs a price from a source other than the one that quotes it. A check that cannot read its data says "Unknown" and never passes by default.
- Deposits are exact numbers of pool shares, not USDT, so an amount does not reveal the day's rate.
- A purchase from two deposits shows two. The check then counts only wallets that also have two.
- The four fixed amounts hide you only among people who used the same one. On 21 Dec 2026 none of the 104 ppUSDT deposits had one of them.
- A plan keeps no key anywhere. It is a note on your device that says when the next purchase is due.

## If something fails

| Failure | What happens |
| --- | --- |
| The pool never approves a deposit | "Take back in public" returns it to the wallet that made it |
| The relayer or the screener's index is down | purchases and private payouts wait; taking back in public is still possible, and the vault opens without them |
| The index answers but leaves a deposit out | "Search BNB Chain itself", under Take out, finds it without the index |
| The answer to a purchase gets lost | the app marks it as open, looks at the chain, and can only repeat it with the same notes |
| Somebody uses up our server's daily gas money | half of it is kept for vaults that held 20 USD a day before; past that, the row below applies |
| Our server cannot send orders, or is out of BNB | you sign the order anyway and send it from another wallet. That wallet is tied to the vault for good, so it must not be the one you deposit with |
| Our server is gone altogether | your vault file still works in your own copy of the app, which needs a BNB Chain node |
| An order fails on chain | nothing moves, its leaf is used up, and the app draws another |
| No buyer for the T-bill token | selling waits until Ondo's market opens; sending the token itself still works |
| A Chainlink price is stale | no trade in that asset through the app, and no trade at all if it is the USDT price; sending the token itself still works |
| The fund behind the T-bill token leaves its usual price | the app does not notice by itself: it uses a fixed price near 100.5 USD, because BNB Chain has no feed for it. Quotes far from it are refused |
| Ondo pauses or blocks the token | the vault cannot move it; Hornbill has no power over the token |
| The vault file or passphrase is lost | what is in the vault is gone; there is no reset |
| The same file is used on two devices | fine. Leaves are drawn at random from about a million |
| Taking a deposit back stops halfway | the money is in your wallet as ppUSDT; the app shows it and offers the last step |

## Not covered

- Malware on your device, or a malicious wallet.
- Bugs. The vault contract is new and unaudited, and the pool contracts are someone else's.
- The pool's administrators. A 2-of-4 multisig can upgrade the pool contracts and replace their proof checkers (read on chain, 22 Dec 2026), which reaches all money in the pool. The ppUSDT wrapper cannot be changed; the same multisig sets its fee on interest, now 20%, the maximum, and can pause new deposits.
- Aave, which holds the pool's USDT. If Aave loses money, so do you; the app still lets you take the rest home.
- The tokens. SGOVon is a claim on Ondo's issuer, not on Treasury bills, and only people who pass Ondo's identity check can redeem it there. XAUt and BTCB depend on their issuers in the same way.
- Reuse. Everything in one vault visibly belongs to one person. A plan makes that a pattern; waiting before its first purchase hides you more than spreading the rest does.
