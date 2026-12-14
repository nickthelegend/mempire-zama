import { useState } from "react";
import { Card, Panel } from "../components/kit.tsx";
import { CardSheet } from "../components/CardSheet.tsx";
import { player } from "../lib/burner.ts";
import { useStats } from "../lib/hooks.ts";
import { ARCHETYPE_COST, ARCHETYPE_NAMES, ROSTER } from "../lib/roster.ts";

const TRAITS = ["Swift", "Brutal", "Stalwart", "Relentless", "Farsighted", "Ironclad"];

export function Cards() {
  const { stats, err } = useStats(player().address);
  const total = stats ? stats.owned.reduce((a, b) => a + b, 0) : 0;
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="stack">
      <h2 className="h">Cards</h2>
      <Panel>
        <div className="between">
          <div>
            <div className="display" style={{ fontSize: 20 }}>Chest cards: {stats ? total : "–"}</div>
            <p className="dim small" style={{ margin: "4px 0 0" }}>Won from fair FHE chests, recorded on Sepolia. All 32 cards are open for your deck either way.</p>
          </div>
          <img src="/ui/chest_magic.webp" alt="" width={64} height={64} />
        </div>
        {err ? <p className="err">Can't read your record: {err}</p> : null}
      </Panel>
      <div className="grid4">
        {ROSTER.map((c) => {
          const n = stats?.owned[c.id] ?? 0;
          return (
            <button key={c.id} className="collect cardbtn" onClick={() => setOpen(c.id)} aria-label={`${c.ticker} details`}>
              <Card id={c.id} />
              {n ? <span className="won">×{n}</span> : null}
              <span className="cardname">{ARCHETYPE_NAMES[c.archetype]} · {ARCHETYPE_COST[c.archetype]} · {TRAITS[c.trait] ?? ""}</span>
            </button>
          );
        })}
      </div>
      {open !== null ? <CardSheet id={open} owned={stats?.owned[open]} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
