import { useState } from "react";
import { Daily } from "../components/Daily.tsx";
import { Btn, Card, Panel } from "../components/kit.tsx";
import { api } from "../lib/api.ts";
import { loadDeck, loadProfile, player, saveProfile } from "../lib/burner.ts";
import { addrUrl, short } from "../lib/config.ts";
import { go, useInfo, useStats } from "../lib/hooks.ts";
import { playedMatches } from "../lib/history.ts";
import { openPrimer, primerSeen } from "../components/Primer.tsx";
import { ARCHETYPE_COST, ROSTER, STARTER_DECK } from "../lib/roster.ts";

const LAST = "mempire.lastMatch.v1";

export function Home() {
  const me = player();
  const { info, err: infoErr } = useInfo();
  const { stats } = useStats(me.address);
  const [name, setName] = useState(loadProfile().name);
  const [firstRun] = useState(() => !loadProfile().name);
  const [busy, setBusy] = useState(false);
  const [busyMode, setBusyMode] = useState<"ai" | "friend">("ai");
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
    if (!primerSeen()) openPrimer(); // first battle: the how-to sheet reads over the match while it's created
    const n = name.trim().slice(0, 18) || `Emperor ${me.address.slice(-4)}`;
    saveProfile({ name: n });
    setBusyMode(mode);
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
        <div className="k">NEW · FOG OF WAR</div>
        <div className="t">Hidden hands, secret ambushes</div>
      </div>

      <Panel className="rise">
        {/* name once, on the first visit; after that it lives in the profile (tap your name, top left) */}
        {firstRun ? <label className="namefield">
          <span className="dim small">Your name</span>
          <input value={name} onChange={(e) => { setName(e.target.value); saveProfile({ name: e.target.value.trim().slice(0, 18) }); }} maxLength={18} placeholder="Emperor" autoComplete="nickname" />
        </label> : null}
        <Btn label="BATTLE" sub="vs AI · 4 waves" size="lg" icon="/ui/play.webp" busy={busy} disabled={!!infoErr} onClick={() => battle("ai")} />
        <div style={{ marginTop: 10 }}>
          <Btn label="BATTLE A FRIEND" sub="send a link" tone="blue" disabled={busy || !!infoErr} onClick={() => battle("friend")} />
        </div>
        {busy && busyMode === "ai" ? <p className="dim small" role="status" style={{ margin: "10px 0 0", textAlign: "center" }}>Creating your match on Sepolia… ~20 s</p> : null}
        {err ? <p className="err" role="alert">{err}</p> : null}
        <button className="linkbtn" onClick={openPrimer}>How to play</button>
        {infoErr ? <p className="err" role="alert">Relay offline: {infoErr}</p> : null}
        {last && playedMatches().find((m) => m.id === last && !m.result) ? (
          <button className="linkbtn" onClick={() => go(`/m/${last}`)}>Back to battle #{last} →</button>
        ) : last && playedMatches().find((m) => m.id === last) ? (
          <button className="linkbtn" onClick={() => go(`/verify/${last}`)}>Watch the replay of battle #{last} →</button>
        ) : null}
      </Panel>

      <Daily />

      <Panel className="rise">
        <div className="between">
          <h3 className="display" style={{ margin: "0 0 10px", fontSize: 20 }}>🔒 Your deck</h3>
          <span className="avgcost dim small"><i className="drop">{avg.toFixed(1)}</i> avg elixir</span>
        </div>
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
          <h3 className="display" style={{ margin: 0, fontSize: 20 }}>Record</h3>
          {info ? <a className="tag" href={addrUrl(info.contract)} target="_blank" rel="noreferrer">contract {short(info.contract)} ↗</a> : null}
        </div>
        <div className="stat3">
          <div className="well"><b>{stats ? stats.games : "–"}</b><span>battles</span></div>
          <div className="well"><b>{stats ? stats.wins : "–"}</b><span>wins</span></div>
          <div className="well"><b>{stats ? stats.owned.reduce((a, b) => a + b, 0) : "–"}</b><span>chest cards</span></div>
        </div>
      </Panel>

      <Panel className="rise">
        <div className="loop4">
          {[["/ui/lock.webp", "Seal deck"], ["/ui/stamp.webp", "Seal drops"], ["/ui/ambush.webp", "Ambush"], ["/ui/item-vs.webp", "Wave hits"], ["/ui/item-chest-closed.webp", "Fair chest"]].map(([src, t], k) => (
            <div key={t} className="lp"><img src={src} alt="" /><b>{t}</b>{k < 4 ? <i aria-hidden>›</i> : null}</div>
          ))}
        </div>
        <button className="linkbtn" style={{ marginTop: 8 }} onClick={() => go("/fair")}>Why nobody can cheat →</button>
      </Panel>
      <p className="disclaimer">This project is not audited, endorsed or operated by Zama. Use at your own risk.</p>
    </div>
  );
}
