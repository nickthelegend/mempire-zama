import { useEffect, useMemo, useState } from "react";
import type { Hex } from "viem";
import { mempireAbi } from "../../../contracts/abi/MempireArena.ts";
import { Btn, Card, Panel } from "../components/kit.tsx";
import { useBattleArena } from "../lib/arena.ts";
import { player } from "../lib/burner.ts";
import { api } from "../lib/api.ts";
import { addrUrl, short, txUrl } from "../lib/config.ts";
import { publicClient } from "../lib/fhe.ts";
import { go, loadInfo } from "../lib/hooks.ts";
import { ROSTER } from "../lib/roster.ts";
import { BattleScene } from "../three/BattleScene.tsx";
import {
  NONE, Replayer, seenFrom, SPELL_SPOT_NAMES, UNIT_SPOT_NAMES, WAVE_TICKS, crownsOf, finalResult, replay, resultTick, type Wave,
} from "../sim/index.ts";

type Chain = {
  contract: Hex;
  seats: readonly [Hex, Hex];
  phase: number;
  seed: number;
  waves: Wave[];
  winner: number;
  crowns: [number, number];
  finalHash: Hex;
  chestCard: number;
  /** v5: the losing seat's own sign-off, a dispute, or a timeout void. */
  accepted: [boolean, boolean];
  disputed: boolean;
  voided: boolean;
};

const ZERO = `0x${"0".repeat(64)}`;
/** The settled hash is a small number in a bytes32: show it without the zero padding. */
const compactHash = (h: Hex) => {
  const x = BigInt(h).toString(16);
  return x.length <= 16 ? `0x${x}` : `${h.slice(0, 10)}…${h.slice(-6)}`;
};

/** Read a battle straight from the MempireArena contract on Sepolia: no relay involved. */
async function readChain(contract: Hex, id: bigint): Promise<Chain> {
  const m = (await publicClient.readContract({ address: contract, abi: mempireAbi, functionName: "getMatch", args: [id] })) as {
    seats: readonly [Hex, Hex]; phase: number; wave: number; waves: number; seed: number; winner: number;
    crowns0: number; crowns1: number; finalHash: Hex; chestCard: number;
    accepted?: readonly [boolean, boolean]; disputed?: boolean; voided?: boolean;
  };
  if (m.seats[0] === "0x0000000000000000000000000000000000000000") throw new Error(`Battle #${id} doesn't exist on this contract.`);
  const settled = m.finalHash !== ZERO;
  const n = settled ? m.waves : m.wave;
  const waves: Wave[] = [];
  for (let w = 0; w < n; w++) {
    const [cards, spots] = (await publicClient.readContract({ address: contract, abi: mempireAbi, functionName: "waveOf", args: [id, w] })) as unknown as [readonly number[], readonly number[]];
    waves.push({ cards: [...cards], spots: [...spots] });
  }
  return { contract, seats: m.seats, phase: m.phase, seed: Number(m.seed), waves, winner: m.winner, crowns: [m.crowns0, m.crowns1], finalHash: m.finalHash, chestCard: m.chestCard,
    accepted: [!!m.accepted?.[0], !!m.accepted?.[1]], disputed: !!m.disputed, voided: !!m.voided };
}

export function Verify({ id }: { id: string }) {
  const [chain, setChain] = useState<Chain | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ai, setAi] = useState<string | null>(null);
  const [settleTx, setSettleTx] = useState<Hex | null>(null);
  // An RPC node can lag the relay by a few blocks: while the battle isn't settled yet, read the chain again every 4 s
  // (up to 2 min) instead of telling someone who just watched it settle that it hasn't.
  const [reads, setReads] = useState(0);
  useEffect(() => {
    // The settle tx hash is only in the relay's match log; the verdict above never depends on it.
    let on = true;
    api.match(id).then(
      (m) => {
        const t = m.matchId === id ? m.txs.find((x) => x.label.startsWith("settle")) : undefined;
        if (on && t) setSettleTx(t.hash);
      },
      () => {},
    );
    return () => {
      on = false;
    };
  }, [id]);
  useEffect(() => {
    let on = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    loadInfo()
      .then((i) => {
        if (on) setAi(i.ai.toLowerCase());
        return readChain(i.contract, BigInt(id));
      })
      .then((c) => {
        if (!on) return;
        setChain(c);
        if (c.finalHash === ZERO && reads < 30) t = setTimeout(() => setReads((r) => r + 1), 4000);
      }, (e: Error & { shortMessage?: string }) => on && setErr(e.shortMessage ?? e.message));
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [id, reads]);

  const check = useMemo(() => {
    if (!chain || chain.finalHash === ZERO) return null;
    const t0 = performance.now();
    const st = replay(chain.seed, null, chain.waves, resultTick(chain.waves.length));
    const r = finalResult(st);
    return {
      ...r,
      ms: Math.round(performance.now() - t0),
      hashOk: r.hash.toLowerCase() === chain.finalHash.toLowerCase(),
      winnerOk: r.winner === chain.winner,
      crownsOk: r.crowns[0] === chain.crowns[0] && r.crowns[1] === chain.crowns[1],
    };
  }, [chain]);

  // the arena replay
  const rep = useMemo(() => (chain ? new Replayer(chain.seed) : null), [chain]);
  const [speed, setSpeed] = useState(2);
  const [playing, setPlaying] = useState(false);
  const [tick, setTick] = useState(0);
  const end = chain ? resultTick(chain.waves.length) : 0;
  useEffect(() => {
    if (!rep || !chain) return;
    rep.setWaves(chain.waves);
    useBattleArena.setState({ sim: rep.state, perspective: 0 });
  }, [rep, chain]);
  useEffect(() => {
    if (!rep || !playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      acc += (Math.min(100, now - last) / 1000) * 20 * speed;
      last = now;
      const steps = Math.floor(acc);
      acc -= steps;
      if (steps) {
        rep.stepTo(Math.min(end, rep.state.tick + steps));
        if (useBattleArena.getState().sim !== rep.state) useBattleArena.setState({ sim: rep.state });
        setTick(rep.state.tick);
      }
      if (rep.state.tick >= end || rep.state.phase === "ended") setPlaying(false);
      else raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [rep, playing, speed, end]);
  const crowns = rep ? crownsOf(rep.state) : [0, 0];

  if (err) {
    return (
      <div className="stack">
        <h2 className="h">Verify battle #{id}</h2>
        <p className="err">{err}</p>
        <Btn label="HOME" tone="ghost" size="sm" onClick={() => go("/")} />
      </div>
    );
  }
  if (!chain) return <div className="center"><span className="spin" /><p className="dim">Reading battle #{id} from Sepolia…</p></div>;

  const meAddr = player().address.toLowerCase();
  const seatName = (i: number) => {
    const a = chain.seats[i]?.toLowerCase();
    return a === ai ? "Mempire AI" : a === meAddr ? "You" : `${chain.seats[i].slice(0, 6)}…${chain.seats[i].slice(-4)}`;
  };
  // the replay below is drawn from seat 0's end, so sides are named as seat 0 sees them
  const name = (card: number, spot: number) => seenFrom(0, (ROSTER[card]?.archetype === 5 ? SPELL_SPOT_NAMES : UNIT_SPOT_NAMES)[spot % 8]);
  return (
    <div className="stack">
      <h2 className="h">Verify battle #{id}</h2>
      <Panel>
        <p className="dim small" style={{ marginTop: 0 }}>
          Read directly from <a className="mono" href={addrUrl(chain.contract)} target="_blank" rel="noreferrer">MempireArena {short(chain.contract)} ↗</a> on Sepolia, then replayed in this browser with the same deterministic engine. The verdict uses only contract data.
        </p>
        {check ? (
          <div className={`verdict ${check.hashOk && check.winnerOk && check.crownsOk ? "ok" : "bad"}`}>
            <b className="display">{check.hashOk && check.winnerOk && check.crownsOk ? "✓ Replay matches the chain" : "✗ Replay does NOT match"}</b>
            <div className="vrow"><span>Final state hash</span><span className="mono">{check.hashOk ? "match" : "differs"}</span></div>
            <div className="vrow"><span>Winner</span><span>{check.winner === 2 ? "draw" : seatName(check.winner)} {check.winnerOk ? "✓" : "✗"}</span></div>
            <div className="vrow"><span>Crowns</span><span>{check.crowns[0]}–{check.crowns[1]} {check.crownsOk ? "✓" : "✗"}</span></div>
            {check.winner !== 2 && check.crowns[0] === check.crowns[1] ? <p className="dim small" style={{ margin: 0 }}>Crowns level → decided on tower health (replayed).</p> : null}
            <div className="vrow"><span>Replayed</span><span>{chain.waves.length} waves · {check.tick} ticks in {check.ms} ms</span></div>
            <div className="vrow"><span>State hash</span><span className="mono" title={chain.finalHash}>{compactHash(chain.finalHash)}</span></div>
            <div className="vrow">
              <span>Sign-off</span>
              <span>
                {chain.disputed ? "✗ disputed by the loser: nothing paid"
                  : chain.voided ? "voided by timeout: nothing paid"
                  : chain.phase === 7 ? "in review: the loser can still dispute"
                  : chain.accepted[0] || chain.accepted[1] ? `✓ signed off by ${[0, 1].filter((s) => chain.accepted[s]).map((s) => seatName(s) + (chain.seats[s]?.toLowerCase() === ai ? " (key held by the relay)" : " (own key)")).join(" and ")}`
                  : chain.phase >= 5 ? "✓ finalised after the review window" : "—"}
              </span>
            </div>
            {settleTx ? <a className="linkbtn" style={{ margin: 0 }} href={txUrl(settleTx)} target="_blank" rel="noreferrer">Settled on Sepolia →</a> : null}
          </div>
        ) : (
          <p className="note">{reads < 30 ? <><span className="spin" /> Waiting for the settle on Sepolia: {chain.waves.length} wave{chain.waves.length === 1 ? "" : "s"} revealed so far. This page checks the chain again every few seconds.</> : <>Not settled yet: {chain.waves.length} wave{chain.waves.length === 1 ? "" : "s"} revealed so far.</>}</p>
        )}
      </Panel>

      <div className="replaybox">
        <BattleScene perspective={0} placing={false} marker={null} onPlace={() => {}} />
        <div className="replayhud">
          <span className="display">W{Math.min(Math.floor(tick / WAVE_TICKS) + 1, chain.waves.length || 1)} · <b className="blue">{crowns[0]}</b> 👑 <b className="red">{crowns[1]}</b></span>
          <div className="row">
            {[1, 2, 4].map((s) => <button key={s} className={`spd ${speed === s ? "on" : ""}`} onClick={() => setSpeed(s)}>{s}×</button>)}
          </div>
        </div>
      </div>
      <Btn label={playing ? "PAUSE" : tick >= end ? "REPLAYED" : tick ? "RESUME" : "WATCH THE REPLAY"} tone="blue" disabled={!chain.waves.length || tick >= end} onClick={() => setPlaying((p) => !p)} />

      <Panel>
        <b className="display" style={{ fontSize: 18 }}>Every play, as the contract revealed it</b>
        <div className="wavelist">
          {chain.waves.map((w, wi) => (
            <div key={wi} className="wavecard">
              <span className="tag purple">Wave {wi + 1}</span>
              <div className="wplays">
                {[0, 1, 2, 3].map((i) => {
                  const c = w.cards[i];
                  const none = c === NONE || c >= 32;
                  return (
                    <div key={i} className={`wplay ${i < 2 ? "s0" : "s1"}`}>
                      {none ? <div className="wnone">pass</div> : <Card id={c} cost={false} />}
                      <small>{seatName(i < 2 ? 0 : 1)}{none ? "" : ` · ${name(c, w.spots[i])}`}{!none && w.spots[i] & 8 ? " · ambushed" : ""}{!none && w.spots[i] & 16 ? " · ⚡surge" : ""}</small>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p className="dim small" style={{ marginBottom: 0 }}>{seatName(0)} <span className="mono">{short(chain.seats[0])}</span> · {seatName(1)} <span className="mono">{short(chain.seats[1])}</span>. Hands and decks were never revealed: only these plays.</p>
      </Panel>
    </div>
  );
}
