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
| LI.FI (swap routes and price) | the vault's address when you sell, your IP address                                               | move anything: the vault signs exact calls                            | can log                                                                                                                |
| Hornbill's server             | your IP address, public data you read (including your wallet's and your vault's balances), signed vault instructions | sign, change an instruction, or read keys and notes | **could link your wallet and your vault by IP address and reading pattern.** Run the app locally to remove this |
| Someone holding your device   | the encrypted vault file and vault address in local storage                                      | open the vault without the passphrase                                 | can guess a weak passphrase; sees that you have a vault                                                                |
| A future quantum computer     | everything above, recorded for good                                                              | open the vault, as far as is known today                              | could break the pool's proofs and note encryption and so uncover old links, and could forge ordinary wallet signatures |

## Rules the design follows

- Pool keys come from one wallet signature, stay in the tab's memory, and are never stored or sent.
- The vault key is random. It does not come from a wallet signature, because that signature could be forged by whoever breaks the wallet's key.
- The everyday wallet never sends a transaction to a vault. The relayer sends the purchase, the courier sends the withdrawal.
- A check that cannot read its data says "Unknown". It never passes by default.
- Deposits are exact numbers of pool shares, not USDT, so an amount does not reveal the day's rate. That is why entry with other tokens is left out: such a deposit would carry an odd amount found nowhere else.

## If something fails

| Failure                             | What happens                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The pool never approves a deposit   | "Take back in public" returns it to the depositing wallet at any time                                           |
| The relayer is down                 | purchases wait; money stays in the pool; taking back in public still works                                      |
| The courier is down or out of BNB   | the signed instruction can be sent from any wallet; the app has no button for that yet                          |
| No route for the T-bill token       | selling waits for US market hours; sending the token itself still works                                         |
| Ondo pauses or blocks the token     | the vault cannot move it; Hornbill has no power over the token                                                  |
| The vault file or passphrase is lost | the T-bills are gone; there is no reset                                                                        |
| An old copy of the file is restored | the app skips 16 leaves past the last one seen on chain, so signatures that never landed are not repeated       |

The last rule assumes fewer than 16 signed but unsent instructions since that copy was made.

## Not covered

- Malware on your device, or a malicious wallet.
- Bugs. The vault contract is new and unaudited, and the pool contracts are someone else's.
- Reuse: buying several times into one vault shows that one person made all those purchases.
