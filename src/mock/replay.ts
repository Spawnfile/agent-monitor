// Deterministic playback of a MockScenario (spec §10.3). Pure: time comes from an injectable clock.
import type { GitSnapshot, SourceOp } from '../monitor/contracts';
import type { MockScenario } from './scenarios';

export type ReplaySpeed = 1 | 2 | 4;
export type ReplayEmit = (ops: SourceOp[], git: GitSnapshot | undefined) => void;

export interface ReplayClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultClock: ReplayClock = {
  now: () => globalThis.performance.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

export class Replay {
  private idx = 0;
  private tPos = 0;            // scenario time at anchor (or current time when paused)
  private anchorWall = 0;      // clock.now() at anchor while playing
  private timer: unknown = undefined;
  private isPlaying = false;
  private spd: ReplaySpeed = 1;

  constructor(
    readonly scenario: MockScenario,
    private readonly emit: ReplayEmit,
    private readonly clock: ReplayClock = defaultClock,
  ) {}

  /** Scenario time (ms) of the playhead. */
  get t(): number {
    if (!this.isPlaying) return this.tPos;
    const next = this.scenario.events[this.idx];
    const live = this.tPos + (this.clock.now() - this.anchorWall) * this.spd;
    return Math.min(live, next ? next.t : this.end);
  }
  get end(): number {
    const evs = this.scenario.events;
    return evs.length ? evs[evs.length - 1]!.t : 0;
  }
  get playing(): boolean { return this.isPlaying; }
  get speed(): ReplaySpeed { return this.spd; }
  get done(): boolean { return this.idx >= this.scenario.events.length; }

  play(): void {
    if (this.isPlaying || this.done) return;
    this.isPlaying = true;
    this.anchorWall = this.clock.now();
    this.schedule();
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.tPos = this.t;
    this.isPlaying = false;
    this.cancel();
  }

  /** Emit the next event immediately (pauses playback). Returns false at end. */
  step(): boolean {
    this.pause();
    const ev = this.scenario.events[this.idx];
    if (!ev) return false;
    this.idx++;
    this.tPos = ev.t;
    this.emit(ev.ops, ev.git);
    return true;
  }

  /** Clear consumer state: emits [{kind:'reset'}] with the scenario's initial Git snapshot, nothing else. */
  reset(): void {
    this.isPlaying = false;
    this.cancel();
    this.idx = 0;
    this.tPos = 0;
    this.emit([{ kind: 'reset' }], this.scenario.initialGit);
  }

  setSpeed(s: ReplaySpeed): void {
    if (s !== 1 && s !== 2 && s !== 4) throw new Error(`unsupported replay speed ${String(s)}`);
    if (s === this.spd) return;
    if (this.isPlaying) {
      this.tPos = this.t;
      this.anchorWall = this.clock.now();
      this.spd = s;
      this.cancel();
      this.schedule();
    } else {
      this.spd = s;
    }
  }

  /** Emit all remaining events as one batch (ops concatenated, latest Git snapshot) and stop at the end. */
  jumpToEnd(): void {
    this.pause();
    const rest = this.scenario.events.slice(this.idx);
    this.idx = this.scenario.events.length;
    this.tPos = this.end;
    if (!rest.length) return;
    const ops: SourceOp[] = [];
    let git: GitSnapshot | undefined;
    for (const ev of rest) {
      ops.push(...ev.ops);
      if (ev.git) git = ev.git;
    }
    this.emit(ops, git);
  }

  dispose(): void {
    this.isPlaying = false;
    this.cancel();
  }

  private cancel(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    const ev = this.scenario.events[this.idx];
    if (!ev) {
      this.tPos = this.end;
      this.isPlaying = false;
      return;
    }
    const delay = Math.max(0, (ev.t - this.t) / this.spd);
    this.timer = this.clock.setTimeout(() => this.fire(), delay);
  }

  private fire(): void {
    this.timer = undefined;
    if (!this.isPlaying) return;
    // Emit every event that is due (also covers coarse timers), keeping the anchor exact.
    const now = this.clock.now();
    const tNow = this.tPos + (now - this.anchorWall) * this.spd;
    let ev = this.scenario.events[this.idx];
    if (!ev) { this.schedule(); return; }
    do {
      this.idx++;
      this.tPos = ev.t;
      this.anchorWall = now - (tNow - ev.t) / this.spd;
      this.emit(ev.ops, ev.git);
      if (!this.isPlaying) return; // emit callback may pause/reset
      ev = this.scenario.events[this.idx];
    } while (ev && ev.t <= tNow);
    this.schedule();
  }
}
