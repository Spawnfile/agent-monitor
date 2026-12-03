// Serial queue for the initial backlog parse of tracked sessions: at most one task runs at a time. A task is
// "done" when its promise settles; the next waiting one then starts. Later live polling is not part of the queue.
// A running task also gives up its slot when cancelled or when it makes no progress for `stallMs`; its late settle
// then changes nothing.

export interface CatchUpTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

export const CATCH_UP_STALL_MS = 30_000;

interface Active { key: string; timer: unknown; onStall?: () => void }

export class CatchUpQueue {
  private waiting: { key: string; run: () => Promise<void>; onStall?: () => void }[] = [];
  private active: Active | undefined;

  constructor(
    private readonly stallMs = CATCH_UP_STALL_MS,
    private readonly timers: CatchUpTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
  ) {}

  /** Queues `run` under `key` (replacing a waiting entry with the same key). */
  add(key: string, run: () => Promise<void>, onStall?: () => void): void {
    this.cancel(key);
    this.waiting.push({ key, run, onStall });
    this.pump();
  }

  /** Moves a waiting entry to the front. No-op for a running or unknown key. */
  prioritize(key: string): void {
    const i = this.waiting.findIndex((w) => w.key === key);
    if (i > 0) this.waiting.unshift(...this.waiting.splice(i, 1));
  }

  /** Drops a waiting entry; a running one releases its slot at once. */
  cancel(key: string): void {
    this.waiting = this.waiting.filter((w) => w.key !== key);
    if (this.active?.key === key) this.release(this.active);
  }

  /** Drops every waiting entry (the running one is untouched); used before tearing everything down. */
  clear(): void {
    this.waiting = [];
  }

  /** Progress of the running task (e.g. a block was delivered): restarts its stall timer. */
  touch(key: string): void {
    const a = this.active;
    if (a?.key === key) this.arm(a);
  }

  private arm(a: Active): void {
    this.timers.clearTimeout(a.timer);
    a.timer = this.timers.setTimeout(() => { if (this.active !== a) return; this.release(a); a.onStall?.(); }, this.stallMs);
  }

  // The next start is deferred to a microtask so a burst of same-tick cancels (teardown of many sessions) settles first.
  private release(a: Active): void {
    if (this.active !== a) return;
    this.timers.clearTimeout(a.timer);
    this.active = undefined;
    queueMicrotask(() => this.pump());
  }

  private pump(): void {
    if (this.active) return;
    const next = this.waiting.shift();
    if (!next) return;
    const a: Active = { key: next.key, timer: undefined, onStall: next.onStall };
    this.active = a;
    this.arm(a);
    let p: Promise<void>;
    try { p = next.run(); } catch { p = Promise.resolve(); }
    const done = (): void => this.release(a);
    p.then(done, done);
  }
}
