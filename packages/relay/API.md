# Mempire relay API

Base URL: `https://mempire-zama-api.201-18-198-162.sslip.io` (local: `http://localhost:8797`). JSON in and out, CORS open.
Errors are `{ "error": string }` with status 400 (404 for an unknown match).

## v2 additions (every v1 route and field still works)

Contracts: `info.contract` (MempireArena v2) and `info.gems` (MempireGems, ERC-7984). User-decrypt a handle against the
contract that holds it: Gems balance → `gemsContract`; skin flags, hand, next → `skinContract` / `info.contract`.

- `GET /api/info` adds `gems`, `coach` (the coach key's address), and `signDomain: {name: "Mempire", version: "1", chainId, verifyingContract}`
  (= MempireArena: it verifies Deck, Seal, Coach, Daily and BuySkin).
- `Match` adds `mode: "ai" | "friend"`, `matchId` (on-chain id: **sign Deck/Seal/Coach with `matchId`**; equals `id` for AI
  matches), `decked: [bool, bool]`, `emotes: {seat, emote, at}[]`, `createdAt`, and phase `"lobby"`.
- `POST /api/matches` `{address, name, mode?: "ai" | "friend"}`. Friend mode returns phase `"lobby"`, `id` = a 6-letter
  code, no `matchId`, and `seats[1] = {address: 0x000…000, name: "", bot: false}`.
- `POST /api/matches/:id/join` `{address, name}` → fills seat 1, then calls `createMatch` (phase `"deck"`, `matchId` set).
  PvP decks and seals use the same routes as AI matches; there is no AI seat, no taunts.
- `POST /api/matches/:id/coach` `{address, on: boolean, deadline, sig}` → `setCoach`. Sign
  `Coach(uint256 matchId, uint8 seat, address coach, bool on, uint64 deadline)` with `coach = info.coach`.
  While on, the contract also grants the coach key every hand + next handle of that seat (now and after each refill);
  the relay's coach decrypts them each wave and posts a suggestion.
- `GET /api/matches/:id?address=0x…` → for the requesting seat only: `coachOn: boolean`, `coachAddress`, and
  `coach?: {wave, plays: {slot, spot}[], text, source: "haiku" | "heuristic"}` (Haiku explains the heuristic's plays;
  if Haiku is unavailable `source` is "heuristic" and the text is the heuristic's own reason).
- `POST /api/matches/:id/emote` `{address, emote: "gg" | "gm" | "lfg" | "wagmi" | "hodl"}` → `Match`. The AI answers ~40%.
- `GET /api/matches?address=0x…` → `{rows: [{id, matchId, mode, foe, foeAddress, phase, winner, mySeat, at}]}` (this relay's matches, newest first).
- `GET /api/leaderboard` → `{rows: [{address, name, games, wins}]}`: top 20 by on-chain wins among every address in a `MatchCreated` event.
- `GET /api/stats/:addr` → `{games, wins, owned: number[32], streak, lastDay /* floor(unix/86400), or -1 */, claimedToday,
  gemsHandle: Hex | null, gemsContract, skinHandles: (Hex | null)[3] /* skins 1..3: Classic Daylight, Golden Hour, Frozen Ledger (the app gives every player the Neon Night arena free; the contract source comment still calls skin 1 "neon") */, skinContract, prices: [60, 90, 120]}`.
- `POST /api/daily` `{address, day, deadline, sig}`: `day` = today's `floor(unix/86400)`. Sign
  `Daily(address player, uint32 day, uint64 deadline)`. Mints 10 Gems + 5 per extra streak day (max +30). → `{tx, ...stats}`.
- `POST /api/shop/buy` `{address, skin: 1 | 2 | 3, deadline, sig}`. Sign `BuySkin(address player, uint8 skin, uint64 deadline)`.
  The price is burned only if the encrypted balance covers it (no revert, no leak); decrypt `skinHandles[skin-1]` to see
  whether it worked. → `{tx, skin, ...stats}`.
- Winning a match mints 50 + FHE-random 0..31 Gems to the winner (encrypted; `rewardOf(matchId)` on the arena is the handle).
- Decks with a duplicate card are dealt as the starter deck (ETH BTC DOGE SOL WIF PEPE TSLA NVDA); nobody learns it happened.

## Interface notes (additions to the agreed interface; nothing agreed was changed)

- `GET /api/info` also returns `matches` (matches this relay process has run). `live` is the **number** of matches in progress.
- `txs[].gas` is a number.
- `result.finalHash` is `0x` + 64 hex: the sim's FNV-1a `hashState` of the final state, left-padded to bytes32 (`finalResult(state).hash` in `@mempire/sim`).
- When the AI wins, the contract still rolls and opens the AI's chest (a `"… chest"` entry appears in `txs`), but `Match.chest` is only set when the human wins.
- A match can settle before wave 4 if a king falls (`settle` is allowed while a wave is open).

## Endpoints

### `GET /api/info`
`{ contract, relayer, relayerEth, ai, llm, live, matches }`. `llm` is the taunt model, or `"Setup required: ANTHROPIC_API_KEY"`.

### `POST /api/matches` `{ address, name }` → `Match`
Calls `createMatch(address, ai)` on-chain (takes one block, ~12 s) and returns the match in phase `"deck"`. The AI's deck
(one of `AI_DECKS`) is encrypted and submitted right away.

### `POST /api/matches/:id/deck` `{ address, handles: Hex[8], proof: Hex, deadline: string, sig: Hex }` → `Match`
The browser encrypts its 8 roster ids (`euint8` each, one input proof) with `contractAddress` = `info.contract` and
`userAddress` = `info.relayer`, and signs EIP-712:

```
domain  { name: "Mempire", version: "1", chainId: 11155111, verifyingContract: info.contract }
Deck(uint256 matchId, uint8 seat, bytes32 cardsHash, uint64 deadline)
cardsHash = keccak256(concat(handles))      // abi.encodePacked of the 8 bytes32 handles
seat = 0, deadline = unix seconds (string in the body)
```

The contract clamps ids ≥ 32 to 0, shuffles under FHE (Fisher-Yates) and deals in this transaction.

### `GET /api/matches/:id` → `Match`

### `POST /api/matches/:id/seal` `{ address, wave, playA: Hex, playB: Hex, proof: Hex, deadline: string, sig: Hex }` → `Match`
Two `euint8` values in one input proof (bound to `info.relayer` like the deck). A play byte is `slot | (spot << 3)`:
slot 0–3 plays that hand slot, 4–7 plays nothing; spot 0–7 (see `spotToXY` in `@mempire/sim`). Playing the same slot
twice plays the card, then the card that refilled the slot. Sign:

```
Seal(uint256 matchId, uint8 wave, uint8 seat, bytes32 playA, bytes32 playB, uint64 deadline)
```

### `GET /api/stats/:addr` → `{ games, wins, owned: number[32] }`
On-chain `statsOf` and `ownedOf` (chest cards by roster id).

## `Match`

```ts
{
  id: string;
  phase: "deck" | "dealing" | "sealing" | "revealing" | "settling" | "chest" | "over" | "error";
  error?: string;
  seed: number;                       // public engine seed (MatchCreated)
  seats: [{ address, name, bot: false }, { address, name: "Mempire AI", bot: true }];
  wave: number;                       // current wave, 0-based
  waves: { cards: number[4]; spots: number[4] }[];   // revealed: [s0 A, s0 B, s1 A, s1 B]; card 255 = no play
  sealed: [boolean, boolean];
  deadline?: number;                  // ms: the on-chain wave window ends (anyone can close the wave after it)
  suddenDeath: boolean;
  result?: { winner: 0 | 1 | 2; crowns: [number, number]; finalHash: Hex };
  chest?: { card: number; rarity: number };          // rarity 0 common, 1 rare, 2 epic, 3 legendary
  taunts: { wave: number; text: string }[];          // Claude Haiku, optional; never faked
  txs: { label: string; hash: Hex; gas: number; at: number }[];
}
```

Phases: `deck` → `dealing` (human deck tx pending, or waiting for the AI deck) → `sealing` (wave open; the AI seals
right away) → `revealing` (both sealed or the wave closed; the relay KMS-decrypts card + spot and calls `publishWave`) →
next wave `sealing` … → `settling` (`settle` with the replayed result) → `chest` (human won: FHE chest opened with a
KMS proof) → `over`.

## Reading your hand (browser)
`handOf(id, 0)` on the contract returns `(bytes32[4] hand, bytes32 next)`. User-decrypt them with the player's key
(Zama SDK `decryptValues`). The relayer and the AI seat are refused by the ACL.

## Replaying
`replay(seed, undefined, waves, tick)` / `new Replayer(seed)` in `@mempire/sim`. Wave `w`'s plays land at tick
`w*400 + j*8`. The board at the start of wave `w` is `replay(seed, _, waves, w*400)`; the result after `n` waves is
`finalResult(replay(seed, _, waves, n*400 + 1))`.
