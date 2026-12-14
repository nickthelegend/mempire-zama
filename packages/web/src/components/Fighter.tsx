import { useEffect, useRef } from "react";

/**
 * The fighter from its sprite sheet, walking in and then attacking, on a loop. Same 4x2 sheet the arena uses:
 * row 1 is the walk cycle, row 2 is ready, wind-up, strike, follow-through. Reduced motion shows the ready pose.
 */
const WALK = 110; // ms per walk frame (about 9 fps, the arena's pace for a normal walker)
const SCRIPT: [frame: number, ms: number][] = [
  ...Array.from({ length: 12 }, (_, i) => [i % 4, WALK] as [number, number]),
  [4, 260], [5, 300], [6, 170], [7, 220], [4, 260], [5, 260], [6, 170], [7, 260], [4, 520],
];
const WALK_MS = 12 * WALK;
const TOTAL = SCRIPT.reduce((s, [, ms]) => s + ms, 0);

function framePos(i: number): string {
  return `${((i % 4) * 100) / 3}% ${Math.floor(i / 4) * 100}%`;
}

export function Fighter({ ticker }: { ticker: string }) {
  const el = useRef<HTMLDivElement>(null);
  const url = `/art/sprites/${ticker.toLowerCase()}.webp`;
  useEffect(() => {
    const d = el.current;
    if (!d) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      d.style.backgroundPosition = framePos(4);
      d.style.left = "50%";
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = (now - t0) % TOTAL;
      let acc = 0;
      let f = 4;
      for (const [frame, ms] of SCRIPT) {
        if (t < acc + ms) { f = frame; break; }
        acc += ms;
      }
      d.style.backgroundPosition = framePos(f);
      // Walk in from the left to the middle, hold there for the attack, fade at the very end of the loop.
      const walk = Math.min(1, t / WALK_MS);
      d.style.left = `${8 + walk * 42}%`;
      d.style.opacity = String(t > TOTAL - 260 ? (TOTAL - t) / 260 : t < 160 ? t / 160 : 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [url]);
  return (
    <div className="fighter-stage" aria-label={`$${ticker} walking and attacking`} role="img">
      <div ref={el} className="fighter" style={{ backgroundImage: `url(${url})`, backgroundPosition: framePos(0) }} />
    </div>
  );
}
