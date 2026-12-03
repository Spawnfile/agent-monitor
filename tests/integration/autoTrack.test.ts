import { describe, expect, it } from 'vitest';
import { AutoTrack, parseStoredTracked, planAutoTrack, type ScannedSession, type TrackedRef } from '../../src/monitor/autoTrack';

const s = (id: string, o: { running?: boolean; here?: boolean } = {}): ScannedSession =>
  ({ sessionId: id, mtimeMs: 0, file: `/x/${id}.jsonl`, inWorkspace: o.here ?? true, ...(o.running ? { running: { pid: 1 } } : {}) });
const ids = (l: ScannedSession[]) => l.map((x) => x.sessionId);
const none = new Set<string>();

describe('planAutoTrack', () => {
  it('nothing to do without sessions', () => {
    expect(planAutoTrack([], [], null, none, 6, true)).toEqual({ track: [], evict: [] });
  });

  it('tracks every running workspace session, not running ones elsewhere', () => {
    const p = planAutoTrack([s('a', { running: true }), s('b', { running: true, here: false }), s('c', { running: true }), s('d')], [], null, none, 6, false);
    expect(ids(p.track)).toEqual(['a', 'c']);
  });

  it('first scan, nothing tracked, running or dismissed → the newest workspace session; never later', () => {
    expect(ids(planAutoTrack([s('x', { here: false }), s('b'), s('a')], [], null, none, 6, true).track)).toEqual(['b']);
    expect(ids(planAutoTrack([s('b'), s('a')], [{ id: 'z', auto: false }], null, none, 6, true).track)).toEqual([]);
    expect(ids(planAutoTrack([s('b'), s('a')], [], null, none, 6, false).track)).toEqual([]);
    expect(ids(planAutoTrack([s('b'), s('a')], [], null, new Set(['c']), 6, true).track)).toEqual([]);
  });

  it('skips tracked and dismissed sessions', () => {
    const p = planAutoTrack([s('a', { running: true }), s('b', { running: true })], [{ id: 'a', auto: true }], null, new Set(['b']), 6, false);
    expect(p).toEqual({ track: [], evict: [] });
  });

  it('at the cap, ended auto-tracked sessions make room (oldest first, never manual, running or focused ones)', () => {
    const tracked: TrackedRef[] = [
      { id: 'm', auto: false }, { id: 'f', auto: true }, { id: 'old', auto: true }, { id: 'run', auto: true }, { id: 'old2', auto: true },
    ];
    const scan = [s('new1', { running: true }), s('new2', { running: true }), s('new3', { running: true }), s('run', { running: true }), s('old'), s('old2')];
    const p = planAutoTrack(scan, tracked, 'f', none, 5, false);
    expect(p.evict).toEqual(['old', 'old2']);
    expect(ids(p.track)).toEqual(['new1', 'new2']);
  });
});

describe('AutoTrack', () => {
  function harness() {
    const tracked: TrackedRef[] = [];
    const log: string[] = [];
    const at = new AutoTrack({
      tracked: () => tracked,
      focus: () => null,
      track: (x) => { log.push(`+${x.sessionId}`); tracked.push({ id: x.sessionId, auto: true }); },
      untrack: (id) => { log.push(`-${id}`); tracked.splice(tracked.findIndex((t) => t.id === id), 1); },
    }, 2);
    return { at, log, tracked };
  }

  it('tracks sessions that start later, evicts ended ones at the cap, does nothing while stopped', () => {
    const { at, log } = harness();
    at.consider([s('a', { running: true })]);
    expect(log).toEqual([]);
    at.start();
    at.consider([s('a', { running: true })]);
    at.consider([s('b', { running: true }), s('a', { running: true })]);
    at.consider([s('c', { running: true }), s('b', { running: true }), s('a')]);
    expect(log).toEqual(['+a', '+b', '-a', '+c']);
    at.stop();
    at.consider([s('d', { running: true })]);
    expect(log).toHaveLength(4);
  });

  it('a dismissed session is not tracked again automatically', () => {
    const { at, log, tracked } = harness();
    at.start();
    at.consider([s('a', { running: true })]);
    at.dismiss('a');
    tracked.length = 0;
    at.consider([s('a', { running: true })]);
    expect(log).toEqual(['+a']);
  });

  it('after "Stop tracking" of the fallback session, no older session takes its place', () => {
    const { at, log, tracked } = harness();
    at.start();
    at.consider([s('b'), s('a')]);
    at.dismiss('b');
    tracked.length = 0;
    at.consider([s('b'), s('a')]);
    at.consider([s('b'), s('a')]);
    expect(log).toEqual(['+b']);
  });
});

describe('parseStoredTracked', () => {
  it('reads { id, auto }[] and the older string[] (auto); ignores anything else', () => {
    expect([...parseStoredTracked([{ id: 'a', auto: false }, { id: 'b', auto: true }, 'c', 3, null, { auto: true }])])
      .toEqual([['a', false], ['b', true], ['c', true]]);
    expect(parseStoredTracked(undefined).size).toBe(0);
    expect(parseStoredTracked({ a: 1 }).size).toBe(0);
  });
});
