// Activity rows travel as deltas (never inside the model); full detail is fetched on demand.
import { describe, it, expect } from 'vitest';
import { FakeClock } from '../../src/monitor/fakeClock';
import { ACTIVITY_BATCH, COMMITS_MAX, MAX_DETAIL_READS } from '../../src/monitor/controller';
import { Timeline, Transcript, bigOutput } from '../../src/mock/builders';
import { getScenario } from '../../src/mock/scenarios';
import type { FileRef, GitSnapshot, SourceOp } from '../../src/monitor/contracts';
import { LiveFiles, SESSION, deferred, flush, liveHarness, mockController } from './helpers';

const allOps = (id: string): SourceOp[] => getScenario(id)!.events.flatMap((e) => e.ops);

/** n Bash calls with `bytes` of stdout each, spread over `agents` subagent transcripts (+ root). */
export function bulkOps(n: number, bytes: number, agents = 1, sessionId = SESSION.sessionId): SourceOp[] {
  const tl = new Timeline(`bulk-${n}`);
  const root = new Transcript(tl, { sessionId, agentId: null, cwd: '/work/repo', gitBranch: 'main' });
  root.prompt(0, 'synthetic bulk');
  const ts = Array.from({ length: agents }, (_, i) => new Transcript(tl, { sessionId, agentId: `bulk-${i}`, cwd: '/work/repo', gitBranch: 'main' }));
  const out = bigOutput('bulk', bytes);
  for (let i = 0; i < n; i++) ts[i % agents]!.shell(10 + i * 2, 11 + i * 2, `echo step ${i}`, { stdout: out });
  return tl.build().flatMap((e) => e.ops);
}

describe('activity delta stream', () => {
  it('model never carries rows; deltas: reset on open, only changed rows afterwards, new epoch on every switch/reset', () => {
    const { c, acts, models } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    const e0 = acts.deltas.at(-1)!;
    expect(e0).toMatchObject({ reset: true, rows: [], total: 0 });
    c.replayControl('step'); c.replayControl('step');
    const before = acts.deltas.length;
    c.replayControl('step');
    const d = acts.deltas.slice(before);
    expect(d.every((x) => !x.reset && x.epoch === e0.epoch)).toBe(true);
    const total = d.at(-1)!.total;
    expect(d.flatMap((x) => x.rows).length).toBeLessThan(total + 1);
    expect(models.every((m) => m.activities.length === 0)).toBe(true);

    c.replayHandle!.jumpToEnd();
    const rowsAtEnd = acts.rows().length;
    expect(rowsAtEnd).toBe(acts.deltas.at(-1)!.total);
    c.replayControl('reset');               // 'reset' op inside the state
    const r = acts.deltas.at(-1)!;
    expect(r).toMatchObject({ reset: true, rows: [], total: 0 });
    expect(r.epoch).toBeGreaterThan(e0.epoch);
    c.replayControl('scenario', 'robustness');
    const s = acts.deltas.at(-1)!;
    expect(s.reset).toBe(true);
    expect(s.epoch).toBeGreaterThan(r.epoch);
  });

  it('going idle sends an empty reset', () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.push(allOps('robustness'));
    expect(h.acts.rows().length).toBeGreaterThan(0);
    h.c.showIdle('no-session');
    expect(h.acts.deltas.at(-1)).toMatchObject({ reset: true, rows: [], total: 0 });
    expect(h.acts.rows()).toEqual([]);
  });

  it('resync = reset + all rows in batches of ≤ ACTIVITY_BATCH', () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.push(bulkOps(4500, 16));
    const msgs = h.c.activityResync();
    expect(msgs.map((m) => [m.reset, m.rows.length])).toEqual([[true, ACTIVITY_BATCH], [false, ACTIVITY_BATCH], [false, 4500 + 1 - 2 * ACTIVITY_BATCH]]);
    expect(new Set(msgs.map((m) => m.epoch)).size).toBe(1);
    expect(new Set(msgs.flatMap((m) => m.rows.map((r) => r.id))).size).toBe(4501); // + the prompt row
    // the regular delta stream continues in the same epoch
    expect(h.acts.deltas.at(-1)!.epoch).toBe(msgs[0]!.epoch);
  });
});

describe('activity detail on demand', () => {
  function setup() {
    const h = liveHarness();
    const files = new LiveFiles();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.readRangeImpl = files.read;
    h.sources[0]!.push(files.withOffsets(bulkOps(6, 70 * 1024)));
    const shells = h.acts.rows().filter((r) => r.category === 'shell');
    return { h, files, shells };
  }

  it('re-reads the full result from the source file (rows only carry a preview)', async () => {
    const { h, files, shells } = setup();
    const row = shells[0]!;
    expect(row.result!.preview.length).toBeLessThanOrEqual(400);
    expect(row.result!.hasMore).toBe(true);
    const d = await h.c.activityDetail(row.id);
    expect(d!.error).toBeUndefined();
    expect(d!.command).toBe('echo step 0');
    expect(d!.result!.stdout!.length).toBeGreaterThan(60 * 1024);
    expect(files.reads).toHaveLength(1);
  });

  it('changed / unreadable file → short error from the reducer / LiveSource, no log content', async () => {
    const { h, files, shells } = setup();
    files.scramble();
    const a = await h.c.activityDetail(shells[0]!.id);
    expect(a).toMatchObject({ result: null, error: expect.stringMatching(/changed or moved/) });
    expect(a!.error).not.toContain('xxxx');
    h.sources[0]!.readRangeImpl = () => Promise.reject(new Error('transcript file was replaced or truncated'));
    const b = await h.c.activityDetail(shells[1]!.id);
    expect(b!.error).toBe('transcript file was replaced or truncated');
    expect(await h.c.activityDetail('no-such-id')).toMatchObject({ result: null, error: expect.stringMatching(/unknown activity/) });
    expect(await h.c.activityDetail('')).toBeUndefined();
  });

  it('stale replies after a source switch are dropped; at most MAX_DETAIL_READS reads in flight', async () => {
    const { h, files, shells } = setup();
    const gates: ReturnType<typeof deferred<void>>[] = [];
    let inFlight = 0, peak = 0;
    h.sources[0]!.readRangeImpl = async (f: FileRef, o: number, l: number) => {
      inFlight++; peak = Math.max(peak, inFlight);
      const g = deferred<void>(); gates.push(g); await g.promise;
      inFlight--;
      return files.read(f, o, l);
    };
    const ps = shells.map((r) => h.c.activityDetail(r.id));
    await flush();
    expect(gates).toHaveLength(MAX_DETAIL_READS);
    for (let i = 0; i < shells.length; i++) { gates[i]!.resolve(); await flush(); }
    const res = await Promise.all(ps);
    expect(peak).toBe(MAX_DETAIL_READS);
    expect(res.every((r) => r && !r.error && r.result)).toBe(true);

    // switch while a read is pending → undefined (stale)
    const pending = h.c.activityDetail(shells[0]!.id);
    await flush();
    h.c.openMock('empty', { clock: new FakeClock() });
    gates.at(-1)!.resolve();
    expect(await pending).toBeUndefined();
  });

  it('mock rows resolve inline without any file access', async () => {
    const { c, acts, calls } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    const big = acts.rows().find((r) => r.summary === 'npm run build')!;
    const d = await c.activityDetail(big.id);
    expect(d!.result!.stdout!.length).toBeGreaterThan(big.result!.preview.length);
    expect(calls).toEqual([]);
  });
});

describe('load more commits', () => {
  it('live: +200 per request up to the cap, recollects without overlap, resets on switch; mock: no-op', async () => {
    const gits: ReturnType<typeof deferred<GitSnapshot>>[] = [];
    const h = liveHarness((_c, limit) => { const d = deferred<GitSnapshot>(); gits.push(d); void limit; return d.promise; }, { commitLimit: 100 });
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.c.loadMoreCommits(); // queued behind the in-flight collect
    expect(h.gitCalls.map((g) => g.limit)).toEqual([100]);
    gits[0]!.resolve({ state: 'no-repo', worktrees: [], commits: [], limit: 100, truncated: false });
    await flush();
    expect(h.gitCalls.map((g) => g.limit)).toEqual([100, 300]);
    for (let i = 0; i < 40; i++) h.c.loadMoreCommits();
    gits[1]!.resolve({ state: 'no-repo', worktrees: [], commits: [], limit: 300, truncated: false });
    await flush();
    expect(h.gitCalls.at(-1)!.limit).toBe(COMMITS_MAX);
    h.c.openLive({ ...SESSION, sessionId: 'other' }, '/root', ['/work/repo']);
    expect(h.gitCalls.at(-1)!.limit).toBe(100);

    const m = mockController();
    m.c.openMock('parallel-worktrees', { clock: new FakeClock() });
    m.c.loadMoreCommits();
    expect(m.calls).toEqual([]);
  });
});

describe('performance: 20k activities', () => {
  it('after loading 20k activities, one new event posts < 50 KB; every model < 200 KB', async () => {
    const h = liveHarness(async () => {
      const g = getScenario('merge-detached')!.events.at(-1)!.git ?? getScenario('merge-detached')!.initialGit;
      return g;
    });
    const files = new LiveFiles();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.readRangeImpl = files.read;
    await flush();
    const ops = files.withOffsets(bulkOps(20_000, 8 * 1024, 50));
    const t0 = performance.now();
    h.sources[0]!.push(ops);
    const loadMs = performance.now() - t0;
    expect(h.acts.rows().length).toBe(20_001);
    const resync = h.c.activityResync();
    const resyncBytes = resync.reduce((n, m) => n + JSON.stringify({ type: 'activities', ...m }).length, 0);

    // one new event
    const nModels = h.models.length, nDeltas = h.acts.deltas.length;
    const tl = new Timeline('one-more');
    const t = new Transcript(tl, { sessionId: SESSION.sessionId, agentId: 'bulk-3', cwd: '/work/repo', gitBranch: 'main' });
    t.shell(9_000_000, 9_000_001, 'echo one more', { stdout: bigOutput('x', 8 * 1024) });
    const t1 = performance.now();
    h.sources[0]!.push(files.withOffsets(tl.build().flatMap((e) => e.ops)));
    const updateMs = performance.now() - t1;
    const newModels = h.models.slice(nModels).map((m) => JSON.stringify({ type: 'model', model: m }).length);
    const newDeltas = h.acts.deltas.slice(nDeltas).map((d) => JSON.stringify({ type: 'activities', ...d }).length);
    const total = [...newModels, ...newDeltas].reduce((a, b) => a + b, 0);
    const allModelMax = Math.max(...h.models.map((m) => JSON.stringify({ type: 'model', model: m }).length));
    // Reported in the integration summary.
    process.stdout.write(`[perf] load 20k: ${loadMs.toFixed(0)} ms; resync ${resync.length} msgs ${(resyncBytes / 1e6).toFixed(2)} MB; ` +
      `one event: ${updateMs.toFixed(1)} ms, models ${newModels.join('+')} B, deltas ${newDeltas.join('+')} B, total ${total} B; max model ${allModelMax} B\n`);
    expect(h.acts.deltas.slice(nDeltas).flatMap((d) => d.rows)).toHaveLength(1);
    expect(total).toBeLessThan(50 * 1024);
    expect(allModelMax).toBeLessThan(200 * 1024);
    const det = await h.c.activityDetail(h.acts.rows().at(-1)!.id);
    expect(det!.result!.stdout!.length).toBeGreaterThanOrEqual(8 * 1024 - 1);
  }, 120_000);
});

describe('git refresh trigger from finished git shell commands', () => {
  const shellOps = (cmd: string): SourceOp[] => {
    const tl = new Timeline(`trig-${cmd}`);
    const root = new Transcript(tl, { sessionId: SESSION.sessionId, agentId: null, cwd: '/work/repo', gitBranch: 'main' });
    root.prompt(0, 'go');
    root.shell(10, 11, cmd, { stdout: 'ok' });
    return tl.build().flatMap((e) => e.ops);
  };

  it('a finished `git commit` Bash call refreshes git; a non-git command does not', async () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.push([]); // first batch ends catch-up
    await flush();
    const base = h.gitCalls.length;
    h.sources[0]!.push(shellOps('echo hello'));
    await flush();
    expect(h.gitCalls.length).toBe(base);
    h.sources[0]!.push(shellOps('git commit -m x'));
    await flush();
    expect(h.gitCalls.length).toBe(base + 1);
  });

  it('manual refresh and git-command triggers ask the collector for fresh data; the initial open does not', async () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    expect(h.gitFresh[0]).toBeFalsy();
    h.c.refresh();
    await flush();
    expect(h.gitFresh.at(-1)).toBe(true);
    h.sources[0]!.push(shellOps('git status'));
    await flush();
    expect(h.gitFresh.at(-1)).toBe(true);
  });
});
