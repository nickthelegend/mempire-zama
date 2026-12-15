# Mempire relay API (v5)

The relay runs the AI seat, opens matches, watches the chain, posts the KMS-proven reveals and proposes results. It
never sends a player's deck or seals, and can't: since v4 the contract only accepts them from the seat's own key.
Players send `submitDeck`, `seal`, `accept` and `dispute` themselves and then tell the relay the transaction hash, so it
can wake up early instead of waiting for its next chain poll.

Base URL (hosted): `https://mempire-zama-api.201-18-198-162.sslip.io`. All bodies are JSON. Errors come back as
`{ "error": "<readable message>" }` with a 4xx/5xx status; a missing key reads `Setup required: <NAME>`.

## Read

| Method | Path | Returns |
|---|---|---|
| GET | `/api/info` | `contract`, `gems`, `relayer`, `relayerEth`, `ai`, `coach`, `llm`, `signDomain` (the EIP-712 domain for coach, daily and shop signatures), match counts. The web app refuses to play if `contract` isn't its `VITE_ARENA_ADDRESS`. |
| GET | `/api/matches?address=0x…` | the matches this address plays in, newest first |
| GET | `/api/matches/:id?address=0x…&sig=0x…` | one match: phase, seats, deadline, revealed waves, `result`, `review`, `voided`, proof transactions. `sig` is the player's signature of `Mempire: show my coach tips for match <id> (<address lowercase>)`; the coach's tip is only included when `sig` recovers to `address` and that address is the seat the tip is for. |
| GET | `/api/leaderboard` | the top 20 players by wins (games and wins read from the contract's public `statsOf`) |
| GET | `/api/stats/:address` | one player's public stats and daily streak |

`phase` is one of `deck`, `sealing`, `revealing`, `settling`, `review`, `chest`, `over`. `review` is
`{ until, accepted: [bool, bool], disputed?, finalized? }`.

## Write

| Method | Path | Body | Does |
|---|---|---|---|
| POST | `/api/matches` | `{ address, name, mode: "ai" \| "friend" }` | creates the match on-chain (AI) or a lobby (friend); tops a new player key up with Sepolia gas. Rate limited: 8 creates or joins per IP per 10 minutes. |
| POST | `/api/matches/:id/join` | `{ address, name }` | joins a friend lobby and creates the on-chain match |
| POST | `/api/matches/:id/deck` | `{ address, hash }` | tells the relay the player sent `submitDeck` (tx `hash`); the relay checks the tx came from that seat |
| POST | `/api/matches/:id/seal` | `{ address, hash }` | same, for the player's `seal` of the current wave |
| POST | `/api/matches/:id/review` | `{ address, hash }` | same, for the player's `accept` or `dispute` of the proposed result |
| POST | `/api/matches/:id/coach` | `{ address, on, deadline, sig }` | the player's EIP-712 coach consent; the relay calls `setCoach` with it (each seat has its own coach key) |
| POST | `/api/matches/:id/emote` | `{ address, emote }` | a quick chat emote (off-chain) |
| POST | `/api/daily` | `{ address, day, deadline, sig }` | the player's signed daily Clock-In; the relay sends `claimDaily` (encrypted Gems mint) |
| POST | `/api/shop/buy` | `{ address, skin, deadline, sig }` | the player's signed purchase; the relay sends `buySkin` (encrypted burn; a short balance buys nothing and doesn't revert) |

The `deck`, `seal` and `review` hooks are optional: the relay also picks every transaction up from the chain on its
own. They only make the next step start sooner.

## Match lifecycle (v5)

1. `deck`: both seats send `submitDeck` (8 encrypted cards, one input proof bound to the sender). A seat that never
   does lets anyone `voidMatch` after 10 minutes.
2. `sealing` → `revealing`: each wave, both seats `seal` (2 encrypted plays + an encrypted trap). The second seal
   resolves the wave under FHE; the relay asks the KMS to decrypt the plays and posts them with `publishWave`.
3. `settling` → `review`: the relay proposes `settle(winner, crowns, finalHash)`. Nothing is paid yet.
4. `review`: the loser's browser replays the revealed waves and sends `accept` if its hash matches, or `dispute` if
   not. A decisive result finalises on the loser's accept; a draw needs both; anyone can `finalize` after 10 minutes.
   A dispute ends the match with no Gems, no chest and no stats.
5. `chest` → `over`: the winner's FHE-random Gems are minted and the chest is rolled under FHE and revealed with a KMS
   proof. A match stuck in `settling` for an hour can be voided by anyone.
