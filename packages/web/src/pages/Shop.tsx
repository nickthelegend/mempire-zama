import { useEffect, useState } from "react";
import { Btn, Panel, Ribbon } from "../components/kit.tsx";
import { api } from "../lib/api.ts";
import { player } from "../lib/burner.ts";
import { txUrl } from "../lib/config.ts";
import { SKINS, equipSkin, equippedSkin, revealSkins, useGemsReveal } from "../lib/gems.ts";
import { loadInfo, refreshStats, useStats } from "../lib/hooks.ts";
import { deadline, signBuySkin } from "../lib/sign.ts";
import { sfx } from "../lib/sfx.ts";

export function Shop() {
  const me = player();
  const { stats, err } = useStats(me.address);
  const g = useGemsReveal();
  const [owned, setOwned] = useState<boolean[] | null>(null);
  const [ownErr, setOwnErr] = useState<string | null>(null);
  const [eq, setEq] = useState(equippedSkin());
  const [buying, setBuying] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ text: string; tx?: string; bad?: boolean } | null>(null);

  async function checkOwned() {
    if (!stats) return;
    setOwnErr(null);
    try {
      setOwned(await revealSkins(stats));
    } catch (e) {
      setOwnErr((e as Error).message);
    }
  }
  useEffect(() => {
    if (stats?.skinHandles && owned === null) void checkOwned();
  }, [stats]); // eslint-disable-line react-hooks/exhaustive-deps

  async function buy(skin: number) {
    setMsg(null);
    setBuying(skin);
    try {
      const info = await loadInfo();
      if (!info.signDomain) throw new Error("Setup required: the relay doesn't expose the shop yet.");
      const d = deadline();
      const sig = await signBuySkin(me, info.signDomain, me.address, skin, d);
      const r = await api.buy({ address: me.address, skin, deadline: d.toString(), sig });
      refreshStats();
      // The purchase never reverts: the contract moves min(price, balance-check) under FHE. Ask your key whether it worked.
      const fresh = await api.stats(me.address);
      const o = await revealSkins(fresh);
      setOwned(o);
      if (o[skin]) {
        sfx("reward", 0.7);
        setMsg({ text: `${SKINS[skin].name} is yours. The contract checked your encrypted balance without ever seeing it.`, tx: r.hash });
      } else {
        sfx("error", 0.5);
        setMsg({ text: "Not enough Gems. Nothing was spent, and nobody learned your balance: the contract's check stayed encrypted.", tx: r.hash, bad: true });
      }
      void g.reveal(fresh);
    } catch (e) {
      setMsg({ text: (e as Error).message, bad: true });
    } finally {
      setBuying(null);
    }
  }

  return (
    <div className="stack">
      <div className="shophero">
        <img src="/ui/bg-shop.webp" alt="" />
        <Ribbon text="SHOP" />
      </div>
      <Panel>
        <div className="between">
          <div className="row">
            <img src="/ui/item-gem.webp" alt="" width={48} height={48} />
            <div>
              <b className="display" style={{ fontSize: 26 }}>{g.gems ? g.gems.value.toLocaleString() : "🔒 ••••"}</b>
              <div className="dim small">Mempire Gems · ERC-7984 confidential token</div>
            </div>
          </div>
          {g.gems ? <Btn label="HIDE" tone="ghost" size="sm" style={{ width: 90 }} onClick={g.hide} /> : <Btn label="REVEAL" tone="blue" size="sm" style={{ width: 110 }} busy={g.busy} onClick={() => g.reveal(stats)} />}
        </div>
        <p className="dim small" style={{ marginBottom: 0 }}>
          Your balance is encrypted on Sepolia. Only your key can decrypt it, through the Zama KMS{g.gems?.ms ? ` (${(g.gems.ms / 1000).toFixed(1)} s)` : ""}. You earn Gems from wins (a random amount drawn under FHE) and the daily Clock-In.
        </p>
        {g.err ? <p className="err">{g.err}</p> : null}
        {err ? <p className="err">{err}</p> : null}
      </Panel>

      <h2 className="h" style={{ margin: "6px 0 0" }}>Arena skins</h2>
      <div className="skins">
        {SKINS.map((s) => {
          const mine = s.price === 0 || owned?.[s.id];
          return (
            <div key={s.id} className={`skin ${eq === s.id ? "eq" : ""}`}>
              <img src={s.art} alt="" />
              <b className="display">{s.name}</b>
              {mine ? (
                <Btn label={eq === s.id ? "EQUIPPED" : "EQUIP"} tone={eq === s.id ? "ghost" : "green"} size="sm" disabled={eq === s.id} onClick={() => { equipSkin(s.id); setEq(s.id); sfx("click"); }} />
              ) : (
                <Btn label={<><img src="/ui/item-gem.webp" alt="" width={20} height={20} /> {s.price}</>} size="sm" busy={buying === s.id} disabled={buying !== null} onClick={() => buy(s.id)} />
              )}
            </div>
          );
        })}
      </div>
      {ownErr ? <p className="err">{ownErr}</p> : owned === null && stats?.skinHandles ? <p className="dim small">Decrypting which skins you own…</p> : null}
      {msg ? (
        <p className={msg.bad ? "err" : "note"} role="status">
          {msg.text} {msg.tx ? <a href={txUrl(msg.tx)} target="_blank" rel="noreferrer">tx ↗</a> : null}
        </p>
      ) : null}
      <Panel>
        <b className="display" style={{ fontSize: 17 }}>How a confidential purchase works</b>
        <p className="dim small" style={{ lineHeight: 1.5, marginBottom: 0 }}>
          You sign "buy skin". The contract computes <span className="mono">enough = balance ≥ price</span> on ciphertexts, transfers <span className="mono">select(enough, price, 0)</span>, and ORs <span className="mono">enough</span> into your encrypted ownership flag. It never reverts, so a failed purchase looks exactly like a good one to everyone but you.
        </p>
      </Panel>
    </div>
  );
}
