# Getting your money without Hornbill

[Back to the README](../README.md)

Hornbill's page can disappear. Your money is not there. It is in your refill wallet and in Privacy Pools, 0xbow's shared pool on BNB Chain. To get it you need your 12 words, and a little BNB in the refill wallet for fees.

Nobody has done this with real money yet. On 24 December 2026 we ran the script from part 3 on a [local copy of BNB Chain](../test/fork-recover.test.ts).

## 1. What is in the refill wallet

Any wallet app that takes 12 words can open the refill wallet.

1. Take the app that holds your big wallet, not the one with your small wallet. Otherwise its company may learn that both are yours.
2. Choose to import a wallet with a *recovery phrase*, also called seed phrase or secret phrase. Not with a private key.
3. Type the 12 words in their order. The refill wallet is the first account the app shows, with the address you paid from your big wallet.
4. Switch the app to BNB Chain. The USDT you see is yours. Send it home. Keep the BNB there until the pool is empty too.

**Everyone sees** both addresses, the amount and the time. So never send to your small wallet from here: it would be tied to your big wallet for good.

## 2. What is in the pool: 0xbow's own app

Connect the refill wallet to [0xbow's app](https://privacypools.com). Hornbill makes the pool's keys [the way 0xbow prescribes](https://docs.privacypools.com/operations/derive-keys), so the app should show the same deposits. Nobody has tried that yet.

It has two ways out:

| | Withdraw | [Exit](https://docs.privacypools.com/using/exit) |
| --- | --- | --- |
| For | a deposit that 0xbow has approved | any deposit, also a refused one |
| Brings | USDT to any address | shares of the pool (ppUSDT) to the refill wallet, still to be turned into USDT |
| Needs | 0xbow's relayer, the service that sends the payment | BNB in the refill wallet |
| **Everyone sees** | that the pool paid this address this much, not whose deposit it was | that the refill wallet took this deposit out. After a refill also that it paid your small wallet. |

Take Withdraw while it works. Leave a little more than 1 USDT behind, because [an amount that empties a deposit](https://docs.privacypools.com/using/withdrawing-everything) shows whose it was.

## 3. What is in the pool: our script

This is for the day when 0xbow's app does not help either. You need a terminal, [Node](https://nodejs.org) 22.18 or newer and a copy of this repository.

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB
npm run recover
```

[The script](../scripts/recover.ts) asks for your 12 words. They do not show, and it keeps them nowhere. Then it shows the refill wallet's address, what lies there and in the pool, and two choices:

1. **Take everything out of the pool in public.** It arrives in the refill wallet as USDT, and so do shares from an Exit. Everyone sees the same as with Exit.
2. **Send everything to an address you type.** The BNB goes only once the pool is empty. Nothing goes to a contract. Everyone sees the same as in part 1.

It asks again before money leaves the pool or the wallet. Taking out one deposit took less than 0.00005 BNB on our copy (24 December 2026). If BNB is missing, send it from your big wallet, never from a small one.

The script asks neither Hornbill's server nor the relayer. It reads free public nodes, access points to BNB Chain, and 0xbow's public index, a list of what happened in the pool.

### If the script cannot read the pool, or shows less than should be there

Then the index may be down or wrong, and the script can read the pool's whole history from BNB Chain. Of 30 free public nodes that we asked on 24 December 2026, none gave that out in a usable way. You need a node address of your own.

```sh
BSC_RPC_URL=https://bsc-mainnet.nodereal.io/v1/YOUR_KEY npm run recover
```

NodeReal's [free plan](https://nodereal.io/pricing) should do. Its pages promise [old data](https://docs.nodereal.io/docs/archive-node) and [lists of 50,000 blocks](https://docs.nodereal.io/reference/eth-getlogs-bnb-chain). On our local copy, with that plan's written limits, it took six minutes. We have not tried a real account.

## 4. What nobody can bring back

Lost words. Neither we nor 0xbow have them. As long as the page works, the browser that you used shows them under "Take it home", "12 words".

Whoever has the 12 words has the money. Nobody who wants to help you needs them.
