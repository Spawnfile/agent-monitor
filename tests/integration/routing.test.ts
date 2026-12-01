import { describe, it, expect } from 'vitest';
import { routeWebviewMessage, type MessageTarget } from '../../src/monitor/routing';
import { mockController } from './helpers';
import { FakeClock } from '../../src/monitor/fakeClock';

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
    ];
    for (const m of valid) expect(routeWebviewMessage(m, t)).toBe(true);
    expect(log).toEqual([
      ['ready'], ['selectAgent', 's:a'], ['selectAgent', null], ['commitDetail', 'abcdef1'], ['refresh'], ['activityDetail', 'act-1'], ['loadMoreCommits'],
      ['replay', 'play', undefined], ['replay', 'speed', 2], ['replay', 'scenario', 'empty'],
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
    ];
    for (const m of invalid) expect(routeWebviewMessage(m, t)).toBe(false);
    expect(log).toEqual([]);
  });

  it('routes into the controller (replay controls, unknown scenario/speed ignored)', () => {
    const { c, last } = mockController();
    c.openMock('parallel-worktrees', { clock: new FakeClock() });
    const target: MessageTarget = {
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
});
