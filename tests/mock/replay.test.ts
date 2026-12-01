import { describe, it, expect } from 'vitest';
import { Replay, type ReplayClock } from '../../src/mock/replay';
import { scenarios, getScenario, type MockScenario } from '../../src/mock/scenarios';
import type { GitSnapshot, SourceOp } from '../../src/monitor/contracts';

class FakeClock implements ReplayClock {
  private cur = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void; seq: number }>();
  now(): number { return this.cur; }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { at: this.cur + ms, fn, seq: id });
    return id;
  }
  clearTimeout(h: unknown): void { this.timers.delete(h as number); }
  get pending(): number { return this.timers.size; }
  advance(ms: number): void {
    const target = this.cur + ms;
    for (;;) {
      const next = [...this.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[1].seq - b[1].seq)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.cur = Math.max(this.cur, next[1].at);
      next[1].fn();
    }
    this.cur = target;
  }
}

type Emitted = { at: number; ops: SourceOp[]; git: GitSnapshot | undefined };

function harness(s: MockScenario) {
  const clock = new FakeClock();
  const log: Emitted[] = [];
  const r = new Replay(s, (ops, git) => log.push({ at: clock.now(), ops, git }), clock);
  return { clock, log, r };
}

const pw = getScenario('parallel-worktrees')!;
const endOf = (s: MockScenario) => s.events.at(-1)?.t ?? 0;

describe('Replay', () => {
  it('reset emits only the reset op (with initial git) and clears position', () => {
    const { log, r } = harness(pw);
    r.reset();
    expect(log).toHaveLength(1);
    expect(log[0]!.ops).toEqual([{ kind: 'reset' }]);
    expect(log[0]!.git).toBe(pw.initialGit);
    r.step(); r.step();
    r.reset();
    expect(log.at(-1)!.ops).toEqual([{ kind: 'reset' }]);
    expect(r.t).toBe(0);
    expect(r.playing).toBe(false);
  });

  it('plays all events at scenario times at 1x, deterministically', () => {
    const run = () => {
      const { clock, log, r } = harness(pw);
      r.reset();
      r.play();
      clock.advance(pw.events.at(-1)!.t + 1000);
      return { log, r };
    };
    const a = run();
    const b = run();
    expect(a.log.length).toBe(pw.events.length + 1);
    expect(a.log.slice(1).map((e) => e.at)).toEqual(pw.events.map((e) => e.t));
    expect(a.log.slice(1).map((e) => e.ops)).toEqual(pw.events.map((e) => e.ops));
    expect(JSON.stringify(a.log)).toBe(JSON.stringify(b.log));
    expect(a.r.playing).toBe(false);
    expect(a.r.t).toBe(a.r.end);
  });

  it('speed 2x/4x halves/quarters wall time, also when changed mid-play', () => {
    for (const s of [2, 4] as const) {
      const { clock, log, r } = harness(pw);
      r.setSpeed(s);
      r.play();
      clock.advance(endOf(pw));
      expect(log.map((e) => e.at)).toEqual(pw.events.map((e) => e.t / s));
    }
    const { clock, log, r } = harness(pw);
    r.play();
    const mid = pw.events[10]!.t;
    clock.advance(mid);
    expect(r.t).toBe(mid);
    r.setSpeed(4);
    clock.advance((endOf(pw) - mid) / 4);
    expect(log.length).toBe(pw.events.length);
    expect(log.slice(11).map((e) => e.at)).toEqual(pw.events.slice(11).map((e) => mid + (e.t - mid) / 4));
  });

  it('pause stops emission and keeps t; play resumes from there', () => {
    const { clock, log, r } = harness(pw);
    r.play();
    clock.advance(5000);
    const n = log.length;
    r.pause();
    expect(r.t).toBe(5000);
    expect(clock.pending).toBe(0);
    clock.advance(100_000);
    expect(log.length).toBe(n);
    r.play();
    const next = pw.events[n]!;
    clock.advance(next.t - 5000 - 1);
    expect(log.length).toBe(n);
    clock.advance(1);
    expect(log.length).toBe(n + 1);
  });

  it('step emits exactly the next event and pauses', () => {
    const { log, r } = harness(pw);
    r.play();
    expect(r.step()).toBe(true);
    expect(r.playing).toBe(false);
    expect(log[0]!.ops).toBe(pw.events[0]!.ops);
    r.step();
    expect(log[1]!.git).toBe(pw.events[1]!.git);
    expect(r.t).toBe(pw.events[1]!.t);
  });

  it('jumpToEnd emits remaining ops in one batch with latest git', () => {
    const { clock, log, r } = harness(pw);
    r.reset();
    r.step();
    r.jumpToEnd();
    expect(log).toHaveLength(3);
    expect(log[2]!.ops).toEqual(pw.events.slice(1).flatMap((e) => e.ops));
    expect(log[2]!.git).toBe([...pw.events].reverse().find((e) => e.git)!.git);
    expect(r.t).toBe(r.end);
    r.play();
    clock.advance(1_000_000);
    expect(log).toHaveLength(3);
    expect(r.step()).toBe(false);
    r.jumpToEnd();
    expect(log).toHaveLength(3);
  });

  it('play-through and step-through produce the same op stream for every scenario', () => {
    for (const s of scenarios) {
      const a = harness(s);
      a.r.reset(); a.r.play(); a.clock.advance(endOf(s) + 1);
      const b = harness(s);
      b.r.reset(); while (b.r.step()) { /* step */ }
      const c = harness(s);
      c.r.reset(); c.r.jumpToEnd();
      const flat = (l: Emitted[]) => l.flatMap((e) => e.ops);
      expect(flat(a.log)).toEqual(flat(b.log));
      expect(flat(c.log)).toEqual(flat(b.log));
    }
  });

  it('empty scenario: reset emits no-repo git, play ends immediately', () => {
    const { clock, log, r } = harness(getScenario('empty')!);
    r.reset();
    r.play();
    clock.advance(1000);
    expect(log).toHaveLength(1);
    expect(log[0]!.git?.state).toBe('no-repo');
    expect(r.end).toBe(0);
    expect(r.playing).toBe(false);
  });

  it('rejects unsupported speeds', () => {
    const { r } = harness(pw);
    expect(() => r.setSpeed(3 as 1)).toThrow();
  });
});
