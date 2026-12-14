# Mempire relay API

Base URL: `https://mempire-zama-api.201-18-198-162.sslip.io` (local: `http://localhost:8797`). JSON in and out, CORS open.
Errors are `{ "error": string }` with status 400 (404 for an unknown match).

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
