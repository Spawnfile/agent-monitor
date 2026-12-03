import { describe, expect, it } from 'vitest';
import { buildAgentGraph as build, commitNodeId, indexActivities, patchIndex, terminalNodeId, type AgentNodeData, type GraphLimits } from '../../src/shared/agentGraph';
import type { ActivityView, AgentView, CommitView, GitView } from '../../src/shared/types';

const agent = (id: string | null, parent: string | null, extra: Partial<AgentView> = {}): AgentView => ({
  key: `s:${id ?? 'root'}`, agentId: id, parentKey: parent, parentResolved: true, status: 'unknown', statusEvidence: '',
  launched: true, cwds: [], worktreePaths: [], toolCount: 0, errorCount: 0, ...extra,
});
let seq = 0;
const act = (agentKey: string, category: ActivityView['category'], summary = 'x', extra: Partial<ActivityView> = {}): ActivityView => ({
  id: `act${++seq}`, seq, agentKey, kind: 'tool', tool: category === 'shell' ? 'Bash' : 'Read', category, summary, state: 'ok', ...extra,
});
const git = (commits: CommitView[] = []): GitView => ({ state: 'ok', worktrees: [], commits, limit: 100, truncated: false });
const commit = (sha: string, agentKey: string, extra: Partial<CommitView['attributions'][number]> = {}): CommitView => ({
  sha, parents: [], subject: `subject ${sha}`, refs: [], worktreeHeads: [],
  attributions: [{ agentKey, confidence: 'verified', evidence: '', ...extra }],
});

const buildAgentGraph = (agents: AgentView[], acts: ActivityView[], g: GitView, limits?: GraphLimits) =>
  build(agents, indexActivities(acts), g, limits);

const lead = agent(null, null);
const sub = agent('aaa', 's:root', { agentType: 'implementer', description: 'Build the parser' });
const nested = agent('bbb', 's:aaa', { agentType: 'tester', description: 'Write tests' });

describe('buildAgentGraph', () => {
  it('puts the lead on top and nests subagents under their parent with the task as edge label', () => {
    const g = buildAgentGraph([nested, sub, lead], [], git());
    expect(g.nodes.map((n) => n.id)).toEqual(['a:s:root', 'a:s:aaa', 'a:s:bbb']);
    expect(g.nodes[0]!.parent).toBeUndefined();
    expect(g.nodes[2]!.parent).toBe('a:s:aaa');
    expect(g.edges).toEqual([
      { id: 'e:a:s:root>a:s:aaa', source: 'a:s:root', target: 'a:s:aaa', kind: 'task', label: 'Build the parser', dashed: false },
      { id: 'e:a:s:aaa>a:s:bbb', source: 'a:s:aaa', target: 'a:s:bbb', kind: 'task', label: 'Write tests', dashed: false },
    ]);
  });

  it('draws unresolved or missing parents as a dashed edge from the lead', () => {
    const unresolved = agent('ccc', 's:root', { parentResolved: false });
    const orphan = agent('ddd', 's:gone');
    const g = buildAgentGraph([lead, unresolved, orphan], [], git());
    const e = g.edges.filter((x) => x.kind === 'task');
    expect(e.map((x) => [x.source, x.target, x.dashed])).toEqual([
      ['a:s:root', 'a:s:ccc', true],
      ['a:s:root', 'a:s:ddd', true],
    ]);
  });

  it('chains terminal runs, folds other tools into counts and keeps the current activity', () => {
    const acts = [act('s:aaa', 'read'), act('s:aaa', 'shell', 'npm test'), act('s:aaa', 'edit'), act('s:aaa', 'read'), act('s:aaa', 'shell', 'git status', { state: 'pending' })];
    const g = buildAgentGraph([lead, sub], acts, git());
    const a = g.nodes.find((n) => n.id === 'a:s:aaa')!.data as AgentNodeData;
    expect(a.folds).toEqual({ read: 2, edit: 1 });
    expect(a.terminals).toBe(2);
    expect(a.current).toEqual({ tool: 'Bash', summary: 'git status', state: 'pending' });
    const t1 = terminalNodeId(acts[1]!.id), t2 = terminalNodeId(acts[4]!.id);
    expect(g.nodes.find((n) => n.id === t1)!.parent).toBe('a:s:aaa');
    expect(g.nodes.find((n) => n.id === t2)!.parent).toBe(t1);
  });

  it('caps terminals per agent with a "more" node but keeps runs that prove a commit', () => {
    const runs = Array.from({ length: 12 }, (_, i) => act('s:aaa', 'shell', `cmd ${i}`));
    const c = commit('abc1234', 's:aaa', { activityId: runs[0]!.id });
    const g = buildAgentGraph([lead, sub], runs, git([c]), { terminals: 3, commits: 6 });
    const shown = g.nodes.filter((n) => n.data.kind === 'terminal').map((n) => n.id);
    expect(shown).toEqual([runs[0]!, runs[9]!, runs[10]!, runs[11]!].map((r) => terminalNodeId(r.id)));
    expect(g.nodes.find((n) => n.id === 'm:t:s:aaa')!.data).toEqual({ kind: 'more', agentKey: 's:aaa', of: 'terminal', hidden: 8 });
    // The commit hangs under the run that made it.
    expect(g.nodes.find((n) => n.id === commitNodeId('abc1234'))!.parent).toBe(terminalNodeId(runs[0]!.id));
  });

  it('attributes commits to the most confident agent and caps them', () => {
    const c1: CommitView = { ...commit('c1', 's:root', { confidence: 'inferred' }) };
    c1.attributions.push({ agentKey: 's:aaa', confidence: 'verified', evidence: '' });
    const many = Array.from({ length: 4 }, (_, i) => commit(`d${i}`, 's:root', { confidence: 'inferred' }));
    const g = buildAgentGraph([lead, sub], [], git([c1, ...many]), { terminals: 8, commits: 2 });
    const cn = g.nodes.find((n) => n.id === 'c:c1')!;
    expect(cn.parent).toBe('a:s:aaa');
    expect(g.edges.find((e) => e.target === 'c:c1')!.dashed).toBe(false);
    const leadCommits = g.nodes.filter((n) => n.data.kind === 'commit' && n.data.agentKey === 's:root').map((n) => n.id);
    expect(leadCommits).toEqual(['c:d0', 'c:d1']);
    expect(g.edges.find((e) => e.target === 'c:d0')!.dashed).toBe(true);
    expect(g.nodes.find((n) => n.id === 'm:c:s:root')!.data).toMatchObject({ hidden: 2 });
  });

  it('keeps ids stable as activities arrive', () => {
    const acts = [act('s:aaa', 'shell', 'a')];
    const before = buildAgentGraph([lead, sub], acts, git()).nodes.map((n) => n.id);
    const after = buildAgentGraph([lead, sub], [...acts, act('s:aaa', 'shell', 'b')], git()).nodes.map((n) => n.id);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it('skips commits attributed to agents not in the session', () => {
    const g = buildAgentGraph([lead], [], git([commit('x1', 's:other')]));
    expect(g.nodes.map((n) => n.id)).toEqual(['a:s:root']);
  });
});

describe('agent column', () => {
  it('puts each commit right under the run that made it, before the next run', () => {
    const r1 = act('s:aaa', 'shell', 'git commit -m x'), r2 = act('s:aaa', 'shell', 'npm test');
    const g = buildAgentGraph([lead, sub], [r1, r2], git([commit('abc', 's:aaa', { activityId: r1.id })]));
    const col = g.nodes.filter((n) => n.data.kind !== 'agent' && n.data.agentKey === 's:aaa');
    expect(col.map((n) => [n.id, n.parent])).toEqual([
      [terminalNodeId(r1.id), 'a:s:aaa'],
      ['c:abc', terminalNodeId(r1.id)],
      [terminalNodeId(r2.id), 'c:abc'],
    ]);
  });
});

describe('parent cycles', () => {
  it('hangs agents whose recorded parents form a cycle under the lead with a dashed edge', () => {
    const x = agent('xxx', 's:yyy'), y = agent('yyy', 's:xxx'), self = agent('zzz', 's:zzz'), child = agent('ccc', 's:xxx');
    const g = buildAgentGraph([lead, x, y, self, child], [], git());
    const parent = (id: string) => g.nodes.find((n) => n.id === id)!.parent;
    expect(parent('a:s:xxx')).toBe('a:s:root');
    expect(parent('a:s:yyy')).toBe('a:s:root');
    expect(parent('a:s:zzz')).toBe('a:s:root');
    expect(parent('a:s:ccc')).toBe('a:s:xxx');
    expect(g.edges.filter((e) => e.source === 'a:s:root').every((e) => e.dashed)).toBe(true);
    expect(g.nodes).toHaveLength(5);
  });

  it('keeps a cycle without a lead as separate roots', () => {
    const g = buildAgentGraph([agent('xxx', 's:yyy'), agent('yyy', 's:xxx')], [], git());
    expect(g.nodes.map((n) => n.parent)).toEqual([undefined, undefined]);
  });
});

describe('activity index', () => {
  it('patches a run in place when its result arrives', () => {
    const r = act('s:aaa', 'shell', 'npm test', { state: 'pending' });
    const ix = indexActivities([act('s:aaa', undefined, 'do it', { kind: 'message', role: 'user' }), r]);
    patchIndex(ix, [{ ...r, state: 'error' }]);
    expect(ix.shells.get('s:aaa')![0]!.state).toBe('error');
    expect(ix.current.get('s:aaa')!.state).toBe('error');
    expect(ix.prompt.get('s:aaa')!.summary).toBe('do it');
  });
});

describe('edges', () => {
  it('only connect nodes that exist, with caps, cycles and commits in play', () => {
    const runs = Array.from({ length: 12 }, (_, i) => act('s:aaa', 'shell', `cmd ${i}`));
    const commits = [commit('k1', 's:aaa', { activityId: runs[2]!.id }), commit('k2', 's:aaa', { activityId: 'gone' }), commit('k3', 's:other')];
    const g = buildAgentGraph([lead, sub, nested, agent('xxx', 's:yyy'), agent('yyy', 's:xxx')], runs, git(commits), { terminals: 3, commits: 1 });
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) {
      expect(ids.has(e.source), e.id).toBe(true);
      expect(ids.has(e.target), e.id).toBe(true);
    }
    for (const n of g.nodes) if (n.parent) expect(ids.has(n.parent), n.id).toBe(true);
  });
});
