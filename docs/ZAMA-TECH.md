# What Zama gives us, and what Mempire uses

This list was taken from the libraries installed in this repo, not from memory:
- `@fhevm/solidity` 0.13.4, `lib/FHE.sol`
- `@zama-fhe/sdk` 4.0.0-alpha.13

"v2" marks what the second contract deploy adds; "v3" the third (fog of war: ambush + surge, during the battle).

| Zama technology | What it does | Where Mempire uses it |
|---|---|---|
| Encrypted types `euint8…256`, `ebool`, `eaddress` | values the chain stores and computes on without ever seeing them | cards and hand slots (`euint8`), Gems balances (`euint64`), skin ownership (`ebool`) |
| Encrypted inputs + ZK input proofs (`externalEuintX`, `FHE.fromExternal`) | the browser encrypts and proves; the contract checks the proof is bound to the sender and the contract | your deck (8 bytes) and your sealed drops (2 bytes per wave, v3: plus your ambush lane) are encrypted in your browser |
| FHE arithmetic, bitwise and comparison (`add`, `and`, `shr`, `eq`, `lt`, `ge`, `min`, `max`, `select` …) | compute on ciphertexts | decoding a play byte (`and`/`shr`); picking the played card out of your hand (`eq` + `select`); refilling the hand (Clash-style cycle) with selects. v2: duplicate-card check on the deck, and the shop's "can you afford it" check (`ge` + `select`), with no revert and no leak. v3: the ambush check, `and(isUnit(card), eq(lane(spot), enemyTrap))`, computed on both seats' ciphertexts, so a missed trap is never revealed |
| On-chain randomness (`randEuint8/16/64`, `randEbool`) | unbiased encrypted random numbers produced by the coprocessor | Fisher–Yates shuffle of both decks; chest card (`randEuint8(32)`) and rarity roll; v2: encrypted random Gem bonus on a win. v3: a surge roll per seat per wave (`randEuint8(16) < 3`) in the middle of the fight |
| Access control list (`allow`, `allowThis`, `allowTransient`, `isSenderAllowed`) | who may use or decrypt each ciphertext | your hand and next card are allowed to your key only. v2: you can opt in to share your hand with the AI coach (a signed consent), and turning it off stops future grants |
| User decryption (EIP-712 permit, Zama KMS) | only an allowed address can read a value, re-encrypted to its own key | your browser decrypts your own hand each wave. v2: your Gems balance and your skins. The "peek" button asks the KMS for the enemy's hand and shows the refusal |
| Public decryption + `FHE.checkSignatures` | reveal a value to everyone with a KMS proof the contract verifies | only each wave's played card and spot are revealed (8 values per wave), and the chest result. v3: the spot byte also carries "ambushed" and "surge" bits, so fog of war costs no extra decryptions |
| `makePubliclyDecryptable` | mark exactly which ciphertexts may be revealed | the played cards (never the hand or the deck), and the chest |
| ERC-7984 confidential token (SDK: `confidentialBalanceOf`, `confidentialTransfer`, operators, wrappers) | a token standard with encrypted balances and transfers | v2: **Mempire Gems**. Win rewards are FHE-random; there's a daily streak claim and a skin shop. Nobody can see your balance, not even the relay |
| Delegated user decryption (`delegateUserDecryption`) | a *contract* delegator lets another address decrypt on its behalf, with an expiry | not used. Our players are browser keys with no gas, and delegation needs the delegator to be a contract, so the coach uses an ACL opt-in instead (see the access control row) |
| Relayer SDK (`@zama-fhe/sdk/web`, `/node`) | encryption, KMS user and public decryption from browser and server | the web app (player) and the relay (AI seat, reveals, chests) |
| `@fhevm/hardhat-plugin` mock | runs FHE contracts locally with real semantics | the contract test suite |
| Sepolia FHEVM coprocessor + KMS | the live network | deployed contract, with every battle on Sepolia |

## Why each one matters for the game
- **A sealed deck and a sealed hand.** No server or opponent can see your cards, so there is nothing to "ghost" or
  counter-pick.
- **Sealed simultaneous drops.** Neither side can react to the other's drop. Normally a Clash-style game needs a
  trusted server to make that true; here the chain does it.
- **Selection under encryption.** A drop names a hand *slot*, and the contract picks the card. You can't play a card
  you don't hold, and the slot you used is never revealed.
- **Fog of war you can't cheat.** An ambush is a secret compared against another secret. With commit-reveal, a missed
  trap would have to be opened to prove it missed (or the loser could refuse to open it); under FHE the contract
  computes the hit itself and nothing else ever comes out.
- **Fair randomness.** The shuffle and the chest are drawn by the coprocessor. Nobody, including us, picks them.
- **Confidential rewards.** Your Gems and what you bought are your own business.

## Known limits (stated, not hidden)

- **Shuffle bias.** Fisher–Yates needs a draw in [0, i]. For ranges of 2, 4 and 8 the contract uses `FHE.randEuint8(n)`,
  which is exact. For 3, 5, 6 and 7 it uses `FHE.rem(FHE.randEuint8(), n)`, which has a modulo bias under 1/85. Chests use
  ranges of 32 and 64, so they're exact.
- **The battle seed is public.** `keccak256(matchId, prevrandao)` seeds the deterministic battle engine (unit jitter), so
  anyone can replay a match. It never touches the deal, the shuffle, chests or Gems, which all use FHE randomness.
- **The relayer pays gas and posts every move,** but each move is the player's EIP-712 signature over the encrypted
  handles, so the relayer can't change or invent one. It can refuse to post (liveness), and a seat that doesn't seal
  in the 3-minute window plays nothing that wave.
- **The coach is a relay-run key.** When a player opts in, the relay can read that player's hand for that match. That is
  the consent the player signs; proofs record only that a tip was given.
- **The AI seat is run by the relay**, which can decrypt the AI's own hand, never the human's (`NOT_ENTITLED`, tested on
  Sepolia). The AI's deck is published in its proof file after each match so its play can be audited.
