# Submission: Zama Developer Program Mainnet Season 5, Confidential Gaming

**Project name:** Mempire on Zama: Sealed Waves

**One-liner:** A Clash-style card battler where nobody, not even the server, can see your hand.

**Live demo:** https://mempire-zama.vercel.app (no wallet needed; battle the Emperor AI solo, or send a friend a link)

**Repo:** https://github.com/nickthelegend/mempire-zama

**Contracts (Sepolia):** MempireArena v3 0x1A991AAA2706B38B24B678D65059132318eCCEfc · MempireGems (ERC-7984) 0xa891Fd18d90FeFf80f5553e3CFaFe49789A5c49D (submitted on v2: 0x5aED373b7dac38Ffb780151472Bebc5d603E33Ae / 0xe60B23Ab11D42114Fb10B23875C72C5476183692)

**Video:** (Nick's 3-minute pitch, link here)

**Description:**
Mempire is a real-time lane battler with 32 meme fighters (BTC, NVDA, DOGE, PEPE...). Every card battler leaks: the server
that deals knows every hand, and whoever moves second counters what they see. Mempire puts all of the hidden information on
Sepolia, encrypted with the Zama Protocol:
- Your 8-card deck is encrypted in the browser and never decrypted.
- The contract shuffles both decks with Fisher–Yates on encrypted random indices (`FHE.randEuint8` + `FHE.select`) and deals
  4 cards + a next card to each player, ACL'd to that player only. The game has a "peek at their hand" button: the KMS
  answers NOT_ENTITLED.
- Waves are sealed: both players commit up to two drops (slot + spot, one encrypted byte each) before anything is revealed,
  so nobody can counter what they saw.
- The contract resolves the drop with `FHE.select` over the hand and publishes only the played card and spot, with a KMS
  proof checked by `FHE.checkSignatures`. A player's unplayed cards stay secret forever (the AI seat publishes its own deck in its proof file after the match, so its play can be audited).
- The battle is deterministic. Anyone can replay the revealed drops through the open-source sim and get the final-state
  hash the contract settled; the app's Verify page does it from chain data.

**More Zama features in the game:**
- **Gems** are an ERC-7984 confidential token. A win mints 50 + an FHE-random 0..31, so nobody (the relayer included) knows
  your balance.
- **Daily Clock-In** streak mints encrypted Gems from a signed claim.
- **Skin shop:** `enough = balance ≥ price` is computed on ciphertexts and the burn is `select(enough, price, 0)`. It never
  reverts, so a failed purchase looks like a good one to everyone else. Ownership is an `ebool` only you can decrypt.
- **Opt-in AI coach:** your EIP-712 consent adds the coach key to your hand's ACL for that match; Claude Haiku explains a
  play. Without consent it gets NOT_ENTITLED like anyone else.
- **FHE deck check:** a deck with a duplicate card is swapped for the starter deck under `select`, and nobody learns it.
- **Win chests:** card + rarity rolled with FHE randomness, revealed with a KMS proof.

**Fairness and randomness:** shuffle, chest and Gem rewards use on-chain FHE randomness. Every move is an EIP-712 signature
from the player's key, so the relayer can't change a drop. Results are replayable from chain data.

**Tests:** 15 contract tests on the FHEVM mock, 6 sim tests, 2 relay tests, plus full matches on Sepolia (AI with the coach,
friend vs friend, daily claims, shop buys) with every transaction in TESTING.md and docs/proof/.

**Tech:** FHEVM (@fhevm/solidity 0.13.4), ERC-7984 (OpenZeppelin confidential contracts), @zama-fhe/sdk, Hardhat, React 19 +
Vite + three.js (react-three-fiber), viem, Claude Haiku.

## X post (draft)

> Every card game has a leak: the server sees your hand. 👀
>
> Mempire on Zama: a Clash-style battler where the deck, the shuffle, your hand and every drop are encrypted on-chain with
> @zama FHE. Nobody can peek. Not your opponent. Not the server. Not me.
>
> Play vs AI, no wallet: https://mempire-zama.vercel.app
> #ZamaDeveloperProgram
