import type { CSSProperties, ReactNode } from "react";
import { ARCHETYPE_COST, ARCHETYPE_NAMES, ARCH_ICON, ROSTER, artOf } from "../lib/roster.ts";
import { sfx } from "../lib/sfx.ts";

type Tone = "gold" | "blue" | "green" | "ghost" | "red";
export function Btn({ label, sub, onClick, tone = "gold", size = "md", disabled, busy, icon, style, type = "button" }: {
  label: ReactNode; sub?: ReactNode; onClick?: () => void; tone?: Tone; size?: "sm" | "md" | "lg";
  disabled?: boolean; busy?: boolean; icon?: string; style?: CSSProperties; type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={`btn ${tone === "gold" ? "" : tone} ${size === "md" ? "" : size}`}
      disabled={disabled || busy}
      onPointerDown={() => sfx("click", 0.45)}
      onClick={onClick}
      style={style}
      aria-busy={busy || undefined}
    >
      <span>
        {busy ? <i className="spin" aria-label="working" /> : (
          <>
            <b className="lbl">{icon ? <img className="ic" src={icon} alt="" /> : null}{label}</b>
            {sub ? <small className="sub">{sub}</small> : null}
          </>
        )}
      </span>
    </button>
  );
}

export function Panel({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={`panel ${className}`} style={style}>
      <div className="in">{children}</div>
    </div>
  );
}

export function Ribbon({ text }: { text: string }) {
  return (
    <div className="ribbon" role="heading" aria-level={2}>
      <img src="/ui/ribbon.webp" alt="" />
      <b>{text}</b>
    </div>
  );
}

export function Card({ id, sel, dim, hidden, cost = true, className = "", style }: {
  id: number | null; sel?: boolean; dim?: boolean; hidden?: boolean; cost?: boolean; className?: string; style?: CSSProperties;
}) {
  if (id === null || hidden || id < 0 || id >= ROSTER.length) {
    return (
      <div className={`card hidden ${className}`} style={{ ...style, ["--h" as string]: 265 }} aria-label="sealed card">
        <span className="q">🔒</span>
      </div>
    );
  }
  const c = ROSTER[id];
  return (
    <div className={`card ${sel ? "sel" : ""} ${dim ? "dim" : ""} ${className}`} style={{ ...style, ["--h" as string]: c.hue }} aria-label={`${c.ticker}, ${ARCHETYPE_NAMES[c.archetype]}, costs ${ARCHETYPE_COST[c.archetype]}`}>
      <img className="art" src={artOf(id)} alt="" loading="lazy" />
      <span className="arch"><img src={`/ui/${ARCH_ICON[c.archetype]}.webp`} alt="" /></span>
      {cost ? <span className="cost">{ARCHETYPE_COST[c.archetype]}</span> : null}
      <span className="foot">${c.ticker}</span>
      {dim ? <span className="lock"><img src="/ui/lock.webp" alt="" /></span> : null}
    </div>
  );
}

export function Chip({ icon, value, label }: { icon: string; value: ReactNode; label: string }) {
  return (
    <span className="chip" aria-label={`${label} ${value}`} title={label}>
      <img src={icon} alt="" />
      {value}
    </span>
  );
}
