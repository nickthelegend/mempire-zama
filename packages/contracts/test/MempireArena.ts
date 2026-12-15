import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";

import { AI_DECKS, ROSTER_SIZE, STARTER_DECK, rarityOfRoll } from "../shared/roster";
import type { MempireArena, MempireGems } from "../types";

const Phase = { None: 0, Deck: 1, Sealing: 2, Revealing: 3, Settling: 4, Chest: 5, Over: 6, Review: 7 } as const;
const NONE = 255;
const play = (slot: number, spot: number) => slot | (spot << 3);
const NO_TRAP = 3;
const SPELLS = [16, 17, 24, 25, 26, 30];
const AMBUSHED = 8;
const SURGED = 16;

/** Test oracle only: the mock debugger reads any handle without the ACL. Never used by the app. */
const peek = async (h: string) => Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h));

describe("MempireArena", function () {
  let z: MempireArena;
  let gems: MempireGems;
  let address: string;
  let gemsAddress: string;
  let relayer: HardhatEthersSigner;
  let human: HardhatEthersSigner;
  let ai: HardhatEthersSigner;
  let outsider: HardhatEthersSigner;
  const gas: Record<string, bigint[]> = {};
  const note = (label: string, g: bigint) => (gas[label] ??= []).push(g);

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    [relayer, human, ai, outsider] = await ethers.getSigners();
    z = (await (await ethers.getContractFactory("MempireArena")).deploy(relayer.address)) as unknown as MempireArena;
    await z.waitForDeployment();
    address = await z.getAddress();
    gems = (await (await ethers.getContractFactory("MempireGems")).deploy(address)) as unknown as MempireGems;
    await gems.waitForDeployment();
    gemsAddress = await gems.getAddress();
    await (await z.connect(relayer).setGems(gemsAddress)).wait();
  });

  after(function () {
    if (!Object.keys(gas).length) return;
    console.log("\n      gas report (FHEVM mock, Sepolia uses the same EVM gas):");
    for (const [k, v] of Object.entries(gas)) {
      const avg = v.reduce((a, b) => a + b, 0n) / BigInt(v.length);
      const max = v.reduce((a, b) => (b > a ? b : a), 0n);
      console.log(`        ${k.padEnd(28)} avg ${avg.toString().padStart(9)}  max ${max.toString().padStart(9)}  (n=${v.length})`);
    }
  });

  const domain = () => ({ name: "Mempire", version: "1", chainId: 31337, verifyingContract: address });
  const deadline = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp + 600);

  async function create() {
    const rc = (await (await z.connect(relayer).createMatch(human.address, ai.address)).wait())!;
    note("createMatch", rc.gasUsed);
    return await z.matchCount();
  }

  const seatSigner = (seat: number) => (seat === 0 ? human : ai);

  /** The seat encrypts its deck bound to (arena, its own address) and sends it itself. */
  async function deckArgs(id: bigint, seat: number, cards: number[], owner = seatSigner(seat)) {
    const input = fhevm.createEncryptedInput(address, owner.address);
    for (const c of cards) input.add8(c);
    const enc = await input.encrypt();
    return [id, seat, enc.handles.map((h) => ethers.hexlify(h)), enc.inputProof] as const;
  }

  async function submitDeck(id: bigint, seat: number, cards: number[], sender = seatSigner(seat)) {
    const rc = (await (await z.connect(sender).submitDeck(...(await deckArgs(id, seat, cards, sender)))).wait())!;
    note("submitDeck (+ FHE shuffle, deal)", rc.gasUsed);
    return rc;
  }

  async function sealArgs(id: bigint, wave: number, seat: number, a: number, b: number, owner = seatSigner(seat), trap = NO_TRAP) {
    const enc = await fhevm.createEncryptedInput(address, owner.address).add8(a).add8(b).add8(trap).encrypt();
    const [pa, pb, pt] = enc.handles.map((h) => ethers.hexlify(h));
    return [id, wave, seat, [pa, pb, pt], enc.inputProof] as const;
  }

  async function seal(id: bigint, wave: number, seat: number, a: number, b: number, trap = NO_TRAP) {
    const rc = (await (await z.connect(seatSigner(seat)).seal(...(await sealArgs(id, wave, seat, a, b, seatSigner(seat), trap)))).wait())!;
    return rc;
  }

  async function publishWave(id: bigint, wave: number) {
    const hs = await z.pendingHandles(id);
    const r = await fhevm.publicDecrypt([...hs]);
    const rc = (await (await z.publishWave(id, wave, r.abiEncodedClearValues, r.decryptionProof)).wait())!;
    note("publishWave (KMS proof)", rc.gasUsed);
    return z.waveOf(id, wave);
  }

  /** The relayer proposes a win for the human, and the AI seat (the loser) signs it off: rewards are paid. */
  async function settleWin(id: bigint, crowns0 = 1, hash = ethers.ZeroHash) {
    await (await z.connect(relayer).settle(id, 0, crowns0, 0, hash)).wait();
    return (await (await z.connect(ai).accept(id, 1)).wait())!;
  }

  async function oneWaveAt(id: bigint, w: number) {
    await seal(id, w, 0, play(4, 0), play(4, 0));
    await seal(id, w, 1, play(4, 0), play(4, 0));
    await publishWave(id, w);
  }

  /** One wave where nobody plays: an early settle (a king fell) needs at least one revealed wave. */
  async function oneWave(id: bigint) {
    await seal(id, 0, 0, play(4, 0), play(4, 0));
    await seal(id, 0, 1, play(4, 0), play(4, 0));
    await publishWave(id, 0);
  }

  /** Plaintext view of a seat's hand and queue (debugger oracle). */
  async function state(id: bigint, seat: number) {
    const [hand] = await z.handOf(id, seat);
    const queue = await z.queueOf(id, seat);
    return { hand: await Promise.all(hand.map(peek)), queue: await Promise.all(queue.map(peek)) };
  }

  async function ready(humanDeck = STARTER_DECK, aiDeck = AI_DECKS[0]) {
    const id = await create();
    await submitDeck(id, 1, aiDeck);
    await submitDeck(id, 0, humanDeck);
    return id;
  }

  type Seat = { hand: number[]; queue: number[] };
  /** The plaintext model of one play: the played slot takes the queue front, and the played card slips into queue
   *  place 1, 2 or 3 (FHE-random). Returns the card and every state the contract may be in afterwards. */
  function model(s: Seat, p: number): { card: number; next: Seat[] } {
    const slot = p & 7;
    if (slot >= 4) return { card: NONE, next: [s] };
    const card = s.hand[slot];
    const hand = [...s.hand];
    hand[slot] = s.queue[0];
    const rest = s.queue.slice(1);
    const next = [1, 2, 3].map((at) => ({ hand, queue: [...rest.slice(0, at), card, ...rest.slice(at)] }));
    return { card, next };
  }
  /** Two plays in one wave: the cards (deterministic: the queue front never depends on the draw) and every outcome. */
  function modelWave(s: Seat, a: number, b: number) {
    const A = model(s, a);
    const outs = A.next.map((st) => model(st, b));
    const key = (x: Seat) => JSON.stringify(x);
    return { cards: [A.card, outs[0].card], states: new Set(outs.flatMap((o) => o.next.map(key))), key };
  }

  it("deals a shuffled permutation of each deck; only the seat can read its hand and next card", async function () {
    const id = await create();
    await submitDeck(id, 1, AI_DECKS[0]);
    expect((await z.getMatch(id)).phase).to.equal(Phase.Deck);
    await submitDeck(id, 0, STARTER_DECK);
    const m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Sealing);
    expect(m.wave).to.equal(0);

    for (const [seat, deck, owner, other] of [
      [0, STARTER_DECK, human, ai],
      [1, AI_DECKS[0], ai, human],
    ] as const) {
      const s = await state(id, seat);
      expect([...s.hand, ...s.queue].sort((a, b) => a - b)).to.deep.equal([...deck].sort((a, b) => a - b));
      const [hand, next] = await z.handOf(id, seat);
      for (const h of [...hand, next]) {
        const v = Number(await fhevm.userDecryptEuint(FhevmType.euint8, h, address, owner));
        expect(deck).to.include(v);
        await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, address, other)).to.be.rejected;
        await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, address, relayer)).to.be.rejected;
        await expect(fhevm.publicDecrypt([h])).to.be.rejected;
      }
      expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, next, address, owner))).to.equal(s.queue[0]);
      // The rest of the queue is readable by nobody, the seat included.
      const queue = await z.queueOf(id, seat);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, queue[1], address, owner)).to.be.rejected;
    }
  });

  it("shuffles: deals differ across matches and out-of-roster ids are clamped to card 0", async function () {
    const deals = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const id = await ready([0, 1, 2, 3, 4, 5, 6, 7]);
      const s = await state(id, 0);
      expect([...s.hand, ...s.queue].sort((a, b) => a - b)).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7]);
      deals.add([...s.hand, ...s.queue].join(","));
    }
    expect(deals.size).to.be.greaterThan(1);
    const id = await ready([40, 1, 2, 3, 4, 5, 6, 31]);
    const s = await state(id, 0);
    expect([...s.hand, ...s.queue].sort((a, b) => a - b)).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 31]);
  });

  it("a play from a held slot reveals that card and spot; slot >= 4 reveals NONE", async function () {
    const id = await ready();
    const s0 = await state(id, 0);
    const s1 = await state(id, 1);
    await seal(id, 0, 1, play(4, 0), play(7, 5)); // AI: no plays
    const rc = await seal(id, 0, 0, play(2, 5), play(6, 1)); // human: slot 2 at spot 5, then nothing
    note("seal (2nd, + FHE resolve)", rc.gasUsed);
    expect((await z.getMatch(id)).phase).to.equal(Phase.Revealing);
    const [cards, spots] = await publishWave(id, 0);
    expect(cards.map(Number)).to.deep.equal([s0.hand[2], NONE, NONE, NONE]);
    expect(Number(spots[0]) & 7).to.equal(5);
    expect(Number(spots[0]) & AMBUSHED).to.equal(0); // nobody set an ambush
    // The AI's hand didn't move; the human's slot 2 took the next card.
    expect(await state(id, 1)).to.deep.equal(s1);
    const after = await state(id, 0);
    expect(after.hand[2]).to.equal(s0.queue[0]);
    expect(after.queue).to.deep.equal([s0.queue[1], s0.queue[2], s0.queue[3], s0.hand[2]]);
    const m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Sealing);
    expect(m.wave).to.equal(1);
  });

  it("cycles over several waves, including the same slot played twice; played cards return at an FHE-random place", async function () {
    const id = await ready();
    let model0 = await state(id, 0);
    let model1 = await state(id, 1);
    const places = new Set<number>();
    const script: [number, number, number, number][] = [
      [play(0, 1), play(0, 2), play(3, 7), play(1, 0)], // human plays slot 0 twice: the card, then its refill
      [play(1, 3), play(5, 0), play(2, 6), play(2, 6)],
      [play(3, 4), play(2, 4), play(0, 0), play(6, 0)],
      [play(2, 2), play(2, 2), play(3, 3), play(1, 1)],
    ];
    for (let w = 0; w < script.length; w++) {
      const [a0, b0, a1, b1] = script[w];
      const m0 = modelWave(model0, a0, b0);
      const m1 = modelWave(model1, a1, b1);
      await seal(id, w, 0, a0, b0);
      note("seal (2nd, + FHE resolve)", (await seal(id, w, 1, a1, b1)).gasUsed);
      const [cards, spots] = await publishWave(id, w);
      expect(cards.map(Number)).to.deep.equal([...m0.cards, ...m1.cards]);
      expect(spots.map((n) => Number(n) & 7)).to.deep.equal([a0 >> 3, b0 >> 3, a1 >> 3, b1 >> 3]);
      const now0 = await state(id, 0);
      const now1 = await state(id, 1);
      expect(m0.states.has(m0.key(now0))).to.equal(true);
      expect(m1.states.has(m1.key(now1))).to.equal(true);
      // where the last played card of seat 0 landed (its place in the queue), to see the draw vary
      if (m0.cards[1] !== NONE) places.add(now0.queue.lastIndexOf(m0.cards[1]));
      model0 = now0;
      model1 = now1;
    }
    expect(places.size).to.be.greaterThan(1); // not always the back: the place is drawn, not fixed
    expect((await z.getMatch(id)).phase).to.equal(Phase.Settling);
    // Over 8 plays from slot 0 twice etc., every card that came out was in the deck.
    const all = await Promise.all([0, 1, 2, 3].map((w) => z.waveOf(id, w)));
    for (const [cards] of all) for (const c of cards.slice(0, 2).map(Number)) if (c !== NONE) expect(STARTER_DECK).to.include(c);
  });

  it("fog of war: an ambush flags only the enemy units that walk into its lane; a miss reveals nothing", async function () {
    const id = await ready();
    const s0 = await state(id, 0);
    const unitSlot = s0.hand.findIndex((c) => !SPELLS.includes(c));
    const spellSlot = s0.hand.findIndex((c) => SPELLS.includes(c));
    expect(unitSlot).to.be.greaterThanOrEqual(0);
    // Wave 1: the AI ambushes the left lane (0). The human drops a unit at left mid (spot 1, left lane) and a spell
    // (or nothing) at spot 2. The human ambushes the centre (2); the AI plays nothing.
    await seal(id, 0, 1, play(4, 0), play(4, 0), 0);
    await seal(id, 0, 0, play(unitSlot, 1), spellSlot >= 0 ? play(spellSlot, 2) : play(4, 2), 2);
    const [cards, spots] = await publishWave(id, 0);
    expect(Number(cards[0])).to.equal(s0.hand[unitSlot]);
    expect(Number(spots[0]) & 7).to.equal(1);
    expect(Number(spots[0]) & AMBUSHED).to.equal(AMBUSHED); // walked into the ambush
    expect(Number(spots[1]) & AMBUSHED).to.equal(0); // spells (and no-plays) fly over ambushes
    expect(Number(spots[2]) & AMBUSHED).to.equal(0); // the human's centre trap had nothing to catch
    expect(Number(spots[3]) & AMBUSHED).to.equal(0);
    // Each trap is readable by its own seat only: never by the enemy, the relayer or the public.
    const trapAi = await z.trapOf(id, 1);
    const trapHuman = await z.trapOf(id, 0);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, trapAi, address, ai))).to.equal(0);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, trapHuman, address, human))).to.equal(2);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, trapHuman, address, ai)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, trapHuman, address, relayer)).to.be.rejected;
    await expect(fhevm.publicDecrypt([trapHuman])).to.be.rejected;

    // Wave 2: the AI guesses wrong (right lane); the same unit lane is not flagged.
    const s1 = await state(id, 0);
    const unit2 = s1.hand.findIndex((c) => !SPELLS.includes(c));
    await seal(id, 1, 1, play(4, 0), play(4, 0), 1);
    await seal(id, 1, 0, play(unit2, 0), play(4, 0), NO_TRAP);
    const [, spots2] = await publishWave(id, 1);
    expect(Number(spots2[0]) & AMBUSHED).to.equal(0);
    // Centre lane: spots 6 and 7.
    const s2 = await state(id, 0);
    const unit3 = s2.hand.findIndex((c) => !SPELLS.includes(c));
    await seal(id, 2, 1, play(4, 0), play(4, 0), 2);
    await seal(id, 2, 0, play(unit3, 7), play(4, 0), NO_TRAP);
    const [, spots3] = await publishWave(id, 2);
    expect(Number(spots3[0]) & AMBUSHED).to.equal(AMBUSHED);
  });

  it("surge: an FHE-random roll per seat per wave, the same for both of that seat's plays, published with the proof", async function () {
    let surges = 0;
    let rolls = 0;
    for (let m = 0; m < 5; m++) {
      const id = await ready();
      for (let w = 0; w < 4; w++) {
        await seal(id, w, 0, play(0, 1), play(1, 4));
        await seal(id, w, 1, play(0, 1), play(4, 0));
        const [, spots] = await publishWave(id, w);
        const v = spots.map(Number);
        expect(v[0] & SURGED).to.equal(v[1] & SURGED);
        expect(v[2] & SURGED).to.equal(v[3] & SURGED);
        surges += (v[0] & SURGED ? 1 : 0) + (v[2] & SURGED ? 1 : 0);
        rolls += 2;
      }
    }
    expect(rolls).to.equal(40);
    expect(surges).to.be.greaterThan(0); // P(no surge in 40 rolls at 18.75%) < 0.03%
    expect(surges).to.be.lessThan(rolls);
  });

  it("a wave closed on timeout sets no ambush for the seat that didn't seal", async function () {
    const id = await ready();
    const s0 = await state(id, 0);
    const unitSlot = s0.hand.findIndex((c) => !SPELLS.includes(c));
    await seal(id, 0, 0, play(unitSlot, 1), play(4, 0), 0);
    await ethers.provider.send("evm_increaseTime", [181]);
    await (await z.connect(outsider).closeWave(id)).wait();
    const [, spots] = await publishWave(id, 0);
    expect(Number(spots[0]) & AMBUSHED).to.equal(0);
  });

  it("only the seat itself can seal: replays, wrong waves, other senders and borrowed proofs are rejected", async function () {
    const id = await ready();
    const args = await sealArgs(id, 0, 0, play(0, 0), play(4, 0));
    // The relayer (or anyone) can't send a seat's seal for it.
    await expect(z.connect(relayer).seal(...args)).to.be.revertedWithCustomError(z, "NotSeat");
    await expect(z.connect(ai).seal(...args)).to.be.revertedWithCustomError(z, "NotSeat");
    await (await z.connect(human).seal(...args)).wait();
    await expect(z.connect(human).seal(...args)).to.be.revertedWithCustomError(z, "AlreadySealed");
    await expect(z.connect(ai).seal(...(await sealArgs(id, 1, 1, 0, 0)))).to.be.revertedWithCustomError(z, "BadWave");
    // The AI seat tries to seal with ciphertexts whose proof is bound to the human: FHE.fromExternal refuses them.
    const theirs = await sealArgs(id, 0, 0, play(1, 0), play(2, 0));
    await expect(z.connect(ai).seal(id, 0, 1, theirs[3], theirs[4])).to.be.reverted;
    // ...or with a proof made for the relayer.
    const relays = await sealArgs(id, 0, 1, play(1, 0), play(2, 0), relayer);
    await expect(z.connect(ai).seal(...relays)).to.be.reverted;
    // A deck can't be submitted twice or after dealing.
    await expect(submitDeck(id, 0, STARTER_DECK)).to.be.revertedWithCustomError(z, "BadPhase");
  });

  it("a player's encrypted deck can't be re-used by anyone else, in this match or a sham one", async function () {
    const id = await create();
    const humanDeck = await deckArgs(id, 0, STARTER_DECK);
    // The relayer can't submit it for the seat.
    await expect(z.connect(relayer).submitDeck(...humanDeck)).to.be.revertedWithCustomError(z, "NotSeat");
    // The relayer opens a sham match where the AI key it controls is seat 0, and tries to deal itself the human's deck
    // (that would grant the AI key the human's cards). The input proof is bound to the human, so it is refused.
    await (await z.connect(relayer).createMatch(ai.address, outsider.address)).wait();
    const sham = await z.matchCount();
    await expect(z.connect(ai).submitDeck(sham, 0, humanDeck[2], humanDeck[3])).to.be.reverted;
    // The real seat's own transaction works.
    await (await z.connect(human).submitDeck(...humanDeck)).wait();
    expect((await z.getMatch(id)).dealt[0]).to.equal(true);
  });

  it("closeWave: only after the window; a seat that didn't seal plays nothing", async function () {
    const id = await ready();
    const s0 = await state(id, 0);
    await seal(id, 0, 0, play(1, 3), play(4, 0));
    await expect(z.connect(outsider).closeWave(id)).to.be.revertedWithCustomError(z, "TooEarly");
    await ethers.provider.send("evm_increaseTime", [170]);
    await ethers.provider.send("evm_mine", []);
    await expect(z.connect(outsider).closeWave(id)).to.be.revertedWithCustomError(z, "TooEarly");
    await ethers.provider.send("evm_increaseTime", [15]);
    const rc = (await (await z.connect(outsider).closeWave(id)).wait())!;
    note("closeWave (+ FHE resolve)", rc.gasUsed);
    const [cards] = await publishWave(id, 0);
    expect(cards.map(Number)).to.deep.equal([s0.hand[1], NONE, NONE, NONE]);
    await expect(z.closeWave(id)).to.be.revertedWithCustomError(z, "TooEarly"); // the next wave just opened
  });

  it("publishWave rejects a forged proof or forged cleartexts", async function () {
    const id = await ready();
    await seal(id, 0, 0, play(0, 0), play(1, 1));
    await seal(id, 0, 1, play(0, 0), play(1, 1));
    const hs = [...(await z.pendingHandles(id))];
    const r = await fhevm.publicDecrypt(hs);
    const vals = hs.map((h) => Number(r.clearValues[h as keyof typeof r.clearValues]));
    vals[0] = (vals[0] + 1) % 32; // claim a different card
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(Array(8).fill("uint8"), vals);
    await expect(z.publishWave(id, 0, forged, r.decryptionProof)).to.be.reverted;
    await expect(z.publishWave(id, 0, r.abiEncodedClearValues, "0x" + "11".repeat(r.decryptionProof.length / 2 - 1))).to.be.reverted;
    await expect(z.publishWave(id, 1, r.abiEncodedClearValues, r.decryptionProof)).to.be.revertedWithCustomError(z, "BadWave");
    await (await z.publishWave(id, 0, r.abiEncodedClearValues, r.decryptionProof)).wait();
  });

  it("settle and sudden death are relayer only; settle updates stats and rolls a chest", async function () {
    const id = await ready();
    for (let w = 0; w < 4; w++) {
      await seal(id, w, 0, play(4, 0), play(4, 0));
      await seal(id, w, 1, play(4, 0), play(4, 0));
      await publishWave(id, w);
    }
    expect((await z.getMatch(id)).phase).to.equal(Phase.Settling);
    await expect(z.connect(outsider).settle(id, 0, 1, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "NotRelayer");
    await expect(z.connect(human).extendSuddenDeath(id)).to.be.revertedWithCustomError(z, "NotRelayer");
    note("extendSuddenDeath", (await (await z.connect(relayer).extendSuddenDeath(id)).wait())!.gasUsed);
    await expect(z.connect(relayer).extendSuddenDeath(id)).to.be.revertedWithCustomError(z, "BadPhase");
    await seal(id, 4, 0, play(0, 0), play(4, 0));
    await seal(id, 4, 1, play(4, 0), play(4, 0));
    await publishWave(id, 4);
    expect((await z.getMatch(id)).phase).to.equal(Phase.Settling);
    await expect(z.connect(relayer).settle(id, 3, 0, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "BadResult");
    const hash = ethers.id("final");
    note("settle (proposes, pays nothing)", (await (await z.connect(relayer).settle(id, 0, 1, 0, hash)).wait())!.gasUsed);
    expect((await z.getMatch(id)).phase).to.equal(Phase.Review);
    expect((await z.statsOf(human.address)).map(Number)).to.deep.equal([0, 0]); // nothing counted before review
    // The winner can't sign off its own win, and only the seat's own key can sign for it.
    await expect(z.connect(human).accept(id, 0)).to.be.revertedWithCustomError(z, "NotLoser");
    await expect(z.connect(relayer).accept(id, 1)).to.be.revertedWithCustomError(z, "NotSeat");
    await expect(z.connect(outsider).finalize(id)).to.be.revertedWithCustomError(z, "TooEarly");
    note("accept (+ Gems mint + FHE chest)", (await (await z.connect(ai).accept(id, 1)).wait())!.gasUsed);
    const m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Chest);
    expect(m.winner).to.equal(0);
    expect(m.finalHash).to.equal(hash);
    expect((await z.statsOf(human.address)).map(Number)).to.deep.equal([1, 1]);
    expect((await z.statsOf(ai.address)).map(Number)).to.deep.equal([1, 0]);
    await expect(z.connect(relayer).settle(id, 0, 1, 0, hash)).to.be.revertedWithCustomError(z, "BadPhase");
    const [card, roll] = await z.chestHandles(id);
    const r = await fhevm.publicDecrypt([card, roll]);
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint8", "uint8"], [(Number(r.clearValues[card as never]) + 1) % 32, 0]);
    await expect(z.publishChest(id, forged, r.decryptionProof)).to.be.reverted;
    note("publishChest (KMS proof)", (await (await z.publishChest(id, r.abiEncodedClearValues, r.decryptionProof)).wait())!.gasUsed);
    const c = Number(r.clearValues[card as never]);
    const owned = (await z.ownedOf(human.address)).map(Number);
    expect(owned[c]).to.equal(1);
    expect(owned.reduce((a, b) => a + b, 0)).to.equal(1);
    expect((await z.getMatch(id)).chestRarity).to.equal(rarityOfRoll(Number(r.clearValues[roll as never])));
  });

  it("a draw needs both seats (or the window) and has no chest; an early settle mid-match still goes to review", async function () {
    const id = await ready();
    // Not before a single wave has been revealed: the relayer can't end a match at wave 0.
    await expect(z.connect(relayer).settle(id, 2, 0, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "BadPhase");
    await oneWave(id);
    await (await z.connect(relayer).settle(id, 2, 0, 0, ethers.ZeroHash)).wait();
    expect((await z.getMatch(id)).phase).to.equal(Phase.Review);
    await (await z.connect(human).accept(id, 0)).wait();
    expect((await z.getMatch(id)).phase).to.equal(Phase.Review); // a draw: the other seat must sign off too
    await (await z.connect(ai).accept(id, 1)).wait();
    expect((await z.getMatch(id)).phase).to.equal(Phase.Over);
    expect((await z.statsOf(human.address)).map(Number)).to.deep.equal([1, 0]);
    await expect(z.connect(relayer).createMatch(human.address, human.address)).to.be.revertedWithCustomError(z, "BadSeats");
    await expect(z.connect(outsider).createMatch(human.address, ai.address)).to.be.revertedWithCustomError(z, "NotRelayer");
  });

  it("chests are uniform-ish over the 32 cards and fill the winner's collection", async function () {
    const N = 48;
    const seen: number[] = [];
    const rolls: number[] = [];
    for (let i = 0; i < N; i++) {
      const id = await create();
      // Settling straight from the deck phase is refused: chests need a dealt match.
      if (i === 0) await expect(z.connect(relayer).settle(id, 0, 0, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "BadPhase");
      await submitDeck(id, 1, AI_DECKS[i % 3]);
      await submitDeck(id, 0, STARTER_DECK);
      await oneWave(id);
      await settleWin(id, 3);
      const [card, roll] = await z.chestHandles(id);
      const r = await fhevm.publicDecrypt([card, roll]);
      await (await z.publishChest(id, r.abiEncodedClearValues, r.decryptionProof)).wait();
      seen.push(Number(r.clearValues[card as never]));
      rolls.push(Number(r.clearValues[roll as never]));
    }
    expect(Math.max(...seen)).to.be.lessThan(ROSTER_SIZE);
    expect(Math.max(...rolls)).to.be.lessThan(64);
    expect(new Set(seen).size).to.be.greaterThan(18); // 48 uniform draws over 32 hit ~25 distinct cards
    const counts = Array(32).fill(0);
    for (const c of seen) counts[c]++;
    expect(Math.max(...counts)).to.be.lessThan(9);
    const owned = (await z.ownedOf(human.address)).map(Number);
    expect(owned).to.deep.equal(counts);
    expect((await z.statsOf(human.address)).map(Number)).to.deep.equal([N, N]);
  });

  // ------------------------------------------------------------------ v2

  const sorted = (a: number[]) => [...a].sort((x, y) => x - y);
  const CoachT = { Coach: [{ name: "matchId", type: "uint256" }, { name: "seat", type: "uint8" }, { name: "coach", type: "address" }, { name: "on", type: "bool" }, { name: "deadline", type: "uint64" }] };
  const DailyT = { Daily: [{ name: "player", type: "address" }, { name: "day", type: "uint32" }, { name: "deadline", type: "uint64" }] };
  const BuyT = { BuySkin: [{ name: "player", type: "address" }, { name: "skin", type: "uint8" }, { name: "deadline", type: "uint64" }] };
  const today = async () => Math.floor((await ethers.provider.getBlock("latest"))!.timestamp / 86400) + 0;
  const balanceOf = async (who: HardhatEthersSigner) => {
    const h = await gems.confidentialBalanceOf(who.address);
    return h === ethers.ZeroHash ? 0 : Number(await fhevm.userDecryptEuint(FhevmType.euint64, h, gemsAddress, who));
  };
  async function daily(who: HardhatEthersSigner) {
    // The claim must land on the current UTC day: mine (applies any pending time jump), then read the clock.
    await ethers.provider.send("evm_mine", []);
    const day = Math.floor(((await ethers.provider.getBlock("latest"))!.timestamp + 1) / 86400);
    const dl = await deadline();
    const sig = await who.signTypedData(domain(), DailyT, { player: who.address, day, deadline: dl });
    const rc = (await (await z.connect(relayer).claimDaily(who.address, day, dl, sig)).wait())!;
    note("claimDaily (+ ERC-7984 mint)", rc.gasUsed);
    return rc;
  }
  async function buyRc(who: HardhatEthersSigner, skin: number) {
    const dl = await deadline();
    const sig = await who.signTypedData(domain(), BuyT, { player: who.address, skin, deadline: dl });
    return (await z.connect(relayer).buySkin(who.address, skin, dl, sig)).wait();
  }
  async function buy(who: HardhatEthersSigner, skin: number) {
    const dl = await deadline();
    const sig = await who.signTypedData(domain(), BuyT, { player: who.address, skin, deadline: dl });
    const rc = (await (await z.connect(relayer).buySkin(who.address, skin, dl, sig)).wait())!;
    note("buySkin (+ encrypted burn)", rc.gasUsed);
    const h = (await z.skinsOf(who.address))[skin - 1];
    return await fhevm.userDecryptEbool(h, address, who);
  }

  it("deck integrity: a deck with any duplicate is replaced by the starter deck under FHE", async function () {
    const starter = sorted(STARTER_DECK);
    expect(sorted([...(await (async () => { const id = await ready([12, 12, 12, 12, 12, 12, 12, 12]); const s = await state(id, 0); return [...s.hand, ...s.queue]; })())])).to.deep.equal(starter);
    // One duplicate pair hidden among distinct cards also trips it; so does a clamp to 0 that collides with card 0.
    for (const deck of [[3, 4, 5, 6, 7, 8, 9, 3], [0, 40, 2, 3, 4, 5, 6, 7]]) {
      const id = await ready(deck);
      const s = await state(id, 0);
      expect(sorted([...s.hand, ...s.queue])).to.deep.equal(starter);
    }
    // A clean deck is dealt as submitted.
    const clean = [20, 21, 22, 23, 24, 25, 26, 27];
    const id = await ready(clean);
    const s = await state(id, 0);
    expect(sorted([...s.hand, ...s.queue])).to.deep.equal(clean);
  });

  it("coach consent: the coach reads the hand only after the seat opts in, and stops getting new cards when it opts out", async function () {
    const id = await ready();
    const [coach] = [outsider];
    const [hand0, next0] = await z.handOf(id, 0);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, hand0[0], address, coach)).to.be.rejected;
    const set = async (on: boolean, signer = human) => {
      const dl = await deadline();
      const sig = await signer.signTypedData(domain(), CoachT, { matchId: id, seat: 0, coach: coach.address, on, deadline: dl });
      return z.connect(relayer).setCoach(id, 0, coach.address, on, dl, sig);
    };
    await expect(set(true, outsider)).to.be.revertedWithCustomError(z, "BadSig");
    note("setCoach", (await (await set(true)).wait())!.gasUsed);
    expect(await z.coachOf(id, 0)).to.equal(coach.address);
    // Opted in, but the opponent hasn't locked its plays yet: the coach can't read the hand (so it can't help the
    // opponent either).
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, hand0[0], address, coach)).to.be.rejected;
    await seal(id, 0, 1, play(4, 0), play(4, 0));
    const s0 = await state(id, 0);
    for (let k = 0; k < 4; k++) expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, hand0[k], address, coach))).to.equal(s0.hand[k]);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, next0, address, coach))).to.equal(s0.queue[0]);
    // The opponent can never coach-read seat 0; naming the opponent as coach is refused.
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, hand0[0], address, ai)).to.be.rejected;
    {
      const dl = await deadline();
      const sig = await human.signTypedData(domain(), CoachT, { matchId: id, seat: 0, coach: ai.address, on: true, deadline: dl });
      await expect(z.connect(relayer).setCoach(id, 0, ai.address, true, dl, sig)).to.be.revertedWithCustomError(z, "BadSeats");
    }
    // One coach can't serve both seats: it would carry seat 0's hand into its tips for seat 1.
    {
      const dl = await deadline();
      const sig = await ai.signTypedData(domain(), CoachT, { matchId: id, seat: 1, coach: coach.address, on: true, deadline: dl });
      await expect(z.connect(relayer).setCoach(id, 1, coach.address, true, dl, sig)).to.be.revertedWithCustomError(z, "BadSeats");
    }
    // After a refill the new card is granted too, again only once the opponent has sealed the new wave.
    await seal(id, 0, 0, play(2, 1), play(4, 0));
    await publishWave(id, 0);
    const [hand1, next1] = await z.handOf(id, 0);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, hand1[2], address, coach)).to.be.rejected;
    await seal(id, 1, 1, play(4, 0), play(4, 0));
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, hand1[2], address, coach))).to.equal(s0.queue[0]);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, next1, address, coach))).to.equal(s0.queue[1]);
    // The coach never sees the AI seat's hand.
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, (await z.handOf(id, 1))[0][0], address, coach)).to.be.rejected;
    // Opt out: the next refill is not granted.
    await (await set(false)).wait();
    await seal(id, 1, 0, play(0, 1), play(4, 0));
    await publishWave(id, 1);
    await seal(id, 2, 1, play(4, 0), play(4, 0));
    const [hand2, next2] = await z.handOf(id, 0);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, hand2[0], address, coach)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, next2, address, coach)).to.be.rejected;
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, hand2[0], address, human))).to.equal((await state(id, 0)).hand[0]);
  });

  it("Gems (ERC-7984): the winner gets an FHE-random 50..81 reward that only they can read", async function () {
    expect(await gems.name()).to.equal("Mempire Gems");
    expect(await gems.symbol()).to.equal("GEM");
    expect(await gems.decimals()).to.equal(0);
    await expect(gems.connect(relayer).mint(human.address, ethers.ZeroHash)).to.be.revertedWithCustomError(gems, "NotArena");
    await expect(z.connect(relayer).setGems(gemsAddress)).to.be.revertedWithCustomError(z, "AlreadySet");
    const amounts: number[] = [];
    for (let i = 0; i < 4; i++) {
      const id = await ready();
      const before = await balanceOf(human);
      await oneWave(id);
      await settleWin(id);
      const r = Number(await fhevm.userDecryptEuint(FhevmType.euint64, await z.rewardOf(id), gemsAddress, human));
      expect(r).to.be.within(50, 81);
      expect(await balanceOf(human)).to.equal(before + r);
      amounts.push(r);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, await z.rewardOf(id), gemsAddress, relayer)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, await gems.confidentialBalanceOf(human.address), gemsAddress, ai)).to.be.rejected;
    }
    expect(new Set(amounts).size).to.be.greaterThan(1);
    // A real confidential transfer between players (encrypted amount, input bound to the sender).
    const enc = await fhevm.createEncryptedInput(gemsAddress, human.address).add64(7).encrypt();
    const bal = await balanceOf(human);
    const rc = (await (await gems.connect(human)["confidentialTransfer(address,bytes32,bytes)"](outsider.address, enc.handles[0], enc.inputProof)).wait())!;
    note("GEM confidentialTransfer", rc.gasUsed);
    expect(await balanceOf(human)).to.equal(bal - 7);
    expect(await balanceOf(outsider)).to.equal(7);
  });

  it("result review: the loser disputes a wrong result and nothing is paid; unanswered results finalise after the window", async function () {
    // A dispute: the human (proposed loser) replayed and got another hash.
    const id = await ready();
    await oneWave(id);
    await (await z.connect(relayer).settle(id, 1, 0, 1, ethers.id("relayer says AI won"))).wait();
    await expect(z.connect(ai).dispute(id, 1, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "NotLoser");
    await expect(z.connect(outsider).dispute(id, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "NotSeat");
    const rc = (await (await z.connect(human).dispute(id, 0, ethers.id("my replay"))).wait())!;
    note("dispute", rc.gasUsed);
    const m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Over);
    expect(m.disputed).to.equal(true);
    expect((await z.statsOf(ai.address)).map(Number)).to.deep.equal([0, 0]); // no win counted
    expect(await z.rewardOf(id)).to.equal(ethers.ZeroHash); // no Gems minted
    await expect(z.connect(human).accept(id, 0)).to.be.revertedWithCustomError(z, "BadPhase");
    // Nobody answers: anyone finalises after REVIEW_WINDOW.
    const id2 = await ready();
    await oneWave(id2);
    await (await z.connect(relayer).settle(id2, 1, 0, 1, ethers.ZeroHash)).wait();
    await ethers.provider.send("evm_increaseTime", [9 * 60]);
    await ethers.provider.send("evm_mine", []);
    await expect(z.connect(outsider).finalize(id2)).to.be.revertedWithCustomError(z, "TooEarly");
    await ethers.provider.send("evm_increaseTime", [61]);
    note("finalize (window passed)", (await (await z.connect(outsider).finalize(id2)).wait())!.gasUsed);
    expect((await z.getMatch(id2)).phase).to.equal(Phase.Chest);
    expect((await z.statsOf(ai.address)).map(Number)).to.deep.equal([1, 1]);
    await expect(z.connect(human).dispute(id2, 0, ethers.ZeroHash)).to.be.revertedWithCustomError(z, "BadPhase");
  });

  it("stuck matches: anyone can void a match whose deck never came, or that the relayer never settled", async function () {
    const id = await create();
    await submitDeck(id, 1, AI_DECKS[0]); // the friend never sends a deck
    await expect(z.connect(outsider).voidMatch(id)).to.be.revertedWithCustomError(z, "TooEarly");
    await ethers.provider.send("evm_increaseTime", [10 * 60 + 1]);
    await (await z.connect(outsider).voidMatch(id)).wait();
    let m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Over);
    expect(m.voided).to.equal(true);
    await expect(z.connect(human).submitDeck(...(await deckArgs(id, 0, STARTER_DECK, human)))).to.be.revertedWithCustomError(z, "BadPhase");
    // Live waves are never voidable (closeWave handles them); a finished last wave the relayer sits on is.
    const id2 = await ready();
    await expect(z.connect(outsider).voidMatch(id2)).to.be.revertedWithCustomError(z, "BadPhase");
    for (let w = 0; w < 4; w++) await oneWaveAt(id2, w);
    await expect(z.connect(outsider).voidMatch(id2)).to.be.revertedWithCustomError(z, "TooEarly");
    await ethers.provider.send("evm_increaseTime", [3600 + 1]);
    await (await z.connect(outsider).voidMatch(id2)).wait();
    m = await z.getMatch(id2);
    expect([Number(m.phase), m.voided]).to.deep.equal([Phase.Over, true]);
    expect((await z.statsOf(human.address)).map(Number)).to.deep.equal([0, 0]);
  });

  it("HCU budget: every FHE transaction stays inside the coprocessor's per-transaction limits", async function () {
    // Zama's limits per transaction: 20,000,000 HCU in total and 5,000,000 HCU of sequential depth.
    const MAX = 20_000_000;
    const DEPTH = 5_000_000;
    const rows: [string, number, number][] = [];
    const meter = (label: string, rc: Awaited<ReturnType<typeof seal>>) => {
      const h = fhevm.computeTransactionHCU(rc as never);
      rows.push([label, h.globalHCU, h.maxHCUDepth]);
      expect(h.globalHCU, label).to.be.lessThan(MAX);
      expect(h.maxHCUDepth, label).to.be.lessThan(DEPTH);
    };
    const id = await create();
    meter("submitDeck (first seat)", (await (await z.connect(ai).submitDeck(...(await deckArgs(id, 1, AI_DECKS[0], ai)))).wait())!);
    meter("submitDeck (opens wave 0)", (await (await z.connect(human).submitDeck(...(await deckArgs(id, 0, STARTER_DECK, human)))).wait())!);
    const s0 = await state(id, 0);
    const unit = s0.hand.findIndex((c) => !SPELLS.includes(c));
    meter("seal (first seat)", await seal(id, 0, 0, play(unit, 1), play((unit + 1) % 4, 6), 0));
    meter("seal (second, resolves the wave)", await seal(id, 0, 1, play(0, 4), play(1, 2), 1));
    await publishWave(id, 0);
    await (await z.connect(relayer).settle(id, 0, 1, 0, ethers.ZeroHash)).wait();
    meter("accept (Gems mint + chest roll)", (await (await z.connect(ai).accept(id, 1)).wait())!);
    const id2 = await ready();
    await seal(id2, 0, 0, play(0, 1), play(1, 2));
    await ethers.provider.send("evm_increaseTime", [181]);
    meter("closeWave (resolves the wave)", (await (await z.connect(outsider).closeWave(id2)).wait())!);
    meter("claimDaily (Gems mint)", await daily(human));
    meter("buySkin (encrypted burn)", (await buyRc(human, 1))!);
    console.log("\n      HCU per transaction (limit 20,000,000 total / 5,000,000 depth):");
    for (const [k, g, d] of rows) console.log(`        ${k.padEnd(34)} ${String(g).padStart(10)}  depth ${String(d).padStart(9)}`);
  });

  it("daily claims: once per UTC day, streaks grow day after day and reset after a gap", async function () {
    await daily(human);
    expect(await balanceOf(human)).to.equal(10);
    expect(await z.streak(human.address)).to.equal(1);
    await expect(daily(human)).to.be.revertedWithCustomError(z, "BadDay");
    const day = await today();
    const dl = await deadline();
    const sig = await human.signTypedData(domain(), DailyT, { player: human.address, day: day + 1, deadline: dl });
    await expect(z.connect(relayer).claimDaily(human.address, day + 1, dl, sig)).to.be.revertedWithCustomError(z, "BadDay");
    const forged = await outsider.signTypedData(domain(), DailyT, { player: human.address, day, deadline: dl });
    await ethers.provider.send("evm_increaseTime", [86400]);
    await expect(z.connect(relayer).claimDaily(human.address, day + 1, dl + 86400n, forged)).to.be.reverted;
    await daily(human);
    expect(await z.streak(human.address)).to.equal(2);
    expect(await balanceOf(human)).to.equal(10 + 15);
    await ethers.provider.send("evm_increaseTime", [86400]);
    await daily(human);
    expect(await z.streak(human.address)).to.equal(3);
    expect(await balanceOf(human)).to.equal(10 + 15 + 20);
    await ethers.provider.send("evm_increaseTime", [3 * 86400]);
    await daily(human);
    expect(await z.streak(human.address)).to.equal(1);
    expect(await balanceOf(human)).to.equal(10 + 15 + 20 + 10);
  });

  it("skin shop: a short balance buys nothing (no revert, no leak); enough gems buys it; signatures can't be replayed", async function () {
    await daily(human); // 10 gems
    expect(await buy(human, 1)).to.equal(false); // neon costs 60
    expect(await balanceOf(human)).to.equal(10);
    // Win a match: +50..81.
    const id = await ready();
    await oneWave(id);
    await settleWin(id);
    const bal = await balanceOf(human);
    expect(bal).to.be.at.least(60);
    expect(await buy(human, 1)).to.equal(true);
    expect(await balanceOf(human)).to.equal(bal - 60);
    expect(await buy(human, 3)).to.equal(false); // frozen costs 120: nothing burned
    expect(await balanceOf(human)).to.equal(bal - 60);
    // Owning stays true even when a later attempt at the same skin can't be paid for.
    expect(await buy(human, 1)).to.equal(true);
    expect(await balanceOf(human)).to.equal(bal - 60);
    // Bad skin, replayed signature, forged signature.
    const dl = await deadline();
    await expect(z.connect(relayer).buySkin(human.address, 4, dl, await human.signTypedData(domain(), BuyT, { player: human.address, skin: 4, deadline: dl }))).to.be.revertedWithCustomError(z, "BadSkin");
    const sig = await human.signTypedData(domain(), BuyT, { player: human.address, skin: 2, deadline: dl });
    await (await z.connect(relayer).buySkin(human.address, 2, dl, sig)).wait();
    await expect(z.connect(relayer).buySkin(human.address, 2, dl, sig)).to.be.revertedWithCustomError(z, "Used");
    const forged = await outsider.signTypedData(domain(), BuyT, { player: human.address, skin: 3, deadline: dl });
    await expect(z.connect(relayer).buySkin(human.address, 3, dl, forged)).to.be.revertedWithCustomError(z, "BadSig");
    // Nobody else can read the owned flags.
    await expect(fhevm.userDecryptEbool((await z.skinsOf(human.address))[0], address, relayer)).to.be.rejected;
  });
});
