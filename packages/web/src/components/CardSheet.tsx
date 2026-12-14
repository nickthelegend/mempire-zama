import { Card } from "./kit.tsx";
import { Fighter } from "./Fighter.tsx";
import { ARCHETYPES, FP, TICKS_PER_SEC, TRAITS } from "../sim/index.ts";
import { ARCHETYPE_COST, ARCHETYPE_NAMES, ROSTER } from "../lib/roster.ts";

const ROLE = [
  "Soaks tower shots. Put it in front of your ranged cards.",
  "Four fast fighters. Great at swarming a single big unit.",
  "Hits from 5 tiles away. Keep it behind a tank.",
  "Area damage. Wipes out swarms.",
  "Its aura makes allies within 3 tiles attack 15% faster.",
  "Lands on an enemy spot after 1 s and damages everything in 2.5 tiles. Hits towers too.",
];

export function CardSheet({ id, onClose, owned }: { id: number; onClose: () => void; owned?: number }) {
  const c = ROSTER[id];
  const a = ARCHETYPES[c.archetype as keyof typeof ARCHETYPES];
  const t = TRAITS[c.trait as keyof typeof TRAITS];
  const spell = c.archetype === 5;
  const stats: [string, string][] = spell
    ? [["Damage", `${a.damage}`], ["Radius", `${(a.splashFP / FP).toFixed(1)} tiles`], ["Delay", `${a.spellDelayTicks / TICKS_PER_SEC} s`]]
    : [
        ["Hit points", `${a.hp}${a.count > 1 ? ` ×${a.count}` : ""}`],
        ["Damage", `${a.damage} / ${(a.hitTicks / TICKS_PER_SEC).toFixed(1)} s`],
        ["Range", `${(a.rangeFP / FP).toFixed(1)} tiles`],
        ["Speed", `${((a.speedFP * TICKS_PER_SEC) / FP).toFixed(1)} tiles/s`],
      ];
  return (
    <div className="scrim" onClick={onClose} role="dialog" aria-modal aria-label={`${c.ticker} card`}>
      <div className="sheet panel" onClick={(e) => e.stopPropagation()}>
        <div className="in cardsheet">
          <button className="round close" onClick={onClose} aria-label="Close">✕</button>
          <div className="cs-top">
            <div style={{ width: 120 }}><Card id={id} /></div>
            <div>
              <b className="display" style={{ fontSize: 26 }}>${c.ticker}</b>
              <div className="dim">{c.name}</div>
              <div className="row" style={{ flexWrap: "wrap", marginTop: 6 }}>
                <span className="tag purple">{ARCHETYPE_NAMES[c.archetype]}</span>
                <span className="tag gold">{ARCHETYPE_COST[c.archetype]} elixir</span>
                {owned ? <span className="tag">won ×{owned}</span> : null}
              </div>
            </div>
          </div>
          <Fighter ticker={c.ticker} />
          <p className="small" style={{ lineHeight: 1.45 }}>{ROLE[c.archetype]}</p>
          <div className="cs-stats">
            {stats.map(([k, v]) => <div key={k} className="well"><span className="dim small">{k}</span><b>{v}</b></div>)}
          </div>
          {t ? <div className="note" style={{ marginTop: 10 }}><b>{t.name}</b>: {t.blurb}</div> : null}
          <p className="dim small" style={{ marginBottom: 0 }}>Level 1 for everyone. These are the engine's real numbers, the same ones the relay and the Verify replay use.</p>
        </div>
      </div>
    </div>
  );
}
