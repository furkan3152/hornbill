# The link, sealed

[Back to the README](../README.md)

Money can move to new locks when the old ones get weak. A secret that lies on the chain cannot be taken back. The secret here is which of your wallets refilled which. Used the standard way, a Privacy Pools v2 account leaves that on BNB Chain, encrypted, next to the public halves of the keys that open it. Overcoat uses two options of 0xbow's SDK so that these keys are not there.

It needs no contract of ours and works with the SDK as it is published. It has [a price](#what-it-costs). It is our own idea, and **0xbow has not reviewed it**. It does not protect the money, and while few people use it [it hides little](#what-it-does-not-do).

## What lies on the chain

Three things of an account made [as the documents say](https://docs.privacypools.com/concepts/keys):

1. **The wallet's public key**, from its first transaction on. All keys of the account come out of one signature of this wallet over a [fixed text](https://docs.privacypools.com/operations/derive-keys). Whoever works out the wallet's private key can sign that text again and has them all.
2. **The viewing key**, listed in the pool's keystore. Every payment out of the pool leaves a note about what is left, encrypted to this key. Inside is the mark of the deposit that the money came from.
3. **The deposit's details**, encrypted to 0xbow's screening key. They name the deposit, not where the money went.

On 24 December 2026 we asked BNB Chain about every wallet that ever put USDT into the pool: 53, of which 52 are registered. All 52 have a viewing key there. With all its coins the pool had 140 wallets, 136 of them registered and 97 with a viewing key. `npm run keys` counts again. These people did what the documents say.

Nobody can work out a private key from such a public key today. A large quantum computer could, and nobody knows when there will be one. What it could read then is lying there now:

> "Blockchain ciphertext can remain available long after a payment settles. An adversary can record encrypted note data now and attempt to decrypt it as cryptanalytic capabilities improve."
>
> BNB Chain, [privacy white paper](https://bnbchain.ghost.io/content/files/2026/12/1207_BNB_Chain_Privacy_Whitepaper.pdf), December 2026, section 10

> "An elliptic-curve break decrypts every note to a registered account, showing its value, token and deposit lineage, since the account's viewing public key sits in the Keystore." "Accounts created from a wallet signature reduce to that wallet's key."
>
> ETHBEAT on [Privacy Pools v2](https://ethbeat.org/privacy/projects/privacy-pools-v2), read on 24 December 2026. It lists no step against this.

0xbow [is working on](https://0xbow.io/blog/pqai-update-for-privacy-pools) "the next generation of Privacy Pools' cryptography, covering proofs, hashing, encryption and keys". That is the real answer, for everybody and for the money too. But it cannot reach back to notes that are written before it.

## What Overcoat does

**The keys come from the 12 words, not from a signature.** They pass through hashes only. The wallet's private key does not lead to them.

**The key that the notes are locked with is never shown.** The refill wallet pays only itself, so nobody else needs that key. The keystore gets a second one, the one that the documents describe. It is a working mailbox: if somebody pays the refill wallet in private, Overcoat finds that money with it. But no note of ours is locked with it.

Whoever works out a private key then has:

| Key | Where it is public | Opens in a usual account | Opens in a sealed one |
| --- | --- | --- | --- |
| The wallet's own | On the chain, from its first transaction on | Every refill, and the money in the pool | What others paid it in private. No refill |
| The one in the keystore | On the chain | Every refill | What others paid it in private. No refill |
| The one-time key of a note | On the chain, in the note | That refill | Nothing: the key it goes with was never shown |
| 0xbow's screening key | In 0xbow's documents | Details of the deposit, no refill | Details of the deposit, no refill |

What is left is to guess the 12 words, or to break the hashes. The words hold 128 bits. A quantum computer that searches with Grover's method would still need about 2^64 steps one after the other, each with 2,048 rounds of hashing. That is far out of reach as far as anybody knows today, and 24 words would leave more room. And two hashes of the account's secrets do lie on the chain: one of the nullifying key, and one that marks each spent note. Both are made with Poseidon, which nobody has broken.

## Try it

**In your browser.** On the front page press "Questions and risks", then "Later" and "Try to break it". Twelve made-up accounts of the usual kind and some sealed ones go through a refill, with the pool's own tools for keys and notes. Then an attacker gets the private key behind every public one.

**With the real contracts.** [This test](../test/fork-seal.test.ts) runs on a local copy of BNB Chain. A usual wallet and a sealed one register, deposit and refill with real proofs. Then [the same attacker](../src/core/codebreaker.ts) gets all private keys. The usual refill opens in three ways, the sealed one in none that we tried. The test also searches everything that the browser told anybody for the words and the keys that have to stay on the device, and finds none.

```sh
npm ci
npm run circuits   # the pool's proof files, 118 MB
npm run quantum    # one to two minutes, needs no key, asks live services
```

It shows that these keys do not open the link. It cannot show that nothing else ever will.

## What it does not do

- **It leaves you among the sealed ones.** Somebody who can open every other account crosses those out. If yours is the only one left, the refill is yours. In [our simulation](attack.md#if-more-people-like-you-came) the first suspect is then right every time as long as nobody else uses the app, in 12% of the cases with 5 others in a month, and in 0%, rounded, with 10. One of the first three is still right in 68% and in 22%. Every account that is sealed like this hides the others.
- **It protects the link, not the money.** Whoever breaks the curve under the pool's proofs could take what is in the pool. [0xbow says](https://0xbow.io/blog/pqai-update-for-privacy-pools) that this is "a risk to funds, not to your history", and it is right. The seal is about two other locks, which do touch your history.
- **It does not change what time and amount give away** today. For that there is [the wait](attack.md).
- **A public exit after a refill names the refill for everybody,** today and without any key. If somebody paid the refill wallet in private, a public exit of that money shows the mark that the note carries. 0xbow can tell whose deposit has that mark, and so can whoever paid.
- **It covers the chain only.** 0xbow, our server and the nodes hear [what they hear](privacy.md#who-hears-what).
- **Whoever compares can see which accounts are sealed,** once they can open the others.

## What it costs

- **No emergency exit in 0xbow's own app.** A session with an account key [cannot make a public exit](https://docs.privacypools.com/using/account-key-sessions). With the wallet connected that app makes the usual keys, and those do not find our notes. So a deposit that 0xbow refuses comes back through our page or through [our script](recovery.md), and through nothing else that we know of.
- **One wrong press takes the seal off.** If you open a sealed account in 0xbow's app, it may offer to finish the setup and publish a viewing key. That would be the hidden one, and it would stand on the chain for good. Do not do it.
- **Payments from others are not sealed.** They are locked with the second key, which everybody can see.

## The recipe

For whoever wants to open such an account without us, or build the same:

```
seed    = BIP-39 seed of the 12 words, no passphrase            64 bytes
wallet  = first account of the seed, m/44'/60'/0'/0/0
bytes   = HKDF-SHA256(seed, no salt, info "sealed account v1")  64 bytes
bytes[0]  &= 0x7f
bytes[32] &= 0x7f
seal    = bytes || 0x1b                                         65 bytes
keys    = CryptoService.deriveKeysFromSignature({ signature: seal, … })
listed  = the viewing key that the documents derive from the wallet's own signature
```

A signature has 65 bytes, so the SDK takes the seal in its place. It makes the keys from the first 32 of them only, and the rest fills the form. The two masks keep both halves below the order of the curve, which it checks. Registration goes through the SDK without a viewing key, and `encodeSetViewingKey` then shows the second one. Code: [seal.ts](../src/core/seal.ts), [pool.ts](../src/core/pool.ts).

For the test words `test test test test test test test test test test test junk`:

| | |
| --- | --- |
| Wallet | `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` |
| Seal | `0x267499787aa0cc3116a6aaf52383f1d21a999da1a9f76111445871c7abb3adc26d003bacf0c0796b40a868e03b3723b41139f60c569df5fd7fc9591fb0ab49921b` |
| Nullifying key | `0x03f1e014b2919cba75f2ed56d4ce18ff79de97cdb8448cb4f7f43084f75d1f2e` |
| Revocable key | `0x287767bf29c1ff3a63ef40f7b43240388ae65699f105ac923eededbd5b3832d1` |
| Viewing key, private | `0xc80099905e587f594ea4911990a0bea0599162c70bc809b8afb301bd634df559` |
| Viewing key, public, **never shown** | `0x996508cc1f4a6ddb6633f37bff67c07996129c060f0cfa4a3b869fd27b415740` |
| Second key, public, in the keystore | `0x749af022bf7d52cad93609b35c81e020a5373fffbc2a7f193a4e910151b8cb61` |

[A test](../test/seal.test.ts) holds these values fast. If they changed, nobody would reach their money any more.

Others have gone parts of this way. 0xbow's own app has [account keys](https://docs.privacypools.com/using/account-key-sessions), the same 65 bytes made by a wallet. [Aztec](https://aztec.network/blog/post-quantum-aztec) advises not to share public keys, because whoever lacks one of the two cannot decrypt.

## For 0xbow, if it is of use

Two changes would be needed, and one alone would not do:

1. The SDK locks a payer's own leftover notes with the session's viewing key, and registration publishes the public half of that key by default. It could lock them with a second viewing key instead, one that is never published. Payments from others would work as before.
2. That second key must not come out of a wallet's signature. Otherwise whoever works out the wallet's private key signs again and has it too. It could come from 12 words, from a passkey, or from any secret that never goes on the chain.

Neither needs a new contract, and every account made this way would hide the others. It would help far more people than we can.
