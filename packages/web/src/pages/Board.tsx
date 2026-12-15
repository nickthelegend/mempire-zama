import { useEffect, useState } from "react";
import { Btn, Panel } from "../components/kit.tsx";
import { type BoardRow, api } from "../lib/api.ts";
import { player } from "../lib/burner.ts";
import { addrUrl, short } from "../lib/config.ts";
import { go, loadInfo } from "../lib/hooks.ts";

export function Board() {
  const me = player().address.toLowerCase();
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    // The Emperor AI is the house, not a player: it gets its own line under the table instead of rank 1.
    Promise.all([api.leaderboard(), loadInfo()]).then(([r, info]) => {
      const ai = info.ai.toLowerCase();
      setAiRow(r.rows.find((x) => x.address.toLowerCase() === ai) ?? null);
      setRows(r.rows.filter((x) => x.address.toLowerCase() !== ai));
    }, (e: Error) => setErr(e.message));
  }, []);
  const [aiRow, setAiRow] = useState<BoardRow | null>(null);
  const plural = (n: number, w: string) => `${w}${n === 1 ? "" : "s"}`;
  return (
    <div className="stack">
      <div className="shophero duels">
        <img src="/ui/bg-duels.webp" alt="" />
        <h2 className="display boardtitle">Leaderboard</h2>
      </div>
      <Panel>
        <p className="dim small" style={{ marginTop: 0 }}>Counted on-chain. Only results are public.</p>
        {err ? <p className="err">{err}</p> : !rows ? <p className="dim">Loading…</p> : !rows.length ? <p className="dim">No battles yet. Be the first emperor.</p> : (
          <ol className="board">
            {rows.map((r, i) => (
              <li key={r.address} className={r.address.toLowerCase() === me ? "me" : ""}>
                <span className={`rank r${i + 1}`}>{i + 1}</span>
                <span className="bn">{r.address.toLowerCase() === me ? "You" : r.name && !r.name.startsWith("0x") ? r.name : `Player ${r.address.slice(-4)}`}<a className="mono dim" href={addrUrl(r.address)} target="_blank" rel="noreferrer">{short(r.address)}</a></span>
                <span className="bw"><b>{r.wins}</b> {plural(r.wins, "win")} <small className="dim">· {r.games} played</small></span>
              </li>
            ))}
          </ol>
        )}
        {aiRow ? <p className="dim small" style={{ marginBottom: 0 }}>The house: Mempire AI has won {aiRow.wins} of {aiRow.games} {plural(aiRow.games, "battle")}. Beat it to climb.</p> : null}
      </Panel>
      <Btn label="WHY IT'S FAIR" tone="blue" onClick={() => go("/fair")} />
    </div>
  );
}
