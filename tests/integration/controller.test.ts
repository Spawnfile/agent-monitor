import { describe, it, expect } from 'vitest';
import { MonitorController, describeError, pickGitCwd } from '../../src/monitor/controller';
import { FakeClock } from '../../src/monitor/fakeClock';
import { scenarios, getScenario } from '../../src/mock/scenarios';
import { LogAccessError } from '../../src/claude/discovery';
import type { GitSnapshot, SourceOp } from '../../src/monitor/contracts';
import type { ViewModel } from '../../src/shared/types';
import { FakeLive, SESSION, deferred, flush, liveHarness, mockController, throwingDeps } from './helpers';

const pw = getScenario('parallel-worktrees')!;
const allOps = (id: string): SourceOp[] => getScenario(id)!.events.flatMap((e) => e.ops);
const finalGit = (id: string): GitSnapshot => {
  const s = getScenario(id)!;
  return [...s.events].reverse().find((e) => e.git)?.git ?? s.initialGit;
};
const P = 'mock-0001-parallel-worktrees:';

describe('Mock Mode isolation', () => {
  it('never calls live/git/timer deps (all of them throw) across every replay control', () => {
    const { c, calls, last } = mockController();
    for (const s of scenarios) {
      const clock = new FakeClock();
      expect(c.openMock(s.id, { clock, autoplay: true })).toBe(true);
      clock.advance(10_000);
      c.replayControl('pause');
      c.replayControl('step');
      c.replayControl('speed', 4);
      c.replayControl('play');
      clock.advance(1_000_000);
      c.replayControl('reset');
      c.replayControl('step');
      c.replayHandle!.jumpToEnd();
      c.refresh();
      c.select(last().agents[0]?.key ?? null);
      expect(last().mode).toBe('mock');
    }
    c.replayControl('scenario', 'merge-detached');
    expect(c.scenarioId).toBe('merge-detached');
    expect(calls).toEqual([]);
  });

  it('mock commit detail is synthetic and needs no git', async () => {
    const { c, calls } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    const sha = finalGit('parallel-worktrees').commits[0]!.sha;
    const text = await c.commitDetail(sha.slice(0, 7));
    expect(text).toMatch(new RegExp(`^Mock commit ${sha}`));
    expect(text).toContain('Mock Mode never runs git');
    expect(await c.commitDetail('not-a-sha')).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('unknown scenario id is rejected without changing mode', () => {
    const { c } = mockController();
    expect(c.openMock('nope')).toBe(false);
    expect(c.currentMode).toBe('none');
  });
});

describe('mode switching', () => {
  it('scenario switch clears all state (no agents of the previous scenario survive)', () => {
    const { c, last } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    c.select(`${P}mock-agent-0a`);
    expect(last().agents.length).toBe(5);
    c.openMock('merge-detached', { clock: new FakeClock() });
    expect(c.selectedAgent).toBeNull();
    const vm = last();
    expect(vm.agents).toEqual([]);
    expect(vm.activities).toEqual([]);
    expect(vm.state).toBe('empty');
    expect(vm.git.commits.map((x) => x.sha)).toEqual(getScenario('merge-detached')!.initialGit.commits.map((x) => x.sha));
    c.replayHandle!.jumpToEnd();
    expect(last().agents.every((a) => a.key.startsWith('mock-0002-merge-detached:'))).toBe(true);
  });

  it('live → mock disposes the live source and ignores late live ops and late git results', async () => {
    const gitD = deferred<GitSnapshot>();
    const h = liveHarness(() => gitD.promise);
    h.c.openLive(SESSION, '/home/u/.claude', ['/work/repo']);
    const src = h.sources[0]!;
    src.push(allOps('robustness'));
    expect(h.last().agents.length).toBeGreaterThan(0);
    h.c.openMock('parallel-worktrees', { clock: new FakeClock() });
    expect(src.disposed).toBe(true);
    src.push(allOps('merge-detached'));          // late ops from the old source
    gitD.resolve(finalGit('merge-detached'));    // late git result from the old source
    await flush();
    const vm = h.last();
    expect(vm.mode).toBe('mock');
    expect(vm.agents).toEqual([]);
    expect(vm.git).toMatchObject({ state: 'ok', repoRoot: '/mock/repo' });
    expect(vm.git.commits.map((x) => x.sha)).toEqual(pw.initialGit.commits.map((x) => x.sha));
    h.clock.advance(60_000);
    expect(h.gitCalls).toHaveLength(1); // no git polling continues in mock mode
  });

  it('mock → live starts from an empty, loading state with no mock data', async () => {
    const h = liveHarness();
    h.c.openMock('parallel-worktrees', { clock: new FakeClock() });
    h.c.replayHandle!.jumpToEnd();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    const first = h.models[h.models.length - 1]!;
    expect(first.mode).toBe('live');
    expect(first.agents).toEqual([]);
    expect(first.replay).toBeUndefined();
    expect(['loading', 'empty']).toContain(first.state);
    expect(first.git.commits).toEqual([]);
    await flush();
    expect(h.last().state).toBe('empty');
    expect(h.last().git.state).toBe('no-repo');
  });

  it('showIdle tears everything down', () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.c.showIdle('untrusted');
    expect(h.sources[0]!.disposed).toBe(true);
    expect(h.last()).toMatchObject({ mode: 'none', state: 'untrusted', agents: [] });
    expect(h.clock.pending).toBe(0);
  });
});

describe('replay determinism → ViewModel', () => {
  const endModel = (id: string): ViewModel => {
    const { c, last, acts } = mockController();
    c.openMock(id, { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    expect(last().activities).toEqual([]); // rows never travel inside the model
    return { ...last(), activities: acts.rows() };
  };

  it('jumpToEnd twice gives identical models; playing to the end equals jumpToEnd', () => {
    for (const s of scenarios) {
      const a = endModel(s.id);
      expect(JSON.stringify(endModel(s.id))).toBe(JSON.stringify(a));
      const clock = new FakeClock();
      const { c, last, acts } = mockController();
      c.openMock(s.id, { clock, autoplay: true });
      clock.advance(10_000_000);
      const played = { ...last(), activities: acts.rows() };
      expect(played.replay!.playing).toBe(false);
      expect({ ...played, replay: undefined }).toEqual({ ...a, replay: undefined });
    }
  });

  it('parallel-worktrees at end: nested tree, failed agent, verified/unknown commits, pending background shell', () => {
    const vm = endModel('parallel-worktrees');
    expect(vm.state).toBe('ok');
    const byId = new Map(vm.agents.map((a) => [a.agentId, a]));
    expect([...byId.keys()].sort()).toEqual([null, 'mock-agent-0a', 'mock-agent-0b', 'mock-agent-0c', 'mock-agent-0d'].sort());
    expect(byId.get('mock-agent-0d')).toMatchObject({ parentKey: `${P}mock-agent-0b`, parentResolved: true, status: 'completed', worktreePaths: ['/mock/repo-wt/feat-b'] });
    expect(byId.get('mock-agent-0a')).toMatchObject({ parentKey: `${P}root`, status: 'completed', worktreePaths: ['/mock/repo-wt/feat-a'] });
    expect(byId.get('mock-agent-0c')!.status).toBe('failed');
    const subj = (s: string) => vm.git.commits.find((c) => c.subject === s)!;
    for (const s of ['feat: add mock parser', 'fix: mock parser lint warnings']) {
      expect(subj(s).attributions).toEqual([expect.objectContaining({ agentKey: `${P}mock-agent-0a`, confidence: 'verified' })]);
    }
    expect(subj('docs: draft getting-started section').attributions).toEqual([
      expect.objectContaining({ agentKey: `${P}mock-agent-0d`, confidence: 'verified', activityId: expect.stringContaining(':tool:') }),
    ]);
    expect(subj('docs: add mock user guide').attributions).toEqual([]); // observed, never claimed → unknown
    const pending = vm.activities.filter((a) => a.state === 'pending');
    expect(pending.map((a) => [a.agentKey, a.category, a.summary])).toEqual([[`${P}mock-agent-0a`, 'shell', 'npm run watch']]);
    // Default scope 'committed': main has no claimed commits.
    expect(vm.git.worktrees.map((w) => w.path)).toEqual(['/mock/repo-wt/feat-a', '/mock/repo-wt/feat-b']);
    expect(vm.replay).toMatchObject({ scenario: 'parallel-worktrees', playing: false, t: vm.replay!.end });
    expect(vm.session).toMatchObject({ sessionId: 'mock:parallel-worktrees', title: 'Mock: Parallel agents + worktrees' });
    expect(vm.project).toBe('repo');
  });

  it('worktree scope option: active adds worktrees agents worked in, all lists every worktree; changes apply live', () => {
    const { c, last } = mockController({ worktreeScope: 'active' });
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    expect(last().git.worktrees.map((w) => w.path)).toEqual(['/mock/repo', '/mock/repo-wt/feat-a', '/mock/repo-wt/feat-b']);
    c.setOptions({ worktreeScope: 'committed' });
    expect(last().git.worktrees.map((w) => w.path)).toEqual(['/mock/repo-wt/feat-a', '/mock/repo-wt/feat-b']);
    expect(last().git.commits.length).toBeGreaterThan(1); // the graph keeps every loaded commit
    c.setOptions({ worktreeScope: 'all' });
    expect(last().git.worktrees.map((w) => w.path)).toEqual(['/mock/repo', '/mock/repo-wt/feat-a', '/mock/repo-wt/feat-b']);
    const data = c.paneData();
    expect([...data.worktreeCommits.keys()].sort()).toEqual(['/mock/repo-wt/feat-a', '/mock/repo-wt/feat-b']);
    expect(data.worktreeCommits.get('/mock/repo-wt/feat-a')).toHaveLength(2);
    expect(data.worktreeCommits.get('/mock/repo-wt/feat-b')).toHaveLength(1);
  });

  it('empty scenario maps to the empty state with an explanation and no-repo git', () => {
    const vm = endModel('empty');
    expect(vm.state).toBe('empty');
    expect(vm.message).toMatch(/no events/);
    expect(vm.git.state).toBe('no-repo');
  });

  it('play at the end restarts from the beginning', () => {
    const clock = new FakeClock();
    const { c, last } = mockController();
    c.openMock('merge-detached', { clock });
    c.replayHandle!.jumpToEnd();
    c.replayControl('play');
    expect(last().agents).toEqual([]);
    expect(last().replay!.playing).toBe(true);
    clock.advance(1e9);
    expect(last().agents.length).toBeGreaterThan(0);
  });
});

describe('live mode (fake LiveSource + fake collectGit)', () => {
  it('loading → empty → ok; collects git once on open for the session cwd', async () => {
    const h = liveHarness(async (_cwd, limit) => ({ ...finalGit('parallel-worktrees'), limit }), { commitLimit: 50 });
    h.c.openLive(SESSION, '/home/u/.claude', ['/work/repo']);
    const src = h.sources[0]!;
    expect(src).toMatchObject({ started: true, root: '/home/u/.claude', pollMs: 1500 });
    expect(h.models[0]!.state).toBe('loading');
    expect(h.models[0]!.git).toMatchObject({ state: 'disabled', message: 'Collecting Git data…' });
    expect(h.gitCalls).toEqual([{ cwd: '/work/repo', limit: 50 }]);
    await flush();
    expect(h.last().state).toBe('empty');
    src.push(allOps('parallel-worktrees'));
    const vm = h.last();
    expect(vm).toMatchObject({ mode: 'live', state: 'ok', updatedAt: 42, project: 'repo' });
    expect(vm.session!.title).toBe('Live title'); // control chars stripped
    expect(vm.git.commits.find((c) => c.subject === 'feat: add mock parser')!.attributions[0]!.confidence).toBe('verified');
    expect(vm.replay).toBeUndefined();
  });

  it('refreshes git on a timer and on new claims / git commands, never overlapping', async () => {
    const pending: ReturnType<typeof deferred<GitSnapshot>>[] = [];
    const h = liveHarness(() => { const d = deferred<GitSnapshot>(); pending.push(d); return d.promise; });
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    expect(h.gitCalls).toHaveLength(1);
    // While the first collect is in flight, ops with git commands + claims arrive, and a manual refresh.
    h.sources[0]!.push(allOps('parallel-worktrees'));
    h.c.refresh();
    expect(h.gitCalls).toHaveLength(1);
    pending[0]!.resolve(finalGit('parallel-worktrees'));
    await flush();
    expect(h.gitCalls).toHaveLength(2); // exactly one queued re-run
    h.clock.advance(60_000);
    expect(h.gitCalls).toHaveLength(2); // timer only arms after the run finishes
    pending[1]!.resolve(finalGit('parallel-worktrees'));
    await flush();
    h.clock.advance(4_999);
    expect(h.gitCalls).toHaveLength(2);
    h.clock.advance(1);
    expect(h.gitCalls).toHaveLength(3);
    pending[2]!.resolve(finalGit('parallel-worktrees'));
    await flush();
    // A non-git batch does not trigger; a new commit claim does.
    h.sources[0]!.push([]);
    expect(h.gitCalls).toHaveLength(3);
    const claimOps = getScenario('merge-detached')!.events.flatMap((e) => e.ops);
    h.sources[0]!.push(claimOps);
    expect(h.gitCalls).toHaveLength(4);
  });

  it('coalesces git triggers of a backlog catch-up into one request; live batches trigger as before', async () => {
    const gate = deferred<void>();
    FakeLive.gate = gate.promise;
    const h = liveHarness();
    try {
      h.c.openLive(SESSION, '/root', ['/work/repo']);
    } finally {
      FakeLive.gate = undefined;
    }
    expect(h.gitCalls).toHaveLength(1); // the initial request on open
    const src = h.sources[0]!;
    await flush();
    // Backlog blocks carrying historic claims and git shells: no per-block git request.
    src.push(allOps('parallel-worktrees'));
    src.push([]);
    await flush();
    expect(h.gitCalls).toHaveLength(1);
    gate.resolve();
    await flush();
    expect(h.gitCalls).toHaveLength(2); // one request for the whole catch-up
    // A later live batch with a new claim triggers one more.
    src.push(getScenario('merge-detached')!.events.flatMap((e) => e.ops));
    expect(h.gitCalls).toHaveLength(3);
  });

  it('collectGit rejection maps to git.state error', async () => {
    const h = liveHarness(() => Promise.reject(new Error('boom /secret/content')));
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    expect(h.last().git).toMatchObject({ state: 'error', message: 'git query failed' });
  });

  it('source errors map to the error state without log contents', async () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    h.sources[0]!.onError(new LogAccessError('/root/projects/x', 'EACCES'));
    expect(h.last()).toMatchObject({ state: 'error' });
    expect(h.last().message).toMatch(/Cannot read Claude Code logs at \/root\/projects\/x \(EACCES\)/);
    // With data present the model stays usable and carries the message.
    h.sources[0]!.push(allOps('robustness'));
    h.sources[0]!.onError(Object.assign(new Error('{"secret":"line content"}'), { code: 'EIO' }));
    expect(h.last().state).toBe('ok');
    expect(h.last().message).toBe('Session log could not be read (EIO).');
    expect(JSON.stringify(h.last().message)).not.toContain('secret');
  });

  it('commit detail goes through collector.commitDetail with the full sha of a known commit only', async () => {
    const g = finalGit('parallel-worktrees');
    const h = liveHarness(async () => g);
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    const sha = g.commits[1]!.sha;
    const text = await h.c.commitDetail(sha.slice(0, 8));
    expect(h.detailCalls).toEqual([{ repoRoot: '/mock/repo', sha }]);
    expect(text).not.toContain('\u001b');
    expect(await h.c.commitDetail('0000000')).toMatch(/not in the current commit graph/);
    expect(h.detailCalls).toHaveLength(1);
  });

  it('pollIntervalMs change reopens the live source; commitLimit change refreshes git', async () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    h.c.setOptions({ commitLimit: 300 });
    await flush();
    expect(h.gitCalls.at(-1)!.limit).toBe(300);
    h.c.setOptions({ pollMs: 3000 });
    expect(h.sources).toHaveLength(2);
    expect(h.sources[0]!.disposed).toBe(true);
    expect(h.sources[1]!.pollMs).toBe(3000);
  });

  it('dispose stops sources and timers', async () => {
    const h = liveHarness();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    await flush();
    expect(h.clock.pending).toBe(1); // git interval
    h.c.dispose();
    expect(h.sources[0]!.disposed).toBe(true);
    expect(h.clock.pending).toBe(0);
  });
});

describe('debounce', () => {
  it('coalesces bursts into one emit per window', () => {
    const timers = new FakeClock();
    const deps = { ...throwingDeps(), timers };
    const c = new MonitorController(deps, { debounceMs: 150 });
    const models: ViewModel[] = [];
    c.onModel((vm) => models.push(vm));
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    for (let i = 0; i < 20; i++) c.replayControl('step');
    expect(models).toHaveLength(0);
    timers.advance(149);
    expect(models).toHaveLength(0);
    timers.advance(1);
    expect(models).toHaveLength(1);
    expect(models[0]!.agents.length).toBeGreaterThan(0);
    timers.advance(10_000);
    expect(models).toHaveLength(1);
    c.dispose();
    c.replayControl('step');
    expect(timers.pending).toBe(0);
  });
});

describe('selection', () => {
  it('select notifies listeners once and is cleared when the agent disappears', () => {
    const { c } = mockController();
    const seen: (string | null)[] = [];
    c.onSelect((k) => seen.push(k));
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    c.replayHandle!.jumpToEnd();
    c.select(`${P}mock-agent-0d`);
    c.select(`${P}mock-agent-0d`);
    c.replayControl('reset');
    expect(seen).toEqual([null, `${P}mock-agent-0d`, null]); // openMock announces the cleared selection first
  });

  it('every source switch (scenario, mock→live, live→live, idle) clears the selection and announces null', async () => {
    const h = liveHarness();
    const seen: (string | null)[] = [];
    h.c.onSelect((k) => seen.push(k));
    h.c.openMock('parallel-worktrees', { clock: new FakeClock() });
    h.c.replayHandle!.jumpToEnd();
    h.c.select(`${P}mock-agent-0a`);
    h.c.replayControl('scenario', 'merge-detached');
    expect(h.c.selectedAgent).toBeNull();
    h.c.openLive(SESSION, '/root', ['/work/repo']);
    h.sources[0]!.push(allOps('robustness'));
    h.c.select('mock-0003-robustness:root');
    h.c.openLive({ ...SESSION, sessionId: 'other' }, '/root', ['/work/repo']);
    expect(h.c.selectedAgent).toBeNull();
    h.c.showIdle('no-session');
    expect(seen).toEqual([null, `${P}mock-agent-0a`, null, null, 'mock-0003-robustness:root', null, null]);
  });
});

describe('helpers', () => {
  it('pickGitCwd prefers a workspace folder below the session cwd', () => {
    expect(pickGitCwd('/home/u', ['/home/u/repo'])).toBe('/home/u/repo');
    expect(pickGitCwd('/home/u/repo/sub', ['/home/u/repo'])).toBe('/home/u/repo/sub');
    expect(pickGitCwd(undefined, ['C:\\work\\repo'])).toBe('C:\\work\\repo');
    expect(pickGitCwd('C:\\Work', ['c:\\work\\Repo'])).toBe('c:\\work\\Repo');
    expect(pickGitCwd(undefined, [])).toBeUndefined();
  });

  it('describeError never includes arbitrary error text', () => {
    expect(describeError(new Error('line: {"x":1}'))).toBe('Session log could not be read.');
    expect(describeError(new LogAccessError('/p', 'EPERM'))).toContain('/p (EPERM)');
  });
});
