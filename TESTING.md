# Testing

Everything below was run for real. Chain tests ran on Sepolia against the deployed contracts. Unit tests use the
official FHEVM Hardhat mock (no hand-written stubs).

## Unit tests

| Suite | Command | Result |
|---|---|---|
| Contracts (FHEVM mock) | `pnpm --filter @mempire/contracts test` | 22 passing |
| Sim (engine, Sealed Waves, replay) | `pnpm --filter @mempire/sim test` | 9 passing |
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
v4 adds: only the seat's own key can submit its deck or seal (`NotSeat` for anyone else, the relayer included); a player's
encrypted deck can't be re-used by another key in a sham match (the input proof is bound to the seat that encrypted it);
the coach is granted a hand only after the opponent has sealed that wave; settle needs at least one revealed wave.
v5 adds: settle only proposes a result; only the losing seat can `accept` it (`NotLoser`), a draw needs both seats, a
`dispute` ends the match with no rewards and no stats, and anyone can `finalize` after 10 minutes; a played card returns
to queue place 1, 2 or 3 by `FHE.randEuint8` (the tests model every possible queue and check the hand stays in that set);
one coach can't serve both seats; `voidMatch` frees a match stuck in Deck (10 min) or Settling (1 h); every FHE
transaction is metered with `computeTransactionHCU` and must stay under 20M HCU and 5M depth.

## Sepolia v5: the loser signs the result off (`pnpm --filter @mempire/relay e2e`)

Contracts: MempireArena v5 `0xf250779BdAe98A8fD2B85487FF1F85E88884E740`, MempireGems `0x1b38C18D9d37346aF0a6D04b3bf45685EbC8D068`
(Dec 15, both source-verified on Sourcify). Proof file: [docs/proof/v5/match-1.json](docs/proof/v5/match-1.json).

A fresh player key plays a whole match against the AI seat and tries every attack v4 and v5 close:

- the relayer submits the player's encrypted deck: **refused** (`submitDeck` reverts, `NotSeat`);
- a sham match where the AI key deals itself the player's encrypted deck: **refused** (input proof bound to the player);
- the relayer and the AI key user-decrypt the player's hand and next card: **refused** by the KMS (`NOT_ENTITLED`);
- v5: after the relay proposes the result, the relayer tries to sign it off for the losing player: **refused**
  (`accept` reverts: only the losing seat's key may sign off);
- v5: the player replays the five revealed waves with the open-source engine, gets the same hash
  (`0x…53d01eb6`) and signs the result off from its own key. Only then is the AI's chest rolled.

22 transactions, 75,304,192 gas in all (five waves: crowns were level after four, so sudden death; Mempire AI won on
tower damage).

| Step | Tx | Gas |
|---|---|---:|
| createMatch | [0x584d6592…](https://sepolia.etherscan.io/tx/0x584d6592c599f4b4f67ad7898bf451f421e4898620483dc673cb866e536b2a64) | 680,161 |
| AI deck (encrypted, FHE dedupe + shuffle + deal) | [0x913e3d1b…](https://sepolia.etherscan.io/tx/0x913e3d1b74f756d30f5dbde438a86615d970affc15a5941af62ed133e63f83a1) | 6,311,125 |
| e2e's deck, sent by their own key (encrypted, FHE dedupe + shuffle + deal) | [0x1bbdb9d3…](https://sepolia.etherscan.io/tx/0x1bbdb9d381e6f1f7edaa54927efda2bb28a1e7dcb27e7a696413a31bfdbd863d) | 6,239,600 |
| wave 1: AI seal (encrypted) + FHE resolve | [0x044ed24b…](https://sepolia.etherscan.io/tx/0x044ed24b802708a9b0edfb76a2932bce8c54703104ba0eb92ef915f07ef0f98b) | 11,033,428 |
| wave 1: e2e's seal, sent by their own key (encrypted) | [0x85bc2f47…](https://sepolia.etherscan.io/tx/0x85bc2f472ec97f1150c046c034415a22ec22eef6c4a0f3cee76297d948f1b7d3) | 1,220,558 |
| wave 1: reveal (KMS proof) | [0xbe5756c0…](https://sepolia.etherscan.io/tx/0xbe5756c0e8628fdd95f525b18752bbfbee35516733982df6492ed4077b161a8c) | 671,784 |
| wave 2: AI seal (encrypted) + FHE resolve | [0xd1559267…](https://sepolia.etherscan.io/tx/0xd1559267a7b42e971dccf7f0f66e49d0a2c0d416d9689a041267c446ca14550d) | 9,956,380 |
| wave 2: e2e's seal, sent by their own key (encrypted) | [0xfab59254…](https://sepolia.etherscan.io/tx/0xfab59254845ccd0d96d999c0d0b07bbe6fa79afdc06e0367753c356d0c3dbe3c) | 926,810 |
| wave 2: reveal (KMS proof) | [0xfeab779b…](https://sepolia.etherscan.io/tx/0xfeab779b1a7f4e006d88d4d8d0f6f3c9b0831f9eb8ebdc46ce500e988a82a3fc) | 671,808 |
| wave 3: AI seal (encrypted) + FHE resolve | [0xd473d268…](https://sepolia.etherscan.io/tx/0xd473d26864a7f2357e984824a0e4403f7cd391124fd1cf6d7a3eb6c3abdb5f13) | 9,956,380 |
| wave 3: e2e's seal, sent by their own key (encrypted) | [0xd8def43b…](https://sepolia.etherscan.io/tx/0xd8def43bdd0f04ac560bf2b9e875974729a13fe5ff4abbdaafdab15b70b92391) | 926,822 |
| wave 3: reveal (KMS proof) | [0xcdf70f92…](https://sepolia.etherscan.io/tx/0xcdf70f9251315ddc2aba52e45d4a3d6ce6c43dd7821fd699df54e46e588f86db) | 671,808 |
| wave 4: AI seal (encrypted) + FHE resolve | [0x611542e3…](https://sepolia.etherscan.io/tx/0x611542e3605de474f378e354b79d07062031c4ca46531635ce0559fea0f57d2d) | 9,956,380 |
| wave 4: e2e's seal, sent by their own key (encrypted) | [0xb166e4a9…](https://sepolia.etherscan.io/tx/0xb166e4a95b43da373dce78d7418dc9463d9af6fad4a86930ca608dd052eac130) | 926,822 |
| wave 4: reveal (KMS proof) | [0x00141dd3…](https://sepolia.etherscan.io/tx/0x00141dd357513691c447961499b85aa143425978e51a6d77b3654e7d01065ca7) | 669,721 |
| crowns level: sudden death | [0x409616ac…](https://sepolia.etherscan.io/tx/0x409616acee8ef295fe38022f4e8f46c75eefa8bca0cc1db38f1dd370736182cd) | 44,837 |
| wave 5: AI seal (encrypted) + FHE resolve | [0xcd378544…](https://sepolia.etherscan.io/tx/0xcd3785444e8a9c3dec92f2a91a7769f026885b4f2ff7b856027a6ca6da8b7a91) | 9,956,368 |
| wave 5: e2e's seal, sent by their own key (encrypted) | [0xdbe41f21…](https://sepolia.etherscan.io/tx/0xdbe41f2146fcd0162efacc1afc0a664ba37e728ef37773c77e8ddb4bb61afad7) | 926,798 |
| wave 5: reveal (KMS proof) | [0x678fd55e…](https://sepolia.etherscan.io/tx/0x678fd55e9f27fe00215afe7af06d1e568c4b8ecb70accea75b775df7cb5c5c39) | 669,757 |
| propose the result (nothing paid until the loser signs off) | [0x9e677a11…](https://sepolia.etherscan.io/tx/0x9e677a11f27e40d1edbf7dd121a266d0ebac8510ea5f5c732586bd242fc69a49) | 166,718 |
| e2e replayed the battle and signed the result off (own key) | [0x259eb11a…](https://sepolia.etherscan.io/tx/0x259eb11a969e457a7e08888ed630a17d006c0765863f145cb412fb2bcb16ed75) | 2,193,948 |
| AI chest (FHE random, KMS proof) | [0x0eddb6b7…](https://sepolia.etherscan.io/tx/0x0eddb6b75f5da3ab8e8af601dcfc6dd848beed8aac09823f9291a55f68600d54) | 526,179 |

v5 also adds three contract tests: "result review" (a dispute pays nothing; an unanswered result finalises after the
10-minute window), "stuck matches" (anyone can void a match stuck in Deck or Settling; nothing is paid) and "HCU budget"
(every FHE transaction stays under Zama's 20M HCU / 5M depth limits; numbers in the README).

## Sepolia v4: players send their own encrypted moves (`pnpm --filter @mempire/relay e2e`)

Contracts: MempireArena v4 `0xADc451Ce428b279fFb4258D1576ff49cc67cb941`, MempireGems `0x20D17ed75E89435Cc288CfCD20F773AEb85Cfd9F`
(Dec 15). Proof file: [docs/proof/v4/match-3.json](docs/proof/v4/match-3.json).

The script plays a whole match on Sepolia as a fresh player key against the AI seat, and tries the attacks v4 closes:

- the relayer submits the player's encrypted deck for them: **refused** on-chain (`NotSeat`);
- the relayer opens a sham match where the AI key is seat 0 and deals itself the player's encrypted deck: **refused**
  (the ciphertexts' input proof is bound to the player's address);
- the relayer and the AI key try to user-decrypt the player's hand and next card: **refused** by the Zama KMS
  (`NOT_ENTITLED`).

Then 21 transactions: decks (each sent by its own key), five waves (crowns were level after four: sudden death), the
reveals with KMS proofs, settle and the FHE chest. Result: Mempire AI won 1–0 on crowns, replayed hash `0x…5ed1b4ca`.

| Step | Tx |
|---|---|
| createMatch | [0xba7432a4…](https://sepolia.etherscan.io/tx/0xba7432a49573914e10d4fe919f5e7b70b146eedb361108f2d6ff13a9e32d74d9) |
| AI deck (encrypted, FHE dedupe + shuffle + deal) | [0xa0c60a0f…](https://sepolia.etherscan.io/tx/0xa0c60a0f54661090bcb701823a14c28dcedaad8dd72455808f73aa5cc983e99a) |
| e2e's deck, sent by their own key (encrypted, FHE dedupe + shuffle + deal) | [0x0e932029…](https://sepolia.etherscan.io/tx/0x0e9320292274eca851be6af38810c8b66449d70d2287c0cc9a65b841bb309ff3) |
| wave 1: AI seal (encrypted) | [0x3f20b7ed…](https://sepolia.etherscan.io/tx/0x3f20b7ed71a4c2df122fa15a4081a3ba2e8fa2a13a7c683a33e726f3e31d9470) |
| wave 1: e2e's seal, sent by their own key (encrypted) + FHE resolve | [0x26023f20…](https://sepolia.etherscan.io/tx/0x26023f208edc37e862544c1b7e6bba7ebcfec2708fad0f99a8d385555933e993) |
| wave 1: reveal (KMS proof) | [0x600f864a…](https://sepolia.etherscan.io/tx/0x600f864a617e60e05e50097210799009f1687bac26f06b8f83929bf5ba5f9280) |
| wave 2: AI seal (encrypted) + FHE resolve | [0x48663ccb…](https://sepolia.etherscan.io/tx/0x48663ccb112081d2a2c82aaa881e400c6c6fed57320559a4ece5018eec54f5ef) |
| wave 2: e2e's seal, sent by their own key (encrypted) | [0x1774ee66…](https://sepolia.etherscan.io/tx/0x1774ee66c9dd4cba596dac68b9f8308ca818060f3cf751cf1ea436211dfbc3c1) |
| wave 2: reveal (KMS proof) | [0xca33128f…](https://sepolia.etherscan.io/tx/0xca33128fad767dd3daaeeefe496f3f7f6cd54e681771ebe945f14b957cbb32b8) |
| wave 3: AI seal (encrypted) + FHE resolve | [0xc59d4498…](https://sepolia.etherscan.io/tx/0xc59d44986ab2514a23051d81de88115027195e32a4b0f97e5fd625ca808933e4) |
| wave 3: e2e's seal, sent by their own key (encrypted) | [0x1205645a…](https://sepolia.etherscan.io/tx/0x1205645ad0e7b02d00f2be50e42c450dab88b324f791e213ad2e93eda71863c3) |
| wave 3: reveal (KMS proof) | [0x2df8e74f…](https://sepolia.etherscan.io/tx/0x2df8e74f036aef765ef816c5573c38d551f0c15d2d4eba32f98e7bc11e053cd8) |
| wave 4: AI seal (encrypted) + FHE resolve | [0x6269282d…](https://sepolia.etherscan.io/tx/0x6269282d0838ed4b69803b22f98a6eaf4580fd6b40e889edc7d909f5b7280f1d) |
| wave 4: e2e's seal, sent by their own key (encrypted) | [0x18c14521…](https://sepolia.etherscan.io/tx/0x18c145219947ed6dde5c32e9005c7623db021c40e65a1de6aba5e5fb3e7c86c0) |
| wave 4: reveal (KMS proof) | [0x1741d346…](https://sepolia.etherscan.io/tx/0x1741d346d713b37f8c6da0a4b50c380a5c9ee59a14ab3371210bae2cf1d4cb38) |
| crowns level: sudden death | [0xc3ff7848…](https://sepolia.etherscan.io/tx/0xc3ff78488f8a4876208fa95fb43806839a39ab90e3b9a40d9bc6b5bbc52943f1) |
| wave 5: AI seal (encrypted) | [0x2c1eb407…](https://sepolia.etherscan.io/tx/0x2c1eb4074c47190f118c8a6c2c4c28bbdd3eaece89e209819b0e7891bc760d13) |
| wave 5: e2e's seal, sent by their own key (encrypted) + FHE resolve | [0xaba5d522…](https://sepolia.etherscan.io/tx/0xaba5d5222a3769c0355b8ae74176865a93569a46abe7ce31f3ad3af04ddda855) |
| wave 5: reveal (KMS proof) | [0x5f2cd17c…](https://sepolia.etherscan.io/tx/0x5f2cd17cb80ad88fa4ed1a5ff86fbc38f0912ee9832c21ad358c11115b2ba5e2) |
| settle (+ FHE-random Gems to the winner) | [0xd06a1e65…](https://sepolia.etherscan.io/tx/0xd06a1e65fb6a75bab47c403a0261ab8573a441dd2c79bca5df78230d29277431) |
| AI chest (FHE random, KMS proof) | [0x3a316d1b…](https://sepolia.etherscan.io/tx/0x3a316d1bba7f0edb3231a6b28353cfb6780e45c4338f775711c149d995172c3d) |

The first v4 run (match 1) played all four waves the same way but stopped at `extendSuddenDeath`: a load-balanced RPC
node simulated it against the state before the last reveal (`BadPhase`). The relay now retries a write whose
simulation sees that stale state; the rerun above went through.

### Restart mid-match (hosted relay, match 6, played on an iPhone 17 Pro simulator)

The relay container was rebuilt and restarted during wave 1 of match 6. On start it reloaded the saved match, read the
on-chain phase (`resumed at on-chain phase 2, 0 waves revealed`) and carried on: the player's seal resolved the wave,
the reveal was published, and the match settled normally (16 transactions, Mempire AI 1–0). The page showed a
"Can't reach the Mempire relay" banner for the ~20 s the relay was down, then cleared on its own.

### Coach, friend match, daily and shop on v5 (`pnpm --filter @mempire/relay e2e:v2`)

Proof: [docs/proof/v5/e2e-v2.json](docs/proof/v5/e2e-v2.json), [match-4](docs/proof/v5/match-4.json) (AI + coach),
[match-5](docs/proof/v5/match-5.json) (friends, lobby `WTNDVG`). Every check passed (exit 0):

- **Friend match A vs B** (on-chain match 5): B's 8×NVDA deck is caught by the FHE duplicate check and dealt as the
  starter deck; B can't decrypt A's hand and the coach can't decrypt B's hand (`NOT_ENTITLED`). A won 1–0; B (the
  loser) replayed the four waves, got the proposed hash `0x…382af8e2` and signed it off from its own key
  ([0x8df93e28…](https://sepolia.etherscan.io/tx/0x8df93e289f1cc17805dcf2102e33d55f5bebfd37f14009b4a91781fde9fc844a));
  then A's FHE chest was rolled.
- **AI match with the coach on** (match 4, 5 waves with sudden death): A opts the coach in with a signed consent
  ([ACL grant](https://sepolia.etherscan.io/tx/0x694026a0fd833fdb8d38d7dfbb1ad98b1bb1167c0a8d97d56d78995f6396b71d)).
  Every wave the tip is served only to a request signed by A's key: asking with A's address and no signature, or with B's
  signature, gets no tip. A won on tower damage; the Mempire AI, the loser, signed the result off from its own key
  ([0x82f7c866…](https://sepolia.etherscan.io/tx/0x82f7c866cf97d9b2733f1588e94a86235381b94543c11abfebf9fe855015568b)).
- **Daily and shop:** A and B each claim a daily (encrypted Gems mint); the relayer can't decrypt A's Gems balance
  (`NOT_ENTITLED`); B is short and buys nothing with no revert; A has enough and owns the Neon skin (60 Gems burned).

### A stranded v4 match (match 5)

v4 match 5 (hosted relay) is still in Sealing, wave 1, on-chain: the browser that played it left mid-wave and v4 had
no way to close a match nobody finishes (`closeWave` needs the relayer, which had moved on). v5 adds `voidMatch`, which
anyone can call on a match stuck in Deck for 10 minutes or in Settling for an hour; it pays nothing.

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

## Sepolia: played in the browser (v2 and v3 contracts)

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
