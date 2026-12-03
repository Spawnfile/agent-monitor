// Mounts a React tree in a dock panel and re-renders it on every panel update().
import { StrictMode, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

class Tick {
  v = 0;
  private subs = new Set<() => void>();
  bump(): void { this.v++; for (const s of this.subs) s(); }
  subscribe = (f: () => void): (() => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = (): number => this.v;
}

function Ticked({ tick, render }: { tick: Tick; render: () => ReactNode }) {
  useSyncExternalStore(tick.subscribe, tick.get);
  return <>{render()}</>;
}

export function mountReact(el: HTMLElement, render: () => ReactNode): { update(): void; dispose(): void } {
  const tick = new Tick();
  const root = createRoot(el);
  root.render(<StrictMode><Ticked tick={tick} render={render} /></StrictMode>);
  return { update: () => tick.bump(), dispose: () => root.unmount() };
}
