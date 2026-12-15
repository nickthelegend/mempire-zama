# Testing

Everything below was run for real. Chain tests ran on Sepolia against the deployed contracts. Unit tests use the
official FHEVM Hardhat mock (no hand-written stubs).

## Unit tests

| Suite | Command | Result |
|---|---|---|
| Contracts (FHEVM mock) | `pnpm --filter @mempire/contracts test` | 18 passing |
| Sim (engine, Sealed Waves, replay) | `pnpm --filter @mempire/sim test` | 8 passing |
| Relay (AI planner, coach) | `pnpm --filter @mempire/relay test` | 4 passing |
| Web | `pnpm --filter @mempire/web exec tsc --noEmit` + `vite build` | clean |

The contract tests cover: the shuffle and deal (only the seat can read its hand), `FHE.select` play resolution and the
card cycle, seal replays / wrong waves / forged and swapped signatures, the wave window, forged KMS proofs and cleartexts,
settle / sudden death / draws / early king kills, chest distribution, the duplicate-deck swap, coach consent on and off,
the FHE-random Gems reward, daily streaks, and the shop (short balance buys nothing with no revert; no signature replay).
v3 adds fog of war: an ambush flags only the enemy units that walk into its lane (spells and no-plays never), a missed
trap reveals nothing and each trap is user-decryptable by its own seat only (enemy, relayer and public decryption are
refused); the surge roll is the same for both of a seat's plays and is random across 40 rolls; a timed-out seat sets no
ambush; swapping only the trap ciphertext under a seat's signature is rejected.

## Sepolia v3: fog of war, scripted end-to-end (`pnpm --filter @mempire/relay e2e`)

Contracts: MempireArena v3 `0x1A991AAA2706B38B24B678D65059132318eCCEfc`, MempireGems `0xa891Fd18d90FeFf80f5553e3CFaFe49789A5c49D`
(Dec 15). Proof file: [docs/proof/v3/match-1.json](docs/proof/v3/match-1.json).

Match 1, a scripted player vs the Emperor AI, both ambushing every wave: 5 waves (crowns level after 4, so sudden death),
18 transactions, settled with the replayed hash `0x…41c4a10c`. Revealed spot bytes (spot | ambushed·8 | surge·16):

| Wave | Player drops (spot bytes) | AI drops (spot bytes) | What happened |
|---|---|---|---|
| 1 | WIF, SOL @ 10, 9 | DOT @ 26, pass @ 16 | the AI's left-lane ambush caught both; the player's left ambush caught DOT; the AI surged |
| 2 | NVDA, TSLA @ 10, 9 | AVAX, BRETT @ 2, 1 | the AI caught both again; the player's ambush (right) missed and stayed encrypted |
| 3 | ETH, BTC @ 26, 25 | ADA, META @ 1, 1 | caught + player surge; the player's centre ambush missed |
| 4 | WIF, SOL @ 10, 9 | DOT, MOODENG @ 10, 9 | both sides' left ambushes hit |
| 5 | NVDA, TSLA @ 10, 9 | AVAX, BRETT @ 18, 17 | caught; the AI surged, the player's right ambush missed |

Gas on Sepolia: the second seal (FHE resolve with fog of war) 9.4–10.5M, each KMS-proof reveal ~0.67M. Earlier the
relayer and the AI key were refused (`NOT_ENTITLED`) when they tried to decrypt the player's hand.

## Sepolia: scripted end-to-end (`pnpm --filter @mempire/relay e2e:v2`)

Contracts: MempireArena v2 `0x5aED373b7dac38Ffb780151472Bebc5d603E33Ae`, MempireGems `0xe60B23Ab11D42114Fb10B23875C72C5476183692`.
Full transaction lists: [docs/proof/v2/e2e-v2.json](docs/proof/v2/e2e-v2.json).

### AI match with the coach on (match 1)

22 transactions, 63.7M gas. 4 waves ended 0–0 on crowns, so a 5th sudden-death wave ran; seat 0 won on tower damage.
The coach was opted in with a signed consent (ACL grant tx `0xbffd5d83b1…`); Claude Haiku tipped all 5 waves, and the tips
were only returned to that seat. (The tip texts kept in `e2e-v2.json` belong to the test account `e2e-A`; real players'
proof files record only that a tip was given.)

| Step | Gas |
|---|---|
| createMatch | 680,058 |
| player deck (encrypted, FHE dedupe + shuffle + deal) | 6,255,956 |
| AI deck | 6,184,179 |
| a seal that resolves the wave under FHE | 7.9M–8.9M |
| the first seal of a wave | 0.65M–0.84M |
| reveal with a KMS proof | ~0.66M |
| settle (+ FHE-random Gems to the winner) | 1,949,026 |
| chest (FHE random, KMS proof) | 525,959 |

### Friend match, A vs B (lobby `UEPRHX`, on-chain match 2)

17 transactions, 51.4M gas, A won 1–0. B's deck was eight copies of NVDA: the contract swapped it for the starter deck under
FHE, and nothing on-chain shows that it happened. B could not read A's hand, and the coach key could not read B's hand
without B's consent (both `NOT_ENTITLED` from the KMS).

### Daily and shop

| Action | Result | Tx | Gas |
|---|---|---|---|
| A daily claim | streak 1, encrypted mint | [`0x435be6c1…`](https://sepolia.etherscan.io/tx/0x435be6c1a09bee2789e329e788dc5173549f449801dc909cb0f74dbdad9bc266) | 1,044,841 |
| B daily claim | streak 1, encrypted mint | [`0xcf618da3…`](https://sepolia.etherscan.io/tx/0xcf618da3d32b5fdb80dbfa5ad2e8b302eb560d6126cecc6ef49a91931e175921) | 1,149,533 |
| B buys skin 1 with 10 Gems | no skin, nothing burned, no revert | [`0xec6a9a7e…`](https://sepolia.etherscan.io/tx/0xec6a9a7e6c52b8a8ef6de06ac51cb16bdbdd65e34bba15d2bf308b0fb7d8f70d) | 1,294,496 |
| A buys skin 1 with 149 Gems | owns it, 149 → 89 | [`0xbf12e9d2…`](https://sepolia.etherscan.io/tx/0xbf12e9d2a27e257c62d70740dc0224b40ac56b49eadbd5b8aec051f6289aa508) | 1,294,480 |

The two buys cost the same gas and look identical on-chain; only each buyer can decrypt whether it worked. The relayer
could not decrypt A's Gems balance (`NOT_ENTITLED`).

### Replay check

All saved matches (v1 match 2, v2 matches 1 and 2) replay through `@mempire/sim` from their revealed waves to the exact
`finalHash` the contract settled.

## Sepolia: played in the browser

### Match 3: a real player in Chrome against the Emperor AI

Played through the web app (headless Chrome, 390×844, the same build as the hosted site) against the hosted relay on
Dec 14. The browser made its own key, encrypted its deck and every seal, and user-decrypted its hand each wave through the
Zama KMS (5.2 s for the first hand). 4 waves, the AI won 0–1 on crowns.
The app's Verify page then read the match straight from the contract, replayed it in the browser and matched the settled
final hash `0x…d143ae35`, the winner and the crowns. Proof file: [docs/proof/browser/match-3.json](docs/proof/browser/match-3.json).

Peek test on the hosted app (https://mempire-zama.vercel.app/#/m/3) from a fresh browser key: "👀 Try to peek at their
hand" asked the Zama KMS for the AI's hand and was refused in 2,027 ms with `NOT_ENTITLED`.

| Step | Tx | Gas |
|---|---|---|
| createMatch | [`0x4cf1c764…`](https://sepolia.etherscan.io/tx/0x4cf1c764b39fadc9933a901a33e3a73800b51e1db4d88d6a97f41cb2521b7787) | 582,150 |
| AI deck (encrypted, FHE dedupe + shuffle + deal) | [`0x6dabe3af…`](https://sepolia.etherscan.io/tx/0x6dabe3af3e20d80cae3c3ad3c78c295e36f36ad061ef832ece2d2e8c6294ecb9) | 6,255,860 |
| Tester's deck (encrypted, FHE dedupe + shuffle + deal) | [`0x25688a25…`](https://sepolia.etherscan.io/tx/0x25688a25908e55c52285a54c7e87cf4e09cd2354571e0afea0059a4636448123) | 6,184,175 |
| wave 1: AI seal (encrypted) | [`0xb09630c5…`](https://sepolia.etherscan.io/tx/0xb09630c5a087a146eccc50af7accee3a10f40bb260f4bfbc7b80d4fa8b40cb85) | 841,326 |
| wave 1: Tester's seal (encrypted) + FHE resolve | [`0xa98f1de8…`](https://sepolia.etherscan.io/tx/0xa98f1de88d045e71200a7ad2e2f8ddda5154bcf6b3f9f4791f92bcf071f5ae24) | 8,290,509 |
| wave 1: reveal (KMS proof) | [`0xeead8878…`](https://sepolia.etherscan.io/tx/0xeead887891ce46d71aeca269e049fc84d69df10d2425e4eb19491dab3958966a) | 671,416 |
| wave 2: AI seal (encrypted) | [`0xd12873be…`](https://sepolia.etherscan.io/tx/0xd12873be4e2e4635987f0f1f5540b635d1d00ca173229779c2e0eb5e6799f4d8) | 645,510 |
| wave 2: Tester's seal (encrypted) + FHE resolve | [`0x202640de…`](https://sepolia.etherscan.io/tx/0x202640de0033345fcf759cb385e20e3b5e83486ca13b50b5cdf8907ee849089a) | 7,311,333 |
| wave 2: reveal (KMS proof) | [`0x0f490d3f…`](https://sepolia.etherscan.io/tx/0x0f490d3f9799cced2ca87eefd8a379e9649f2709ceeb9fb8219a838488032568) | 671,440 |
| wave 3: AI seal (encrypted) | [`0xc30331a0…`](https://sepolia.etherscan.io/tx/0xc30331a08bdd592c141b9b8bcbb2c059f716c5711749e44f602032eaacbddddd) | 645,474 |
| wave 3: Tester's seal (encrypted) + FHE resolve | [`0xb096faa2…`](https://sepolia.etherscan.io/tx/0xb096faa2ff0dc39df2eb2cf8f8347156d4fb3d985b77bcfeaeeb958efe7bf435) | 7,311,297 |
| wave 3: reveal (KMS proof) | [`0xf49e7800…`](https://sepolia.etherscan.io/tx/0xf49e78003d2509a85cff4886c09c40442628dbb3d3182a9bf410ad9c97834e9f) | 671,428 |
| wave 4: AI seal (encrypted) | [`0x60098328…`](https://sepolia.etherscan.io/tx/0x6009832815817264be58945a554fe506b7ce7e9294f7ae4a009a88729e885d71) | 645,486 |
| wave 4: Tester's seal (encrypted) + FHE resolve | [`0xb4463c3f…`](https://sepolia.etherscan.io/tx/0xb4463c3f5a9ec246cb514e2b23e503c655a2e2c1530b1f630cfb8a9a41e2012f) | 7,311,325 |
| wave 4: reveal (KMS proof) | [`0x2d65d2d9…`](https://sepolia.etherscan.io/tx/0x2d65d2d9150198e6cfb331193bd8fb26bb33da0afe3103a4a1163269214808e5) | 657,102 |
| settle (+ FHE-random Gems to the winner) | [`0x3fb7e52b…`](https://sepolia.etherscan.io/tx/0x3fb7e52bf1d9c32514c75c2b95334767b757c3f6a9aa28a1e9db019319d9d516) | 2,053,714 |
| AI chest (FHE random, KMS proof) | [`0xe76ce7bd…`](https://sepolia.etherscan.io/tx/0xe76ce7bddcffd754ab906328ef58ce7faabfa4f35e00d18b7265cc4f7b07e657) | 525,947 |

17 transactions, 51,275,492 gas in total.

Bugs found and fixed from this run: the first-battle tip covered the drop zone (moved to the top unless a spell is picked);
the wave countdown kept running after both sides sealed (hidden now); a relay restart lost finished matches (now served
from their proof files); and the relay's proof files logged the coach's view of the player's hand and its tips (now they
record only that a tip was given; the existing match-1 proof was scrubbed the same way).


### Daily, Gems and Shop through the UI (hosted app, fresh browser key)

| Step | Result |
|---|---|
| Home → CLOCK IN | signed `Daily`, minted in 14.5 s; streak 1, "CLOCKED IN" |
| Shop → REVEAL | the browser user-decrypted its ERC-7984 balance through the KMS in 6.6 s: **10 Gems** |
| Buy Classic Daylight (60) | tx confirmed, no revert; decrypting the encrypted ownership flag says no, so the app shows "Not enough Gems. Nothing was spent" |

### Match 4: friend battle, two browsers (hosted app)

Two fresh browser keys ("Alice" and "Bob", separate browser contexts). Alice tapped BATTLE A FRIEND and got lobby
`RBKAKT` with an invite link; Bob opened the link, saw "Alice challenged you" and accepted. The relay then called
`createMatch` (on-chain match 4), both browsers encrypted and signed their decks with the on-chain id, and both
played every wave. Alice sent a "gg" emote. The 4 waves ended level on crowns, so a 5th sudden-death wave ran; Alice won on
tower health and her chest was rolled with FHE randomness. 21 transactions, 60,032,665 gas. Neither browser logged
a console error. Proof: [docs/proof/browser/match-4.json](docs/proof/browser/match-4.json).

Bugs found and fixed from this run: invite links (6-letter codes) opened the home page instead of the lobby; a win at
level crowns didn't say why (the result now says it went to tower health).

### Match 5: the AI coach through the UI (hosted app)

A fresh browser key started an AI battle and tapped "Coach off" in wave 1. The browser signed the `Coach` consent with
its own key and the relay posted `setCoach` ([`0x903d6c1b…`](https://sepolia.etherscan.io/tx/0x903d6c1bef97a536a33abe2c241b575f68e34a9535ff756feb97539b0a39304e)), which adds the
coach key to that seat's hand ACL. From then on a Claude Haiku tip appeared above the hand in every wave (5 of 5,
including sudden death), and tapping USE loaded the suggested drops, which the player sealed. 22 transactions,
63,722,920 gas; winner seat 0, crowns 0–0. The proof file records only that each tip
was given (5 entries, no hand, no tip text). Proof: [docs/proof/browser/match-5.json](docs/proof/browser/match-5.json).

Fixed from this run: a wave-1 taunt named "PEPE", which happened to be in the player's hand. The taunt model only gets the
public board and the card name came from examples in its prompt, but it read like a leak. The examples are gone and the
relay now drops any taunt that names a card that hasn't been revealed (relay test 3). Coach tips also stopped saying
"slot 3", which players can't see.
