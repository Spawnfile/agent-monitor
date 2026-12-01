// Deterministic manual clock (tests, scripts/mock-models.mjs). Implements the Replay/Controller clock shape.
import type { ReplayClock } from '../mock/replay';

export class FakeClock implements ReplayClock {
  private cur: number;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void; seq: number }>();

  constructor(start = 0) { this.cur = start; }

  now(): number { return this.cur; }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { at: this.cur + Math.max(0, ms), fn, seq: id });
    return id;
  }

  clearTimeout(h: unknown): void { this.timers.delete(h as number); }

  get pending(): number { return this.timers.size; }

  /** Moves time forward by `ms`, firing due timers in (time, creation) order. */
  advance(ms: number): void {
    const target = this.cur + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; seq: number }] | undefined;
      for (const e of this.timers) {
        if (e[1].at > target) continue;
        if (!next || e[1].at < next[1].at || (e[1].at === next[1].at && e[1].seq < next[1].seq)) next = e;
      }
      if (!next) break;
      this.timers.delete(next[0]);
      this.cur = Math.max(this.cur, next[1].at);
      next[1].fn();
    }
    this.cur = target;
  }
}
