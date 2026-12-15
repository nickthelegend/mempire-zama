import { forgetMatch } from "../lib/history";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Hex, LocalAccount } from "viem";
import { Btn, Card, Ribbon } from "../components/kit.tsx";
import { Confetti } from "../components/Confetti.tsx";
import { CardSheet } from "../components/CardSheet.tsx";
import { rememberMatch } from "../lib/history.ts";
import { applyEquippedSkin } from "../lib/gems.ts";
import { EMOTES, type Emote } from "../lib/api.ts";
import { loadProfile, saveProfile } from "../lib/burner.ts";
import { type Match, api } from "../lib/api.ts";
import { handHandles, useBattleArena } from "../lib/arena.ts";
import { loadDeck, player } from "../lib/burner.ts";
import { addrUrl, short, txUrl } from "../lib/config.ts";
import { encryptU8s, readMine, tryRead } from "../lib/fhe.ts";
import { go, loadInfo } from "../lib/hooks.ts";
import { ARCHETYPE_COST, CHEST_RARITY, RARITY_TIER, ROSTER, STARTER_DECK } from "../lib/roster.ts";
import { deadline as mkDeadline, playByte, signCoach } from "../lib/sign.ts";
import { dealtOnChain, sendMove } from "../lib/tx.ts";
import { buzz, music, preloadSfx, sfx, tone } from "../lib/sfx.ts";
import { vfx } from "../three/vfx.ts";
import { createPortal } from "react-dom";
import { MuteButton } from "../App.tsx";
import { ProfileSheet } from "../components/ProfileSheet.tsx";
import { BattleScene, setViewInsets, type SpotRing } from "../three/BattleScene.tsx";
import {
  AMBUSHED_BIT, FP, LANE_NAMES, NONE, seenFrom, NO_TRAP, Replayer, SPELL_SPOT_NAMES, SPOTS, SURGED_BIT, TOTAL_WAVES, UNIT_SPOT_NAMES,
  WAVE_TICKS, crownsOf, finalResult, laneOfSpot, playTick, replay, resultTick, spotToXY,
} from "../sim/index.ts";

/** Revealed waves play back at 2x: a 20 s wave of the engine takes 10 s on screen. */
const PLAY_TPS = 40;
const SITE = "https://mempire-zama.vercel.app";
const SPELL = 5;
type Pick = { slot: number; spot: number };
type Hand = { cards: number[]; next: number; ms: number; wave: number };
type Info = { contract: Hex; relayer: Hex; ai: Hex; coach?: Hex };

/** Names are in world x; seenFrom turns them into this player's left and right. */
/**
 * What a drop spot does, shown on its ring. Units walk their lane to the enemy princess tower (engine pickTargetTower):
 * a bridge drop hits it first, a back drop starts by your own tower and meets anything coming at it. Centre units sit on
 * the x = 9 line, which the engine counts as the right lane (world x), so the tag says which lane they really take.
 */
const UNIT_ROLE = ["DEFEND", "SUPPORT", "ATTACK", "DEFEND", "SUPPORT", "ATTACK", "DEFEND", "ATTACK"] as const;
const UNIT_LANE = ["left", "left", "left", "right", "right", "right", "right", "right"] as const;
const SPELL_TAG = ["left tower", "right tower", "KING", "left bridge", "right bridge", "centre", "left back", "right back"] as const;
function spotTag(arch: number, spot: number, seat: 0 | 1): { label: string; sub?: string } {
  const s = spot % SPOTS;
  if (arch === SPELL) return { label: seenFrom(seat, SPELL_TAG[s]).toUpperCase() };
  // Centre spots walk a side lane in the engine; say so, so "centre … left lane" doesn't read as a bug.
  return { label: UNIT_ROLE[s], sub: s >= 6 ? `centre → ${seenFrom(seat, UNIT_LANE[s])}` : `${seenFrom(seat, UNIT_LANE[s])} lane` };
}
const spotName = (card: number, spot: number, seat: 0 | 1) => seenFrom(seat, (ROSTER[card]?.archetype === SPELL ? SPELL_SPOT_NAMES : UNIT_SPOT_NAMES)[spot % SPOTS]);
const laneName = (lane: number, seat: 0 | 1) => seenFrom(seat, LANE_NAMES[lane]);
const costOf = (card: number) => ARCHETYPE_COST[ROSTER[card].archetype];
/** Your ambush per wave lives only in this browser (and, encrypted, on-chain under your key). */
const trapKey = (id: string) => `mempire.traps.${id}`;
const loadTraps = (id: string): Record<number, number> => {
  try {
    return JSON.parse(sessionStorage.getItem(trapKey(id)) ?? "{}");
  } catch {
    return {};
  }
};
const LANE_LABEL = ["Left", "Right", "Centre"];

/** What a seat signs to read its own coach tips (the relay serves them only to that key: they name cards in the hand). */
const coachMessage = (matchId: string, address: string) => `Mempire: show my coach tips for match ${matchId} (${address.toLowerCase()})`;

function usePoll(id: string, account: LocalAccount) {
  const address = account.address;
  const sigFor = useRef<{ matchId: string; sig: Hex } | null>(null);
  const [match, setMatch] = useState<Match | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kick, setKick] = useState(0);
  const fails = useRef(0);
  const fast = match && ["lobby", "dealing", "revealing", "settling", "review", "chest", "deck"].includes(match.phase);
  useEffect(() => {
    let on = true;
    let t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const mid = sigFor.current?.matchId;
        const m = await api.match(id, address, sigFor.current?.sig);
        if (!on) return;
        if (m.matchId && mid !== m.matchId && m.seats.some((s) => s.address.toLowerCase() === address.toLowerCase())) {
          // A local signature with this player's key, once per match: proves to the relay the tips are being read by their owner.
          sigFor.current = { matchId: m.matchId, sig: await account.signMessage({ message: coachMessage(m.matchId, address) }) };
        }
        setMatch(m);
        fails.current = 0;
        setErr(null);
      } catch (e) {
        if (/Match not found/i.test((e as Error).message)) {
          // Not a blip: the relay has no such battle (an id typo, or one lost before matches were saved). Stop polling.
          forgetMatch(id);
          if (on) setErr("This battle doesn't exist on the relay. Start a new one from Home.");
          return;
        }
        // One blip (Traefik while the relay seals) is normal: only show an error after 3 misses in a row.
        if (on && ++fails.current >= 3) setErr((e as Error).message);
      }
      if (on) t = setTimeout(tick, fast ? 1500 : 2500);
    };
    void tick();
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [id, fast, kick]);
  const retry = () => {
    fails.current = 0;
    setErr(null);
    setKick((k) => k + 1);
  };
  return { match, setMatch, err, retry };
}

export function Battle({ id }: { id: string }) {
  const me = player();
  useState(() => applyEquippedSkin()); // before the arena mounts: textures are painted once per mount
  const { match, setMatch, err: pollErr, retry: pollRetry } = usePoll(id, me);
  const [info, setInfo] = useState<Info | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  useEffect(() => {
    loadInfo().then(setInfo, (e: Error) => setFatal(e.message));
  }, []);
  const seat = match ? match.seats.findIndex((s) => s.address.toLowerCase() === me.address.toLowerCase()) : -1;
  const mySeat = (seat === 1 ? 1 : 0) as 0 | 1;
  const foe = match?.seats[1 - mySeat];

  // ── the arena: replay the revealed waves with the shared engine ───────────────────────────────────────────────────
  const rep = useMemo(() => (match ? new Replayer(match.seed) : null), [match?.seed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState({ tick: 0, crowns: [0, 0] as number[], playing: false });
  const revealed = match?.waves.length ?? 0;
  const over = !!match && (["settling", "review", "chest", "over"].includes(match.phase) || (match.phase === "error" && !!match.result));
  const target = over ? resultTick(revealed) : revealed * WAVE_TICKS;
  useEffect(() => {
    useBattleArena.setState({ perspective: mySeat });
  }, [mySeat]);
  // Opening a battle that had already ended: jump to the final board and the result (Verify has the full replay).
  const firstPhase = useRef<string | null>(null);
  useEffect(() => {
    if (!rep || !match) return;
    const first = firstPhase.current === null;
    if (first) firstPhase.current = match.phase;
    rep.setWaves(match.waves);
    // Opening (or reloading) a battle mid-way: go straight to the current board, so the hand isn't locked while every
    // earlier wave replays. An ended battle jumps to the final board.
    if ((first || firstPhase.current === "over") && rep.state.tick < target) rep.stepTo(target);
    if (useBattleArena.getState().sim !== rep.state) useBattleArena.setState({ sim: rep.state });
  }, [rep, match, target]);
  // A beat before each wave plays (REVEAL!), and a stamp for every crown: the two big moments of a wave.
  const holdUntil = useRef(0);
  const [stamp, setStamp] = useState<{ text: string; tone: "gold" | "red" | "mint"; key: number } | null>(null);
  const showStamp = useCallback((text: string, tone: "gold" | "red" | "mint", ms = 1100) => {
    const key = Date.now();
    setStamp({ text, tone, key });
    setTimeout(() => setStamp((s) => (s?.key === key ? null : s)), ms);
  }, []);
  useEffect(() => {
    if (!rep) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let lastHud = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const s = rep.state;
      if (s.tick < target && s.phase !== "ended" && now >= holdUntil.current) {
        acc += dt * PLAY_TPS;
        const steps = Math.floor(acc);
        acc -= steps;
        if (steps > 0) {
          const towers = s.towers.map((t) => t.hp > 0);
          const units = s.units.length;
          const before = crownsOf(s);
          rep.stepTo(Math.min(target, s.tick + steps));
          if (useBattleArena.getState().sim !== rep.state) useBattleArena.setState({ sim: rep.state });
          if (rep.state.towers.some((t, i) => towers[i] && t.hp <= 0)) {
            sfx("tower", 0.8);
            buzz([40, 30, 80]);
            const after = crownsOf(rep.state);
            vfx.kick(0.5);
            if (after[mySeat] > before[mySeat]) {
              tone("crown", 0.55);
              showStamp("+1 CROWN", "gold", 1300);
            } else if (after[1 - mySeat] > before[1 - mySeat]) showStamp("TOWER LOST", "red", 1300);
          } else if (rep.state.units.length > units) sfx("deploy", 0.35);
        }
      } else acc = 0;
      if (now - lastHud > 180) {
        lastHud = now;
        const st = rep.state;
        setView((v) => {
          const crowns = crownsOf(st);
          const playing = st.tick < target && st.phase !== "ended";
          return v.tick === st.tick && v.playing === playing && v.crowns[0] === crowns[0] && v.crowns[1] === crowns[1] ? v : { tick: st.tick, crowns, playing };
        });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [rep, target, mySeat, showStamp]);
  useEffect(() => {
    preloadSfx();
    music(true);
    return () => music(false);
  }, []);

  // ── seal the deck (once per match) ─────────────────────────────────────────────────────────────────────────────────
  const [deckStep, setDeckStep] = useState<{ step: number; ms?: number; err?: string } | null>(null);
  const sealDeck = useCallback(async () => {
    if (!info || !match) return;
    setDeckStep({ step: 1 });
    try {
      const deck = loadDeck(STARTER_DECK);
      const chainMatch = match.matchId ?? match.id;
      if (await dealtOnChain(info.contract, chainMatch, mySeat)) {
        // Already sent (a reload or another tab): nothing to send again.
        sessionStorage.setItem(`mempire.deck.${match.id}`, "1");
        setDeckStep({ step: 3 });
        return;
      }
      const enc = await encryptU8s(me, info.contract, deck);
      setDeckStep({ step: 2, ms: enc.ms });
      const sent = await sendMove(me, info.contract, "submitDeck", [BigInt(chainMatch), mySeat, enc.handles, enc.proof]);
      const m = await api.deck(match.id, { address: me.address, hash: sent.hash });
      sessionStorage.setItem(`mempire.deck.${match.id}`, "1");
      setMatch(m);
      setDeckStep({ step: 3, ms: enc.ms });
      sfx("chest", 0.5);
    } catch (e) {
      setDeckStep({ step: 0, err: (e as Error).message });
    }
  }, [info, match, me, mySeat, setMatch]);
  useEffect(() => {
    if (match?.phase === "deck" && info && seat >= 0 && !deckStep && !sessionStorage.getItem(`mempire.deck.${match.id}`)) void sealDeck();
  }, [match?.phase, info, seat, deckStep, sealDeck, match?.id]);

  // ── your hand: user-decrypted with your key, nobody else's ─────────────────────────────────────────────────────────
  const [hand, setHand] = useState<Hand | null>(null);
  const [handErr, setHandErr] = useState<string | null>(null);
  const [handTry, setHandTry] = useState(0);
  const handWave = match && ["sealing", "revealing"].includes(match.phase) ? match.wave : null;
  useEffect(() => {
    if (handWave === null || !info || !match || seat < 0) return;
    if (hand && hand.wave === handWave) return;
    if (match.phase !== "sealing") return;
    let on = true;
    setHandErr(null);
    (async () => {
      try {
        // The contract dedupes every deck, so a real hand plus its next card are 5 different cards. A repeat (seen as
        // five card-0s) means the decryption answered before the coprocessor had the new values: read again.
        let r = { values: [] as number[], ms: 0 };
        for (let t = 0; t < 6; t++) {
          const h = await handHandles(info.contract, match.matchId ?? match.id, mySeat);
          r = await readMine(me, info.contract, [...h.hand, h.next]);
          if (new Set(r.values).size === 5 || !on) break;
          await new Promise((ok) => setTimeout(ok, 3000 + t * 2000));
        }
        if (!on) return;
        if (new Set(r.values).size !== 5) throw new Error("Your hand isn't readable yet: the FHE coprocessor is still working");
        setHand({ cards: r.values.slice(0, 4), next: r.values[4], ms: r.ms, wave: handWave });
        sfx("coin", 0.4);
      } catch (e) {
        if (on) setHandErr((e as Error).message);
      }
    })();
    return () => {
      on = false;
    };
  }, [handWave, info, match?.phase, match?.id, seat, mySeat, handTry]); // eslint-disable-line react-hooks/exhaustive-deps

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // ── picks for this wave ────────────────────────────────────────────────────────────────────────────────────────────
  const [picks, setPicks] = useState<Pick[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [sealing, setSealing] = useState<{ ms?: number; err?: string; busy: boolean; step?: "sending" } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [leaveArmed, setLeaveArmed] = useState(false);
  const [trap, setTrap] = useState<number>(NO_TRAP);
  const [traps, setTraps] = useState<Record<number, number>>(() => loadTraps(id));
  useEffect(() => {
    setPicks([]);
    setSel(null);
    setSealing(null);
    setTrap(NO_TRAP);
  }, [match?.wave]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const elixir = useMemo(() => {
    if (!match || match.phase !== "sealing") return 0;
    const s = replay(match.seed, null, match.waves, playTick(match.wave, 0));
    return s.players[mySeat].elixirFP / FP;
  }, [match?.seed, match?.wave, match?.phase, match?.waves.length, mySeat]); // eslint-disable-line react-hooks/exhaustive-deps
  const spent = picks.reduce((a, p) => a + (hand ? costOf(hand.cards[p.slot]) : 0), 0);
  const mySealed = !!match && match.sealed[mySeat];
  const timeUp = !!match?.deadline && now > match.deadline;
  const secsLeft = match?.phase === "sealing" && match.deadline ? Math.max(0, Math.ceil((match.deadline - now) / 1000)) : null;
  // The last ten seconds tick, the last three tick louder (only while you still have a move to make).
  const lastTick = useRef<number | null>(null);
  useEffect(() => {
    if (secsLeft === null || secsLeft > 10 || secsLeft === lastTick.current) return;
    lastTick.current = secsLeft;
    if (secsLeft > 0 && match && !match.sealed[mySeat] && seat >= 0) tone(secsLeft <= 3 ? "tickHot" : "tick", 0.45);
  }, [secsLeft]); // eslint-disable-line react-hooks/exhaustive-deps
  // When this wave's wait began (your seal), for the "usually ~30s" counter.
  const [waitStart, setWaitStart] = useState<number | null>(null);
  useEffect(() => {
    setWaitStart(mySealed ? Date.now() : null);
  }, [mySealed, match?.wave]);
  const canPick = !!match && match.phase === "sealing" && !mySealed && !!hand && hand.wave === match.wave && !view.playing && !sealing?.busy && !timeUp;

  const [shake, setShake] = useState<number | null>(null);
  function choose(slot: number) {
    if (!canPick || !hand) return;
    if (picks.some((p) => p.slot === slot)) {
      setPicks((ps) => ps.filter((p) => p.slot !== slot));
      return;
    }
    if (picks.length >= 2) return setToast("Two drops per wave. Tap a picked card to take it back.");
    if (spent + costOf(hand.cards[slot]) > Math.floor(elixir + 0.2)) {
      sfx("error", 0.4);
      setShake(slot);
      setTimeout(() => setShake(null), 420);
      return setToast(`Not enough elixir: ${costOf(hand.cards[slot])} needed, ${Math.max(0, Math.floor(elixir) - spent)} left`);
    }
    sfx("click", 0.4);
    setSel(slot === sel ? null : slot);
  }
  function place(xFp: number, yFp: number) {
    if (sel === null || !hand) return;
    const arch = ROSTER[hand.cards[sel]].archetype;
    let best = 0;
    let bestD = Infinity;
    for (let s = 0; s < SPOTS; s++) {
      const p = spotToXY(mySeat, arch, s);
      const d = (p.x - xFp) ** 2 + (p.y - yFp) ** 2;
      if (d < bestD) [best, bestD] = [s, d];
    }
    setPicks((ps) => [...ps, { slot: sel, spot: best }]);
    setSel(null);
    sfx("deploy", 0.5);
    buzz(12);
  }
  async function seal() {
    if (!info || !match || !canPick) return;
    setSealing({ busy: true });
    try {
      const a = picks[0] ? playByte(picks[0].slot, picks[0].spot) : playByte(null, 0);
      const b = picks[1] ? playByte(picks[1].slot, picks[1].spot) : playByte(null, 0);
      // Two drops and an ambush lane, encrypted together in the browser bound to YOUR address (one input proof, three
      // ciphertexts), then sent from your own key: nobody else can carry or replay them.
      const enc = await encryptU8s(me, info.contract, [a, b, trap]);
      setSealing({ busy: true, ms: enc.ms, step: "sending" });
      const sent = await sendMove(me, info.contract, "seal", [BigInt(match.matchId ?? match.id), match.wave, mySeat, [enc.handles[0], enc.handles[1], enc.handles[2]], enc.proof]);
      const m = await api.seal(match.id, { address: me.address, hash: sent.hash }).catch(() => ({ ...match, sealed: (match.sealed.map((v, i) => (i === mySeat ? true : v)) as [boolean, boolean]) }));
      const nextTraps = { ...traps, [match.wave]: trap };
      setTraps(nextTraps);
      sessionStorage.setItem(trapKey(id), JSON.stringify(nextTraps));
      setMatch(m);
      setSealing({ busy: false, ms: enc.ms });
      if (tut) endTut();
      sfx("chest", 0.6);
      buzz([20, 40, 20]);
    } catch (e) {
      setSealing({ busy: false, err: (e as Error).message });
    }
  }

  // ── rings on the field: legal spots for the selected card, and your picks ────────────────────────────────────────
  const spots: SpotRing[] = useMemo(() => {
    const out: SpotRing[] = [];
    if (!hand) return out;
    if (sel === null && canPick && picks.length < 2) {
      // Before a card is picked, show where cards can go (faint), so the board says "drop here" on its own.
      for (let s = 0; s < SPOTS; s++) {
        if (picks.some((pk) => pk.spot === s && ROSTER[hand.cards[pk.slot]].archetype !== SPELL)) continue;
        const p = spotToXY(mySeat, 0, s);
        out.push({ x: p.x / FP, z: p.y / FP, color: "#7cffb2", dim: true });
      }
    }
    if (sel !== null) {
      const arch = ROSTER[hand.cards[sel]].archetype;
      for (let s = 0; s < SPOTS; s++) {
        const p = spotToXY(mySeat, arch, s);
        const color = arch === SPELL ? "#ff5c7a" : UNIT_ROLE[s] === "ATTACK" ? "#ffb347" : UNIT_ROLE[s] === "DEFEND" ? "#6ecbff" : "#7cffb2";
        out.push({ x: p.x / FP, z: p.y / FP, color, ...spotTag(arch, s, mySeat) });
      }
    }
    for (const pk of picks) {
      const p = spotToXY(mySeat, ROSTER[hand.cards[pk.slot]].archetype, pk.spot);
      out.push({ x: p.x / FP, z: p.y / FP, color: "#f7c948", strong: true });
    }
    // Your ambush: the enemy's drop spots in that lane glow red (only on your screen).
    const t = match?.sealed[mySeat] ? traps[match.wave] ?? NO_TRAP : trap;
    if (t < 3 && match?.phase === "sealing") {
      for (let s = 0; s < SPOTS; s++) {
        if (laneOfSpot(s) !== t) continue;
        const p = spotToXY((1 - mySeat) as 0 | 1, 0, s);
        out.push({ x: p.x / FP, z: p.y / FP, color: "#ff3b5c" });
      }
    }
    return out;
  }, [hand, sel, picks, mySeat, trap, traps, canPick, match?.wave, match?.phase, match?.sealed]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── the reveal card strip when a new wave lands ──────────────────────────────────────────────────────────────────
  const [strip, setStrip] = useState<number | null>(null);
  const prevRevealed = useRef<number | null>(null);
  useEffect(() => {
    if (!match) return;
    if (prevRevealed.current !== null && revealed > prevRevealed.current) {
      setStrip(revealed - 1);
      holdUntil.current = performance.now() + 1100;
      tone("reveal", 0.5);
      showStamp(`WAVE ${revealed} REVEALED`, "mint", 1100);
    }
    prevRevealed.current = revealed;
  }, [revealed, match]);
  // its own timer, keyed on the strip only: polling re-renders must not keep cancelling it (the strip used to stay up
  // for the whole wave and hide the fight)
  useEffect(() => {
    if (strip === null) return;
    const t = setTimeout(() => setStrip(null), 3800);
    return () => clearTimeout(t);
  }, [strip]);

  // ── peek test: ask the KMS for the enemy's hand with your key ───────────────────────────────────────────────────
  const [peek, setPeek] = useState<{ busy: boolean; text?: string; ok?: boolean } | null>(null);
  async function tryPeek() {
    if (!info || !match) return;
    setPeek({ busy: true });
    try {
      const h = await handHandles(info.contract, match.matchId ?? match.id, 1 - mySeat);
      const r = await tryRead(me, info.contract, h.hand[0]);
      const refusal = !r.ok && /not.?entitled|acl|not.?allowed|unauthori|forbidden|permission|denied|40[13]/i.test(`${r.code} ${r.message}`);
      setPeek(
        r.ok
          ? { busy: false, ok: true, text: `The KMS answered ${r.value}. That would be a bug.` }
          : refusal
            ? { busy: false, ok: false, text: `Refused by the Zama KMS in ${r.ms} ms: ${r.code}. Their hand is granted to their key only.` }
            : { busy: false, ok: false, text: `Couldn't reach the Zama KMS (${r.code}): ${r.message.slice(0, 120)}. Try again.` },
      );
      sfx(r.ok ? "reward" : "error", 0.5);
      setTimeout(() => document.querySelector(".peekbox > p:last-child")?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60);
    } catch (e) {
      setPeek({ busy: false, ok: false, text: (e as Error).message });
    }
  }

  const [receipts, setReceipts] = useState(false);
  const [info2, setInfo2] = useState<number | null>(null);
  // emotes: show each new one for a few seconds
  const seenEmotes = useRef<number | null>(null);
  const [bubbles, setBubbles] = useState<{ seat: 0 | 1; emote: Emote; key: number }[]>([]);
  useEffect(() => {
    const list = match?.emotes ?? [];
    if (seenEmotes.current === null) {
      seenEmotes.current = list.length;
      return;
    }
    const fresh = list.slice(seenEmotes.current);
    seenEmotes.current = list.length;
    if (!fresh.length) return;
    const add = fresh.map((e, i) => ({ seat: e.seat, emote: e.emote, key: e.at + i }));
    setBubbles((b) => [...b, ...add]);
    if (add.some((e) => e.seat !== mySeat)) sfx("coin", 0.4);
    const t = setTimeout(() => setBubbles((b) => b.filter((x) => !add.includes(x))), 3200);
    return () => clearTimeout(t);
  }, [match?.emotes?.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [emoteBusy, setEmoteBusy] = useState(false);
  async function sendEmote(e: Emote) {
    if (!match || emoteBusy) return;
    setEmoteBusy(true);
    try {
      setMatch(await api.emote(match.id, me.address, e));
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setTimeout(() => setEmoteBusy(false), 1500);
    }
  }
  // the opt-in AI coach: your signature grants the coach key ACL access to your hand, nobody else
  const [coachBusy, setCoachBusy] = useState(false);
  const [coachArmed, setCoachArmed] = useState(false);
  // The secret trap, explained once: the first time a hand is ready to play.
  useEffect(() => {
    if (!hand || match?.phase !== "sealing" || seat < 0) return;
    try {
      if (localStorage.getItem("mempire.trapTip.v1")) return;
      localStorage.setItem("mempire.trapTip.v1", "1");
    } catch {
      return;
    }
    setToast("Secret trap: guess their lane. Units they drop there start weakened, and they never see where you set it.");
  }, [hand, match?.phase, seat]); // eslint-disable-line react-hooks/exhaustive-deps
  async function toggleCoach() {
    if (!match || !info) return;
    const coach = match.coachAddress ?? info.coach;
    if (!coach) return setToast("Setup required: the relay has no coach key yet.");
    // Informed consent first: say who reads the hand before the signature grants it.
    if (!match.coachOn && !coachArmed) {
      setCoachArmed(true);
      setTimeout(() => setCoachArmed(false), 8000);
      return setToast("The coach gets your hand each wave once your opponent has sealed, and sends it to Claude Haiku (Anthropic) to word a tip. Only you see the tip. Tap again to turn it on.");
    }
    setCoachArmed(false);
    setCoachBusy(true);
    try {
      const on = !match.coachOn;
      const d = mkDeadline();
      const sig = await signCoach(me, info.contract, BigInt(match.matchId ?? match.id), mySeat, coach, on, d);
      setMatch(await api.coach(match.id, { address: me.address, on, deadline: d.toString(), sig }));
      sfx(on ? "reward" : "click", 0.5);
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setCoachBusy(false);
    }
  }
  function applyCoach() {
    if (!match?.coach || !hand) return;
    const plays = match.coach.plays.filter((p) => p.slot >= 0 && p.slot < 4).slice(0, 2);
    const cost = plays.reduce((a, p) => a + costOf(hand.cards[p.slot]), 0);
    if (cost > Math.floor(elixir + 0.2)) return setToast("The coach's plan costs more elixir than you have now.");
    setPicks(plays.map((p) => ({ slot: p.slot, spot: p.spot % SPOTS })));
    setSel(null);
    sfx("deploy", 0.5);
  }
  const [joinName, setJoinName] = useState(loadProfile().name);
  const [joining, setJoining] = useState(false);
  async function join() {
    if (!match) return;
    setJoining(true);
    try {
      const n = joinName.trim().slice(0, 18) || `Emperor ${me.address.slice(-4)}`;
      saveProfile({ name: n });
      setMatch(await api.join(match.id, me.address, n));
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setJoining(false);
    }
  }
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const [tut, setTut] = useState(() => {
    try {
      return localStorage.getItem("mempire.tutorial.v1") !== "done";
    } catch {
      return false;
    }
  });
  const endTut = () => {
    setTut(false);
    try {
      localStorage.setItem("mempire.tutorial.v1", "done");
    } catch {
      /* ignore */
    }
  };
  const [vs, setVs] = useState(() => !sessionStorage.getItem(`mempire.vs.${id}`));
  useEffect(() => {
    if (!vs || !match) return;
    sessionStorage.setItem(`mempire.vs.${id}`, "1");
    sfx("reward", 0.5);
    const t = setTimeout(() => setVs(false), 2600);
    return () => clearTimeout(t);
  }, [vs, match?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (match && seat >= 0) rememberMatch({ id: match.id, matchId: match.matchId, foe: match.seats[1 - mySeat]?.name ?? "?", at: Date.now(), result: match.result ? (match.result.winner === 2 ? "draw" : match.result.winner === mySeat ? "win" : "loss") : undefined });
  }, [match?.id, match?.result?.winner, seat]); // eslint-disable-line react-hooks/exhaustive-deps
  const showResult = over && !view.playing;
  useEffect(() => {
    if (!showResult || !match?.result) return;
    const won = match.result.winner === mySeat;
    sfx(won ? "victory" : match.result.winner === 2 ? "reward" : "defeat", 0.7);
    music(false);
  }, [showResult]); // eslint-disable-line react-hooks/exhaustive-deps

  const [emoOpen, setEmoOpen] = useState(false);
  // ── layout: the arena is full screen; report how much of it the HUD and the dock cover ──────────────────────────
  const battleRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLElement>(null);
  const trayRef = useRef<HTMLElement>(null);
  const inBattle = !!match && match.phase !== "lobby";
  useEffect(() => {
    const root = battleRef.current;
    const hud = hudRef.current;
    const tray = trayRef.current;
    if (!root || !hud || !tray) return;
    const measure = () => {
      const r = root.getBoundingClientRect();
      if (!r.height) return;
      const top = Math.max(0, hud.getBoundingClientRect().bottom - r.top);
      const bot = Math.max(0, r.bottom - tray.getBoundingClientRect().top);
      root.style.setProperty("--free-top", `${Math.round(top)}px`);
      root.style.setProperty("--free-bot", `${Math.round(bot)}px`);
      setViewInsets({ top: top / r.height, bottom: bot / r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(hud);
    ro.observe(tray);
    return () => ro.disconnect();
  }, [inBattle]);

  if (fatal) return <Fail text={`Relay offline: ${fatal}`} />;
  if (!match) return pollErr ? <Fail text={pollErr} onRetry={pollRetry} /> : (
    <div className="arena-load">
      <img src="/ui/vs-splash.webp" alt="" />
      <p><span className="spin" /> Opening the arena…</p>
    </div>
  );

  if (match.phase === "lobby") {
    const host = match.seats[0];
    const amHost = host.address.toLowerCase() === me.address.toLowerCase();
    const link = `${window.location.origin}${window.location.pathname}#/m/${match.id}`;
    return (
      <div className="lobby">
        <button className="round" onClick={() => go("/")} aria-label="Leave">✕</button>
        <img className="lobbyart" src="/ui/item-vs.webp" alt="" />
        <b className="display" style={{ fontSize: 30 }}>Friend battle {match.id}</b>
        {amHost ? (
          <>
            <p className="dim">Send this link to a friend.</p>
            <div className="sharebox"><span className="mono">{link}</span></div>
            <div className="row" style={{ width: "100%" }}>
              <Btn label="COPY LINK" tone="blue" onClick={() => { navigator.clipboard.writeText(link).then(() => setToast("Link copied"), () => setToast(`Copy this link: ${link}`)); }} />
              {typeof navigator.share === "function" ? <Btn label="SHARE" onClick={() => void navigator.share({ title: "Mempire battle", text: `Battle me in Mempire: sealed decks on Zama FHE`, url: link }).catch(() => {})} /> : null}
            </div>
            <p className="waiting"><span className="spin" /> Waiting for a challenger…</p>
          </>
        ) : (
          <>
            <p className="dim"><b style={{ color: "#fff" }}>{host.name}</b> challenged you. Neither of you can see the other’s hand.</p>
            <label className="namefield" style={{ width: "100%" }}>
              <span className="dim small">Your name</span>
              <input value={joinName} onChange={(e) => setJoinName(e.target.value)} maxLength={18} placeholder="Emperor" />
            </label>
            <Btn label="ACCEPT BATTLE" size="lg" icon="/ui/play.webp" busy={joining} onClick={join} />
          </>
        )}
        {toast ? <p className="note">{toast}</p> : null}
      </div>
    );
  }
  const spectator = seat < 0;

  const waveNo = Math.min(match.wave, TOTAL_WAVES) + 1;
  const shownWave = Math.min(Math.floor(view.tick / WAVE_TICKS), 4);
  const taunt = [...match.taunts].reverse().find((t) => t.wave <= match.wave);
  const handReady = !!hand && hand.wave === match.wave;
  const phaseLabel = view.playing
    ? "In play · 2×"
    : match.phase === "deck" ? "Decks"
    : match.phase === "dealing" ? "FHE shuffle"
    : match.phase === "sealing" ? (spectator ? (match.sealed[0] && match.sealed[1] ? "Both sealed" : "Players choosing") : mySealed ? (match.sealed[1 - mySeat] ? "Both sealed" : "Their move") : handReady ? "Your move" : "Dealing hand")
    : match.phase === "revealing" ? "Revealing"
    : match.phase === "settling" ? "Settling"
    : match.phase === "review" ? "Review"
    : match.phase === "chest" ? "Chest"
    : match.phase === "error" ? "Error" : "Battle over";

  return (
    <div className={`battle ${showResult && match.result ? "showresult" : ""}`} ref={battleRef}>
      {/* The arena fills the screen; the HUD and the hand float over it, and the camera
          frames the board in the space between them (measured, see the effect above). */}
      <div className="field">
        <BattleScene perspective={mySeat} placing={sel !== null} marker={null} onPlace={place} spots={spots} />
        {view.playing ? <div className="playbar"><i style={{ width: `${((view.tick % WAVE_TICKS) / WAVE_TICKS) * 100}%` }} /></div> : null}
        {taunt && strip === null && !["settling", "review", "chest", "over"].includes(match.phase) ? <p className="bubble" key={taunt.text}>{taunt.text}</p> : null}
        {sel !== null && hand && !tut ? (
          <div className="hint">{ROSTER[hand.cards[sel]].archetype === SPELL ? <>Pick the tower <b>${ROSTER[hand.cards[sel]].ticker}</b> hits</> : <>Drop <b>${ROSTER[hand.cards[sel]].ticker}</b>: it walks its lane</>}</div>
        ) : sel === null && canPick && picks.length === 0 && match.wave === 0 && !tut ? (
          <div className="hint">Pick a card: <b>bridge</b> attacks, <b>back</b> defends</div>
        ) : null}
        {strip !== null && match.waves[strip] ? <RevealStrip wave={match.waves[strip]} index={strip} mySeat={mySeat} foe={foe?.name ?? "Them"} myTrap={traps[strip]} /> : null}
        {!view.playing && !spectator && ((match.phase === "sealing" && mySealed) || match.phase === "revealing") ? (
          <div className="fhesteps" role="status">
            <span className="done">✓ You sealed</span>
            <span className={match.sealed[1 - mySeat] || match.phase === "revealing" ? "done" : "now"}>{match.sealed[1 - mySeat] || match.phase === "revealing" ? "✓" : <i className="spin" />} {foe?.bot ? "AI" : foe?.name ?? "Them"} sealed</span>
            <span className={match.phase === "revealing" ? "now" : ""}>{match.phase === "revealing" ? <i className="spin" /> : "·"} FHE resolve + KMS reveal</span>
            {waitStart ? <small>{Math.max(0, Math.round((now - waitStart) / 1000))}s · usually ~30s</small> : null}
          </div>
        ) : null}
        {toast ? <div className="btoast" role="status">{toast}</div> : null}
        {stamp ? <div className={`bstamp ${stamp.tone}`} key={stamp.key} aria-live="polite">{stamp.text}</div> : null}
        {bubbles.map((b) => (
          <img key={b.key} className={`emobubble ${b.seat === mySeat ? "mine" : "theirs"}`} src={`/ui/${b.emote}.webp`} alt={b.emote} />
        ))}
        {tut && canPick ? (
          <div className={`coachmark ${sel !== null ? "low" : ""}`} role="note">
            <img src="/ui/wave.webp" alt="" />
            <p>
              {sel !== null
                ? "Bridge = hits their tower first. Back = guards yours."
                : picks.length === 0
                  ? "Your secret hand. Tap a card."
                  : picks.length === 1
                    ? "Add one more, or SEAL."
                    : "Ready. Hit SEAL!"}
            </p>
            <button className="linkbtn" onClick={endTut}>skip</button>
          </div>
        ) : null}
        {match.coachOn && match.coach && match.coach.wave === match.wave && !mySealed && sel === null ? (
          <div className="coachcard">
            <img src="/ui/cheer.webp" alt="" />
            <p><b>Coach:</b> {match.coach.text}</p>
            <Btn label="USE" tone="green" size="sm" style={{ width: 64 }} disabled={!canPick} onClick={applyCoach} />
          </div>
        ) : null}
        {!spectator && !over && match.phase !== "deck" ? (
          <div className="sidebtns left">
            {emoOpen ? (
              <div className="emopop" role="group" aria-label="Emotes">
                {EMOTES.map((e) => (
                  <button key={e} onClick={() => { void sendEmote(e); setEmoOpen(false); }} disabled={emoteBusy} aria-label={`Send ${e}`}><img src={`/ui/${e}.webp`} alt="" /></button>
                ))}
              </div>
            ) : null}
            <button className="fab" onClick={() => setEmoOpen((o) => !o)} aria-label="Emotes" aria-expanded={emoOpen}><img src={`/ui/${EMOTES[0]}.webp`} alt="" /></button>
          </div>
        ) : null}
        <div className="sidebtns right">
          {foe?.bot && !spectator && !over ? (
            <button className={`fab ${match.coachOn ? "on" : ""}`} onClick={toggleCoach} disabled={coachBusy} aria-pressed={!!match.coachOn} aria-label={`AI coach ${match.coachOn ? "on" : "off"}`}>
              {coachBusy ? <span className="spin" /> : <img src="/ui/star.webp" alt="" />}
            </button>
          ) : null}
          <button className="fab" onClick={() => setReceipts(true)} aria-label={`On-chain receipts, ${match.txs.length} transactions`}><img src="/ui/blink.webp" alt="" />{match.txs.length && !view.playing ? <small>{match.txs.length}</small> : null}</button>
        </div>
      </div>

      <header className="bhud" ref={hudRef}>
        <button
          className={`round ${leaveArmed ? "armed" : ""}`}
          onClick={() => {
            // Mid-battle, the first tap only warns: the match keeps running on-chain and missed waves play nothing.
            if (over || spectator || leaveArmed || !["deck", "dealing", "sealing", "revealing"].includes(match.phase)) return go("/");
            setLeaveArmed(true);
            setToast("Tap ✕ again to leave. The battle goes on without you: missed waves play nothing.");
            setTimeout(() => setLeaveArmed(false), 2600);
          }}
          aria-label={leaveArmed ? "Tap again to leave the battle" : "Leave the arena"}
        >✕</button>
        <div className="foechip">
          <img className="foeav" src="/ui/wave.webp" alt="" />
          <div>
            <b>{foe?.name ?? "Opponent"}</b>
            <span className={`seal ${match.sealed[1 - mySeat] ? "on" : ""}`}>{match.sealed[1 - mySeat] ? "🔒 sealed" : match.phase === "sealing" ? "thinking…" : " "}</span>
          </div>
        </div>
        <div className="wavepill">
          <b>{match.phase === "deck" || match.phase === "dealing" ? "SETUP" : view.playing ? (shownWave >= TOTAL_WAVES ? "SUDDEN DEATH" : `WAVE ${shownWave + 1}/${TOTAL_WAVES}`) : match.suddenDeath && match.wave >= TOTAL_WAVES ? "SUDDEN DEATH" : `WAVE ${waveNo > TOTAL_WAVES ? TOTAL_WAVES : waveNo}/${TOTAL_WAVES}`}</b>
          <span>{phaseLabel}</span>
        </div>
        <div className="crownpill" aria-label={`Crowns: you ${view.crowns[mySeat]}, them ${view.crowns[1 - mySeat]}`}>
          <b className="blue">{view.crowns[mySeat]}<small>YOU</small></b>
          <img src="/ui/crown.webp" alt="" />
          <b className="red">{view.crowns[1 - mySeat]}<small>{foe?.bot ? "AI" : "THEM"}</small></b>
        </div>
        <MuteButton />
      </header>

      <footer className="tray" ref={trayRef}>
        {match.phase === "deck" || match.phase === "dealing" ? (
          <>
            <DeckSealing step={deckStep} phase={match.phase} onRetry={sealDeck} />
            {match.phase === "deck" && seat >= 0 && match.decked?.[mySeat] && !match.decked?.[1 - mySeat] ? (
              <p className="note small" role="status">
                Waiting for {foe?.name || "your friend"}'s deck{match.deadline ? ` · ${Math.max(0, Math.ceil((match.deadline - now) / 60000))} min before the battle is voided (nothing paid)` : ""}
              </p>
            ) : null}
          </>
        ) : match.voided ? (
          <div className="trayerr">
            <p className="err">This battle was voided on-chain: {match.decked?.[0] && match.decked?.[1] ? "nobody settled it in time" : "a deck never arrived"}. Nothing was paid.</p>
            <Btn label="HOME" tone="blue" size="sm" onClick={() => go("/")} />
          </div>
        ) : match.phase === "error" ? (
          <div className="trayerr">
            <p className="err">{match.error ?? "The relay hit an error."}</p>
            <div className="row">
              <Btn label="TRY AGAIN" tone="blue" size="sm" onClick={pollRetry} />
              <Btn label="HOME" tone="ghost" size="sm" onClick={() => go("/")} />
            </div>
          </div>
        ) : over ? (
          <div className="trayover">
            <span className="dim small">{view.playing ? "Final wave in play…" : "Battle settled on Sepolia"}</span>
          </div>
        ) : (
          <>
            <div className={`handrow ${view.playing || (!handReady && match.phase !== "sealing") ? "waiting" : ""}`} data-wait={view.playing ? "Next hand after this wave" : match.phase === "revealing" ? "Revealing the wave…" : ""}>
              <div className="next">
                <span>NEXT</span>
                <Card id={hand && hand.wave === match.wave ? hand.next : null} cost={false} />
              </div>
              {[0, 1, 2, 3].map((slot) => {
                const card = hand && hand.wave === match.wave ? hand.cards[slot] : null;
                const pk = picks.findIndex((p) => p.slot === slot);
                return (
                  <button key={slot} className={`handcard ${sel === slot ? "lift" : ""} ${pk >= 0 ? "picked" : ""} ${shake === slot ? "short" : ""}`}
                    onPointerDown={() => {
                      longPressed.current = false;
                      if (card === null) return;
                      press.current = setTimeout(() => {
                        longPressed.current = true;
                        setInfo2(card);
                      }, 450);
                    }}
                    onPointerUp={() => press.current && clearTimeout(press.current)}
                    onPointerLeave={() => press.current && clearTimeout(press.current)}
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => (longPressed.current ? undefined : choose(slot))}
                    disabled={card === null} aria-label={card !== null ? `${ROSTER[card].ticker}, costs ${costOf(card)}` : "sealed card"}>
                    <Card id={card} hidden={card === null} />
                    {pk >= 0 && hand ? <span className="pk">{spotName(hand.cards[slot], picks[pk].spot, mySeat)}</span> : null}
                  </button>
                );
              })}
            </div>
            <div className="elixir" aria-label={`Elixir ${Math.floor(elixir)} of 10, ${spent} planned`}>
              <i className="drop">{Math.max(0, Math.floor(elixir) - spent)}</i>
              <div className="cells">
                {Array.from({ length: 10 }, (_, i) => (
                  <span key={i} className={i < Math.floor(elixir) - spent ? "full" : i < Math.floor(elixir) ? "plan" : i < elixir ? "part" : ""} />
                ))}
              </div>
            </div>
            <div className="actrow">
              {/* always laid out (hidden once sealed) so the dock keeps its height and the camera doesn't re-fit */}
              <div className={`ambush ${mySealed || spectator ? "off" : ""}`} role="radiogroup" aria-label="Secret trap on one of their lanes" aria-hidden={mySealed || spectator}>
                <span className="ambush-cap">SECRET TRAP · their lane</span>
                <img className="ambush-ic" src="/ui/ambush.webp" alt="" />
                {(mySeat === 0 ? [1, 2, 0] : [0, 2, 1]).map((l) => (
                  <button key={l} role="radio" aria-checked={trap === l} className={trap === l ? "on" : ""} disabled={!canPick || mySealed}
                    onClick={() => {
                      setTrap(trap === l ? NO_TRAP : l);
                      sfx("click", 0.4);
                      buzz(8);
                    }}>{seenFrom(mySeat, LANE_LABEL[l])}</button>
                ))}
              </div>
              <div className={`sealbox ${!mySealed && secsLeft !== null && secsLeft <= 10 && canPick ? "urgent" : ""}`}>
                {mySealed ? (
                  <div className="sealed-msg"><img src="/ui/stamp.webp" alt="" /> {match.sealed[1 - mySeat] ? "Revealing…" : "Sealed"}</div>
                ) : (
                  <Btn
                    label={picks.length ? `SEAL ${picks.length}` : "PASS"}
                    tone={picks.length ? "gold" : "ghost"}
                    sub={timeUp ? "time's up" : sealing?.step === "sending" ? "sending…" : hand && hand.wave === match.wave ? (secsLeft !== null ? `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, "0")} left` : "hidden from them") : handErr ? "tap to retry" : "dealing…"}
                    busy={sealing?.busy}
                    disabled={handErr ? false : !canPick}
                    onClick={handErr && !hand ? () => setHandTry((n) => n + 1) : seal}
                  />
                )}
              </div>
            </div>
            {handErr ? <p className="err">Couldn't open your hand yet ({handErr.slice(0, 90)}). Tap the button to retry.</p> : null}
            {timeUp && !mySealed ? <p className="note">Time's up: you play nothing this wave.</p> : null}
            {sealing?.err && !mySealed ? <p className="err" role="alert">{sealing.err}</p> : null}
          </>
        )}
        {pollErr ? <p className="err">Connection: {pollErr}</p> : null}
      </footer>

      {vs ? (
        <div className="vsintro splash" onClick={() => setVs(false)}>
          <img className="vs-bg" src="/ui/vs-splash.webp" alt="" />
          <div className="vs-names">
            <b className="display me">{match.seats[mySeat]?.name ?? "You"}</b>
            <b className="display foe2">{foe?.name ?? "Opponent"}</b>
          </div>
          <p className="vs-sub">Both decks sealed with Zama FHE · 4 waves · secret ambushes</p>
        </div>
      ) : null}
      {info2 !== null ? <CardSheet id={info2} onClose={() => setInfo2(null)} /> : null}
      {showResult && match.result ? <Result match={match} mySeat={mySeat} spectator={seat < 0} foe={foe?.name ?? "Them"} contract={info?.contract} onSent={setMatch} onReceipts={() => setReceipts(true)} /> : null}
      {/* after the result card, so the receipts sheet opens on top of it */}
      {receipts ? <Receipts match={match} info={info} peek={peek} onPeek={tryPeek} onClose={() => setReceipts(false)} /> : null}
    </div>
  );
}

function RevealStrip({ wave, index, mySeat, foe, myTrap }: { wave: { cards: number[]; spots: number[] }; index: number; mySeat: 0 | 1; foe: string; myTrap?: number }) {
  const side = (s: 0 | 1) => [0, 1].map((j) => ({ card: wave.cards[s * 2 + j], spot: wave.spots[s * 2 + j] })).filter((p) => p.card !== NONE && p.card < 32);
  const mine = side(mySeat);
  const theirs = side((1 - mySeat) as 0 | 1);
  const surged = (s: 0 | 1) => (wave.spots[s * 2] & SURGED_BIT) !== 0;
  const caught = theirs.filter((p) => p.spot & AMBUSHED_BIT);
  const hitMe = mine.filter((p) => p.spot & AMBUSHED_BIT);
  const fig = (p: { card: number; spot: number }, i: number, delay: number) => (
    <figure key={i} style={{ animationDelay: `${delay + i * 0.12}s` }} className={p.spot & AMBUSHED_BIT ? "ambushed" : ""}>
      <Card id={p.card} />
      {p.spot & AMBUSHED_BIT ? <span className="fx fx-amb"><img src="/ui/ambush-hit.webp" alt="" /> AMBUSHED</span> : null}
      {p.spot & SURGED_BIT ? <span className="fx fx-surge"><img src="/ui/surge.webp" alt="" /> SURGE</span> : null}
      <figcaption>{spotName(p.card, p.spot, mySeat)}</figcaption>
    </figure>
  );
  const good = caught.length
    ? `Your ${myTrap !== undefined && myTrap < 3 ? laneName(myTrap, mySeat) + " " : ""}ambush caught ${caught.map((p) => ROSTER[p.card].ticker).join(" + ")}: −45% HP`
    : myTrap !== undefined && myTrap < 3
      ? `Your ${laneName(myTrap, mySeat)} ambush caught nobody, and stays encrypted`
      : null;
  const bad = hitMe.length ? `Ambushed! ${hitMe.map((p) => ROSTER[p.card].ticker).join(" + ")} walked into their trap: −45% HP` : null;
  return (
    <div className="strip" role="status">
      <b className="display">WAVE {index + 1} REVEALED</b>
      <div className="strip-row">
        <div>
          <span className="who blue">You{surged(mySeat) ? " ⚡" : ""}</span>
          <div className="mini">{mine.length ? mine.map((p, i) => fig(p, i, 0)) : <em>pass</em>}</div>
        </div>
        <img src="/ui/item-vs.webp" alt="vs" className="vs" />
        <div>
          <span className="who red">{foe}{surged((1 - mySeat) as 0 | 1) ? " ⚡" : ""}</span>
          <div className="mini">{theirs.length ? theirs.map((p, i) => fig(p, i, 0.3)) : <em>pass</em>}</div>
        </div>
      </div>
      {good ? <p className={`strip-fx ${caught.length ? "good" : ""}`}>{good}</p> : null}
      {bad ? <p className="strip-fx bad">{bad}</p> : null}
      {surged(mySeat) || surged((1 - mySeat) as 0 | 1) ? <p className="strip-fx surge"><img src="/ui/surge.webp" alt="" /> FHE-random surge: +35% HP and spell damage this wave</p> : null}
    </div>
  );
}

function DeckSealing({ step, phase, onRetry }: { step: { step: number; ms?: number; err?: string } | null; phase: string; onRetry: () => void }) {
  // Sending the deck, the FHE shuffle and the deal all happen in one submitDeck transaction, so they tick together.
  const s = Math.max(phase === "dealing" ? 3 : 0, step?.step ?? 0);
  const rows = [
    ["Encrypting your deck", step?.ms ? `${(step.ms / 1000).toFixed(1)} s` : ""],
    ["Sending it from your key: one transaction shuffles under FHE and deals", ""],
    ["Opening your hand with your key", ""],
  ];
  return (
    <div className="decksteps">
      <b className="display">Sealing the decks</b>
      {rows.map(([t, m], i) => (
        <div key={i} className={`ds ${s > i + 1 ? "done" : s === i + 1 ? "now" : ""}`}>
          <i>{s > i + 1 ? "✓" : s === i + 1 ? <span className="spin" /> : i + 1}</i>
          <span>{t}</span>
          {m ? <small>{m}</small> : null}
        </div>
      ))}
      {step?.err ? (
        <>
          <p className="err">{step.err}</p>
          <Btn label="TRY AGAIN" size="sm" onClick={onRetry} />
        </>
      ) : null}
    </div>
  );
}

function Receipts({ match, info, peek, onPeek, onClose }: { match: Match; info: Info | null; peek: { busy: boolean; text?: string; ok?: boolean } | null; onPeek: () => void; onClose: () => void }) {
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet panel" onClick={(e) => e.stopPropagation()}>
        <div className="in">
          <div className="between">
            <b className="display" style={{ fontSize: 22 }}>On-chain receipts</b>
            <button className="round" onClick={onClose} aria-label="Close">✕</button>
          </div>
          {info ? <p className="dim small">MempireArena <a href={addrUrl(info.contract)} target="_blank" rel="noreferrer" className="mono">{short(info.contract, 6)} ↗</a> · Sepolia</p> : null}
          <div className="txs">
            {match.txs.length ? match.txs.map((t) => (
              <a key={t.hash} className="txrow" href={txUrl(t.hash)} target="_blank" rel="noreferrer">
                <span>{t.label}</span>
                <span className="mono dim">{short(t.hash, 5)}{t.gas ? ` · ${Number(t.gas).toLocaleString()} gas` : ""} ↗</span>
              </a>
            )) : <p className="dim small">No transactions yet.</p>}
          </div>
          {match.result ? <p className="dim small mono" style={{ overflowWrap: "anywhere" }}>final state hash (32-bit FNV-1a over the engine state) 0x{match.result.finalHash.slice(-8)}</p> : null}
          <p className="dim small">Anyone can replay this battle: the seed and every revealed play are on-chain, and the engine is deterministic.</p>
          <div className="peekbox">
            <b>Privacy check</b>
            <p className="dim small">Ask the Zama KMS for the opponent's hand with your own key. It must refuse.</p>
            <button className="linkbtn" onClick={onPeek} disabled={peek?.busy || match.phase === "deck"}><img src="/ui/nopeek.webp" alt="" className="ico" width={40} height={40} /> {peek?.busy ? "Asking the KMS…" : "Try to peek at their hand"}</button>
            {peek?.text ? <p className={peek.ok ? "err" : "note"}>{peek.text}</p> : null}
          </div>
          <Btn label="REPLAY + VERIFY FROM CHAIN" tone="blue" size="sm" onClick={() => go(`/verify/${match.matchId ?? match.id}`)} />
        </div>
      </div>
    </div>
  );
}

/** The ribbon fits about 11 characters: "NAME WINS" when it fits, else the name, else "WINNER". */
const spectatorRibbon = (name: string) => {
  const n = name.toUpperCase();
  return n.length + 5 <= 11 ? `${n} WINS` : n.length <= 11 ? n : "WINNER";
};

/**
 * v5 review: the relay only PROPOSES the result. This browser replays the public waves itself and compares the final hash;
 * if this seat lost (or drew) and the hash matches, it signs the result off from the player's own key (accept). If the
 * hash differs, the player can dispute: the contract then pays nothing. Only after the loser's sign-off (or 10 minutes
 * with no dispute) are the winner's Gems minted and the chest rolled.
 */
function Review({ match, mySeat, spectator, contract, onSent }: { match: Match; mySeat: 0 | 1; spectator: boolean; contract?: Hex; onSent: (m: Match) => void }) {
  const r = match.result!;
  const mine = useMemo(() => finalResult(replay(match.seed, undefined, match.waves, resultTick(match.waves.length))), [match.seed, match.waves]);
  const same = mine.hash.toLowerCase() === r.finalHash.toLowerCase();
  const loser = !spectator && r.winner !== mySeat;
  const rv = match.review;
  const nameOf = (i: number) => match.seats[i]?.name || `Seat ${i}`;
  const losers = r.winner === 2 ? [0, 1] : [1 - r.winner];
  // The final-state hash is a small number padded to 32 bytes: show its tail, which is the part that differs.
  const shortHash = (h: string) => `0x…${h.slice(-8)}`;
  const whoSigned = (seats: number[]) =>
    seats.length === 1 && !spectator && seats[0] === mySeat ? "You signed it off from your own key" : seats.every((i) => match.seats[i]?.bot)
      ? `${seats.map(nameOf).join(" and ")} signed it off (its key is held by the relay)`
      : `${seats.map(nameOf).join(" and ")} signed it off from their own key${seats.length > 1 ? "s" : ""}`;
  const [step, setStep] = useState<{ busy?: string; err?: string; hash?: Hex }>({});
  const sent = useRef(false);
  const send = useCallback(async (fn: "accept" | "dispute") => {
    if (!contract || sent.current) return;
    sent.current = true;
    setStep({ busy: fn === "accept" ? "Signing the result off from your key…" : "Disputing from your key…" });
    try {
      const me = player();
      const args = fn === "accept" ? [BigInt(match.matchId ?? match.id), mySeat] : [BigInt(match.matchId ?? match.id), mySeat, mine.hash];
      const tx = await sendMove(me, contract, fn, args);
      setStep({ hash: tx.hash });
      onSent(await api.review(match.id, { address: me.address, hash: tx.hash }));
    } catch (e) {
      sent.current = false;
      setStep({ err: (e as Error).message });
    }
  }, [contract, match.id, match.matchId, mySeat, mine.hash, onSent]);
  // A loss whose replay matches is signed off on its own: the player's browser did the checking.
  useEffect(() => {
    if (match.phase === "review" && loser && same && rv && !rv.accepted[mySeat]) void send("accept");
  }, [match.phase, loser, same, rv, mySeat, send]);
  const left = rv ? Math.max(0, Math.ceil((rv.until - Date.now()) / 60000)) : 0;
  return (
    <div className="review" aria-label="Result review">
      <div className="rvrow ok"><i>1</i><span>Relay proposed: {r.winner === 2 ? "draw" : `${nameOf(r.winner)} wins`} <code>{shortHash(r.finalHash)}</code></span></div>
      <div className={`rvrow ${same ? "ok" : "bad"}`}><i>2</i><span>{spectator ? "This browser" : "Your browser"} replayed {match.waves.length} waves: <code>{shortHash(mine.hash)}</code> {same ? "same hash" : "DIFFERENT hash"}</span></div>
      <div className={`rvrow ${rv?.disputed ? "bad" : losers.every((s) => rv?.accepted[s]) || rv?.finalized ? "ok" : "wait"}`}>
        <i>3</i>
        <span>
          {rv?.disputed ? "Disputed on-chain: no rewards, no stats"
            : losers.every((s) => rv?.accepted[s]) ? whoSigned(losers)
            : rv?.finalized ? "No dispute in 10 minutes: finalised"
            : step.busy ?? (step.hash && losers.includes(mySeat) && !rv?.accepted[mySeat] ? "Your sign-off is confirming on Sepolia…" : null) ?? `Waiting for ${losers.filter((s) => !rv?.accepted[s]).map(nameOf).join(" and ")} to sign it off (or ${left} min)`}
        </span>
      </div>
      {step.hash ? <a className="small" href={`https://sepolia.etherscan.io/tx/${step.hash}`} target="_blank" rel="noreferrer">Your sign-off on Etherscan ↗</a> : null}
      {step.err ? <p className="err small">{step.err}</p> : null}
      {match.phase === "review" && loser && !same && !rv?.accepted[mySeat] ? <Btn label="DISPUTE" tone="red" size="sm" onClick={() => void send("dispute")} /> : null}
    </div>
  );
}

function Result({ match, mySeat, spectator, foe, contract, onSent, onReceipts }: { match: Match; mySeat: 0 | 1; spectator: boolean; foe: string; contract?: Hex; onSent: (m: Match) => void; onReceipts: () => void }) {
  const r = match.result!;
  const won = !spectator && r.winner === mySeat;
  const nameOf = (i: number) => match.seats[i]?.name || `Seat ${i}`;
  const draw = r.winner === 2;
  const [opened, setOpened] = useState(false);
  const chest = match.chest;
  const tier = chest ? RARITY_TIER[chest.rarity] ?? "silver" : "silver";
  // Tower health at the end, replayed from the revealed waves: the tiebreak when crowns are level.
  const hp = useMemo(() => {
    const sum = (st: ReturnType<typeof replay>, o: number) => st.towers.filter((t) => t.owner === o).reduce((a, t) => a + Math.max(0, t.hp), 0);
    const start = replay(match.seed, undefined, [], 0);
    const end = replay(match.seed, undefined, match.waves, resultTick(match.waves.length));
    return { mine: sum(end, mySeat), theirs: sum(end, 1 - mySeat), full: Math.max(1, sum(start, mySeat)) };
  }, [match.seed, match.waves, mySeat]);
  const canRematch = !spectator && match.mode !== "friend" && !!match.seats[1 - mySeat]?.bot;
  const [backedUp, setBackedUp] = useState(readBackedUp);
  const [profileOpen, setProfileOpen] = useState(false);
  const [again, setAgain] = useState<{ busy?: boolean; text?: string; err?: boolean }>({});
  const rematch = async () => {
    const me = player();
    const n = loadProfile().name.trim().slice(0, 18) || `Emperor ${me.address.slice(-4)}`;
    setAgain({ busy: true, text: "Creating your match on Sepolia… ~20 s" });
    try {
      const m = await api.create(me.address, n, "ai");
      try {
        localStorage.setItem("mempire.lastMatch.v1", m.id);
      } catch {
        /* ignore */
      }
      go(`/m/${m.id}`);
    } catch (e) {
      setAgain({ text: (e as Error).message, err: true });
    }
  };
  const share = async () => {
    const verdict = spectator ? `${draw ? "DRAW" : `${nameOf(r.winner)} WON`}: ${nameOf(0)} vs ${nameOf(1)}` : `${won ? "VICTORY" : draw ? "DRAW" : "DEFEAT"} vs ${foe}`;
    const url = `${SITE}/#/verify/${match.matchId ?? match.id}`;
    const text = `${verdict}, sealed with Zama FHE. Verify: ${url}`;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Mempire", text });
        return;
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setAgain({ text: "Copied to clipboard" });
    } catch {
      setAgain({ text: `Copy this: ${text}` });
    }
  };
  return (
    <div className="scrim result">
      <Confetti run={won} />
      <div className="sheet">
        <img className="rmascot" src={won || spectator ? "/ui/cheer.webp" : draw ? "/ui/wave.webp" : "/ui/sleep.webp"} alt="" />
        <Ribbon text={spectator ? (draw ? "DRAW" : spectatorRibbon(nameOf(r.winner))) : won ? "VICTORY" : draw ? "DRAW" : "DEFEAT"} />
        <p className="vs-line">{spectator ? `${draw ? "" : `${nameOf(r.winner)} won · `}${nameOf(0)} vs ${nameOf(1)}` : `vs ${foe}`}</p>
        <div className="panel"><div className="in">
          <div className="between"><span className="dim">Crowns</span><b className="display" style={{ fontSize: 22 }}>{r.crowns[mySeat]} – {r.crowns[1 - mySeat]}</b></div>
          <div className="between"><span className="dim">Waves</span><b>{match.waves.length}{match.suddenDeath ? " (sudden death)" : ""}</b></div>
          <div className="towerhp" aria-label={`Tower health: yours ${hp.mine}, theirs ${hp.theirs}`}>
            <span className="dim">Tower health</span>
            <div className="hpbars">
              <em>{spectator ? nameOf(mySeat) : "You"}</em><i className="me" style={{ width: `${(hp.mine / hp.full) * 100}%` }} /><b>{hp.mine.toLocaleString()}</b>
              <em>{foe}</em><i className="them" style={{ width: `${(hp.theirs / hp.full) * 100}%` }} /><b>{hp.theirs.toLocaleString()}</b>
            </div>
          </div>
          {r.winner !== 2 && r.crowns[0] === r.crowns[1] ? (
            <p className="dim small" style={{ margin: 0 }}>Crowns level, so it went to total tower health: {spectator ? `${nameOf(r.winner)}'s held up better.` : r.winner === mySeat ? "yours held up better." : "theirs held up better."}</p>
          ) : null}
          <div className="between"><span className="dim">Settled</span><button className="tag" onClick={onReceipts}>on Sepolia · {match.txs.length} tx{match.txs.length === 1 ? "" : "s"}</button></div>
          {match.review || match.phase === "review" ? <Review match={match} mySeat={mySeat} spectator={spectator} contract={contract} onSent={onSent} /> : null}
          {won && !match.review?.disputed ? (
            <div className="chestbox">
              {!chest ? (
                <p className="dim small"><span className="spin" /> {match.phase === "review" ? `Your chest rolls once ${foe} signs the result off` : "Rolling a fair chest with on-chain FHE randomness…"}</p>
              ) : !opened ? (
                <button className="chestbtn" onClick={() => { setOpened(true); sfx("chest", 0.8); buzz([30, 50, 90]); }}>
                  <img src={`/ui/chest_${tier}.webp`} alt="" />
                  <b className="display">Tap to open</b>
                  <small>{CHEST_RARITY[chest.rarity]} chest</small>
                </button>
              ) : (
                <div className="chestopen">
                  <div className="rays" />
                  <div className="flipcard"><Card id={chest.card} /></div>
                  <b className="display">${ROSTER[chest.card].ticker} · {CHEST_RARITY[chest.rarity]}</b>
                  <small className="dim">Drawn by FHE.randEuint8 and decrypted with a KMS proof the contract checked. Nobody picked it.</small>
                </div>
              )}
            </div>
          ) : null}
        </div></div>
        {won && !backedUp ? (
          <div className="backup">
            <span>Your Gems and chest cards belong to this browser's player key. Back it up so they can't vanish with the browser data.</span>
            <Btn label="BACK UP" tone="green" size="sm" onClick={() => setProfileOpen(true)} />
          </div>
        ) : null}
        {profileOpen ? createPortal(<ProfileSheet onClose={() => { setProfileOpen(false); setBackedUp(readBackedUp()); }} />, document.body) : null}
        {canRematch ? <div style={{ marginTop: 14 }}><Btn label="REMATCH" size="lg" icon="/ui/play.webp" busy={again.busy} onClick={rematch} /></div> : null}
        <div className="row resrow" style={{ marginTop: 10 }}>
          <Btn label="HOME" tone="ghost" size="sm" onClick={() => go("/")} />
          <Btn label="VERIFY" tone="blue" size="sm" onClick={() => go(`/verify/${match.matchId ?? match.id}`)} />
          <Btn label="SHARE" tone="blue" size="sm" onClick={share} />
        </div>
        {again.text ? <p className={again.err ? "err" : "note"} role="status" style={{ marginTop: 10 }}>{again.text}</p> : null}
      </div>
    </div>
  );
}

function readBackedUp() {
  try {
    return localStorage.getItem("mempire.backedUp.v1") === "1";
  } catch {
    return false;
  }
}

function Fail({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="center">
      <p className="err">{text}</p>
      {onRetry ? <Btn label="RETRY" tone="blue" size="sm" onClick={onRetry} /> : null}
      <Btn label="HOME" tone="ghost" size="sm" onClick={() => go("/")} />
    </div>
  );
}
