# Nick's checklist: Mempire on Zama (Zama S5, Confidential Gaming)

Deadline: **Dec 14 23:59 AoE = Dec 15 11:59 UTC = Dec 15 17:29 IST.**

Status: v2 contracts live on Sepolia, relay hosted, web app built and played against the live contract (TESTING.md).
The repo is local git only.

Only you can do these:
1. **Top up the relayer before recording.** It pays every player's gas and has about 0.0009 Sepolia ETH left, enough for
   roughly 8 matches. Send Sepolia ETH to `0x77e03E6cc5aaC150D8356dfD60Fc5f9b3FC657b7` (0.05 is plenty for judging).
2. **Push / public repo:** say yes and I run `gh repo create nickthelegend/mempire-zama --public --source . --push`.
3. **3-minute pitch in your own voice** (the rules disqualify AI voice). Screen-record the live app on a phone-sized
   window and talk over it. A battle takes about 12 minutes on Sepolia, so record one in full and cut the waiting.

| Time | Show | Say |
|---|---|---|
| 0:00 | Home: castle, logo, BATTLE | "Every card game has the same leak: the server deals, so the server sees your hand. And in real time, whoever moves second counters what they just saw." |
| 0:20 | tap BATTLE, VS intro, deck sealing steps | "In Mempire my deck is encrypted right here in the browser. The Zama contract shuffles it under FHE and deals my hand to my key only." |
| 0:45 | hand flips in, "decrypted by your key only" | "The Zama KMS just decrypted my four cards, for me and nobody else." |
| 0:55 | tap 👀 Try to peek at their hand | "Let me try to read the AI's hand... NOT_ENTITLED. Even our own server can't." |
| 1:05 | pick a card, tap a ring, SEAL | "Both of us seal our drops at the same time, encrypted. Nobody can react to what the other did." |
| 1:25 | WAVE REVEALED strip, units fight | "Only the cards that were played get revealed, with a KMS proof the contract checks. My other cards stay secret forever." |
| 1:45 | Coach on, coach tip, USE | "I can opt in to an AI coach. My signature adds it to my hand's access list for this match, and only then can it read my cards." |
| 2:05 | result, chest opens, crowns | "The winner opens a chest rolled with FHE randomness and earns Gems, an ERC-7984 confidential token. Nobody can see my balance." |
| 2:25 | Shop: REVEAL gems, buy a skin | "Buying a skin checks my encrypted balance without revealing it. A failed buy looks exactly like a good one." |
| 2:40 | Verify page: hashes match ✓ | "And anyone can replay the whole match from chain data and get the same result the contract settled. Fair, private, provable." |

4. **X post** (draft in HACKATHON_SUBMISSION_FORM.md) and the **submission form**.
5. **Entries:** this event's entries are Mollae + Mempire (your call). Zera is not submitted.
