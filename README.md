# Mempire on Zama: Sealed Waves

**Play now: https://mempire-zama.vercel.app** (Sepolia, no wallet needed)

![Mempire: home, a sealed wave, the result review and the on-chain verify page](docs/screens.png)

**A real-time card battler where nobody can see your hand.** Mempire is a Clash-style lane battle with a 32-card meme
roster. Here the deck, the shuffle, your hand and every drop are encrypted on Sepolia with the Zama Protocol (FHEVM). Not
your opponent, not the server, not the developer can read them.

**Play:** [mempire-zama.vercel.app](https://mempire-zama.vercel.app). No wallet and no ETH needed:
your browser makes a key and sends your encrypted moves itself; the relay tops that key up with a little Sepolia ETH
for gas. Battle the Mempire AI, or send a friend a link.

## Why it needs FHE

Every card battler has the same leak: a server deals the cards, so the server knows every hand, and whoever acts second can
counter what they see. Mempire moves the whole hidden-information part of the game on-chain, encrypted:

- **Your deck is encrypted in your browser** (8 × `euint8`, one input proof) and never decrypted. The input proof is
  bound to *your* address and your key sends the transaction itself, so `FHE.fromExternal` refuses it from anyone else.
  The relay can't carry, replay or re-use your ciphertexts (not even in a sham match it opens), and can't censor a seal.
- **The contract shuffles it under FHE:** Fisher–Yates with encrypted random indices (`FHE.randEuint8`), swaps done with
  `FHE.select`. Nobody learns the order.
- **Your hand (4 cards) and next card are ACL'd to your key only.** You read them through the Zama KMS (user decryption).
  The battle's receipts sheet has a "Try to peek at their hand" button: try it and the KMS answers `NOT_ENTITLED`.
- **Waves are sealed, not turn-based.** Each wave both players seal up to two drops at once (slot + spot in one encrypted
  byte). Nobody sees a drop before both have committed, so nobody can counter-play what they saw.
- **The contract picks the card with `FHE.select` over your hand slots**, refills from the encrypted queue, and only then
  publishes the card + spot of each drop, with a KMS proof the contract checks (`FHE.checkSignatures`). Your unplayed cards
  stay secret forever. (The AI seat publishes its own deck in its proof file after the match, so anyone can audit its play.)
- **Played cards come back at an FHE-random place (v5).** A played card is public, but it slips back into your queue at
  place 1, 2 or 3, drawn by `FHE.randEuint8(4)` and placed with selects. So watching the reveals never tells anyone which
  of your cards you hold now or what comes next. (A fixed Clash-style cycle would give the whole queue away after two waves.)
- **Fog of war, during play (v3).** With every wave you also seal a secret **ambush** on one enemy lane. The contract
  checks it against the enemy's *encrypted* drops (`FHE.eq` on the lane, `FHE.and` with "is a unit") and publishes one
  bit per enemy drop: "walked into an ambush" (that unit spawns at 55% HP). The trap itself is never revealed; a miss
  only tells the enemy that its unit's lane wasn't the trap lane (see "What an observer can infer" below). The AI reads
  *your* habits and ambushes the lane you push most.
- **Surge (v3).** Each wave the contract rolls `FHE.randEuint8(16) < 3` per seat (18.75%). It rides out in the same KMS
  proof as the drops: a surging seat's units spawn at 135% HP and its spells hit 135% as hard. Chance in the middle of
  a fight, drawn on-chain, checkable by anyone.
- **The battle is deterministic, and the loser signs the result off (v5).** The relay only *proposes* the winner, crowns
  and final-state hash; nothing is paid yet. The losing player's browser replays the revealed waves through the
  open-source engine, and if it gets the same hash it signs the result off from the player's own key (`accept`). If the
  hash differs, the player disputes and the contract pays nothing (`dispute`). Gems are minted and the FHE chest is rolled
  only after the sign-off, or after 10 minutes with no dispute. The Verify page replays any battle straight from the chain.

## Everything else that's confidential

| Feature | Zama piece | Who can read it |
|---|---|---|
| Win chest: card + rarity | `FHE.randEuint8(32)` + a rarity roll, then public decryption with a KMS proof | everyone, after it's rolled |
| **Gems**: the in-game currency | ERC-7984 confidential token (`MempireGems`, `euint64` balances). A win mints 50 + FHE-random 0..31 | the exact balance: you only. Wins and daily claims are public events, so an observer can estimate it (±31 per win); skin buys stay hidden |
| Daily Clock-In streak | signed claim, encrypted mint (10 + 5 per streak day, max +30) | the streak and the amount are **public** (`streak`, `DailyClaimed`); only the balance it adds to is encrypted |
| Skin shop | ERC-7984 `_burn` of the price under FHE (OpenZeppelin's `FHESafeMath`: burns 0 if the balance is short), then `owned = eq(burned, price)`; never reverts | you: a failed buy looks the same as a good one to everyone else (gas differs by 16, a calldata difference) |
| Skins you own | one `ebool` per skin, ORed in on purchase | you |
| Opt-in AI coach | your EIP-712 consent adds a coach key to your hand's ACL for that match, each wave only after your opponent has sealed. v5: each seat has its own coach key (the contract refuses one coach for both seats), and the relay serves a tip only to a request signed by your key. The coach sends your hand to Claude Haiku (Anthropic) to word the tip | you, the coach key, and Anthropic's API, only after you sign |
| Duplicate-card decks | checked under FHE; a bad deck is swapped for the starter deck with `select` | nobody learns it happened |

The full map of every Zama technology and where it's used is in [docs/ZAMA-TECH.md](docs/ZAMA-TECH.md).

## What an observer can infer (and what they can't)

| Public on purpose | Hidden |
|---|---|
| Each played card and its spot, after both seats sealed; whether that unit was ambushed or surged | your deck order, your hand, your next card, and every card you never play |
| A unit that was *not* ambushed in lane L proves the enemy trap wasn't in L that wave (spells say nothing) | the trap lane itself, and every trap that only faced spells or no plays |
| Which cards of yours have been played at least once (so they're in your deck) | where a played card went back into your queue (v5: FHE-random place), so which of them you hold now |
| Who won, the crowns, the final-state hash, the loser's sign-off or dispute | how many Gems you hold or won (the win bonus is FHE-random); whether a skin purchase went through |
| Your daily streak and each daily amount | the balance those amounts were added to, net of what you spent |

## Coprocessor budget (HCU)

Zama limits each transaction to 20,000,000 HCU in total and 5,000,000 HCU of sequential depth. A contract test measures
every FHE transaction with the FHEVM plugin's `computeTransactionHCU` and fails if one goes over:

| Transaction | HCU | Depth |
|---|---:|---:|
| `submitDeck` (dedupe 28 pairs, Fisher–Yates under FHE, deal) | 10,585,416 | 988,032 |
| `seal`, second seat (resolves the wave: 4 plays, cycle with a random return place, fog of war, surge) | 9,728,616 | 701,002 |
| `closeWave` (resolves a timed-out wave) | 9,728,712 | 701,034 |
| `accept` (mints FHE-random Gems, rolls the chest) | 449,128 | 403,000 |
| `claimDaily` (Gems mint) | 586,064 | 531,032 |
| `buySkin` (encrypted burn + ownership flag) | 669,064 | 369,032 |
| `seal`, first seat (stores the ciphertexts) | 0 | 0 |

## Live on Sepolia

| | |
|---|---|
| MempireArena v5 (loser sign-off, random card return) | [`0xf250779BdAe98A8fD2B85487FF1F85E88884E740`](https://sepolia.etherscan.io/address/0xf250779BdAe98A8fD2B85487FF1F85E88884E740) · source verified on [Sourcify](https://repo.sourcify.dev/11155111/0xf250779BdAe98A8fD2B85487FF1F85E88884E740) |
| MempireGems v5 (ERC-7984) | [`0x1b38C18D9d37346aF0a6D04b3bf45685EbC8D068`](https://sepolia.etherscan.io/address/0x1b38C18D9d37346aF0a6D04b3bf45685EbC8D068) · source verified on [Sourcify](https://repo.sourcify.dev/11155111/0x1b38C18D9d37346aF0a6D04b3bf45685EbC8D068) |
| v4 (inputs bound to the seat) | Arena [`0xADc4…b941`](https://sepolia.etherscan.io/address/0xADc451Ce428b279fFb4258D1576ff49cc67cb941) · Gems [`0x20D1…fd9F`](https://sepolia.etherscan.io/address/0x20D17ed75E89435Cc288CfCD20F773AEb85Cfd9F) |
| v3 (fog of war, relayer-bound inputs) | Arena [`0x1A99…CEfc`](https://sepolia.etherscan.io/address/0x1A991AAA2706B38B24B678D65059132318eCCEfc) · Gems [`0xa891…c49D`](https://sepolia.etherscan.io/address/0xa891Fd18d90FeFf80f5553e3CFaFe49789A5c49D) |
| v2 (submitted Dec 15, no ambush/surge) | Arena [`0x5aED…33Ae`](https://sepolia.etherscan.io/address/0x5aED373b7dac38Ffb780151472Bebc5d603E33Ae) · Gems [`0xe60B…3692`](https://sepolia.etherscan.io/address/0xe60B23Ab11D42114Fb10B23875C72C5476183692) |
| Relay (battle server) | https://mempire-zama-api.201-18-198-162.sslip.io/api/info |
| Tests | 22 contract tests (FHEVM mock, incl. the HCU budget), 9 sim tests, 4 relay tests, plus full matches on Sepolia: see [TESTING.md](TESTING.md) |

Every finished match the relay runs writes a proof file (each transaction and the replayed final hash); the ones from
our test runs are in [docs/proof/](docs/proof/).

## A battle

1. **Seal your deck.** Your 8 cards are encrypted in the browser; the contract shuffles both decks and deals 4 cards each.
2. **Each wave (4, plus sudden death on a tie):** your hand is decrypted for your key only. Pick up to 2 cards, tap a spot
   on the field, seal. Elixir limits what you can afford.
3. **Both sealed → the contract resolves the wave** under FHE and publishes only the played cards, with a KMS proof.
4. **The arena plays the wave** in 3D from the revealed drops. Towers fall, crowns are counted.
5. **Review.** The relay proposes the winner, crowns and final-state hash. The loser's browser replays the waves and signs the
   result off from its own key (or disputes). Then the winner gets FHE-random encrypted Gems and opens an FHE chest.
6. **Verify.** Replay the match from chain data, compare hashes, and see who signed it off.

## Run it

```bash
pnpm install
pnpm --filter @mempire/contracts keys        # writes packages/contracts/.env (relayer, AI seat, coach, e2e keys; prints addresses only)
pnpm test                                    # contracts on the FHEVM mock + the sim + the relay
pnpm --filter @mempire/contracts deploy:sepolia
pnpm --filter @mempire/relay start           # :8797, needs the keys above and ANTHROPIC_API_KEY for taunts + coach
pnpm --filter @mempire/web dev               # http://localhost:5397, proxies /api to :8797
pnpm --filter @mempire/relay e2e             # a scripted player vs the AI on Sepolia, plus the attacks v4/v5 refuse
pnpm --filter @mempire/relay e2e:v2          # AI match with coach, friend match, daily, shop, all on Sepolia
```

Missing keys fail loudly with `Setup required: <NAME>`. The relay reads its keys from `packages/relay/.env` and
`packages/contracts/.env`; set `MEMPIRE_EXTRA_ENV=/path/to/file.env` to load one more file (e.g. `ANTHROPIC_API_KEY`).
Players send their own deck and seals: the relay tops a new player key up to 0.001 Sepolia ETH (new battles are rate
limited per IP). A full AI match is about 70M gas on Sepolia.

**Hosting.** The web app is static: `VITE_API_URL=<relay url> VITE_ARENA_ADDRESS=<MempireArena> pnpm --filter @mempire/web
build` and serve `dist/` (we use Vercel). The app refuses to play if the relay reports a different arena than
`VITE_ARENA_ADDRESS` or a relayer that isn't the arena's on-chain relayer. The relay runs from `deploy/docker-compose.yml`
(state and proof files on volumes, so live matches resume after a restart).

## Layout

```
packages/contracts   MempireArena.sol (deck, shuffle, waves, chests, daily, shop, coach ACL), MempireGems.sol (ERC-7984)
packages/sim         deterministic fixed-point battle engine + Sealed Waves format + replay/hash
packages/relay       HTTP API, AI seat, Haiku coach + taunts, wave loop, proofs (API.md)
packages/web         React + Vite + three.js app: battle, deck builder, cards, shop, leaderboard, verify, fair play
docs/                ZAMA-TECH.md, proof/ (per-match transaction logs), ART-3D.md
```

## Credits

The mascot, the 32 fighter cards, chests, icons, emotes, logo and backgrounds are a new clay set made for this entry (3D art generated with ChatGPT; kit in [docs/ART-3D.md](docs/ART-3D.md)). Arena skins: the app gives every player the Neon Night
arena; Classic Daylight, Golden Hour and Frozen Ledger are skins 1–3 in the shop (the deployed contract's source comment
still calls skin 1 "neon").

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

## License

MIT, Copyright (c) 2026 Nivesh Gajengi.
