import { useState } from "react";
import { Btn, Panel } from "./kit.tsx";
import { api } from "../lib/api.ts";
import { player } from "../lib/burner.ts";
import { txUrl } from "../lib/config.ts";
import { loadInfo, refreshStats, useStats } from "../lib/hooks.ts";
import { deadline, signDaily } from "../lib/sign.ts";
import { buzz, sfx } from "../lib/sfx.ts";

const WEEK = [1, 2, 3, 4, 5, 6, 7];
const today = () => Math.floor(Date.now() / 86_400_000);

/** The Seeker app's daily Clock-In, on Zama: a signed claim that mints an encrypted Gem reward. */
export function Daily() {
  const me = player();
  const { stats, err } = useStats(me.address);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ text: string; tx?: string; bad?: boolean } | null>(null);
  const [stamp, setStamp] = useState(false);
  const day = today();
  const streak = stats?.streak ?? 0;
  const done = !!stats?.claimedToday || stats?.lastDay === day;
  const live = stats?.streak !== undefined;
  const ladder = done ? ((streak - 1) % 7) + 1 : (streak % 7) + 1;

  async function claim() {
    setBusy(true);
    setRes(null);
    try {
      const info = await loadInfo();
      if (!info.signDomain) throw new Error("Setup required: the relay doesn't expose Clock-In yet.");
      const d = deadline();
      const sig = await signDaily(me, info.signDomain, me.address, day, d);
      const r = await api.daily({ address: me.address, day, deadline: d.toString(), sig });
      setStamp(true);
      sfx("reward", 0.8);
      buzz([30, 40, 90]);
      setTimeout(() => setStamp(false), 2200);
      setRes({ text: "Clocked in. Your Gem reward was minted as an encrypted amount: reveal it in the Shop.", tx: r.tx });
      refreshStats();
    } catch (e) {
      setRes({ text: (e as Error).message, bad: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className="rise">
      <div className="between">
        <div>
          <h3 className="display" style={{ margin: 0, fontSize: 22 }}>Daily Clock-In</h3>
          <p className="dim small" style={{ margin: "2px 0 0" }}>{done ? "Clocked in. Next one at 00:00 UTC." : "One tap keeps your streak alive."}</p>
        </div>
        <div className="streak">
          <img src="/ui/item-streak.webp" alt="" />
          <b>{live ? streak : "–"}</b>
          <span>DAY STREAK</span>
        </div>
      </div>
      <div className="week">
        {WEEK.map((d) => (
          <div key={d} className={`day ${d < ladder || (done && d === ladder) ? "got" : ""} ${d === ladder && !done ? "now" : ""}`}>
            <span>D{d}</span>
            <img src={d === 7 ? "/ui/chest_magic.webp" : "/ui/item-gem.webp"} alt="" />
            {/* MempireArena.claimDaily: 10 + 5 per streak day after the first (public); your balance stays encrypted */}
            <small>+{10 + 5 * (d - 1)}</small>
          </div>
        ))}
      </div>
      {done ? (
        <div className="clocked"><img src="/ui/stamp.webp" alt="" /> <b className="display">CLOCKED IN</b></div>
      ) : (
        <Btn label="CLOCK IN" sub="+ encrypted Gems" size="lg" busy={busy} disabled={!live} onClick={claim} />
      )}
      {!live && !err ? <p className="dim small">Checking your streak on Sepolia…</p> : null}
      {err ? <p className="err">{err}</p> : null}
      {res ? <p className={res.bad ? "err" : "note"}>{res.text} {res.tx ? <a href={txUrl(res.tx)} target="_blank" rel="noreferrer">tx ↗</a> : null}</p> : null}
      {stamp ? <div className="bigstamp" aria-live="assertive"><b>CLOCKED IN</b><b className="d">DAY {ladder}</b></div> : null}
    </Panel>
  );
}
