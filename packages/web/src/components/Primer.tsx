import { useEffect, useRef, useState } from "react";
import { Btn } from "./kit.tsx";

const SEEN = "mempire.primer.v3"; // v3 adds Ambush + Surge, so returning players see it once more
const EVENT = "mempire:primer";

const STEPS = [
  { img: "/ui/stamp.webp", text: "Pick up to 2 cards, tap a spot, SEAL." },
  { img: "/ui/lock.webp", text: "Both sides seal at once: nobody sees your drop first." },
  { img: "/ui/ambush.webp", text: "Set a secret ambush on one enemy lane. Units that walk into it lose 45% HP. A miss is never revealed." },
  { img: "/ui/surge.webp", text: "Each wave the chain rolls an encrypted surge: +35% HP and spell damage. Nobody can predict it." },
  { img: "/ui/crown.webp", text: "Most crowns after 4 waves wins. Tie → tower health." },
];

export const primerSeen = () => {
  try {
    return localStorage.getItem(SEEN) === "1";
  } catch {
    return true;
  }
};
const markSeen = () => {
  try {
    localStorage.setItem(SEEN, "1");
  } catch {
    /* ignore */
  }
};
/** Opens the how-to-play sheet (it lives in App, so it stays up while the match page loads underneath). */
export const openPrimer = () => window.dispatchEvent(new Event(EVENT));

export function PrimerHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  if (!open) return null;
  return <Primer onClose={() => { markSeen(); setOpen(false); }} />;
}

function Primer({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const x0 = useRef<number | null>(null);
  const last = i === STEPS.length - 1;
  const step = (d: number) => setI((k) => Math.max(0, Math.min(STEPS.length - 1, k + d)));
  const s = STEPS[i];
  return (
    <div className="scrim" role="dialog" aria-modal aria-label="How to play">
      <div
        className="sheet panel"
        onTouchStart={(e) => { x0.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => {
          if (x0.current === null) return;
          const dx = e.changedTouches[0].clientX - x0.current;
          x0.current = null;
          if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
        }}
      >
        <div className="in primer">
          <span className="tag gold">HOW TO PLAY · {i + 1}/{STEPS.length}</span>
          <img key={s.img} className="primer-art" src={s.img} alt="" />
          <p className="display primer-text" aria-live="polite">{s.text}</p>
          <div className="primer-dots" aria-hidden>
            {STEPS.map((_, k) => <i key={k} className={k === i ? "on" : ""} />)}
          </div>
          <div className="primer-btns">
            <Btn label="SKIP" tone="ghost" onClick={onClose} />
            <Btn label={last ? "LET'S GO" : "NEXT"} onClick={() => (last ? onClose() : step(1))} />
          </div>
        </div>
      </div>
    </div>
  );
}
