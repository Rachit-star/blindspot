import { useEffect, useState } from "react";

const FREQS = [2.6, 3.3, 2.1, 3.7, 2.9];
const PHASES = [0.2, 1.4, 2.7, 0.9, 3.5];

export default function DotMatrixLoader({ speed = 1.25 }) {
  const [t, setT] = useState(0);

  useEffect(() => {
    let raf;
    const start = performance.now();
    const tick = (now) => {
      setT((now - start) / 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const dots = [];
  for (let r = 0; r < 5; r++) {
    const fromBottom = 4 - r;
    for (let c = 0; c < 5; c++) {
      const wave = 0.5 + 0.5 * Math.sin(t * speed * FREQS[c] + PHASES[c]);
      const level = 0.9 + wave * 4.1;
      const diff = level - fromBottom;

      let opacity = 0.12;
      if (diff >= 1) opacity = 0.96;
      else if (diff > 0) opacity = 0.12 + diff * 0.84;

      const isTopLit = diff > 0.45 && diff < 1.5;
      const color = r <= 1 ? "#7dd3fc" : "#5eead4";
      const glow =
        opacity > 0.55
          ? `0 0 ${isTopLit ? 12 : 7}px rgba(94, 234, 212, ${(opacity * 0.7).toFixed(2)})`
          : "none";

      dots.push(
        <span
          key={`${r}-${c}`}
          style={{
            width: 7,
            height: 7,
            borderRadius: "50%",
            backgroundColor: color,
            opacity,
            boxShadow: glow,
            transition: "background-color 0.15s",
          }}
        />
      );
    }
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(5, 7px)",
        gap: 6,
        padding: 14,
        borderRadius: 14,
        background: "rgba(6, 12, 20, 0.5)",
        border: "1px solid rgba(94, 234, 212, 0.2)",
      }}
      aria-label="Loading audit"
    >
      {dots}
    </div>
  );
}