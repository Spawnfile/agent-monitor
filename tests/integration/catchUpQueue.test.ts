import { describe, it, expect } from 'vitest';
import { CatchUpQueue, type CatchUpTimers } from '../../src/monitor/catchUpQueue';
import { Board } from '../../src/monitor/board';
import { FakeClock } from '../../src/monitor/fakeClock';
import type { ControllerDeps } from '../../src/monitor/controller';
import type { SessionInfo } from '../../src/shared/types';
import { FakeLive, deferred, flush } from './helpers';

describe('CatchUpQueue', () => {
  it('runs one task at a time in order and starts the next when the previous settles', async () => {
    const q = new CatchUpQueue();
    const log: string[] = [];
    const gates = { a: deferred<void>(), b: deferred<void>(), c: deferred<void>() };
    for (const k of ['a', 'b', 'c'] as const) q.add(k, () => { log.push(k); return gates[k].promise; });
    expect(log).toEqual(['a']);
    gates.a.resolve(); await flush();
    expect(log).toEqual(['a', 'b']);
    gates.b.resolve(); await flush();
    expect(log).toEqual(['a', 'b', 'c']);
  });

  it('prioritize moves a waiting entry to the front; cancel drops it; a failing task frees the slot', async () => {
    const q = new CatchUpQueue();
    const log: string[] = [];
    const g = deferred<void>();
    q.add('a', () => { log.push('a'); return g.promise; });
    q.add('b', async () => { log.push('b'); });
    q.add('c', async () => { log.push('c'); throw new Error('x'); });
    q.add('d', async () => { log.push('d'); });
    q.prioritize('d');
    q.cancel('b');
    g.resolve(); await flush(); await flush(); await flush();
    expect(log).toEqual(['a', 'd', 'c']);
  });
});

describe('Board catch-up queue', () => {
  const mk = (id: string): SessionInfo => ({ sessionId: id, title: id, cwd: '/w', mtimeMs: 1, file: `/h/${id}.jsonl` });
  function harness() {
    const sources: FakeLive[] = [];
    const deps: ControllerDeps = {
      createLiveSource: (root, session, onOps, pollMs, onError) => { const s = new FakeLive(root, session, onOps, pollMs, onError); sources.push(s); return s; },
      collectGit: () => Promise.resolve({ state: 'no-repo', message: '', worktrees: [], commits: [], limit: 1, truncated: false }),
      commitDetail: async () => '',
      timers: new FakeClock(1000),
      wallNow: () => 42,
    };
    return { sources, board: new Board(deps, { debounceMs: 0 }) };
  }
  const track = (b: Board, id: string, auto = true) => b.track({ kind: 'live', session: mk(id), claudeRoot: '/r', workspaceRoots: ['/w'] }, { auto });

  it('lists every session at once but starts parsing one session at a time', async () => {
    FakeLive.gate = undefined;
    const { sources, board } = harness();
    const g1 = deferred<void>();
    FakeLive.gate = g1.promise;
    track(board, 's1'); track(board, 's2'); track(board, 's3');
    FakeLive.gate = undefined;
    expect(board.tracked().map((t) => t.id)).toEqual(['s1', 's2', 's3']);
    expect(sources.map((s) => s.started)).toEqual([true, false, false]);
    g1.resolve(); await flush();
    expect(sources.map((s) => s.started)).toEqual([true, true, true]);
    board.dispose();
  });

  it('a focused session jumps ahead; a caught-up session polls live while others wait', async () => {
    const { sources, board } = harness();
    const g1 = deferred<void>();
    FakeLive.gate = g1.promise;
    track(board, 's1');
    FakeLive.gate = deferred<void>().promise; // s2 never finishes its catch-up
    track(board, 's2'); track(board, 's3');
    FakeLive.gate = undefined;
    board.setFocus('s3');
    g1.resolve(); await flush();
    expect(sources.map((s) => s.started)).toEqual([true, false, true]);
    // s1 is caught up: refreshAll polls it; s2 is still queued and is skipped
    const before = sources.map((s) => s.polls);
    board.refreshAll();
    expect(sources[0]!.polls).toBe(before[0]! + 1);
    expect(sources[1]!.polls).toBe(before[1]!);
    board.dispose();
  });

  it('disposing a board with 1 running and 3 queued sessions starts none of the queued', async () => {
    const { sources, board } = harness();
    FakeLive.gate = deferred<void>().promise;
    track(board, 's1');
    FakeLive.gate = undefined;
    track(board, 's2'); track(board, 's3'); track(board, 's4');
    expect(sources.map((s) => s.started)).toEqual([true, false, false, false]);
    board.dispose(); await flush();
    expect(sources.map((s) => s.started)).toEqual([true, false, false, false]);
  });

  it('a stalled first poll ends catch-up: one git request, then live triggers resume', async () => {
    const clock = new FakeClock(1000);
    let gits = 0;
    const sources: FakeLive[] = [];
    const deps: ControllerDeps = {
      createLiveSource: (root, session, onOps, pollMs, onError) => { const s = new FakeLive(root, session, onOps, pollMs, onError); sources.push(s); return s; },
      collectGit: () => { gits++; return Promise.resolve({ state: 'no-repo', message: '', worktrees: [], commits: [], limit: 1, truncated: false }); },
      commitDetail: async () => '',
      timers: clock,
      wallNow: () => 42,
    };
    const q = new CatchUpQueue(1000, { setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (h) => clock.clearTimeout(h as never) });
    const { MonitorController } = await import('../../src/monitor/controller');
    const c = new MonitorController(deps, { catchUpQueue: q } as never);
    FakeLive.gate = deferred<void>().promise; // first poll never settles
    c.openLive(mk('s1'), '/r', ['/w']);
    FakeLive.gate = undefined;
    await flush();
    const before = gits;
    clock.advance(1000); await flush();
    expect((c as unknown as { catchingUp: boolean }).catchingUp).toBe(false);
    expect(gits).toBeLessThanOrEqual(before + 1);
    c.dispose();
  });
});

describe('CatchUpQueue slot release', () => {
  function fakeTimers() {
    let now = 0; let id = 0;
    const t = new Map<number, { at: number; fn: () => void }>();
    const timers: CatchUpTimers = {
      setTimeout: (fn, ms) => { t.set(++id, { at: now + ms, fn }); return id; },
      clearTimeout: (h) => { t.delete(h as number); },
    };
    const advance = (ms: number): void => {
      now += ms;
      for (const [k, v] of [...t]) if (v.at <= now) { t.delete(k); v.fn(); }
    };
    return { timers, advance };
  }

  it('cancelling the running task frees its slot; its late settle does not release another', async () => {
    const q = new CatchUpQueue(1000, fakeTimers().timers);
    const log: string[] = [];
    const ga = deferred<void>(); const gb = deferred<void>();
    q.add('a', () => { log.push('a'); return ga.promise; });
    q.add('b', () => { log.push('b'); return gb.promise; });
    q.add('c', async () => { log.push('c'); });
    q.cancel('a');
    await flush();
    expect(log).toEqual(['a', 'b']);
    ga.resolve(); await flush();
    expect(log).toEqual(['a', 'b']); // b still holds the slot
    gb.resolve(); await flush();
    expect(log).toEqual(['a', 'b', 'c']);
  });

  it('a stalled task is released after the timeout, progress restarts the timer, late settle is harmless', async () => {
    const { timers, advance } = fakeTimers();
    const q = new CatchUpQueue(1000, timers);
    const log: string[] = [];
    const ga = deferred<void>(); const gb = deferred<void>();
    q.add('a', () => { log.push('a'); return ga.promise; });
    q.add('b', () => { log.push('b'); return gb.promise; });
    q.add('c', async () => { log.push('c'); });
    advance(900); q.touch('a'); advance(900);
    expect(log).toEqual(['a']);
    advance(200); await flush();
    expect(log).toEqual(['a', 'b']);
    ga.resolve(); await flush();
    expect(log).toEqual(['a', 'b']);
    advance(1000); await flush();
    expect(log).toEqual(['a', 'b', 'c']);
    gb.resolve(); await flush();
  });
});
