import { describe, it, expect } from 'vitest';
import { routeWebviewMessage, type MessageTarget } from '../../src/monitor/routing';
import { mockController } from './helpers';
import { FakeClock } from '../../src/monitor/fakeClock';
import { Board, MAX_INSPECT_TARGETS, parseStoredInspects } from '../../src/monitor/board';
import { DEFAULT_VIEW_PREFS, type InspectTarget } from '../../src/shared/types';
import { throwingDeps } from './helpers';

function recorder() {
  const log: unknown[][] = [];
  const t: MessageTarget = {
    ready: () => log.push(['ready']),
    selectAgent: (k) => log.push(['selectAgent', k]),
    commitDetail: (s) => log.push(['commitDetail', s]),
    activityDetail: (id) => log.push(['activityDetail', id]),
    loadMoreCommits: () => log.push(['loadMoreCommits']),
    refresh: () => log.push(['refresh']),
    replay: (a, v) => log.push(['replay', a, v]),
    focusSession: (id) => log.push(['focusSession', id]),
    untrackSession: (id) => log.push(['untrackSession', id]),
    trackSession: () => log.push(['trackSession']),
    setPrefs: (p) => log.push(['setPrefs', p]),
    inspect: (target) => log.push(['inspect', target]),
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
    ];
    for (const m of valid) expect(routeWebviewMessage(m, t)).toBe(true);
    expect(log).toEqual([
      ['ready'], ['selectAgent', 's:a'], ['selectAgent', null], ['commitDetail', 'abcdef1'], ['refresh'], ['activityDetail', 'act-1'], ['loadMoreCommits'],
      ['replay', 'play', undefined], ['replay', 'speed', 2], ['replay', 'scenario', 'empty'],
      ['focusSession', 'mock:empty'], ['focusSession', null], ['untrackSession', 'abc'], ['trackSession'], ['setPrefs', DEFAULT_VIEW_PREFS],
      ['inspect', { kind: 'commit', id: 'abc1234' }], ['inspect', null],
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
    board.onModel(() => log.push('model'));
    board.onActivities(() => { if (log.at(-1) !== 'activities') log.push('activities'); });
    board.onSelect(() => log.push('select'));
    board.onInspect((t) => log.push(`inspect:${t ? `${t.kind}:${t.id}` : null}`));
    const target: MessageTarget = { ...recorder().t, focusSession: (id) => board.setFocus(id), untrackSession: (id) => board.untrack(id), inspect: (t) => board.setInspect(t) };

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
});
