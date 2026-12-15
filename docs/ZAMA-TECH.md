# What Zama gives us, and what Mempire uses

This list was taken from the libraries installed in this repo, not from memory:
- `@fhevm/solidity` 0.13.4, `lib/FHE.sol`
- `@zama-fhe/sdk` 4.0.0-alpha.13

"v2" marks what the second contract deploy adds; "v3" the third (fog of war: ambush + surge, during the battle); "v4" the
fourth (every encrypted input bound to the seat that sends it; coach grants gated on the opponent's seal); "v5" the fifth
(played cards return to the queue at an FHE-random place; the relayer only proposes results and the losing seat signs
them off or disputes; one coach key per seat; anyone can void a stuck match).

| Zama technology | What it does | Where Mempire uses it |
|---|---|---|
| Encrypted types `euint8…256`, `ebool`, `eaddress` | values the chain stores and computes on without ever seeing them | cards and hand slots (`euint8`), Gems balances (`euint64`), skin ownership (`ebool`) |
| Encrypted inputs + ZK input proofs (`externalEuintX`, `FHE.fromExternal`) | the browser encrypts and proves; the contract checks the proof is bound to the sender and the contract | your deck (8 bytes) and your sealed drops (2 bytes per wave, v3: plus your ambush lane) are encrypted in your browser. v4: bound to *your* address and sent by your key (`msg.sender == seat`), so nobody else can use, replay or re-use them in another match |
| FHE arithmetic, bitwise and comparison (`add`, `and`, `shr`, `eq`, `lt`, `ge`, `min`, `max`, `select` …) | compute on ciphertexts | decoding a play byte (`and`/`shr`); picking the played card out of your hand (`eq` + `select`); refilling the hand with selects; v5: the played card's return place in the queue (`eq`/`ge` on a random draw + `select`). v2: duplicate-card check on the deck (28 encrypted `eq`), and the shop's "did the burn go through" check (`eq(burned, price)` after ERC-7984's `_burn`, which burns 0 on a short balance), with no revert and no leak. v3: the ambush check, `and(isUnit(card), eq(lane(spot), enemyTrap))`, computed on both seats' ciphertexts, so a missed trap is never revealed |
| On-chain randomness (`randEuint8/16/64`, `randEbool`) | unbiased encrypted random numbers produced by the coprocessor | Fisher–Yates shuffle of both decks; chest card (`randEuint8(32)`) and rarity roll; v2: encrypted random Gem bonus on a win. v3: a surge roll per seat per wave (`randEuint8(16) < 3`) in the middle of the fight. v5: where each played card returns in the queue (`randEuint8(4)`), every play |
| Access control list (`allow`, `allowThis`, `allowTransient`, `isAllowed`) | who may use or decrypt each ciphertext | your hand and next card are allowed to your key only. v2: you can opt in to share your hand with the AI coach (a signed consent), and turning it off stops future grants |
| User decryption (EIP-712 permit, Zama KMS) | only an allowed address can read a value, re-encrypted to its own key | your browser decrypts your own hand each wave. v2: your Gems balance and your skins. The "peek" button asks the KMS for the enemy's hand and shows the refusal |
| Public decryption + `FHE.checkSignatures` | reveal a value to everyone with a KMS proof the contract verifies | only each wave's played card and spot are revealed (8 values per wave), and the chest result. v3: the spot byte also carries "ambushed" and "surge" bits, so fog of war costs no extra decryptions. Each reveal is accepted once per wave (phase + wave checks), since `checkSignatures` alone doesn't stop a replay |
| `makePubliclyDecryptable` | mark exactly which ciphertexts may be revealed | the played cards (never the hand or the deck), and the chest |
| ERC-7984 confidential token (SDK: `confidentialBalanceOf`, `confidentialTransfer`, operators, wrappers) | a token standard with encrypted balances and transfers | v2: **Mempire Gems**. Win rewards are FHE-random; there's a daily streak claim and a skin shop. Nobody can see your balance, not even the relay |
| Delegated user decryption (`delegateUserDecryption`) | a *contract* delegator lets another address decrypt on its behalf, with an expiry | not used. Our players are browser keys with no gas, and delegation needs the delegator to be a contract, so the coach uses an ACL opt-in instead (see the access control row) |
| Relayer SDK (`@zama-fhe/sdk/web`, `/node`) | encryption, KMS user and public decryption from browser and server | the web app (player) and the relay (AI seat, reveals, chests) |
| `@fhevm/hardhat-plugin` mock + `computeTransactionHCU` | runs FHE contracts locally with real semantics, and meters HCU per transaction | the contract test suite; v5: a test fails if any FHE transaction goes over 20M HCU or 5M HCU depth (numbers in the README) |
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
- **Fair randomness.** The shuffle, the chest and where played cards return are drawn by the coprocessor. Nobody,
  including us, picks them.
- **A result the loser agrees to (v5).** The engine runs off-chain, so the contract can't check the winner itself. Instead
  nothing is paid until the losing seat, from its own key, signs the proposed hash off after replaying the public waves,
  or until 10 minutes pass with no dispute. A dispute ends the match with no Gems, no chest and no stats.
- **Confidential rewards.** Your Gems and what you bought are your own business.

## Known limits (stated, not hidden)

- **Shuffle bias.** Fisher–Yates needs a draw in [0, i]. For ranges of 2, 4 and 8 the contract uses `FHE.randEuint8(n)`,
  which is exact. For 3, 5, 6 and 7 it uses (v4) `FHE.rem(FHE.randEuint16(), n)`, a modulo bias under 1/9000 (v3 used an
  8-bit draw, under 1/85). Chests use ranges of 32 and 64, so they're exact.
- **The battle seed is public.** `keccak256(matchId, prevrandao)` seeds the deterministic battle engine (unit jitter), so
  anyone can replay a match. It never touches the deal, the shuffle, chests or Gems, which all use FHE randomness.
- **Players send their own moves (v4).** Up to v3 the relayer posted every move with the player's EIP-712 signature, and
  the input proofs were bound to the relayer; a relayer could in principle have re-used a player's ciphertexts in a sham
  match it opened and decrypted them there. v4 closes that: proofs are bound to the seat and `msg.sender` must be the
  seat (tested in the contract suite and on Sepolia, see TESTING.md). The relay now only tops up gas, creates matches,
  publishes KMS-proven reveals and settles. A seat that doesn't seal in the 3-minute window plays nothing that wave.
- **The relayer proposes the result.** It replays the revealed waves through the open-source engine and proposes the
  winner, crowns and final-state hash; it can also propose early, once a wave is revealed, when a king fell. v5: nothing
  is paid on the relayer's word. The losing seat signs the result off from its own key (the app does it automatically
  when its own replay gives the same hash) or disputes it, and a disputed match pays nothing. A loser who never answers
  lets the result finalise after 10 minutes, so a relayer + absent opponent could still pay a wrong win; the dispute and
  the hash are on-chain for anyone to check. The relayer still decides *when* to propose (sudden death included), and a
  relayer that never proposes can be voided by anyone after an hour (nothing paid).
- **What a missed ambush tells.** The trap lane is never published, but a unit that walked a lane and was *not*
  ambushed proves the trap was elsewhere that wave. The README's "What an observer can infer" table lists every such leak.
- **The elixir budget is checked by the engine, not the contract.** A drop you couldn't afford is dropped by the
  deterministic engine at playback; the contract still cycles that card through your hand.
- **The coach is a relay-run key.** When a player opts in, the relay can read that player's hand for that match. That is
  the consent the player signs; proofs record only that a tip was given. v4: the contract grants each wave's hand to the
  coach only after the opponent has sealed that wave. v5: one coach key per seat (the contract refuses the same coach for
  both seats), and the relay serves a tip only to a request signed by that seat's key. The coach words its tip with Claude
  Haiku, so your hand is sent to Anthropic's API while it's on. In AI battles the AI and the coach share an operator, so
  the coach still learns which of your cards are in hand for later waves; leave it off if that matters to you.
- **The AI seat is run by the relay**, which can decrypt the AI's own hand, never the human's (`NOT_ENTITLED`, tested on
  Sepolia). The AI's deck is published in its proof file after each match so its play can be audited.
