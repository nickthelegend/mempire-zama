import { useState } from "react";
import { Btn, Panel } from "../components/kit.tsx";
import { addrUrl, short } from "../lib/config.ts";
import { useInfo } from "../lib/hooks.ts";

const ROWS: [string, string, string][] = [
  ["Your deck", "encrypted in your browser (euint8 × 8)", "nobody, ever: only the cards you play are revealed"],
  ["The shuffle", "Fisher–Yates with encrypted random indices (FHE.randEuint8), swaps done with FHE.select", "nobody: the order is never decrypted"],
  ["Your hand + next card", "4 + 1 encrypted bytes, ACL'd to your key", "you, through the Zama KMS (user decryption)"],
  ["Your drops each wave", "sealed together: slot + spot in one encrypted byte", "nobody until both sides have sealed"],
  ["Which card a drop plays", "chosen by FHE.select over your hand slots", "everyone, after the wave: only card + spot, with a KMS proof"],
  ["Your ambush lane", "sealed with your drops (euint8), compared with the enemy's encrypted drops under FHE (FHE.eq on lanes, FHE.and with \"is a unit\")", "you only. The world learns one bit per enemy drop, \"walked into an ambush\"; a trap that misses is never revealed"],
  ["Surge", "FHE.randEuint8(16) < 3 per seat per wave (18.75%), folded into the revealed spot byte", "everyone, with the wave's KMS proof: +35% HP and spell damage for that wave"],
  ["The chest card", "FHE.randEuint8(32) and a rarity roll", "everyone, once rolled: a KMS proof the contract checks"],
  ["Your Gems balance", "ERC-7984 confidential token (euint64); win rewards are 50 + FHE-random 0..31", "you, through the Zama KMS; the board shows wins, never balances"],
  ["A skin purchase", "enough = balance ≥ price on ciphertexts; pays select(enough, price, 0); never reverts", "you: a failed buy looks the same as a good one to everyone else"],
  ["Which skins you own", "one encrypted bool per skin (ebool), ORed in on purchase", "you"],
  ["The AI coach (opt-in)", "your signed consent adds the coach key to your hand's ACL for that match", "you and the coach, only after you sign. Switch it off and later hands stop being shared (access already granted to a past hand stays)"],
];

// Who can read what, at a glance. "after" = only once the wave is revealed with a KMS proof.
const WHO: [string, string, string, string, string][] = [
  ["Your hand", "yes", "no", "no", "no"],
  ["Your drop, this wave", "yes", "after", "after", "after"],
  ["Your ambush lane", "yes", "1 bit", "1 bit", "1 bit"],
  ["Surge roll", "after", "after", "after", "after"],
  ["Your Gems", "yes", "no", "no", "no"],
  ["Unplayed cards", "yes", "never", "never", "never"],
];

export function Fair() {
  const { info, err } = useInfo();
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="stack">
      <h2 className="h">Fair play</h2>
      <Panel>
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          Card battlers leak. A server that deals the cards sees every hand, and a player who sees your drop first can
          counter it. In Mempire on Zama the deal, the hands and the drops are <b>encrypted on-chain</b> with fully homomorphic
          encryption. The contract computes on ciphertexts it can't read.
        </p>
      </Panel>

      <Panel>
        <table className="whosees">
          <caption className="display">Who can see it</caption>
          <thead><tr><th /><th>You</th><th>Them</th><th>Server</th><th>Chain</th></tr></thead>
          <tbody>
            {WHO.map(([what, ...cols]) => (
              <tr key={what}><th scope="row">{what}</th>{cols.map((c, i) => <td key={i} className={c === "yes" ? "y" : c === "no" || c === "never" ? "n" : "a"}>{c === "yes" ? "✓" : c === "no" || c === "never" ? "🔒" : c}</td>)}</tr>
            ))}
          </tbody>
        </table>
        <p className="dim small" style={{ margin: "8px 0 0" }}>"after": revealed with a KMS proof once both sides sealed. "1 bit": they learn only whether their unit walked into it.</p>
      </Panel>

      <div className="faq">
        {ROWS.map(([what, how, who], i) => (
          <button key={what} className={`faqrow ${open === i ? "on" : ""}`} onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
            <span className="between"><b className="display">{what}</b><span className="tag purple">{open === i ? "−" : "+"}</span></span>
            {open === i ? (
              <span className="faqbody">
                <span><em>Stored as</em>{how}</span>
                <span><em>Who can read it</em>{who}</span>
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <Panel>
        <b className="display" style={{ fontSize: 18 }}>You can't play a card you don't hold</b>
        <p className="dim small" style={{ lineHeight: 1.5 }}>
          A sealed drop says "hand slot 2, left bridge", not "BTC". The contract picks the card out of your encrypted hand
          with FHE.select, then cycles it to the back of your queue and moves the next card in. A forged card id has no
          slot to come from.
        </p>
        <b className="display" style={{ fontSize: 18 }}>No reacting to the other side</b>
        <p className="dim small" style={{ lineHeight: 1.5 }}>
          Both sides seal before anything is decrypted. One seal per seat per wave, signed with EIP-712 by your key; a
          replayed or forged seal reverts.
        </p>
        <b className="display" style={{ fontSize: 18 }}>Anyone can replay the battle</b>
        <p className="dim small" style={{ lineHeight: 1.5, marginBottom: 0 }}>
          The seed and every revealed play are on-chain, and the engine is deterministic fixed-point. The relay settles the
          winner and the final state hash; replay the events and you get the same hash.
        </p>
      </Panel>

      <Panel>
        <b className="display" style={{ fontSize: 18 }}>Who pays gas</b>
        <p className="dim small" style={{ lineHeight: 1.5 }}>
          Your key lives in this browser and holds no ETH. The relay submits your signed, encrypted moves; the input proofs
          are bound to it, but it can't read or change them. It also plays the Emperor AI, from the AI's own hand, which it
          decrypts like any player: it never sees yours.
        </p>
        {info ? (
          <div className="stack" style={{ gap: 6 }}>
            <a className="txrow" href={addrUrl(info.contract)} target="_blank" rel="noreferrer"><span>MempireArena</span><span className="mono dim">{short(info.contract, 6)} ↗</span></a>
            <a className="txrow" href={addrUrl(info.relayer)} target="_blank" rel="noreferrer"><span>Relayer</span><span className="mono dim">{short(info.relayer, 6)} ↗</span></a>
            <a className="txrow" href={addrUrl(info.ai)} target="_blank" rel="noreferrer"><span>Emperor AI key</span><span className="mono dim">{short(info.ai, 6)} ↗</span></a>
            {info.gems ? <a className="txrow" href={addrUrl(info.gems)} target="_blank" rel="noreferrer"><span>MempireGems · ERC-7984</span><span className="mono dim">{short(info.gems, 6)} ↗</span></a> : null}
          </div>
        ) : err ? <p className="err">Relay offline: {err}</p> : <p className="dim small">Loading addresses…</p>}
      </Panel>
      <Btn label="BATTLE" size="lg" icon="/ui/play.webp" onClick={() => { window.location.hash = "/"; }} />
    </div>
  );
}
