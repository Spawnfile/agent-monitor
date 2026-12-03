// Replays every mock scenario (src/mock/scenarios.ts) through the same reducer the live source uses.
import { describe, expect, it } from 'vitest';
import { scenarios } from '../../src/mock/scenarios';
import { applyOp, createState, snapshot } from '../../src/claude/reducer';

function replay(id: string) {
  const sc = scenarios.find(s => s.id === id)!;
  const s = createState();
  for (const e of sc.events) for (const op of e.ops) expect(() => applyOp(s, op)).not.toThrow();
  const snap = snapshot(s);
  const short = (k: string) => k.slice(k.indexOf(':') + 1);
  const agents = Object.fromEntries(snap.agents.map(a => [short(a.key), { parent: a.parentKey && short(a.parentKey), resolved: a.parentResolved, status: a.status }]));
  return { sc, snap, agents, claims: snap.claims.map(c => `${c.sha.slice(0, 7)}@${short(c.agentKey)}`) };
}

describe('mock scenarios through the reducer', () => {
  it('replays all 5 scenarios without throwing', () => {
    expect(scenarios).toHaveLength(5);
    for (const sc of scenarios) replay(sc.id);
  });

  it('parallel-worktrees: nested agent, failed delegation, pending call, commit claims', () => {
    const { sc, snap, agents, claims } = replay('parallel-worktrees');
    expect(agents).toEqual({
      root: { parent: null, resolved: true, status: 'unknown' },
      'mock-agent-0a': { parent: 'root', resolved: true, status: 'completed' },
      'mock-agent-0b': { parent: 'root', resolved: true, status: 'completed' },
      'mock-agent-0c': { parent: 'root', resolved: true, status: 'failed' },
      'mock-agent-0d': { parent: 'mock-agent-0b', resolved: true, status: 'completed' },
    });
    expect(claims.map(c => c.split('@')[1])).toEqual(['mock-agent-0d', 'mock-agent-0a', 'mock-agent-0a']);
    for (const c of snap.claims) expect(snap.activities.find(a => a.id === c.activityId)!.agentKey).toBe(c.agentKey);
    for (const a of snap.agents.filter(x => x.agentId !== null)) {
      const launch = snap.activities.find(x => x.id === a.launchActivityId)!;
      expect([launch.tool, launch.agentKey]).toEqual(['Agent', a.parentKey]);
    }
    const pending = snap.activities.filter(a => a.state === 'pending').map(a => a.id.split(':').pop());
    expect(pending).toEqual(sc.intentional!.pendingToolUseIds);
    expect(snap.activities.some(a => a.result?.truncated)).toBe(true); // 72 KiB build output
  });

  it('merge-detached: claims only from "[branch sha]" output, never HEAD is now at / log --oneline / merge text', () => {
    const { agents, claims } = replay('merge-detached');
    expect(Object.keys(agents)).toHaveLength(4);
    expect(Object.values(agents).filter(a => a.status === 'completed')).toHaveLength(3);
    expect(claims).toHaveLength(2);
    expect(claims[0]).toMatch(/@mock-agent-1x$/);
    expect(claims[1]).toMatch(/@root$/);
  });

  it('robustness: diagnostics, orphan meta and orphan result, sanitized hostile output', () => {
    const { sc, snap, agents } = replay('robustness');
    // 1 malformed line + 2 non-object JSON lines ([] and a bare string) are both counted as malformed.
    expect(snap.diagnostics.malformed).toBe(sc.intentional!.malformedLines! + 2);
    expect(snap.diagnostics.duplicates).toBe(sc.intentional!.duplicateUuids!.length);
    expect(Object.keys(snap.diagnostics.ignoredTypes).sort()).toEqual(['attachment', 'mock-future-record', 'system']);
    expect(agents['mock-agent-orphan']).toEqual({ parent: null, resolved: false, status: 'unknown' });
    const orphanResultId = sc.intentional!.orphanToolResultIds![0]!;
    expect(snap.activities.some(a => a.id.endsWith(orphanResultId))).toBe(false); // never invented a call
    const text = JSON.stringify(snap);
    expect(text).not.toContain('sk-ant-FAKE');
    expect(text).not.toContain('\\u001b');
    expect(snap.activities.find(a => a.state === 'interrupted')).toBeDefined();
    expect(snap.activities.find(a => a.category === 'mcp')).toBeDefined();
  });

  it('windows-paths: PowerShell is shell, Windows cwd kept verbatim, claim from CRLF output', () => {
    const { snap, agents, claims } = replay('windows-paths');
    expect(Object.keys(agents)).toHaveLength(2);
    expect(snap.activities.filter(a => a.tool === 'PowerShell').every(a => a.category === 'shell')).toBe(true);
    expect(snap.agents.flatMap(a => a.cwds).some(c => /^[A-Za-z]:\\/.test(c))).toBe(true);
    expect(claims).toHaveLength(1);
  });

  it('empty: nothing at all', () => {
    const { snap } = replay('empty');
    expect(snap.agents).toEqual([]);
    expect(snap.activities).toEqual([]);
    expect(snap.claims).toEqual([]);
  });
});

describe('manager notes', () => {
  it('a re-sent meta replaces the earlier one', () => {
    const s = createState();
    const f = { sessionId: 'S', agentId: 'a' };
    applyOp(s, { kind: 'meta', file: f, meta: { agentType: 'x', description: 'old' } });
    applyOp(s, { kind: 'meta', file: f, meta: { agentType: 'x', description: 'new', finished: true } });
    const a = snapshot(s).agents[0]!;
    expect(a.description).toBe('new');
    expect(a.status).toBe('completed');
  });

  it('user text content as an array of text blocks becomes a user message', () => {
    const s = createState();
    const rec = { type: 'user', uuid: 'u1', timestamp: '2026-12-01T10:00:00.000Z', sessionId: 'S', cwd: '/w', message: { role: 'user', content: [{ type: 'text', text: 'array prompt' }] } };
    applyOp(s, { kind: 'chunk', file: { sessionId: 'S', agentId: null }, chunk: JSON.stringify(rec) + '\n' });
    expect(snapshot(s).activities.map(a => [a.role, a.summary])).toEqual([['user', 'array prompt']]);
  });
});
