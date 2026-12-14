# Testing

Everything below was run for real. Chain tests ran on Sepolia against the deployed contracts. Unit tests use the
official FHEVM Hardhat mock (no hand-written stubs).

## Unit tests

| Suite | Command | Result |
|---|---|---|
| Contracts (FHEVM mock) | `pnpm --filter @mempire/contracts test` | 15 passing |
| Sim (engine, Sealed Waves, replay) | `pnpm --filter @mempire/sim test` | 6 passing |
| Relay (AI planner, coach) | `pnpm --filter @mempire/relay test` | 2 passing |
| Web | `pnpm --filter @mempire/web exec tsc --noEmit` + `vite build` | clean |

The contract tests cover: the shuffle and deal (only the seat can read its hand), `FHE.select` play resolution and the
card cycle, seal replays / wrong waves / forged and swapped signatures, the wave window, forged KMS proofs and cleartexts,
settle / sudden death / draws / early king kills, chest distribution, the duplicate-deck swap, coach consent on and off,
the FHE-random Gems reward, daily streaks, and the shop (short balance buys nothing with no revert; no signature replay).

## Sepolia: scripted end-to-end (`pnpm --filter @mempire/relay e2e:v2`)

Contracts: MempireArena v2 `0x5aED373b7dac38Ffb780151472Bebc5d603E33Ae`, MempireGems `0xe60B23Ab11D42114Fb10B23875C72C5476183692`.
Full transaction lists: [docs/proof/v2/e2e-v2.json](docs/proof/v2/e2e-v2.json).

### AI match with the coach on (match 1)

22 transactions, 63.7M gas. 4 waves ended 0–0 on crowns, so a 5th sudden-death wave ran; seat 0 won on tower damage.
The coach was opted in with a signed consent (ACL grant tx `0xbffd5d83b1…`); Claude Haiku tipped all 5 waves, and the tips
were only returned to that seat.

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

<!-- BROWSER_BATTLE -->
