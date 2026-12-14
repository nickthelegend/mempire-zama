import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";

import { AI_DECKS, ROSTER_SIZE, STARTER_DECK, rarityOfRoll } from "../shared/roster";
import type { MempireArena } from "../types";

const Phase = { None: 0, Deck: 1, Sealing: 2, Revealing: 3, Settling: 4, Chest: 5, Over: 6 } as const;
const NONE = 255;
const play = (slot: number, spot: number) => slot | (spot << 3);

/** Test oracle only: the mock debugger reads any handle without the ACL. Never used by the app. */
const peek = async (h: string) => Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h));

describe("MempireArena", function () {
  let z: MempireArena;
  let address: string;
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
  const DeckT = { Deck: [{ name: "matchId", type: "uint256" }, { name: "seat", type: "uint8" }, { name: "cardsHash", type: "bytes32" }, { name: "deadline", type: "uint64" }] };
  const SealT = {
    Seal: [
      { name: "matchId", type: "uint256" },
      { name: "wave", type: "uint8" },
      { name: "seat", type: "uint8" },
      { name: "playA", type: "bytes32" },
      { name: "playB", type: "bytes32" },
      { name: "deadline", type: "uint64" },
    ],
  };
  const deadline = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp + 600);

  async function create() {
    const rc = (await (await z.connect(relayer).createMatch(human.address, ai.address)).wait())!;
    note("createMatch", rc.gasUsed);
    return await z.matchCount();
  }

  /** The browser encrypts its deck bound to the relayer; the seat signs the handles; the relayer submits. */
  async function submitDeck(id: bigint, seat: number, cards: number[], signer = seat === 0 ? human : ai) {
    const input = fhevm.createEncryptedInput(address, relayer.address);
    for (const c of cards) input.add8(c);
    const enc = await input.encrypt();
    const handles = enc.handles.map((h) => ethers.hexlify(h));
    const cardsHash = ethers.keccak256(ethers.concat(handles));
    const dl = await deadline();
    const sig = await signer.signTypedData(domain(), DeckT, { matchId: id, seat, cardsHash, deadline: dl });
    const rc = (await (await z.connect(relayer).submitDeck(id, seat, handles, enc.inputProof, dl, sig)).wait())!;
    note("submitDeck (+ FHE shuffle, deal)", rc.gasUsed);
    return rc;
  }

  async function sealArgs(id: bigint, wave: number, seat: number, a: number, b: number, signer = seat === 0 ? human : ai) {
    const enc = await fhevm.createEncryptedInput(address, relayer.address).add8(a).add8(b).encrypt();
    const pa = ethers.hexlify(enc.handles[0]);
    const pb = ethers.hexlify(enc.handles[1]);
    const dl = await deadline();
    const sig = await signer.signTypedData(domain(), SealT, { matchId: id, wave, seat, playA: pa, playB: pb, deadline: dl });
    return [id, wave, seat, pa, pb, enc.inputProof, dl, sig] as const;
  }

  async function seal(id: bigint, wave: number, seat: number, a: number, b: number) {
    const rc = (await (await z.connect(relayer).seal(...(await sealArgs(id, wave, seat, a, b)))).wait())!;
    return rc;
  }

  async function publishWave(id: bigint, wave: number) {
    const hs = await z.pendingHandles(id);
    const r = await fhevm.publicDecrypt([...hs]);
    const rc = (await (await z.publishWave(id, wave, r.abiEncodedClearValues, r.decryptionProof)).wait())!;
    note("publishWave (KMS proof)", rc.gasUsed);
    return z.waveOf(id, wave);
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

  /** The plaintext model of one play: the same cycle the contract runs under FHE. */
  function model(s: { hand: number[]; queue: number[] }, p: number) {
    const slot = p & 7;
    if (slot >= 4) return NONE;
    const card = s.hand[slot];
    s.hand[slot] = s.queue[0];
    s.queue = [s.queue[1], s.queue[2], s.queue[3], card];
    return card;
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
    const id = await ready([40, 255, 31, 3, 4, 5, 6, 7]);
    const s = await state(id, 0);
    expect([...s.hand, ...s.queue].sort((a, b) => a - b)).to.deep.equal([0, 0, 3, 4, 5, 6, 7, 31]);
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
    expect(Number(spots[0])).to.equal(5);
    // The AI's hand didn't move; the human's slot 2 took the next card.
    expect(await state(id, 1)).to.deep.equal(s1);
    const after = await state(id, 0);
    expect(after.hand[2]).to.equal(s0.queue[0]);
    expect(after.queue).to.deep.equal([s0.queue[1], s0.queue[2], s0.queue[3], s0.hand[2]]);
    const m = await z.getMatch(id);
    expect(m.phase).to.equal(Phase.Sealing);
    expect(m.wave).to.equal(1);
  });

  it("cycles like Clash Royale over several waves, including the same slot played twice", async function () {
    const id = await ready();
    const model0 = await state(id, 0);
    const model1 = await state(id, 1);
    const script: [number, number, number, number][] = [
      [play(0, 1), play(0, 2), play(3, 7), play(1, 0)], // human plays slot 0 twice: the card, then its refill
      [play(1, 3), play(5, 0), play(2, 6), play(2, 6)],
      [play(3, 4), play(2, 4), play(0, 0), play(6, 0)],
      [play(2, 2), play(2, 2), play(3, 3), play(1, 1)],
    ];
    for (let w = 0; w < script.length; w++) {
      const [a0, b0, a1, b1] = script[w];
      const want = [model(model0, a0), model(model0, b0), model(model1, a1), model(model1, b1)];
      await seal(id, w, 0, a0, b0);
      note("seal (2nd, + FHE resolve)", (await seal(id, w, 1, a1, b1)).gasUsed);
      const [cards, spots] = await publishWave(id, w);
      expect(cards.map(Number)).to.deep.equal(want);
      expect(spots.map(Number)).to.deep.equal([a0 >> 3, b0 >> 3, a1 >> 3, b1 >> 3]);
      expect(await state(id, 0)).to.deep.equal(model0);
      expect(await state(id, 1)).to.deep.equal(model1);
    }
    expect((await z.getMatch(id)).phase).to.equal(Phase.Settling);
    // Over 8 plays from slot 0 twice etc., every card that came out was in the deck.
    const all = await Promise.all([0, 1, 2, 3].map((w) => z.waveOf(id, w)));
    for (const [cards] of all) for (const c of cards.slice(0, 2).map(Number)) if (c !== NONE) expect(STARTER_DECK).to.include(c);
  });

  it("rejects seal replays, wrong waves, forged and swapped signatures", async function () {
    const id = await ready();
    const args = await sealArgs(id, 0, 0, play(0, 0), play(4, 0));
    await (await z.connect(relayer).seal(...args)).wait();
    await expect(z.connect(relayer).seal(...args)).to.be.revertedWithCustomError(z, "AlreadySealed");
    await expect(z.connect(relayer).seal(...(await sealArgs(id, 1, 1, 0, 0)))).to.be.revertedWithCustomError(z, "BadWave");
    // An outsider signs for the AI seat.
    await expect(z.connect(relayer).seal(...(await sealArgs(id, 0, 1, 0, 0, outsider)))).to.be.revertedWithCustomError(z, "BadSig");
    // The relayer swaps in its own ciphertexts under the AI's signature.
    const good = await sealArgs(id, 0, 1, play(0, 0), play(1, 0));
    const swap = await sealArgs(id, 0, 1, play(2, 0), play(3, 0));
    await expect(z.connect(relayer).seal(good[0], good[1], good[2], swap[3], swap[4], swap[5], good[6], good[7])).to.be.revertedWithCustomError(z, "BadSig");
    // An expired signature.
    const old = await sealArgs(id, 0, 1, 0, 0);
    await ethers.provider.send("evm_increaseTime", [601]);
    await expect(z.connect(relayer).seal(...old)).to.be.revertedWithCustomError(z, "Expired");
    // A deck can't be submitted twice or after dealing.
    await expect(submitDeck(id, 0, STARTER_DECK)).to.be.revertedWithCustomError(z, "BadPhase");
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
    const rc = (await (await z.connect(relayer).settle(id, 0, 1, 0, hash)).wait())!;
    note("settle (+ FHE chest roll)", rc.gasUsed);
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

  it("a draw settles with no chest; an early king kill can settle mid-match", async function () {
    const id = await ready();
    await (await z.connect(relayer).settle(id, 2, 0, 0, ethers.ZeroHash)).wait();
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
      await (await z.connect(relayer).settle(id, 0, 3, 0, ethers.ZeroHash)).wait();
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
});
