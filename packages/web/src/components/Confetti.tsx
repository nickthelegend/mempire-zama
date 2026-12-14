import { useEffect, useRef } from "react";

// A one-shot canvas confetti burst. Skipped entirely under prefers-reduced-motion.
const COLORS = ["#f7c948", "#ffe08a", "#9b6cff", "#3ddc97", "#ffffff", "#ff5c7a"];

export function Confetti({ run, count = 160 }: { run: boolean; count?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!run || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const c = ref.current!;
    const g = c.getContext("2d")!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = (c.width = innerWidth * dpr);
    const H = (c.height = innerHeight * dpr);
    const ps = Array.from({ length: count }, (_, i) => {
      const fromLeft = i % 2 === 0;
      return {
        x: fromLeft ? 0 : W,
        y: H * (0.55 + Math.random() * 0.2),
        vx: (fromLeft ? 1 : -1) * (6 + Math.random() * 10) * dpr,
        vy: -(12 + Math.random() * 12) * dpr,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.4,
        w: (7 + Math.random() * 7) * dpr,
        h: (4 + Math.random() * 5) * dpr,
        col: COLORS[i % COLORS.length],
      };
    });
    let raf = 0;
    const t0 = performance.now();
    const frame = (t: number) => {
      g.clearRect(0, 0, W, H);
      for (const p of ps) {
        p.vy += 0.42 * dpr;
        p.vx *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.r);
        g.fillStyle = p.col;
        g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1);
        g.restore();
      }
      if (t - t0 < 4200) raf = requestAnimationFrame(frame);
      else g.clearRect(0, 0, W, H);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [run, count]);
  return <canvas ref={ref} className="confetti" aria-hidden />;
}
