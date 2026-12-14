import { useState } from "react";
import { Daily } from "../components/Daily.tsx";
import { Btn, Card, Panel } from "../components/kit.tsx";
import { api } from "../lib/api.ts";
import { loadDeck, loadProfile, player, saveProfile } from "../lib/burner.ts";
import { addrUrl, short } from "../lib/config.ts";
import { go, useInfo, useStats } from "../lib/hooks.ts";
import { playedMatches } from "../lib/history.ts";
import { ARCHETYPE_COST, ROSTER, STARTER_DECK } from "../lib/roster.ts";

const LAST = "mempire.lastMatch.v1";

export function Home() {
  const me = player();
  const { info, err: infoErr } = useInfo();
  const { stats } = useStats(me.address);
  const [name, setName] = useState(loadProfile().name);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const deck = loadDeck(STARTER_DECK);
  const avg = deck.reduce((a, id) => a + ARCHETYPE_COST[ROSTER[id].archetype], 0) / 8;
  const last = (() => {
    try {
      return localStorage.getItem(LAST);
    } catch {
      return null;
    }
  })();

  async function battle(mode: "ai" | "friend" = "ai") {
    setErr(null);
    const n = name.trim().slice(0, 18) || "Emperor";
    saveProfile({ name: n });
    setBusy(true);
    try {
      const m = await api.create(me.address, n, mode);
      try {
        localStorage.setItem(LAST, m.id);
      } catch {
        /* ignore */
      }
      go(`/m/${m.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <section className="hero">
        <img className="bg" src="/ui/bg-home.webp" alt="" />
        <span className="zama tag gold">ZAMA FHE · SEPOLIA</span>
        <img className="logo" src="/ui/logo.webp" alt="Mempire" />
        <img className="mascot" src="/ui/cheer.webp" alt="" />
      </section>

      <div className="season rise">
        <img className="lock" src="/ui/lock.webp" alt="" />
        <div className="k">SEASON · SEALED WAVES</div>
        <div className="t">Nobody sees your cards</div>
        <div className="s">Deck, hand and every drop are encrypted on-chain until they hit the arena</div>
      </div>

      <Panel className="rise">
        <label className="namefield">
          <span className="dim small">Your name in the arena</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={18} placeholder="Emperor" autoComplete="nickname" />
        </label>
        <Btn label="BATTLE" sub="vs Emperor AI · 4 sealed waves" size="lg" icon="/ui/play.webp" busy={busy} disabled={!!infoErr} onClick={() => battle("ai")} />
        <div style={{ marginTop: 10 }}>
          <Btn label="BATTLE A FRIEND" sub="send a link · neither of you sees the other's hand" tone="blue" disabled={busy || !!infoErr} onClick={() => battle("friend")} />
        </div>
        {err ? <p className="err" role="alert">{err}</p> : null}
        {infoErr ? <p className="err" role="alert">Relay offline: {infoErr}</p> : null}
        {last && playedMatches().find((m) => m.id === last && !m.result) ? (
          <button className="linkbtn" onClick={() => go(`/m/${last}`)}>Back to battle #{last} →</button>
        ) : null}
      </Panel>

      <Daily />

      <Panel className="rise">
        <div className="between">
          <h3 className="display" style={{ margin: 0, fontSize: 20 }}>Your sealed deck</h3>
          <span className="avgcost dim small"><i className="drop">{avg.toFixed(1)}</i> avg elixir</span>
        </div>
        <p className="dim small" style={{ margin: "4px 0 10px" }}>Encrypted in this browser before it leaves. The chain shuffles it blind.</p>
        <div className="deckrow">
          {deck.map((id) => <Card key={id} id={id} />)}
        </div>
        <div style={{ marginTop: 12 }}>
          <Btn label="EDIT DECK" tone="blue" size="sm" onClick={() => go("/deck")} />
        </div>
      </Panel>

      {playedMatches().length ? (
        <Panel className="rise">
          <h3 className="display" style={{ margin: "0 0 8px", fontSize: 20 }}>Your battles</h3>
          <div className="stack" style={{ gap: 6 }}>
            {playedMatches().slice(0, 5).map((m) => (
              <div key={m.id} className="histrow">
                <span className={`res ${m.result ?? "live"}`}>{m.result === "win" ? "WIN" : m.result === "loss" ? "LOSS" : m.result === "draw" ? "DRAW" : "LIVE"}</span>
                <span className="grow">{m.matchId ? `#${m.matchId}` : m.id} vs {m.foe}</span>
                <button className="tag" onClick={() => go(`/m/${m.id}`)}>open</button>
                {m.matchId && m.result ? <button className="tag gold" onClick={() => go(`/verify/${m.matchId}`)}>verify</button> : null}
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      <Panel className="rise">
        <div className="between" style={{ marginBottom: 10 }}>
          <h3 className="display" style={{ margin: 0, fontSize: 20 }}>On-chain record</h3>
          {info ? <a className="tag" href={addrUrl(info.contract)} target="_blank" rel="noreferrer">contract {short(info.contract)} ↗</a> : null}
        </div>
        <div className="stat3">
          <div className="well"><b>{stats ? stats.games : "–"}</b><span>battles</span></div>
          <div className="well"><b>{stats ? stats.wins : "–"}</b><span>wins</span></div>
          <div className="well"><b>{stats ? stats.owned.reduce((a, b) => a + b, 0) : "–"}</b><span>chest cards</span></div>
        </div>
        <p className="dim small" style={{ margin: "10px 0 0" }}>Kept by the MempireArena contract for <span className="mono">{short(me.address)}</span>, your browser key.</p>
      </Panel>

      <Panel className="rise">
        <div className="between" style={{ marginBottom: 10 }}>
          <h3 className="display" style={{ margin: 0, fontSize: 20 }}>How a battle goes</h3>
          <button className="tag purple" onClick={() => go("/fair")}>why it's fair →</button>
        </div>
        <div className="steps">
          <div className="step"><span className="n"><img src="/ui/lock.webp" alt="" /></span><div><b>Seal your deck</b><p>8 cards, encrypted here. The contract shuffles them under FHE and deals you 4. Only your key can read them.</p></div></div>
          <div className="step"><span className="n"><img src="/ui/stamp.webp" alt="" /></span><div><b>Seal your drops</b><p>Each wave, both sides lock in up to 2 plays at once. No peeking, no reacting.</p></div></div>
          <div className="step"><span className="n"><img src="/ui/item-vs.webp" alt="" /></span><div><b>The wave hits</b><p>Only the cards you played are revealed, with a KMS proof the contract checks. Then the arena fights it out.</p></div></div>
          <div className="step"><span className="n"><img src="/ui/item-chest-closed.webp" alt="" /></span><div><b>Win a fair chest</b><p>The card inside is drawn by on-chain FHE randomness. Nobody, not even us, picks it.</p></div></div>
        </div>
      </Panel>
    </div>
  );
}
