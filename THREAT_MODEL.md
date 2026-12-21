# Threat model

What Hornbill protects, from whom, and where that ends.

## Goal

Someone who knows your everyday wallet should not learn that you hold Treasury bills, or how many. Someone who looks at a vault should not learn whose it is.

## Who could try

| Observer                      | Sees                                                                                             | Cannot                                                                | Left over                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Anyone reading the chain      | deposits (wallet, amount, time), purchases (amount, time, vault), vault balances and withdrawals | read which deposit paid for which purchase                            | can guess from timing and amounts when few people use the pool                                                         |
| The pool's screener (ASP)     | the opening of each deposit it screens                                                           | see spends, balances or vaults by deposit                             | can refuse a deposit; ragequit then returns the money in public                                                        |
| The relayer                   | the purchase it sends, your IP address                                                           | change the vault, the amount or the token: the proof commits to them  | can refuse service; can log                                                                                            |
| LI.FI (swap routes and price) | the vault's address, the amount and your IP address, when you buy and when you sell | move anything: the vault signs exact calls                            | can log                                                                                                                |
| Hornbill's server             | your IP address, public data you read (including your wallet's and your vault's balances), signed vault instructions | sign, change an instruction, or read keys and notes | **can link your wallet and your vault**: it answers for both, in separate requests from the same browser. Running the app yourself removes this |
| The BNB Chain node behind it  | the same reads, coming from our server                                                           | the same                                                              | **can link them too**, also when you run the app yourself with someone else's node. Only your own node removes this      |
| BscScan                       | the links you open there: a transaction or your vault's address, with your IP address           | anything else                                                         | can log                                                                                                                |
| Someone holding your device   | the encrypted vault file and vault address in local storage                                      | open the vault without the passphrase                                 | can guess a weak passphrase; sees that you have a vault                                                                |
| A future quantum computer     | everything above, recorded for good                                                              | open the vault, as far as is known today                              | could break the pool's proofs and note encryption and so uncover old links, and could forge ordinary wallet signatures |

## Rules the design follows

- Pool keys come from one wallet signature, stay in the tab's memory, and are never stored or sent.
- The vault key is random. It does not come from a wallet signature, because that signature could be forged by whoever breaks the wallet's key.
- The everyday wallet never sends a transaction to a vault. The relayer sends the purchase, the courier sends the withdrawal.
- A check that cannot read its data says "Unknown". It never passes by default.
- Deposits are exact numbers of pool shares, not USDT, so an amount does not reveal the day's rate. That is why entry with other tokens is left out: such a deposit would carry an odd amount.
- The four fixed amounts hide you only among people who used the same one. On 21 Dec 2026 none of the 104 ppUSDT deposits had one of them, so the first Hornbill deposits stand out. The app shows the count and says "Weak" until at least three other wallets have used one.

## If something fails

| Failure                             | What happens                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The pool never approves a deposit   | "Take back in public" returns it to the depositing wallet at any time                                           |
| The relayer is down                 | purchases wait; money stays in the pool; taking back in public still works                                      |
| The courier is down or out of BNB   | the signed instruction can be sent from any wallet; the app has no button for that yet                          |
| No route for the T-bill token       | selling waits for US market hours; sending the token itself still works                                         |
| Ondo pauses or blocks the token     | the vault cannot move it; Hornbill has no power over the token                                                  |
| The vault file or passphrase is lost | the T-bills are gone; there is no reset                                                                        |
| An old copy of the file is restored | the app skips 16 leaves past the last one seen on chain and moves to another lane of leaves, see below          |
| Taking a deposit back stops halfway | the money is in your wallet as ppUSDT; the app shows it and offers the last step                                |

A one-time leaf that signs two different instructions weakens the vault key. The device that built the vault signs only with leaves 0, 8, 16 and so on; a device that restores the file draws one of the seven other lanes at random. So the first device and a restored one never meet. Two restored copies draw the same lane one time in seven, and then a failed withdrawal on each could repeat a leaf. Take money out from one device at a time.

## Not covered

- Malware on your device, or a malicious wallet.
- Bugs. The vault contract is new and unaudited, and the pool contracts are someone else's.
- Taking back change: a purchase leaves the rest as a new note, and ragequit names the note it closes. Anyone can match the two and link your wallet to your vault. The app warns and asks first.
- Reuse: buying several times into one vault shows that one person made all those purchases.
