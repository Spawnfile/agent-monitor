import { describe, it, expect } from 'vitest';
import { boardTarget, routeWebviewMessage, type MessageTarget } from '../../src/monitor/routing';
import { mockController } from './helpers';
import { FakeClock } from '../../src/monitor/fakeClock';
import { Board, MAX_INSPECT_TARGETS, parseStoredInspects } from '../../src/monitor/board';
import { DEFAULT_VIEW_PREFS, MAX_SUBSCRIBED, type HostMessage, type InspectTarget, type ViewPrefs } from '../../src/shared/types';
import { flush, throwingDeps } from './helpers';

function recorder() {
  const log: unknown[][] = [];
  const t: MessageTarget = {
    ready: () => log.push(['ready']),
    subscribe: (ids) => log.push(['subscribe', ids]),
    selectAgent: (k, s) => log.push(['selectAgent', k, s]),
    commitDetail: (sha, s) => log.push(['commitDetail', sha, s]),
    activityDetail: (id, s) => log.push(['activityDetail', id, s]),
    loadMoreCommits: (s) => log.push(['loadMoreCommits', s]),
    refresh: () => log.push(['refresh']),
    replay: (a, v, s) => log.push(['replay', a, v, s]),
    focusSession: (id) => log.push(['focusSession', id]),
    untrackSession: (id) => log.push(['untrackSession', id]),
    trackSession: (id) => log.push(['trackSession', id]),
    setPrefs: (p) => log.push(['setPrefs', p]),
    inspect: (target, s) => log.push(['inspect', target, s]),
  };
  return { t, log };
}

describe('webview message routing', () => {
  it('dispatches every valid message type', () => {
    const { t, log } = recorder();
    const valid = [
      { type: 'ready' },
      { type: 'selectAgent', agentKey: 's:a' },
      { type: 'selectAgent', agentKey: null },
      { type: 'commitDetail', sha: 'abcdef1' },
      { type: 'refresh' },
      { type: 'activityDetail', id: 'act-1' },
      { type: 'loadMoreCommits' },
      { type: 'replay', action: 'play' },
      { type: 'replay', action: 'speed', value: 2 },
      { type: 'replay', action: 'scenario', value: 'empty' },
      { type: 'focusSession', id: 'mock:empty' },
      { type: 'focusSession', id: null },
      { type: 'untrackSession', id: 'abc' },
      { type: 'trackSession' },
      { type: 'setPrefs', prefs: DEFAULT_VIEW_PREFS },
      { type: 'inspect', target: { kind: 'commit', id: 'abc1234' } },
      { type: 'inspect', target: null },
      { type: 'subscribe', sessions: [] },
      { type: 'subscribe', sessions: ['a', 'b'] },
      { type: 'selectAgent', agentKey: 'k', session: 'a' },
      { type: 'commitDetail', sha: 'abcdef1', session: 'a' },
      { type: 'activityDetail', id: 'x', session: 'a' },
      { type: 'loadMoreCommits', session: 'a' },
      { type: 'replay', action: 'step', session: 'a' },
      { type: 'inspect', target: null, session: 'a' },
      { type: 'trackSession', id: 'gone' },
    ];
    for (const m of valid) expect(routeWebviewMessage(m, t)).toBe(true);
    expect(log).toEqual([
      ['ready'], ['selectAgent', 's:a', undefined], ['selectAgent', null, undefined], ['commitDetail', 'abcdef1', undefined], ['refresh'],
      ['activityDetail', 'act-1', undefined], ['loadMoreCommits', undefined],
      ['replay', 'play', undefined, undefined], ['replay', 'speed', 2, undefined], ['replay', 'scenario', 'empty', undefined],
      ['focusSession', 'mock:empty'], ['focusSession', null], ['untrackSession', 'abc'], ['trackSession', undefined], ['setPrefs', DEFAULT_VIEW_PREFS],
      ['inspect', { kind: 'commit', id: 'abc1234' }, undefined], ['inspect', null, undefined],
      ['subscribe', []], ['subscribe', ['a', 'b']],
      ['selectAgent', 'k', 'a'], ['commitDetail', 'abcdef1', 'a'], ['activityDetail', 'x', 'a'], ['loadMoreCommits', 'a'],
      ['replay', 'step', undefined, 'a'], ['inspect', null, 'a'], ['trackSession', 'gone'],
    ]);
  });

  it('drops invalid / hostile messages', () => {
    const { t, log } = recorder();
    const invalid: unknown[] = [
      null, undefined, 'ready', 42, [], {}, { type: 'nope' },
      { type: 'selectAgent' }, { type: 'selectAgent', agentKey: 5 }, { type: 'selectAgent', agentKey: 'x'.repeat(400) },
      { type: 'commitDetail', sha: 'HEAD' }, { type: 'commitDetail', sha: 'abc; rm -rf /' }, { type: 'commitDetail', sha: '--output=/tmp/x' },
      { type: 'activityDetail' }, { type: 'activityDetail', id: '' }, { type: 'activityDetail', id: 'x'.repeat(300) }, { type: 'activityDetail', id: 7 },
      { type: 'replay', action: 'exec' }, { type: 'replay', action: 'scenario', value: { id: 'x' } }, { type: 'replay', action: 'scenario', value: 'x'.repeat(200) },
      { type: 'focusSession' }, { type: 'focusSession', id: '' }, { type: 'focusSession', id: 3 }, { type: 'focusSession', id: 'x'.repeat(300) },
      { type: 'untrackSession', id: null }, { type: 'untrackSession', id: '' }, { type: 'untrackSession' },
      { type: 'setPrefs' }, { type: 'setPrefs', prefs: {} }, { type: 'setPrefs', prefs: { ...DEFAULT_VIEW_PREFS, worktreeScope: 'mine' } },
      { type: 'setPrefs', prefs: { ...DEFAULT_VIEW_PREFS, sections: { ...DEFAULT_VIEW_PREFS.sections, agents: 'yes' } } },
      { type: 'inspect' }, { type: 'inspect', target: { kind: 'file', id: 'x' } }, { type: 'inspect', target: { kind: 'agent', id: '' } },
      { type: 'inspect', target: { kind: 'activity', id: 'x'.repeat(300) } },
      { type: 'subscribe' }, { type: 'subscribe', sessions: 'a' }, { type: 'subscribe', sessions: [''] }, { type: 'subscribe', sessions: [3] },
      { type: 'subscribe', sessions: Array.from({ length: MAX_SUBSCRIBED + 1 }, (_, i) => `s${i}`) },
      { type: 'selectAgent', agentKey: null, session: '' }, { type: 'loadMoreCommits', session: 5 }, { type: 'replay', action: 'play', session: 'x'.repeat(300) },
    ];
    for (const m of invalid) expect(routeWebviewMessage(m, t)).toBe(false);
    expect(log).toEqual([]);
  });

  it('routes into the controller (replay controls, unknown scenario/speed ignored)', () => {
    const { c, last } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    const target: MessageTarget = {
      ...recorder().t,
      ready: () => undefined,
      selectAgent: (k) => c.select(k),
      commitDetail: () => undefined,
      activityDetail: () => undefined,
      loadMoreCommits: () => c.loadMoreCommits(),
      refresh: () => c.refresh(),
      replay: (a, v) => c.replayControl(a, v),
    };
    routeWebviewMessage({ type: 'replay', action: 'speed', value: 3 }, target);
    expect(last().replay!.speed).toBe(1);
    routeWebviewMessage({ type: 'replay', action: 'speed', value: 4 }, target);
    expect(last().replay!.speed).toBe(4);
    routeWebviewMessage({ type: 'replay', action: 'scenario', value: 'does-not-exist' }, target);
    expect(c.scenarioId).toBe('parallel-worktrees');
    routeWebviewMessage({ type: 'replay', action: 'step' }, target);
    expect(last().replay!.t).toBeGreaterThanOrEqual(0);
    routeWebviewMessage({ type: 'replay', action: 'scenario', value: 'robustness' }, target);
    expect(c.scenarioId).toBe('robustness');
  });

  it('session messages act on the board: focus, untrack; detail messages reach only the focused session', () => {
    const board = new Board({ ...throwingDeps(), wallNow: () => 0 }, { debounceMs: 0 });
    const clock = new FakeClock();
    for (const id of ['parallel-worktrees', 'merge-detached']) board.track({ kind: 'mock', scenario: id, clock });
    const target: MessageTarget = {
      ...recorder().t,
      selectAgent: (k) => board.focused.select(k),
      replay: (a, v) => board.replay(a, v),
      focusSession: (id) => board.setFocus(id),
      untrackSession: (id) => board.untrack(id),
    };
    routeWebviewMessage({ type: 'focusSession', id: 'mock:merge-detached' }, target);
    expect(board.focus).toBe('mock:merge-detached');
    expect(board.focused.scenarioId).toBe('merge-detached');
    routeWebviewMessage({ type: 'replay', action: 'speed', value: 4 }, target);
    expect(board.focused.getModel().replay!.speed).toBe(4);
    routeWebviewMessage({ type: 'focusSession', id: 'mock:parallel-worktrees' }, target);
    expect(board.focused.getModel().replay!.speed).toBe(1);
    routeWebviewMessage({ type: 'focusSession', id: 'mock:unknown' }, target);
    expect(board.focus).toBe('mock:parallel-worktrees');
    routeWebviewMessage({ type: 'focusSession', id: null }, target);
    expect(board.focus).toBeNull();
    expect(board.focused.currentMode).toBe('none');
    routeWebviewMessage({ type: 'untrackSession', id: 'mock:parallel-worktrees' }, target);
    expect(board.tracked().map((t) => t.id)).toEqual(['mock:merge-detached']);
    expect(board.focus).toBe('mock:merge-detached');
    board.dispose();
  });

  it('inspect targets are kept per session, re-sent after model/activities/select on focus change, dropped on untrack', () => {
    const board = new Board({ ...throwingDeps(), wallNow: () => 0 }, { debounceMs: 0 });
    const clock = new FakeClock();
    for (const id of ['parallel-worktrees', 'merge-detached']) board.track({ kind: 'mock', scenario: id, clock });
    const log: string[] = [];
    board.onSession((m) => {
      if (m.type === 'inspect') log.push(`inspect:${m.target ? `${m.target.kind}:${m.target.id}` : null}`);
      else if (m.type !== 'activities' || log.at(-1) !== 'activities') log.push(m.type);
    });
    const target: MessageTarget = { ...recorder().t, focusSession: (id) => board.setFocus(id), untrackSession: (id) => board.untrack(id), inspect: (t, s) => board.setInspect(t, s) };

    routeWebviewMessage({ type: 'inspect', target: { kind: 'agent', id: 'ignored' } }, target); // board overview: no session
    routeWebviewMessage({ type: 'focusSession', id: 'mock:parallel-worktrees' }, target);
    routeWebviewMessage({ type: 'inspect', target: { kind: 'commit', id: 'c1' } }, target);
    routeWebviewMessage({ type: 'focusSession', id: 'mock:merge-detached' }, target);
    routeWebviewMessage({ type: 'focusSession', id: 'mock:parallel-worktrees' }, target);
    expect(log).toEqual([
      'model', 'activities', 'select', 'inspect:null',
      'model', 'activities', 'select', 'inspect:null',
      'model', 'activities', 'select', 'inspect:commit:c1',
    ]);
    expect(board.inspectTarget).toEqual({ kind: 'commit', id: 'c1' });
    routeWebviewMessage({ type: 'inspect', target: null }, target);
    expect(board.inspectTarget).toBeNull();
    routeWebviewMessage({ type: 'inspect', target: { kind: 'activity', id: 'a1' } }, target);
    routeWebviewMessage({ type: 'untrackSession', id: 'mock:parallel-worktrees' }, target);
    board.track({ kind: 'mock', scenario: 'parallel-worktrees', clock });
    routeWebviewMessage({ type: 'focusSession', id: 'mock:parallel-worktrees' }, target);
    expect(board.inspectTarget).toBeNull();
    board.dispose();
  });

  it('inspect store: live ids only, capped, restored, invalid stored entries skipped', () => {
    const board = new Board({ ...throwingDeps(), wallNow: () => 0 }, { debounceMs: 0 });
    const stored: [string, InspectTarget][][] = [];
    board.onInspectStore((e) => stored.push(e));
    const many = Array.from({ length: MAX_INSPECT_TARGETS + 5 }, (_, i): [string, InspectTarget] => [`s${i}`, { kind: 'agent', id: `a${i}` }]);
    const parsed = parseStoredInspects([...many, ['bad', { kind: 'file', id: 'x' }], 'junk', ['', { kind: 'agent', id: 'a' }]]);
    expect(parsed).toHaveLength(MAX_INSPECT_TARGETS);
    expect(parsed[0]![0]).toBe('s5');
    expect(parseStoredInspects(undefined)).toEqual([]);
    board.restoreInspects(parsed);
    board.track({ kind: 'mock', scenario: 'empty', clock: new FakeClock() });
    board.setInspect({ kind: 'commit', id: 'c' });
    expect(stored.at(-1)).toHaveLength(MAX_INSPECT_TARGETS - 1); // s5 evicted, mock id never stored
    expect(stored.at(-1)!.some(([id]) => id === 's5' || id.startsWith('mock:'))).toBe(false);
    board.dispose();
  });

  describe('boardTarget (panel)', () => {
    const A = 'mock:parallel-worktrees';
    const B = 'mock:merge-detached';
    function setup() {
      const board = new Board({ ...throwingDeps(), wallNow: () => 0 }, { debounceMs: 0 });
      const clock = new FakeClock();
      for (const id of ['parallel-worktrees', 'merge-detached']) board.track({ kind: 'mock', scenario: id, clock });
      const posted: HostMessage[] = [];
      const hostLog: string[] = [];
      const host = { prefs: (): ViewPrefs => DEFAULT_VIEW_PREFS, setPrefs: () => hostLog.push('setPrefs'), trackSession: (id?: string) => hostLog.push(`track:${id}`), untrackSession: (id: string) => hostLog.push(`untrack:${id}`) };
      const t = boardTarget(board, host, (m) => posted.push(m));
      board.onBoard((b) => posted.push({ type: 'board', board: b }));
      board.onSession((m) => posted.push(m));
      const send = (m: unknown) => expect(routeWebviewMessage(m, t)).toBe(true);
      const tags = () => posted.map((m) => ('session' in m ? `${m.type}:${m.session}` : m.type)).filter((x, i, a) => !x.startsWith('activities') || a[i - 1] !== x);
      return { board, clock, posted, hostLog, send, tags };
    }

    it('ready: prefs, board, then model → activities → select → inspect per streamed session', () => {
      const h = setup();
      h.send({ type: 'focusSession', id: A });
      h.send({ type: 'subscribe', sessions: [B] });
      h.posted.length = 0;
      h.send({ type: 'ready' });
      expect(h.tags()).toEqual([
        'prefs', 'board',
        `model:${A}`, `activities:${A}`, `select:${A}`, `inspect:${A}`,
        `model:${B}`, `activities:${B}`, `select:${B}`, `inspect:${B}`,
      ]);
      expect(h.posted.filter((m) => m.type === 'activities').every((m) => m.reset || m.rows.length)).toBe(true);
      h.board.dispose();
    });

    it('messages with a session reach that session; without one the focused session', () => {
      const h = setup();
      h.send({ type: 'focusSession', id: A });
      h.send({ type: 'subscribe', sessions: [B] });
      h.board.resolve(B)!.c.replayHandle!.jumpToEnd();
      const key = h.board.resolve(B)!.c.getModel().agents[0]!.key;
      h.posted.length = 0;
      h.send({ type: 'selectAgent', agentKey: key, session: B });
      expect(h.board.resolve(B)!.c.selectedAgent).toBe(key);
      expect(h.board.focused.selectedAgent).toBeNull();
      expect(h.posted).toContainEqual({ type: 'select', session: B, agentKey: key });
      h.send({ type: 'replay', action: 'speed', value: 4, session: B });
      expect(h.board.resolve(B)!.c.getModel().replay!.speed).toBe(4);
      expect(h.board.focused.getModel().replay!.speed).toBe(1);
      h.send({ type: 'replay', action: 'speed', value: 2 });
      expect(h.board.focused.getModel().replay!.speed).toBe(2);
      h.send({ type: 'inspect', target: { kind: 'agent', id: key }, session: B });
      expect(h.board.snapshot()).toContainEqual({ type: 'inspect', session: B, target: { kind: 'agent', id: key } });
      h.posted.length = 0;
      h.send({ type: 'selectAgent', agentKey: null, session: 'mock:unknown' });
      h.send({ type: 'loadMoreCommits', session: 'mock:unknown' });
      expect(h.posted).toEqual([]);
      h.send({ type: 'untrackSession', id: B });
      h.send({ type: 'trackSession', id: B });
      h.send({ type: 'trackSession' });
      expect(h.hostLog).toEqual([`untrack:${B}`, `track:${B}`, 'track:undefined']);
      h.board.dispose();
    });

    it('detail replies carry the session they were asked for and are dropped once it is untracked', async () => {
      const h = setup();
      h.send({ type: 'focusSession', id: A });
      h.board.resolve(B)!.c.replayHandle!.jumpToEnd();
      h.board.focused.replayHandle!.jumpToEnd();
      const sha = h.board.resolve(B)!.c.getModel().git.commits[0]!.sha;
      const act = (h.board.snapshot().find((m) => m.type === 'activities' && m.session === A && m.rows.length) as Extract<HostMessage, { type: 'activities' }>).rows[0]!.id;
      h.posted.length = 0;
      h.send({ type: 'commitDetail', sha: sha.slice(0, 7), session: B });
      h.send({ type: 'commitDetail', sha: 'abcdef1' });
      h.send({ type: 'activityDetail', id: act });
      await flush();
      expect(h.posted.map((m) => [m.type, 'session' in m ? m.session : undefined])).toEqual([
        ['commitDetail', B], ['commitDetail', A], ['activityDetail', A],
      ]);
      expect(h.posted[0]).toMatchObject({ sha: sha.slice(0, 7), text: expect.stringContaining(sha) });

      h.posted.length = 0;
      h.send({ type: 'commitDetail', sha: sha.slice(0, 7), session: B });
      h.board.untrack(B);
      h.posted.length = 0;
      await flush();
      expect(h.posted).toEqual([]);
      h.board.dispose();
    });
  });
});
