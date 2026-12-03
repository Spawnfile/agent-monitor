import { describe, expect, it } from 'vitest';
import { committedWorktrees, correlate } from '../../src/monitor/correlate';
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
    const claim: CommitClaim = { agentKey: 'k1', sha: A.slice(0, 7), activityId: 't1', evidence: '[main a1b2c3d] msg' };
    const r = correlate(session([agent('k1', ['/r'])], [claim, { ...claim, activityId: 't2' }]), g);
    expect(r.git.commits[0]!.attributions).toEqual([{ agentKey: 'k1', confidence: 'verified', evidence: '[main a1b2c3d] msg', activityId: 't1' }]);
    expect(r.git.commits[1]!.attributions).toEqual([]);
  });

  it('conflicting claims → unknown for each agent', () => {
    const g = gitSnap([wt('/r', A, { isMain: true })]);
    const r = correlate(session([agent('k1', []), agent('k2', [])], [
      { agentKey: 'k1', sha: A.slice(0, 10), activityId: 't1', evidence: 'e1' },
      { agentKey: 'k2', sha: A, activityId: 't2', evidence: 'e2' },
    ]), g);
    const at = r.git.commits[0]!.attributions;
    expect(at).toHaveLength(2);
    expect(at.every((a) => a.confidence === 'unknown' && a.evidence.includes('conflicting claims'))).toBe(true);
    expect(at.map((a) => [a.agentKey, a.activityId]).sort()).toEqual([['k1', 't1'], ['k2', 't2']]);
  });

  it('claims for commits outside the graph, invalid or ambiguous shas never verify', () => {
    const commits = [
      { sha: A, parents: [], subject: 'a', refs: [] },
      { sha: C, parents: [], subject: 'c', refs: [] },
    ];
    const g = gitSnap([wt('/r', A, { isMain: true })], commits);
    const r = correlate(session([agent('k1', [])], [
      { agentKey: 'k1', sha: 'a1b2c3d4', activityId: 't', evidence: 'ambiguous' },
      { agentKey: 'k1', sha: 'cafebabe', activityId: 't', evidence: 'not in graph' },
      { agentKey: 'k1', sha: 'a1b2', activityId: 't', evidence: 'too short' },
    ]), g);
    for (const c of r.git.commits) {
      expect(c.attributions).toEqual([{ agentKey: 'k1', confidence: 'unknown', evidence: expect.stringContaining('ambiguous'), activityId: 't' }]);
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

describe('worktree scope', () => {
  // main: M0 ← M1 (main HEAD). Linked w1 branches from M0: W1 ← W2 (w1 HEAD). w2 sits at main HEAD. w3 is untouched.
  const sha = (c: string) => c.repeat(40);
  const M0 = sha('0'), M1 = sha('1'), W1 = sha('2'), W2 = sha('3'), X = sha('4');
  const commits = [
    { sha: W2, parents: [W1], subject: 'w2', refs: [] },
    { sha: W1, parents: [M0], subject: 'w1', refs: [] },
    { sha: M1, parents: [M0], subject: 'm1', refs: ['main'] },
    { sha: M0, parents: [], subject: 'm0', refs: [] },
    { sha: X, parents: [], subject: 'x', refs: [] },
  ];
  const posix = gitSnap([wt('/r', M1, { isMain: true }), wt('/r-w1', W2), wt('/r-w2', M1), wt('/r-w3', M0)], commits);
  const claim = (s: string, cwd?: string): CommitClaim => ({ agentKey: 'k1', sha: s.slice(0, 7), activityId: 't', evidence: 'e', ...(cwd ? { cwd } : {}) });
  const paths = (scope: 'committed' | 'active' | 'all', snap: SessionSnapshot, g = posix) => correlate(snap, g, scope).git.worktrees.map((w) => w.path);

  it("claim cwd inside a worktree wins over the commit's position", () => {
    expect([...committedWorktrees([claim(M1, '/r-w3/src')], posix)]).toEqual([['/r-w3', [M1]]]);
  });

  it('no cwd: worktree HEAD, or reachable from it and not from main; every such worktree', () => {
    expect([...committedWorktrees([claim(W1)], posix)]).toEqual([['/r-w1', [W1]]]);
    expect([...committedWorktrees([claim(W2)], posix)]).toEqual([['/r-w1', [W2]]]);
    // M1 is w2's HEAD: w2 is the better match, main is not added
    expect([...committedWorktrees([claim(M1)], posix)]).toEqual([['/r-w2', [M1]]]);
  });

  it('main only when nothing better matches; unreachable or unresolvable claims attribute nothing', () => {
    expect([...committedWorktrees([claim(M0)], posix)]).toEqual([['/r-w3', [M0]]]); // w3's HEAD
    const noW3 = gitSnap([wt('/r', M1, { isMain: true }), wt('/r-w1', W2)], commits);
    expect([...committedWorktrees([claim(M0)], noW3)]).toEqual([['/r', [M0]]]);
    expect([...committedWorktrees([claim(X), claim(sha('9'))], posix)]).toEqual([]);
  });

  it('a cwd claim whose sha is not loaded still marks the worktree, with no commit', () => {
    expect([...committedWorktrees([claim(sha('9'), '/r-w1')], posix)]).toEqual([['/r-w1', []]]);
  });

  it('a cwd inside an unlisted Claude worktree falls back to the commit', () => {
    const g = gitSnap([wt('/r', M1, { isMain: true }), wt('/r-w1', W2)], commits);
    expect([...committedWorktrees([claim(W1, '/r/.claude/worktrees/agent-x/src')], g)]).toEqual([['/r-w1', [W1]]]);
  });

  it("committed / active / all; commits and their worktreeHeads follow the scope's worktrees", () => {
    const snap = session([agent('k1', ['/r-w3/pkg'])], [claim(W2)]);
    expect(paths('committed', snap)).toEqual(['/r-w1']);
    expect(paths('active', snap)).toEqual(['/r-w1', '/r-w3']);
    expect(paths('all', snap)).toEqual(['/r', '/r-w1', '/r-w2', '/r-w3']);
    const r = correlate(snap, posix, 'committed');
    expect(r.git.commits).toHaveLength(commits.length);
    expect(r.git.commits.find((c) => c.sha === M1)!.worktreeHeads).toEqual([]);
    expect(r.git.commits.find((c) => c.sha === W2)!.worktreeHeads).toEqual(['/r-w1']);
    expect(r.agents[0]!.worktreePaths).toEqual(['/r-w3']); // evidence-based, independent of the scope
    expect(r.git.mainHead).toBe(M1);
    expect(r.git.hiddenWorktrees!.map((w) => [w.path, w.agentKeys])).toEqual([['/r', []], ['/r-w2', []], ['/r-w3', ['k1']]]);
    expect(correlate(snap, posix, 'all').git.hiddenWorktrees).toBeUndefined();
  });

  it('nothing committed: committed scope lists no worktree; default scope is all', () => {
    const snap = session([agent('k1', ['/r'])]);
    expect(paths('committed', snap)).toEqual([]);
    expect(paths('active', snap)).toEqual(['/r']);
    expect(correlate(snap, posix).git.worktrees).toHaveLength(4);
  });

  it('Windows: claim cwd with other case and separators, git paths with forward slashes', () => {
    const g = gitSnap([wt('C:/work/repo', M1, { isMain: true }), wt('C:/work/repo-wt/feat', W2), wt('C:/work/repo-wt/other', M0)], commits);
    const snap = session([agent('k1', ['c:\\WORK\\Repo-WT\\Other\\src'])], [claim(W1, 'C:\\Work\\REPO-WT\\feat\\src'), claim(M0)]);
    expect([...committedWorktrees(snap.claims, g)]).toEqual([['C:/work/repo-wt/feat', [W1]], ['C:/work/repo-wt/other', [M0]]]);
    expect(paths('committed', snap, g)).toEqual(['C:/work/repo-wt/feat', 'C:/work/repo-wt/other']);
    const g2 = gitSnap([wt('C:/work/repo', M1, { isMain: true }), wt('C:/work/repo-wt/feat', W2), wt('C:/work/repo-wt/other', W1)], commits);
    const snap2 = session([agent('k1', ['c:\\WORK\\Repo-WT\\Other\\src'])], [claim(W2, 'c:\\work\\repo-wt\\FEAT')]);
    expect(paths('committed', snap2, g2)).toEqual(['C:/work/repo-wt/feat']);
    expect(paths('active', snap2, g2)).toEqual(['C:/work/repo-wt/feat', 'C:/work/repo-wt/other']);
  });
});
