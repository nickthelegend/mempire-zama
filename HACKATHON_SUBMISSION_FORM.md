# Submission: Zama Developer Program Mainnet Season 5, Confidential Gaming

**Project name:** Mempire on Zama: Sealed Waves

**One-liner:** A Clash-style card battler where nobody, not even the server, can see your hand, and the loser has to
sign off the result before anyone is paid.

**Live demo:** https://mempire-zama.vercel.app (no wallet needed: a player key is made in your browser; battle the
Mempire AI solo, or send a friend a link)

**Repo:** https://github.com/nickthelegend/mempire-zama

**Contracts (Sepolia, v5, source verified on Sourcify):** MempireArena
`0xf250779BdAe98A8fD2B85487FF1F85E88884E740` · MempireGems (ERC-7984) `0x1b38C18D9d37346aF0a6D04b3bf45685EbC8D068`.
Earlier deploys: v4 `0xADc451Ce…b941` / `0x20D17ed7…Cfd9F`, v3 `0x1A991AAA…CEfc` / `0xa891Fd18…c49D`, and the version
first submitted, v2 `0x5aED373b…33Ae` / `0xe60B23Ab…3692`.

**Video:** https://drive.google.com/file/d/1tzBC3ibBawbt3PnGvnygHD6zVJX-L3wS/view

**Description:**
Mempire is a real-time lane battler with 32 meme fighters (BTC, NVDA, DOGE, PEPE...). Every card battler leaks: the
server that deals knows every hand, whoever moves second counters what they saw, and the server decides who won.
Mempire puts the hidden information and the result on Sepolia, with the Zama Protocol:
- **Your deck is encrypted in your browser and sent from your own key.** 8 × `euint8` with one input proof bound to your
  address; the contract refuses it from anyone else, the relayer included, and it can't be re-used in a sham match.
- **Shuffled and dealt under FHE.** Fisher–Yates on encrypted random indices (`FHE.randEuint8` + `FHE.select`), with a
  duplicate-card check (28 encrypted `eq`). Your hand and next card are ACL'd to your key only: the relayer and the AI
  get `NOT_ENTITLED` from the KMS (tested on Sepolia).
- **Sealed waves.** Each wave both players send up to two encrypted drops and an encrypted trap lane from their own key.
  The second seal resolves the wave with `FHE.select` over the hand; the played cards and spots are published with a KMS
  proof the contract checks (`FHE.checkSignatures`). Unplayed cards stay secret forever.
- **Played cards come back at an FHE-random place** in your queue (`FHE.randEuint8(4)`), so watching reveals never
  tells anyone what you hold or what comes next.
- **Fog of war.** Your trap lane stays encrypted; units that walk into it spawn weakened. A surge roll per seat per wave
  is drawn under FHE.
- **The loser signs the result off.** The relay only proposes the winner, crowns and final-state hash. The loser's
  browser replays the public waves through the open-source engine and, if the hash matches, signs off from its own key
  (`accept`); otherwise it disputes and nothing is paid. Gems and the FHE chest come only after the sign-off (or 10
  minutes with no dispute). Stuck matches can be voided by anyone.

**More Zama features in the game:**
- **Gems** are an ERC-7984 confidential token. A win mints 50 + an FHE-random 0..31, so nobody knows your balance.
- **Daily Clock-In** mints encrypted Gems from a signed claim (the streak itself is public).
- **Skin shop:** an encrypted burn (OpenZeppelin's `FHESafeMath` burns 0 on a short balance) and `owned = eq(burned,
  price)`. It never reverts, so a failed purchase looks like a good one to everyone else.
- **Opt-in AI coach:** your EIP-712 consent adds your seat's own coach key to your hand's ACL, only after the opponent
  has sealed each wave. The tip is served only to a request signed by your key, and worded by Claude Haiku.
- **Win chests:** card + rarity rolled with FHE randomness, revealed with a KMS proof.

**HCU budget:** every FHE transaction is metered in the tests with `computeTransactionHCU` and stays under Zama's
limits (the heaviest, `submitDeck`, is 10.6M of 20M HCU, depth 0.99M of 5M). Table in the README.

**Tests:** 22 contract tests on the FHEVM mock (incl. the HCU budget, result review, stuck matches), 9 sim tests, 4 relay
tests, plus full matches on Sepolia against v5 (attacks refused on-chain and by the KMS, loser sign-off) and earlier
versions (AI with the coach, friend vs friend, daily claims, shop buys), every transaction listed in TESTING.md and
docs/proof/.

**Tech:** FHEVM (@fhevm/solidity 0.13.4), ERC-7984 (OpenZeppelin confidential contracts), @zama-fhe/sdk, Hardhat + the
FHEVM plugin, React 19 + Vite + three.js (react-three-fiber), viem, Claude Haiku.

## X post (draft)

> Every card game has a leak: the server sees your hand, and the server says who won. 👀
>
> Mempire on Zama: a Clash-style battler where your deck, the shuffle, your hand and every drop are encrypted on-chain
> with @zama FHE, and the loser signs the result off before anyone is paid.
>
> Play vs AI, no wallet: https://mempire-zama.vercel.app
> #ZamaDeveloperProgram
