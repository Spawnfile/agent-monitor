// Moves nodes from their old to their new position over a short time after a re-layout.
import { useEffect, useRef, useState } from 'react';
import type { XY } from './layout';

const MS = 240;
const ease = (t: number): number => 1 - (1 - t) ** 3;

export function useTween(target: Map<string, XY>, instant: boolean): Map<string, XY> {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  shownRef.current = shown;
  useEffect(() => {
    const from = shownRef.current;
    const moving = [...target].filter(([id, p]) => {
      const f = from.get(id);
      return f && (f.x !== p.x || f.y !== p.y);
    });
    if (instant || !moving.length) { setShown(target); return; }
    const t0 = performance.now();
    let raf = 0;
    const frame = (now: number): void => {
      const k = Math.min(1, (now - t0) / MS);
      if (k >= 1) { setShown(target); return; }
      const e = ease(k);
      const next = new Map(target);
      for (const [id, p] of moving) {
        const f = from.get(id)!;
        next.set(id, { x: f.x + (p.x - f.x) * e, y: f.y + (p.y - f.y) * e });
      }
      setShown(next);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, instant]);
  // Nodes that are new to `target` and not yet in `shown` appear at their target position at once.
  return shown === target ? target : withNew(shown, target);
}

function withNew(shown: Map<string, XY>, target: Map<string, XY>): Map<string, XY> {
  let missing = false;
  for (const id of target.keys()) if (!shown.has(id)) { missing = true; break; }
  if (!missing) return shown;
  const out = new Map(shown);
  for (const [id, p] of target) if (!out.has(id)) out.set(id, p);
  return out;
}
