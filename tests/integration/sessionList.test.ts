import { describe, expect, it } from 'vitest';
import { groupSessions, sessionDescription, sessionIcon, sessionLabel } from '../../src/monitor/sessionList';
import type { PickerSession } from '../../src/claude/discovery';

const p = (id: string, o: Partial<PickerSession> = {}): PickerSession => ({ sessionId: id, mtimeMs: 0, file: '', inWorkspace: true, ...o });

describe('session list', () => {
  it('groups running-here, running-elsewhere, recent; drops empty groups', () => {
    const g = groupSessions([p('a', { running: { pid: 1, sessionId: 'a' } }), p('b'), p('c', { running: { pid: 2, sessionId: 'c' }, inWorkspace: false })]);
    expect(g.map(x => [x.id, x.sessions.map(s => s.sessionId)])).toEqual([['running-here', ['a']], ['running-elsewhere', ['c']], ['recent', ['b']]]);
    expect(groupSessions([p('b')]).map(x => x.id)).toEqual(['recent']);
    const t = groupSessions([p('a', { running: { pid: 1, sessionId: 'a' } }), p('b')], new Set(['b']));
    expect(t.map(x => [x.id, x.sessions.map(s => s.sessionId)])).toEqual([['tracked', ['b']], ['running-here', ['a']]]);
  });
  it('label, description and icon', () => {
    const s = p('abcdef123', { running: { pid: 1, sessionId: 'x', status: 'busy', name: 'cc-vis-11' }, mtimeMs: 1000 });
    expect(sessionLabel(s)).toBe('Session abcdef12');
    expect(sessionLabel({ ...s, title: 'Fix it' })).toBe('Fix it');
    expect(sessionDescription(s, 1000, true)).toBe('open · busy · cc-vis-11 · just now');
    expect(sessionDescription(s, 1000, false, true)).toBe('tracking · busy · cc-vis-11 · just now');
    expect(sessionDescription(s, 1000, true, true)).toBe('open · busy · cc-vis-11 · just now');
    expect(sessionIcon(s, false).icon).toBe('circle-filled');
    expect(sessionIcon(p('z'), false).icon).toBe('history');
    expect(sessionIcon(s, true).icon).toBe('eye');
    expect(sessionIcon(p('z'), false, true).icon).toBe('pinned');
  });
});
