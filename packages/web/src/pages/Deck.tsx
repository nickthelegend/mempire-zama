import { useState } from "react";
import { Btn, Card, Panel } from "../components/kit.tsx";
import { CardSheet } from "../components/CardSheet.tsx";
import { loadDeck, saveDeck } from "../lib/burner.ts";
import { go } from "../lib/hooks.ts";
import { ARCHETYPE_COST, ARCHETYPE_NAMES, ROSTER, STARTER_DECK } from "../lib/roster.ts";
import { sfx } from "../lib/sfx.ts";

const KINDS = ["all", "crypto", "stock", "meme"] as const;

export function DeckPage() {
  const [deck, setDeck] = useState<number[]>(() => loadDeck(STARTER_DECK));
  const [kind, setKind] = useState<(typeof KINDS)[number]>("all");
  const [saved, setSaved] = useState(true);
  const [info, setInfo] = useState<number | null>(null);
  const avg = deck.length ? deck.reduce((a, id) => a + ARCHETYPE_COST[ROSTER[id].archetype], 0) / deck.length : 0;
  const roles = ARCHETYPE_NAMES.map((n, a) => ({ n, k: deck.filter((id) => ROSTER[id].archetype === a).length }));

  function toggle(id: number) {
    setSaved(false);
    setDeck((d) => {
      if (d.includes(id)) return d.filter((x) => x !== id);
      if (d.length >= 8) {
        sfx("error", 0.4);
        return d;
      }
      sfx("deploy", 0.35);
      return [...d, id];
    });
  }
  function save() {
    saveDeck(deck);
    setSaved(true);
    sfx("reward", 0.5);
  }

  return (
    <div className="stack">
      <h2 className="h">Battle deck</h2>
      <Panel>
        <div className="between" style={{ marginBottom: 10 }}>
          <span className="display" style={{ fontSize: 18 }}>{deck.length}/8 cards</span>
          <span className="avgcost dim small"><i className="drop">{avg.toFixed(1)}</i> avg elixir</span>
        </div>
        <div className="grid4">
          {Array.from({ length: 8 }, (_, i) => deck[i]).map((id, i) =>
            id === undefined ? (
              <div key={`e${i}`} className="slot-empty" aria-label="empty slot">+</div>
            ) : (
              <button key={id} className="cardbtn" onClick={() => toggle(id)} aria-label={`Remove ${ROSTER[id].ticker}`}>
                <Card id={id} />
              </button>
            ),
          )}
        </div>
        <div className="roles">
          {roles.map((r) => (
            <span key={r.n} className={`tag ${r.k ? "" : "red"}`}>{r.n} {r.k}</span>
          ))}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <Btn label={saved ? "SAVED" : "SAVE DECK"} tone={saved ? "ghost" : "green"} size="sm" disabled={deck.length !== 8 || saved} onClick={save} />
          <Btn label="BATTLE" size="sm" disabled={deck.length !== 8 || !saved} onClick={() => go("/")} />
        </div>
        {deck.length !== 8 ? <p className="note" style={{ marginTop: 10 }}>Pick exactly 8 different cards. Every card is level 1, so it's skill, not spend.</p> : null}
      </Panel>

      <div className="filters" role="tablist" aria-label="Filter cards">
        {KINDS.map((k) => (
          <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
            {k === "all" ? "All 32" : k === "crypto" ? "Coins" : k === "stock" ? "Stocks" : "Memes"}
          </button>
        ))}
      </div>
      <div className="grid4">
        {ROSTER.filter((c) => kind === "all" || c.kind === kind).map((c) => (
          <div key={c.id} className="pickwrap">
            <button className="cardbtn" onClick={() => toggle(c.id)} aria-pressed={deck.includes(c.id)} aria-label={`${deck.includes(c.id) ? "Remove" : "Add"} ${c.ticker}`}>
              <Card id={c.id} sel={deck.includes(c.id)} />
              <span className="cardname">{c.name}</span>
            </button>
            <button className="infobtn" onClick={() => setInfo(c.id)} aria-label={`${c.ticker} details`}>i</button>
          </div>
        ))}
      </div>
      {info !== null ? <CardSheet id={info} onClose={() => setInfo(null)} /> : null}
    </div>
  );
}
