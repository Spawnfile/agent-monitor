import { describe, expect, it } from 'vitest';
import { Board, IDLE_SESSION, MAX_TRACKED, buildPane, type SessionMessage } from '../../src/monitor/board';
import type { ControllerDeps, ControllerOptions } from '../../src/monitor/controller';
import { FakeClock } from '../../src/monitor/fakeClock';
import { MAX_SUBSCRIBED, type AgentView, type BoardModel, type SessionInfo, type ViewModel } from '../../src/shared/types';
import { ActivityMirror, FakeLive, SESSION, flush, throwingDeps } from './helpers';

function harness(opts: ControllerOptions = {}, deps?: ControllerDeps) {
  const calls: string[] = [];
  const clock = new FakeClock();
  const board = new Board(deps ?? { ...throwingDeps(calls), wallNow: () => 7 }, { debounceMs: 0, ...opts });
  /** board + sidebar (focused session) events */
  const log: string[] = [];
  /** panel stream: `type:session` per message; activity deltas once per batch run */
  const slog: string[] = [];
  const boards: BoardModel[] = [];
  const models: ViewModel[] = [];
  const msgs: SessionMessage[] = [];
  const acts = new Map<string, ActivityMirror>();
  board.onBoard((b) => { boards.push(b); log.push(`board:${b.focus}`); slog.push(`board:${b.focus}`); });
  board.onModel((vm) => { models.push(vm); log.push(`model:${vm.session?.sessionId ?? vm.mode}`); });
  board.onSelect((k) => log.push(`select:${k}`));
  board.onSession((m) => {
    msgs.push(m);
    const tag = `${m.type}:${m.session}`;
    if (m.type === 'activities') {
      if (!acts.has(m.session)) acts.set(m.session, new ActivityMirror());
      acts.get(m.session)!.apply(m);
    }
    if (m.type !== 'activities' || slog.at(-1) !== tag) slog.push(tag);
  });
  const mock = (scenario: string) => board.track({ kind: 'mock', scenario, clock });
  const actsOf = (id: string) => acts.get(id) ?? new ActivityMirror();
  return { board, calls, clock, log, slog, msgs, boards, models, actsOf, mock, lastBoard: () => boards[boards.length - 1]!, lastModel: () => models[models.length - 1]! };
}

function liveDeps() {
  const clock = new FakeClock(1000);
  const sources: FakeLive[] = [];
  const deps: ControllerDeps = {
    createLiveSource: (root, session, onOps, pollMs, onError) => {
      const s = new FakeLive(root, session, onOps, pollMs, onError);
      sources.push(s);
      return s;
    },
    collectGit: async (_cwd, limit) => ({ state: 'no-repo', worktrees: [], commits: [], limit, truncated: false }),
    commitDetail: async () => '',
    timers: clock,
    wallNow: () => 42,
  };
  return { deps, sources, clock };
}

const session = (id: string, title?: string): SessionInfo => ({ ...SESSION, sessionId: id, title });

describe('Board: tracking and focus', () => {
  it('one tracked session is the focus; its model, activities and selection are forwarded', () => {
    const h = harness();
    expect(h.mock('parallel-worktrees')).toBe(true);
    const id = 'mock:parallel-worktrees';
    expect(h.board.focus).toBe(id);
    expect(h.lastBoard()).toMatchObject({ focus: id, panes: [{ id, mode: 'mock' }] });
    expect(h.lastModel().session?.sessionId).toBe(id);
    h.board.focused.replayHandle!.jumpToEnd();
    expect(h.actsOf(id).rows().length).toBeGreaterThan(0);
    const key = h.lastModel().agents[0]!.key;
    h.board.focused.select(key);
    expect(h.log.at(-1)).toBe(`select:${key}`);
    expect(h.msgs.at(-1)).toEqual({ type: 'select', session: id, agentKey: key });
    expect(h.calls).toEqual([]);
    h.board.dispose();
  });

  it('nothing tracked: the idle controller streams as IDLE_SESSION', () => {
    const h = harness();
    h.board.showIdle('error', 'boom');
    expect(h.msgs.filter((m) => m.type === 'model').at(-1)).toMatchObject({ session: IDLE_SESSION, model: { mode: 'none', state: 'error' } });
    expect(h.board.snapshot().map((m) => `${m.type}:${m.session}`)).toEqual(['model:', 'activities:', 'select:', 'inspect:']);
    h.board.dispose();
  });

  it('two or more sessions: board overview without any session model until one is focused', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.log.length = 0;
    h.slog.length = 0;
    h.mock('merge-detached');
    expect(h.board.focus).toBeNull();
    expect(h.board.focused.currentMode).toBe('none');
    expect(h.log).toEqual(['board:null']);
    expect(h.slog).toEqual(['board:null']);
    expect(h.board.snapshot()).toEqual([]);
    h.board.showIdle('error', 'x');
    expect(h.log).toEqual(['board:null']);
    expect(h.slog).toEqual(['board:null']);
    expect(h.lastBoard().panes.map((p) => p.id)).toEqual(['mock:parallel-worktrees', 'mock:merge-detached']);

    h.log.length = 0;
    h.slog.length = 0;
    h.board.setFocus('mock:merge-detached');
    // board first, then the focused session's model and selection (sidebar) / full data (panel)
    expect(h.log).toEqual(['board:mock:merge-detached', 'model:mock:merge-detached', 'select:null']);
    const s = 'mock:merge-detached';
    expect(h.slog).toEqual(['board:mock:merge-detached', `model:${s}`, `activities:${s}`, `select:${s}`, `inspect:${s}`]);
    expect(h.msgs.find((m) => m.type === 'activities' && m.session === s)).toMatchObject({ reset: true });
    h.board.dispose();
  });

  it('only streamed sessions are forwarded, each with its own epoch and a reset when it starts streaming', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    const a = 'mock:parallel-worktrees';
    const b = 'mock:merge-detached';
    h.msgs.length = 0;
    h.board.setFocus(a);
    h.board.setFocus(b);
    h.board.setFocus(a);
    const resets = h.msgs.filter((m) => m.type === 'activities' && m.reset).map((m) => m.session);
    expect(resets).toEqual([a, b, a]);

    h.msgs.length = 0;
    h.board.replay('pause'); // merge-detached keeps playing in the background, unstreamed
    h.clock.advance(60_000);
    expect(h.msgs.every((m) => m.session === a)).toBe(true);
    expect(h.actsOf(a).rows().every((r) => r.agentKey.includes('parallel-worktrees'))).toBe(true);
    h.board.dispose();
  });

  it('untrack: the focused pane falls back to the board, a single remaining one becomes the focus', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.mock('windows-paths');
    h.board.setFocus('mock:windows-paths');
    const timersBefore = h.clock.pending;
    h.board.untrack('mock:windows-paths');
    expect(h.clock.pending).toBeLessThan(timersBefore); // its replay stopped
    expect(h.board.focus).toBeNull();
    h.board.untrack('mock:parallel-worktrees');
    expect(h.board.focus).toBe('mock:merge-detached');
    expect(h.lastModel().session?.sessionId).toBe('mock:merge-detached');
    h.board.untrack('nope');
    h.board.clear();
    expect(h.board.size).toBe(0);
    expect(h.lastBoard()).toEqual({ panes: [], focus: null });
    expect(h.lastModel().mode).toBe('none');
    h.board.dispose();
  });

  it(`caps at ${MAX_TRACKED}; tracking again by hand clears the auto mark; unknown scenarios are refused`, () => {
    const { deps } = liveDeps();
    const h = harness({}, deps);
    for (let i = 0; i < MAX_TRACKED; i++) expect(h.board.track({ kind: 'live', session: session(`s${i}`), claudeRoot: '/c', workspaceRoots: [] }, { auto: true })).toBe(true);
    expect(h.board.track({ kind: 'live', session: session('s9'), claudeRoot: '/c', workspaceRoots: [] })).toBe(false);
    expect(h.board.track({ kind: 'live', session: session('s0'), claudeRoot: '/c', workspaceRoots: [] })).toBe(true);
    expect(h.board.tracked().map((t) => t.auto)).toEqual([false, true, true, true, true, true]);
    h.board.clear();
    expect(h.mock('does-not-exist')).toBe(false);
    h.board.dispose();
  });

  it('live panes: title, running flag from the session scan, re-emitted when it changes', async () => {
    const { deps, sources } = liveDeps();
    const h = harness({}, deps);
    h.board.track({ kind: 'live', session: session('a', 'fix auth'), claudeRoot: '/c', workspaceRoots: [] });
    h.board.track({ kind: 'live', session: session('b'), claudeRoot: '/c', workspaceRoots: [] });
    await flush();
    expect(sources.map((s) => s.session.sessionId)).toEqual(['a', 'b']);
    expect(h.lastBoard().panes.map((p) => [p.title, p.mode, p.running])).toEqual([['fix auth', 'live', false], ['Session b', 'live', false]]);
    const n = h.boards.length;
    h.board.setRunning(new Set(['b', 'elsewhere']));
    expect(h.boards.length).toBe(n + 1);
    expect(h.lastBoard().panes.map((p) => p.running)).toEqual([false, true]);
    h.board.setRunning(new Set(['b']));
    expect(h.boards.length).toBe(n + 1); // nothing tracked changed
    h.board.untrack('a');
    expect(sources[0]!.disposed).toBe(true);
    h.board.dispose();
    expect(sources[1]!.disposed).toBe(true);
  });

  it('board messages are debounced; a focus change is sent at once', () => {
    const clock = new FakeClock();
    const deps: ControllerDeps = { ...throwingDeps(), timers: clock, wallNow: () => 7 };
    const board = new Board(deps, { debounceMs: 150 });
    const boards: BoardModel[] = [];
    board.onBoard((b) => boards.push(b));
    board.track({ kind: 'mock', scenario: 'parallel-worktrees', clock });
    expect(boards).toHaveLength(1); // first pane: focus moved from the idle view to it
    board.track({ kind: 'mock', scenario: 'merge-detached', clock });
    expect(boards).toHaveLength(2); // focus moved back to the board overview
    board.track({ kind: 'mock', scenario: 'windows-paths', clock });
    board.setRunning(new Set());
    expect(boards).toHaveLength(2);
    clock.advance(150);
    expect(boards).toHaveLength(3);
    expect(boards[2]!.panes).toHaveLength(3);
    board.dispose();
  });

  it("switching the focused mock's scenario re-keys its pane; a scenario already on the board is refused", () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.board.setFocus('mock:parallel-worktrees');
    h.board.replay('scenario', 'merge-detached');
    expect(h.board.focused.scenarioId).toBe('parallel-worktrees');
    h.board.replay('scenario', 'robustness');
    expect(h.board.focus).toBe('mock:robustness');
    expect(h.lastBoard().panes.map((p) => p.id)).toEqual(['mock:robustness', 'mock:merge-detached']);
    h.board.dispose();
  });

  it('worktree scope applies to every tracked session at once', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    for (const id of ['mock:parallel-worktrees', 'mock:merge-detached']) {
      h.board.setFocus(id);
      h.board.focused.replayHandle!.jumpToEnd();
    }
    const counts = () => h.lastBoard().panes.map((p) => p.worktrees.length);
    const committed = counts();
    h.board.setOptions({ worktreeScope: 'all' });
    const all = counts();
    expect(all.every((n, i) => n >= committed[i]!)).toBe(true);
    expect(all.some((n, i) => n > committed[i]!)).toBe(true);
    h.board.dispose();
  });
});

describe('Board: subscribed sessions', () => {
  const A = 'mock:parallel-worktrees';
  const B = 'mock:merge-detached';
  const C = 'mock:windows-paths';
  const types = (msgs: SessionMessage[], id: string) => msgs.filter((m) => m.session === id).map((m) => m.type).filter((t, i, a) => t !== 'activities' || a[i - 1] !== t);

  it('subscribing sends the full data of newly added sessions only; removed ones stop streaming', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.mock('windows-paths');
    h.board.setFocus(A);
    h.msgs.length = 0;
    h.board.subscribe([B, A, 'mock:unknown']);
    expect(new Set(h.msgs.map((m) => m.session))).toEqual(new Set([B])); // A is focused, already streamed; unknown ignored
    expect(types(h.msgs, B)).toEqual(['model', 'activities', 'select', 'inspect']);

    h.msgs.length = 0;
    h.board.subscribe([B, C]);
    expect(new Set(h.msgs.map((m) => m.session))).toEqual(new Set([C]));

    h.msgs.length = 0;
    h.board.subscribe([C]);
    expect(h.msgs).toEqual([]);
    h.clock.advance(60_000); // every replay keeps playing
    expect(new Set(h.msgs.map((m) => m.session))).toEqual(new Set([A, C]));
    expect(h.board.snapshot().map((m) => m.session).filter((x, i, a) => x !== a[i - 1])).toEqual([A, C]);
    h.board.dispose();
  });

  it('board overview: subscribed sessions keep streaming; focusing one of them only echoes its inspect target', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.board.subscribe([B]);
    expect(h.board.snapshot().every((m) => m.session === B)).toBe(true);
    h.msgs.length = 0;
    h.board.setFocus(B);
    expect(h.msgs).toEqual([{ type: 'inspect', session: B, target: null }]);
    h.msgs.length = 0;
    h.board.setFocus(A);
    expect(new Set(h.msgs.map((m) => m.session))).toEqual(new Set([A]));
    h.msgs.length = 0;
    h.board.setFocus(null);
    h.board.replay('step', undefined, B);
    expect(h.msgs.length).toBeGreaterThan(0);
    expect(h.msgs.every((m) => m.session === B)).toBe(true);
    h.board.dispose();
  });

  it('caps at MAX_SUBSCRIBED; a subscribed id starts streaming once tracked and stops when untracked', () => {
    const h = harness();
    h.board.subscribe([C, ...Array.from({ length: MAX_SUBSCRIBED + 3 }, (_, i) => `x${i}`), A]);
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    expect(h.board.snapshot()).toEqual([]); // A is past the cap
    h.msgs.length = 0;
    h.mock('windows-paths');
    expect(types(h.msgs, C)).toEqual(['model', 'activities', 'select', 'inspect']);
    h.board.untrack(C);
    h.msgs.length = 0;
    h.clock.advance(60_000);
    expect(h.msgs).toEqual([]);
    h.board.dispose();
  });

  it('focusing an already streamed session echoes its inspect target', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.board.subscribe([B]);
    h.board.setInspect({ kind: 'agent', id: 'k' }, B);
    h.msgs.length = 0;
    h.board.setFocus(B);
    expect(h.msgs).toEqual([{ type: 'inspect', session: B, target: { kind: 'agent', id: 'k' } }]);
    h.msgs.length = 0;
    h.board.setFocus(B);
    expect(h.msgs).toEqual([]);
    h.board.dispose();
  });

  it('switching the focused mock scenario sends nothing under the old id', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.board.setFocus(B);
    h.msgs.length = 0;
    h.board.replay('scenario', 'windows-paths');
    expect(h.msgs.some((m) => m.session === B)).toBe(false);
    expect(h.msgs.filter((m) => m.type === 'model')).toMatchObject([{ session: C, model: { session: { sessionId: C } } }]);
    h.msgs.length = 0;
    h.board.replay('scenario', 'nope');
    h.board.replay('scenario', 'parallel-worktrees'); // already on the board
    expect(h.msgs).toEqual([]);
    expect(h.board.tracked().map((t) => t.id)).toEqual([A, C]);
    h.board.dispose();
  });

  it('inspect targets are stored and re-sent per session', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.mock('merge-detached');
    h.board.setInspect({ kind: 'agent', id: 'x' }, B);
    h.board.setInspect({ kind: 'agent', id: 'y' }); // board overview: no focused session
    h.board.setInspect({ kind: 'agent', id: 'z' }, 'mock:unknown');
    h.board.subscribe([A, B]);
    expect(h.msgs.filter((m) => m.type === 'inspect').slice(-2)).toEqual([
      { type: 'inspect', session: A, target: null },
      { type: 'inspect', session: B, target: { kind: 'agent', id: 'x' } },
    ]);
    h.board.dispose();
  });
});

describe('buildPane', () => {
  it('parallel-worktrees at end: lead first, depth-first, latest activity, committed worktree with commit count', () => {
    const h = harness();
    h.mock('parallel-worktrees');
    h.board.focused.replayHandle!.jumpToEnd();
    const pane = h.lastBoard().panes[0]!;
    expect(pane).toMatchObject({ id: 'mock:parallel-worktrees', title: 'Mock: Parallel agents + worktrees', project: 'repo', state: 'ok', running: false });
    expect(pane.agents[0]).toMatchObject({ name: 'Lead agent', depth: 0 });
    expect(pane.agents[0]!.shortId).toBeUndefined();
    const ids = pane.agents.map((a) => a.shortId);
    expect(ids.indexOf('mock-ag')).toBeGreaterThan(0);
    const d = pane.agents.find((a) => a.key.endsWith('mock-agent-0d'))!;
    const b = pane.agents.find((a) => a.key.endsWith('mock-agent-0b'))!;
    expect(d.depth).toBe(2);
    expect(pane.agents.indexOf(d)).toBe(pane.agents.indexOf(b) + 1);
    const a = pane.agents.find((x) => x.key.endsWith('mock-agent-0a'))!;
    expect(a.latest?.tool).toBeDefined();
    expect(pane.worktrees).toEqual([{
      path: '/mock/repo-wt/feat-a', name: 'agent/feat-a', isMain: false, commits: 2,
      lastCommit: { sha: expect.any(String), subject: 'fix: mock parser lint warnings' },
    }, {
      path: '/mock/repo-wt/feat-b', name: 'agent/feat-b', isMain: false, commits: 1,
      lastCommit: { sha: expect.any(String), subject: 'docs: draft getting-started section' },
    }]);
    expect(pane.recentCommits.map((c) => [c.subject, c.agentName, c.worktree])).toEqual([
      ['fix: mock parser lint warnings', 'general-purpose', 'agent/feat-a'],
      ['feat: add mock parser', 'general-purpose', 'agent/feat-a'],
      ['docs: draft getting-started section', 'mock-writer', 'agent/feat-b'],
    ]);
    expect(pane.recentCommits[2]).toMatchObject({ agentKey: d.key, ts: expect.any(Number) });
    h.board.dispose();
  });

  it('agents with an unresolved parent follow the lead at depth 1', () => {
    const agent = (key: string, agentId: string | null, extra: Partial<AgentView> = {}): AgentView => ({
      key, agentId, parentKey: null, parentResolved: agentId === null, status: 'unknown', statusEvidence: '', launched: false,
      cwds: [], worktreePaths: [], toolCount: 0, errorCount: 0, ...extra,
    });
    const vm: ViewModel = {
      mode: 'live', state: 'ok', session: { sessionId: 's', mtimeMs: 0, file: 'f' }, activities: [], updatedAt: 1,
      diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 },
      agents: [agent('s:orphan', 'orphan1234567', { agentType: 'Explore', worktreePaths: ['/r/.claude/worktrees/agent-a1b2c3d4e5f6a7'] }), agent('s:root', null)],
      git: { state: 'ok', worktrees: [], commits: [], limit: 100, truncated: false },
    };
    const latest = new Map([['s:orphan', { id: 'x', seq: 1, agentKey: 's:orphan', kind: 'tool' as const, tool: 'Bash', summary: 'npm test', state: 'pending' as const }]]);
    const pane = buildPane({ id: 's', mode: 'live', vm, latest, worktreeCommits: new Map(), running: true });
    expect(pane.agents.map((a) => [a.name, a.depth, a.shortId])).toEqual([['Lead agent', 0, undefined], ['Explore', 1, 'orphan1']]);
    expect(pane.agents[1]).toMatchObject({ latest: { tool: 'Bash', summary: 'npm test', state: 'pending' } });
    expect(pane).toMatchObject({ title: 'Session s', running: true, worktrees: [] });
    expect(pane.recentCommits).toEqual([]);
  });

  it('recentCommits: this session\'s attributed commits only, newest authorTs first, at most 3', () => {
    const lead: AgentView = {
      key: 's:root', agentId: null, parentKey: null, parentResolved: true, status: 'unknown', statusEvidence: '', launched: false,
      cwds: [], worktreePaths: [], toolCount: 0, errorCount: 0,
    };
    const c = (sha: string, authorTs: number, agentKey?: string) => ({
      sha, parents: [], subject: `subj ${sha}`, authorTs, refs: [], worktreeHeads: [],
      attributions: agentKey ? [{ agentKey, confidence: 'verified' as const, evidence: 'e' }] : [],
    });
    const vm: ViewModel = {
      mode: 'live', state: 'ok', session: { sessionId: 's', mtimeMs: 0, file: 'f' }, activities: [], updatedAt: 1,
      diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 },
      agents: [lead],
      git: {
        state: 'ok', limit: 100, truncated: false,
        worktrees: [{ path: '/r/wt', head: 'c5', branch: 'feat', detached: false, isMain: false, prunable: false, agentKeys: [] }],
        commits: [c('c5', 50, 's:root'), c('c4', 40, 'other:root'), c('c3', 60), c('c2', 20, 's:root'), c('c1', 10, 's:root'), c('c0', 70, 's:root')],
      },
    };
    const pane = buildPane({ id: 's', mode: 'live', vm, latest: new Map(), worktreeCommits: new Map([['/r/wt', ['c2']]]), running: false });
    expect(pane.recentCommits).toEqual([
      { sha: 'c0', subject: 'subj c0', agentKey: 's:root', agentName: 'Lead agent', ts: 70 },
      { sha: 'c5', subject: 'subj c5', agentKey: 's:root', agentName: 'Lead agent', ts: 50, worktree: 'feat' },
      { sha: 'c2', subject: 'subj c2', agentKey: 's:root', agentName: 'Lead agent', ts: 20, worktree: 'feat' },
    ]);
  });
});
