// Serial queue for the initial backlog parse of tracked sessions: at most one task runs at a time. A task is
// "done" when its promise settles; the next waiting one then starts. Later live polling is not part of the queue.

export class CatchUpQueue {
  private waiting: { key: string; run: () => Promise<void> }[] = [];
  private active: string | undefined;

  /** Queues `run` under `key` (replacing a waiting entry with the same key). */
  add(key: string, run: () => Promise<void>): void {
    this.cancel(key);
    this.waiting.push({ key, run });
    this.pump();
  }

  /** Moves a waiting entry to the front. No-op for a running or unknown key. */
  prioritize(key: string): void {
    const i = this.waiting.findIndex((w) => w.key === key);
    if (i > 0) this.waiting.unshift(...this.waiting.splice(i, 1));
  }

  /** Drops a waiting entry. A running one keeps its slot until its promise settles. */
  cancel(key: string): void {
    this.waiting = this.waiting.filter((w) => w.key !== key);
  }

  private pump(): void {
    if (this.active !== undefined) return;
    const next = this.waiting.shift();
    if (!next) return;
    this.active = next.key;
    const done = (): void => { this.active = undefined; this.pump(); };
    let p: Promise<void>;
    try { p = next.run(); } catch { p = Promise.resolve(); }
    p.then(done, done);
  }
}
