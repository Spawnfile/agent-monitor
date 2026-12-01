import { describe, expect, it } from 'vitest';
import { correlate } from '../../src/monitor/correlate';
import type { CommitClaim, GitSnapshot, SessionSnapshot } from '../../src/monitor/contracts';
import type { AgentView } from '../../src/shared/types';

function agent(key: string, cwds: string[]): AgentView {
  return {
    key, agentId: key === 'root' ? null : key, parentKey: null, parentResolved: true, status: 'unknown',
    statusEvidence: '', launched: true, cwds, worktreePaths: [], toolCount: 0, errorCount: 0,
  };
}

function session(agents: AgentView[], claims: CommitClaim[] = []): SessionSnapshot {
  return { agents, activities: [], claims, diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 } };
}

const A = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const B = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const C = 'a1b2c3d4ffffffffffffffffffffffffffffffff'; // shares 8-char prefix with A

function gitSnap(worktrees: GitSnapshot['worktrees'], commits = [
  { sha: A, parents: [B], subject: 'a', refs: ['main'] },
  { sha: B, parents: [], subject: 'b', refs: [] },
]): GitSnapshot {
  return { state: 'ok', repoRoot: worktrees[0]?.path, worktrees, commits, limit: 100, truncated: false };
}

const wt = (path: string, head?: string, extra: Partial<GitSnapshot['worktrees'][number]> = {}) =>
  ({ path, head, detached: false, isMain: false, prunable: false, bare: false, ...extra });

describe('correlate', () => {
  it('matches Windows cwd to forward-slash git path case-insensitively, nested cwd → enclosing worktree', () => {
    const g = gitSnap([wt('C:/work/repo', A, { isMain: true }), wt('C:/work/repo-wt1', B)]);
    const r = correlate(session([agent('s:x', ['C:\\Work\\Repo-WT1\\src'])]), g);
    expect(r.agents[0]!.worktreePaths).toEqual(['C:/work/repo-wt1']);
    expect(r.git.worktrees[1]!.agentKeys).toEqual(['s:x']);
    expect(r.git.worktrees[0]!.agentKeys).toEqual([]);
  });

  it('nested worktree inside main: longest root wins', () => {
    const g = gitSnap([wt('/r', A, { isMain: true }), wt('/r/.claude/worktrees/x', B)]);
    const r = correlate(session([agent('k1', ['/r/.claude/worktrees/x/pkg']), agent('k2', ['/r/pkg'])]), g);
    expect(r.agents[0]!.worktreePaths).toEqual(['/r/.claude/worktrees/x']);
    expect(r.agents[1]!.worktreePaths).toEqual(['/r']);
  });

  it('shared worktree and one agent in several worktrees', () => {
    const g = gitSnap([wt('/r', A, { isMain: true }), wt('/w1', B)]);
    const r = correlate(session([agent('k1', ['/r', '/r/src', '/w1']), agent('k2', ['/r/lib']), agent('k3', ['/elsewhere'])]), g);
    expect(r.agents[0]!.worktreePaths).toEqual(['/r', '/w1']);
    expect(r.git.worktrees[0]!.agentKeys).toEqual(['k1', 'k2']);
    expect(r.git.worktrees[1]!.agentKeys).toEqual(['k1']);
    expect(r.agents[2]!.worktreePaths).toEqual([]);
  });

  it('worktreeHeads lists worktrees whose HEAD is the commit; no attribution without claims', () => {
    const g = gitSnap([wt('/r', A, { isMain: true }), wt('/w1', A), wt('/w2', B, { detached: true })]);
    const r = correlate(session([agent('k1', ['/w1'])]), g);
    expect(r.git.commits[0]!.worktreeHeads).toEqual(['/r', '/w1']);
    expect(r.git.commits[1]!.worktreeHeads).toEqual(['/w2']);
    // agent lives in /w1 whose HEAD is A, but that alone is not attribution
    expect(r.git.commits.every((c) => c.attributions.length === 0)).toBe(true);
  });

  it('prefix sha claim from one agent → verified', () => {
    const g = gitSnap([wt('/r', A, { isMain: true })]);
    const claim: CommitClaim = { agentKey: 'k1', sha: A.slice(0, 7), toolId: 't1', evidence: '[main a1b2c3d] msg' };
    const r = correlate(session([agent('k1', ['/r'])], [claim, { ...claim, toolId: 't2' }]), g);
    expect(r.git.commits[0]!.attributions).toEqual([{ agentKey: 'k1', confidence: 'verified', evidence: '[main a1b2c3d] msg' }]);
    expect(r.git.commits[1]!.attributions).toEqual([]);
  });

  it('conflicting claims → unknown for each agent', () => {
    const g = gitSnap([wt('/r', A, { isMain: true })]);
    const r = correlate(session([agent('k1', []), agent('k2', [])], [
      { agentKey: 'k1', sha: A.slice(0, 10), toolId: 't1', evidence: 'e1' },
      { agentKey: 'k2', sha: A, toolId: 't2', evidence: 'e2' },
    ]), g);
    const at = r.git.commits[0]!.attributions;
    expect(at).toHaveLength(2);
    expect(at.every((a) => a.confidence === 'unknown' && a.evidence.includes('conflicting claims'))).toBe(true);
    expect(at.map((a) => a.agentKey).sort()).toEqual(['k1', 'k2']);
  });

  it('claims for commits outside the graph, invalid or ambiguous shas never verify', () => {
    const commits = [
      { sha: A, parents: [], subject: 'a', refs: [] },
      { sha: C, parents: [], subject: 'c', refs: [] },
    ];
    const g = gitSnap([wt('/r', A, { isMain: true })], commits);
    const r = correlate(session([agent('k1', [])], [
      { agentKey: 'k1', sha: 'a1b2c3d4', toolId: 't', evidence: 'ambiguous' },
      { agentKey: 'k1', sha: 'cafebabe', toolId: 't', evidence: 'not in graph' },
      { agentKey: 'k1', sha: 'a1b2', toolId: 't', evidence: 'too short' },
    ]), g);
    for (const c of r.git.commits) {
      expect(c.attributions).toEqual([{ agentKey: 'k1', confidence: 'unknown', evidence: expect.stringContaining('ambiguous') }]);
    }
  });

  it('passes through non-ok git state with empty lists', () => {
    const g: GitSnapshot = { state: 'no-repo', message: 'not a git repository', worktrees: [wt('/r')], commits: [], limit: 50, truncated: false };
    const r = correlate(session([agent('k1', ['/r'])]), g);
    expect(r.git).toMatchObject({ state: 'no-repo', message: 'not a git repository', worktrees: [], commits: [], limit: 50 });
    expect(r.agents[0]!.worktreePaths).toEqual([]);
  });

  it('does not mutate inputs', () => {
    const a = agent('k1', ['/r']);
    const g = gitSnap([wt('/r', A, { isMain: true })]);
    correlate(session([a]), g);
    expect(a.worktreePaths).toEqual([]);
  });
});
