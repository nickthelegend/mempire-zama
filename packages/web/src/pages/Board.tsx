import { useEffect, useState } from "react";
import { Btn, Panel } from "../components/kit.tsx";
import { type BoardRow, api } from "../lib/api.ts";
import { player } from "../lib/burner.ts";
import { addrUrl, short } from "../lib/config.ts";
import { go } from "../lib/hooks.ts";

export function Board() {
  const me = player().address.toLowerCase();
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.leaderboard().then((r) => setRows(r.rows), (e: Error) => setErr(e.message));
  }, []);
  return (
    <div className="stack">
      <div className="shophero duels">
        <img src="/ui/bg-duels.webp" alt="" />
        <h2 className="display boardtitle">Leaderboard</h2>
      </div>
      <Panel>
        <p className="dim small" style={{ marginTop: 0 }}>Wins and battles are counted by the MempireArena contract. Your deck, hands and Gems stay encrypted; only results are public.</p>
        {err ? <p className="err">{err}</p> : !rows ? <p className="dim">Loading…</p> : !rows.length ? <p className="dim">No battles yet. Be the first emperor.</p> : (
          <ol className="board">
            {rows.map((r, i) => (
              <li key={r.address} className={r.address.toLowerCase() === me ? "me" : ""}>
                <span className={`rank r${i + 1}`}>{i + 1}</span>
                <span className="bn">{r.name && !r.name.startsWith("0x") ? r.name : "Emperor"}<a className="mono dim" href={addrUrl(r.address)} target="_blank" rel="noreferrer">{short(r.address)}</a></span>
                <span className="bw"><b>{r.wins}</b> wins</span>
                <span className="dim small">{r.games} played</span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
      <Btn label="WHY IT'S FAIR" tone="blue" onClick={() => go("/fair")} />
    </div>
  );
}
