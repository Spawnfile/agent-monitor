import { describe, it, expect } from 'vitest';
import { treeItemId, agentKeyFromCommandArg, buildAgentTree, agentCounts, agentDescription, agentLabel, modeDescription, statusIcon, statusText, statusTooltip, UNRESOLVED_ID } from '../../src/monitor/treeModel';
import { FakeClock } from '../../src/monitor/fakeClock';
import type { AgentView } from '../../src/shared/types';
import { mockController } from './helpers';

const endModel = (id: string) => {
  const { c, last } = mockController();
  c.openMock(id, { clock: new FakeClock() });
  c.replayHandle!.jumpToEnd();
  return last();
};

const agent = (key: string, extra: Partial<AgentView> = {}): AgentView => ({
  key, agentId: key, parentKey: null, parentResolved: false, status: 'unknown', statusEvidence: '', launched: false,
  cwds: [], worktreePaths: [], toolCount: 0, errorCount: 0, ...extra,
});

describe('agent tree model', () => {
  it('parallel-worktrees: lead → 3 subagents, nested child under its subagent parent', () => {
    const vm = endModel('parallel-worktrees');
    const t = buildAgentTree(vm.agents);
    expect(t.roots.map((a) => a.agentId)).toEqual([null]);
    expect(t.unresolved).toEqual([]);
    expect(t.children.get(t.roots[0]!.key)!.map((a) => a.agentId)).toEqual(['mock-agent-0a', 'mock-agent-0b', 'mock-agent-0c']);
    expect(t.children.get('mock-0001-parallel-worktrees:mock-agent-0b')!.map((a) => a.agentId)).toEqual(['mock-agent-0d']);
    const d = vm.agents.find((a) => a.agentId === 'mock-agent-0d')!;
    expect(agentLabel(d)).toBe('mock-writer');
    expect(agentDescription(d)).toBe('Completed · feat-b');
    expect(agentLabel(t.roots[0]!)).toBe('Lead agent');
    expect(statusIcon(vm.agents.find((a) => a.agentId === 'mock-agent-0c')!)).toBe('error');
    expect(agentCounts(vm)).toEqual({ total: 5, subagents: 4, open: 0, failed: 1 });
    expect(modeDescription(vm)).toBe('Mock: Parallel agents + worktrees');
  });

  it('robustness: orphan agent goes to the Unresolved group, never under the root', () => {
    const vm = endModel('robustness');
    const t = buildAgentTree(vm.agents);
    expect(t.unresolved.map((a) => a.agentId)).toEqual(['mock-agent-orphan']);
    expect(t.parentOf.get('mock-0003-robustness:mock-agent-orphan')).toBe(UNRESOLVED_ID);
    expect(t.children.get(t.roots[0]!.key) ?? []).toEqual([]);
    expect(agentCounts(vm).open).toBe(1);
  });

  it('windows-paths: worktree badge uses the basename of a Windows path', () => {
    const vm = endModel('windows-paths');
    const w = vm.agents.find((a) => a.agentId === 'mock-agent-2w')!;
    expect(w.worktreePaths).toEqual(['C:/mock/repo-wt/fix-win']);
    expect(agentDescription(w)).toBe('Completed · fix-win');
    expect(agentDescription({ ...w, worktreePaths: ['C:\\mock\\repo-wt\\fix-win\\'] })).toBe('Completed · fix-win');
  });

  it('missing parents and cycles end up unresolved instead of disappearing', () => {
    const a = agent('s:a', { parentKey: 's:b', parentResolved: true });
    const b = agent('s:b', { parentKey: 's:a', parentResolved: true });
    const m = agent('s:m', { parentKey: 's:ghost', parentResolved: true });
    const t = buildAgentTree([a, b, m]);
    const shown = new Set<string>();
    const walk = (x: AgentView) => { shown.add(x.key); (t.children.get(x.key) ?? []).forEach(walk); };
    [...t.roots, ...t.unresolved].forEach(walk);
    expect([...shown].sort()).toEqual(['s:a', 's:b', 's:m']);
    expect(t.unresolved.map((x) => x.key)).toContain('s:m');
  });

  it("status 'unknown' is shown as \"No end recorded\" with an explanation; the enum is unchanged", () => {
    const u = agent('s:u', { worktreePaths: ['/mock/repo-wt/x'] });
    expect(u.status).toBe('unknown');
    expect(statusText('unknown')).toBe('No end recorded');
    expect(agentDescription(u)).toBe('No end recorded · x');
    expect(agentDescription({ ...u, worktreePaths: [] })).toBe('No end recorded');
    expect(statusTooltip('unknown')).toContain('No completion, failure or cancellation record found in the logs yet. The agent may still be running.');
    expect(statusTooltip('failed')).toBe('Failed');
    expect(statusIcon(u)).toBe('question');
  });

  it('live mode description uses the session title, truncated', () => {
    const vm = endModel('empty');
    expect(modeDescription({ ...vm, mode: 'live', session: { sessionId: 'abcdef123456', mtimeMs: 0, file: 'f' } })).toBe('Live: abcdef12');
    expect(modeDescription({ ...vm, mode: 'live', session: { sessionId: 'x', title: 'T'.repeat(80), mtimeMs: 0, file: 'f' } })!.length).toBeLessThanOrEqual(46);
    expect(modeDescription({ ...vm, mode: 'none' })).toBeUndefined();
  });

  it('tree item ids are stable across refreshes and change only when a node becomes a parent', () => {
    const vm1 = endModel('parallel-worktrees');
    const vm2 = endModel('parallel-worktrees');
    const ids = (vm: typeof vm1) => { const t = buildAgentTree(vm.agents); return vm.agents.map((a) => treeItemId(a.key, (t.children.get(a.key)?.length ?? 0) > 0)); };
    expect(ids(vm2)).toEqual(ids(vm1));
    expect(new Set(ids(vm1)).size).toBe(vm1.agents.length);
    expect(treeItemId('s:root', false)).not.toBe(treeItemId('s:root', true)); // lead gains children → rendered Expanded
  });

  it('only a command argument naming a current agent selects it (refresh-driven selection is never forwarded)', () => {
    const vm = endModel('parallel-worktrees');
    expect(agentKeyFromCommandArg('mock-0001-parallel-worktrees:mock-agent-0d', vm)).toBe('mock-0001-parallel-worktrees:mock-agent-0d');
    expect(agentKeyFromCommandArg('other-session:root', vm)).toBeUndefined();
    expect(agentKeyFromCommandArg({ key: 'x' }, vm)).toBeUndefined();
    expect(agentKeyFromCommandArg('x', undefined)).toBeUndefined();
  });
});
