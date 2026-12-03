import { describe, it, expect } from 'vitest';
import { CatchUpQueue } from '../../src/monitor/catchUpQueue';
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
    // s1 is caught up: refresh still polls it although the queue is busy
    const before = sources[0]!.polls;
    sources[0]!.push([]);
    sources[0]!.pollNow();
    expect(sources[0]!.polls).toBe(before + 1);
    board.dispose();
  });
});
