import { describe, expect, it } from 'vitest';
import { layoutMiniGraph, miniStatus, truncate, MINI_MAX_H } from '../../webview/graph/miniLayout';
import type { BoardAgent, BoardPane } from '../../src/shared/types';

const ag = (key: string, depth: number, status: BoardAgent['status'] = 'completed', name = depth ? `sub-${key}` : 'Lead agent'): BoardAgent => ({ key, name, depth, status });
const pane = (agents: BoardAgent[], commits: [string, string][] = [], running = true): Pick<BoardPane, 'agents' | 'recentCommits' | 'running'> => ({
  agents, running,
  recentCommits: commits.map(([sha, agentKey]) => ({ sha, subject: `s ${sha}`, agentKey, agentName: agentKey })),
});

describe('layoutMiniGraph', () => {
  it('puts the lead on top, a parent above its first child, siblings left to right', () => {
    const L = layoutMiniGraph(pane([ag('L', 0), ag('a', 1), ag('a1', 2), ag('b', 1)]), 400);
    const at = new Map(L.agents.map((a) => [a.key, a]));
    expect(at.get('L')!.y).toBeLessThan(at.get('a')!.y);
    expect(at.get('a')!.y).toBe(at.get('b')!.y);
    expect(at.get('a1')!.y - at.get('a')!.y).toBe(22);
    expect(at.get('L')!.x).toBe(at.get('a')!.x);
    expect(at.get('a')!.x).toBe(at.get('a1')!.x);
    expect(at.get('a')!.x).toBeLessThan(at.get('b')!.x);
    expect(L.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['L>a', 'a>a1', 'L>b']);
    expect(at.get('L')!.lead).toBe(true);
  });

  it('is left aligned at native scale and grows in height with depth', () => {
    const shallow = layoutMiniGraph(pane([ag('L', 0), ag('a', 1)]), 600);
    const deep = layoutMiniGraph(pane([ag('L', 0), ag('a', 1), ag('b', 2), ag('c', 3)]), 600);
    expect(shallow.width).toBe(600);
    expect(shallow.agents[0]!.x).toBeLessThan(30);
    expect(deep.height - shallow.height).toBe(44);
  });

  it('caps the height and counts agents too deep to draw', () => {
    const agents = [ag('L', 0), ...Array.from({ length: 12 }, (_, i) => ag(`d${i}`, i + 1))];
    const L = layoutMiniGraph(pane(agents), 400);
    expect(L.height).toBeLessThanOrEqual(MINI_MAX_H);
    expect(L.more).toBe(agents.length - L.agents.length);
    expect(L.more).toBeGreaterThan(0);
    for (const p of [...L.agents, ...L.commits]) { expect(p.y).toBeGreaterThan(0); expect(p.y).toBeLessThan(L.height); }
  });

  it('draws at most 20 agents and counts the rest', () => {
    const agents = [ag('L', 0), ...Array.from({ length: 24 }, (_, i) => ag(`s${i}`, 1))];
    const L = layoutMiniGraph(pane(agents), 600);
    expect(L.agents).toHaveLength(20);
    expect(L.more).toBe(5);
  });

  it('names subagents only when there are few agents, never the lead', () => {
    const few = layoutMiniGraph(pane([ag('L', 0), ag('a', 1), ag('b', 1)]), 500);
    expect(few.agents.map((a) => a.label)).toEqual([null, 'sub-a', 'sub-b']);
    const many = layoutMiniGraph(pane([ag('L', 0), ...Array.from({ length: 9 }, (_, i) => ag(`s${i}`, 1))]), 500);
    expect(many.agents.every((a) => a.label === null)).toBe(true);
    expect(many.agents[1]!.title).toBe('sub-s0');
  });

  it('truncates names to the slot', () => {
    const L = layoutMiniGraph(pane([ag('L', 0), ...Array.from({ length: 6 }, (_, i) => ag(`s${i}`, 1, 'completed', 'a-very-long-agent-type-name'))]), 300);
    for (const a of L.agents.slice(1)) expect(a.label === null || a.label.endsWith('…')).toBe(true);
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 2)).toBeNull();
  });

  it('puts commit diamonds on the agent row, right of the dot and name; drops commits of agents not drawn', () => {
    const L = layoutMiniGraph(pane([ag('L', 0), ag('a', 1)], [['c1', 'a'], ['c2', 'a'], ['c3', 'gone']]), 400);
    expect(L.commits.map((c) => c.sha)).toEqual(['c1', 'c2']);
    const a = L.agents.find((x) => x.key === 'a')!;
    for (const c of L.commits) { expect(c.y).toBe(a.y); expect(c.x).toBeGreaterThan(a.x + a.r + a.label!.length * 5); }
  });

  it('treats a depth jump as a child of the previous agent', () => {
    const L = layoutMiniGraph(pane([ag('L', 0), ag('x', 3)]), 300);
    expect(L.edges).toHaveLength(1);
    expect(L.agents[1]!.y).toBeGreaterThan(L.agents[0]!.y);
  });

  it('maps status: running only while the session runs', () => {
    expect(miniStatus('unknown', true)).toBe('running');
    expect(miniStatus('unknown', false)).toBe('idle');
    expect(miniStatus('failed', true)).toBe('failed');
    expect(miniStatus('completed', true)).toBe('done');
    expect(miniStatus('cancelled', false)).toBe('done');
  });
});
