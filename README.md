# Mempire on Zama: Sealed Waves

**Play now: https://mempire-zama.vercel.app** (Sepolia, no wallet needed)

**A real-time card battler where nobody can see your hand.** Mempire is a Clash-style lane battle with a 32-card meme
roster. Here the deck, the shuffle, your hand and every drop are encrypted on Sepolia with the Zama Protocol (FHEVM). Not
your opponent, not the server, not the developer can read them.

**Play:** [mempire-zama.vercel.app](https://mempire-zama.vercel.app). No wallet and no ETH needed:
your browser makes a key and sends your encrypted moves itself; the relay tops that key up with a little Sepolia ETH
for gas. Battle the Mempire AI, or send a friend a link.

## Why it needs FHE

Every card battler has the same leak: a server deals the cards, so the server knows every hand, and whoever acts second can
counter what they see. Mempire moves the whole hidden-information part of the game on-chain, encrypted:

- **Your deck is encrypted in your browser** (8 × `euint8`, one input proof) and never decrypted. **v4:** the input proof is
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
- **Fog of war, during play (v3).** With every wave you also seal a secret **ambush** on one enemy lane. The contract
  checks it against the enemy's *encrypted* drops (`FHE.eq` on the lane, `FHE.and` with "is a unit") and publishes one
  bit per enemy drop: "walked into an ambush" (that unit spawns at 55% HP). A trap that misses is never revealed, not
  even the lane, so the enemy can't learn your habits. The AI reads *your* habits and ambushes the lane you push most.
- **Surge (v3).** Each wave the contract rolls `FHE.randEuint8(16) < 3` per seat (18.75%). It rides out in the same KMS
  proof as the drops: a surging seat's units spawn at 135% HP and its spells hit 135% as hard. Chance in the middle of
  a fight, drawn on-chain, checkable by anyone.
- **The battle is deterministic.** Anyone can replay the revealed drops through the open-source sim and get the exact
  final-state hash the contract settled. The app's Verify page does this straight from the chain.

## Everything else that's confidential

| Feature | Zama piece | Who can read it |
|---|---|---|
| Win chest: card + rarity | `FHE.randEuint8(32)` + a rarity roll, then public decryption with a KMS proof | everyone, after it's rolled |
| **Gems**: the in-game currency | ERC-7984 confidential token (`MempireGems`, `euint64` balances). A win mints 50 + FHE-random 0..31 | the exact balance: you only. Wins and daily claims are public events, so an observer can estimate it (±31 per win); skin buys stay hidden |
| Daily Clock-In streak | signed claim, encrypted mint (10 + 5 per streak day, max +30) | you |
| Skin shop | `enough = balance ≥ price` on ciphertexts; burns `select(enough, price, 0)`; never reverts | you: a failed buy looks the same as a good one to everyone else |
| Skins you own | one `ebool` per skin, ORed in on purchase | you |
| Opt-in AI coach | your EIP-712 consent adds the coach key to your hand's ACL for that match, but (v4, contract rule) each wave only after your opponent has sealed, so a coach can never shape the opponent's plays; Claude Haiku explains a play | you and the coach, only after you sign |
| Duplicate-card decks | checked under FHE; a bad deck is swapped for the starter deck with `select` | nobody learns it happened |

The full map of every Zama technology and where it's used is in [docs/ZAMA-TECH.md](docs/ZAMA-TECH.md).

## Live on Sepolia

| | |
|---|---|
| MempireArena v4 (inputs bound to the seat) | [`0xADc451Ce428b279fFb4258D1576ff49cc67cb941`](https://sepolia.etherscan.io/address/0xADc451Ce428b279fFb4258D1576ff49cc67cb941) |
| MempireGems (ERC-7984) | [`0x20D17ed75E89435Cc288CfCD20F773AEb85Cfd9F`](https://sepolia.etherscan.io/address/0x20D17ed75E89435Cc288CfCD20F773AEb85Cfd9F) |
| v3 (fog of war, relayer-bound inputs) | Arena [`0x1A99…CEfc`](https://sepolia.etherscan.io/address/0x1A991AAA2706B38B24B678D65059132318eCCEfc) · Gems [`0xa891…c49D`](https://sepolia.etherscan.io/address/0xa891Fd18d90FeFf80f5553e3CFaFe49789A5c49D) |
| v2 (submitted Dec 15, no ambush/surge) | Arena [`0x5aED…33Ae`](https://sepolia.etherscan.io/address/0x5aED373b7dac38Ffb780151472Bebc5d603E33Ae) · Gems [`0xe60B…3692`](https://sepolia.etherscan.io/address/0xe60B23Ab11D42114Fb10B23875C72C5476183692) |
| Relay (battle server) | https://mempire-zama-api.201-18-198-162.sslip.io/api/info |
| Tests | 19 contract tests (FHEVM mock), 9 sim tests, 4 relay tests, plus full matches on Sepolia: see [TESTING.md](TESTING.md) |

Every match leaves a proof file in [docs/proof/](docs/proof/) with each transaction and the replayed final hash.

## A battle

1. **Seal your deck.** Your 8 cards are encrypted in the browser; the contract shuffles both decks and deals 4 cards each.
2. **Each wave (4, plus sudden death on a tie):** your hand is decrypted for your key only. Pick up to 2 cards, tap a spot
   on the field, seal. Elixir limits what you can afford.
3. **Both sealed → the contract resolves the wave** under FHE and publishes only the played cards, with a KMS proof.
4. **The arena plays the wave** in 3D from the revealed drops. Towers fall, crowns are counted.
5. **Settle.** The relay posts the winner, crowns and final-state hash; the winner opens an FHE chest and gets encrypted Gems.
6. **Verify.** Replay the match from chain data and compare hashes.

## Run it

```bash
pnpm install
pnpm --filter @mempire/contracts keys        # writes packages/contracts/.env (relayer, AI seat, coach, e2e keys; prints addresses only)
pnpm test                                    # contracts on the FHEVM mock + the sim
pnpm --filter @mempire/contracts deploy:sepolia
pnpm --filter @mempire/relay start           # :8797, needs the keys above and ANTHROPIC_API_KEY for taunts + coach
pnpm --filter @mempire/web dev               # http://localhost:5397, proxies /api to :8797
pnpm --filter @mempire/relay e2e:v2          # AI match with coach, friend match, daily, shop, all on Sepolia
```

Missing keys fail loudly with `Setup required: <NAME>`. Players send their own deck and seals (the relay tops their key up
with 0.0015 Sepolia ETH); a full AI match is about 60M gas on Sepolia, well under 0.001 ETH at current prices.

## Layout

```
packages/contracts   MempireArena.sol (deck, shuffle, waves, chests, daily, shop, coach ACL), MempireGems.sol (ERC-7984)
packages/sim         deterministic fixed-point battle engine + Sealed Waves format + replay/hash
packages/relay       HTTP API, AI seat, Haiku coach + taunts, wave loop, proofs (API.md)
packages/web         React + Vite + three.js app: battle, deck builder, cards, shop, leaderboard, verify, fair play
docs/                ZAMA-TECH.md, proof/ (per-match transaction logs)
```

## Credits

The mascot, the 32 fighter cards, chests, icons, emotes, logo and backgrounds are a new clay set made for this entry (3D art generated with ChatGPT; kit in [docs/ART-3D.md](docs/ART-3D.md)). Arena skins: the app gives every player the Neon Night
arena; Classic Daylight, Golden Hour and Frozen Ledger are skins 1–3 in the shop (the deployed contract's source comment
still calls skin 1 "neon").

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

## License

MIT, Copyright (c) 2026 Nivesh Gajengi.
