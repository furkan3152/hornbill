# Getting your money without Overcoat

[Back to the README](../README.md)

Overcoat's page can disappear. Your money is not there. It is in your refill wallet and in Privacy Pools, 0xbow's shared pool on BNB Chain. To get it you need your 12 words, and a little BNB in the refill wallet for fees.

Nobody has done this with real money yet. On 24 December 2026 we ran the script from part 3 on a [local copy of BNB Chain](../test/fork-recover.test.ts).

## 1. What is in the refill wallet

Any wallet app that takes 12 words can open the refill wallet.

1. Take the app that holds your savings wallet, not the one with your small wallet. Otherwise its company may learn that both are yours.
2. Choose to import a wallet with a *recovery phrase*, also called seed phrase or secret phrase. Not with a private key.
3. Type the 12 words in their order. The refill wallet is the first account the app shows, with the address you paid from your savings wallet.
4. Switch the app to BNB Chain. The USDT you see is yours. Send it home. Keep the BNB there until the pool is empty too.

**Everyone sees** both addresses, the amount and the time. So never send to your small wallet from here: it would be tied to your savings wallet for good.

## 2. What is in the pool: 0xbow's own app

[0xbow's app](https://privacypools.com) opens the account with an [account key](https://docs.privacypools.com/using/account-key-sessions). The script in part 3 shows yours. Whoever has it can take what is in the pool, so treat it like the 12 words.

1. Open the app and choose to sign in with an account key. Do not connect the refill wallet: the app would make other keys from its signature and say that the account is registered with a different unlock. ([Why the keys come from the words](seal.md).)
2. Choose Withdraw. The pool pays any address you like in USDT, and it does not show whose money that was. It needs a deposit that 0xbow has approved, and 0xbow's relayer, the service that sends the payment.
3. Leave a little more than 1 USDT behind, because [an amount that empties a deposit](https://docs.privacypools.com/using/withdrawing-everything) shows whose it was.

**Never finish the setup there.** The app will say "Can spend, can't receive privately yet" and ask you to connect the owner wallet to finish the setup. That would publish the key your notes are locked with, for good. The keystore lists a second key on purpose. ([The seal](seal.md).)

**A deposit that 0xbow refused does not come back this way.** For that you need a public exit, and a session with an account key [has none](https://docs.privacypools.com/using/account-key-sessions). Take the script in part 3. The script also finds money that somebody else paid you in private, which does not show in the app.

A debug log that the app saves can contain your keys. Send it to nobody.

We took all this from 0xbow's documents and the app's public code. **Nobody has tried it with a key of ours yet.**

## 3. What is in the pool: our script

You need a terminal, [Node](https://nodejs.org) 22.18 or newer and a copy of this repository. With [git](https://git-scm.com), the first line gets it.

```sh
git clone https://github.com/furkan3152/hornbill
cd hornbill
npm ci
npm run circuits   # the pool's proof files, 118 MB
npm run recover
```

If the download of the proof files breaks off, type `npm run circuits` again. The files that are complete stay, and only the others are loaded.

[The script](../scripts/recover.ts) asks for your 12 words. They do not show, and it keeps them nowhere. Then it shows the refill wallet's address, what lies there and in the pool, and up to five choices:

| | Works without | What everyone sees |
| --- | --- | --- |
| **1. Take money out in private**, to an address you type | Overcoat | That the pool paid this address this much. Not whose money it was |
| **2. Take everything out in public**, into the refill wallet | Overcoat, 0xbow's relayer and its approval | That the refill wallet took this money out. After a refill also that it paid your small wallet |
| **3. Send what is in the refill wallet** to an address you type | Overcoat, 0xbow | Both addresses, how much and when, as in part 1 |
| **4. Show the account key** for 0xbow's app | Overcoat | Nothing |
| **5. Take only the refused part out in public**, when 0xbow has refused one deposit and not the others | Overcoat, 0xbow's relayer | The same as the second one, but only about that deposit |

Take the first one while it works. The second one cannot be undone: after a refill it ties your small wallet to your savings wallet for good.

A way out in public can break off before its last step. Then the money lies in the refill wallet as ppUSDT, shares of the pool. The third choice turns them into USDT before it sends, and what is still in the pool stays there.

When the script cannot read the pool, it still offers the fourth. When proof files for the first are missing, it names them and leaves that choice out.

It asks again before money leaves the pool or the wallet. Taking out one deposit in public took less than 0.00005 BNB on our copy (24 December 2026). If BNB is missing, send it from your savings wallet, never from a small one.

When a payment in private has not shown up after half a minute, the script says so. It does not go on looking by itself: leave the window open and type `look` a few minutes later. If the payment does not come, make the same one again in that window. There, only one of the two can go through.

**Once that window is closed, both can go through.** A script that is started again knows nothing of an earlier payment. So look at the address that it went to first, and pay again only when nothing has arrived there after some minutes.

The script never asks Overcoat's server, and the relayer only for a payment in private. It reads free public nodes, access points to BNB Chain, and 0xbow's public index, a list of what happened in the pool.

### If the script cannot read the pool, or shows less than should be there

Then the index may be down or wrong, and the script can read the pool's whole history from BNB Chain. Of 30 free public nodes that we asked on 24 December 2026, none gave that out in a usable way. You need a node address of your own.

```sh
BSC_RPC_URL=https://bsc-mainnet.nodereal.io/v1/YOUR_KEY npm run recover
```

In PowerShell on Windows it is `$env:BSC_RPC_URL="https://bsc-mainnet.nodereal.io/v1/YOUR_KEY"; npm run recover`. The script does not read the `.env` file of Overcoat's server. The node in there hears of your small wallet and this one of your refill wallet, so do not take the same one for both.

NodeReal's [free plan](https://nodereal.io/pricing) should do. Its pages promise [old data](https://docs.nodereal.io/docs/archive-node) and [lists of 50,000 blocks](https://docs.nodereal.io/reference/eth-getlogs-bnb-chain). On our local copy, with that plan's written limits, it took six minutes. We have not tried a real account.

BNB Chain does not say which deposits 0xbow has approved. So the first choice is missing when the script reads the pool this way. For a payment in private, start it again without that address.

## 4. What nobody can bring back

Lost words. Neither we nor 0xbow have them. As long as the page works, the browser that you used shows them under "Take money out", "12 words".

Everything else comes back with them. That includes money that somebody sent to the refill wallet *inside* the pool: our page and our script find it with the second key. But whoever pays you there knows whose deposit it was. If you take that money out in public, everybody sees the mark that the note carries, and 0xbow can tell whose deposit has it. So give the refill wallet's address to nobody.

Whoever has the 12 words has the money. Nobody who wants to help you needs them.
