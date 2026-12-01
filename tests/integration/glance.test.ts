import { describe, expect, it } from 'vitest';
import { agentGlance, agentGlanceText, commitWorktrees, shortWorktreeLabel, worktreeColor, worktreeGlance, worktreeName } from '../../src/shared/glance';
import type { AgentView, CommitView, GitView, WorktreeView } from '../../src/shared/types';

const c = (sha: string, parents: string[] = [], subject = sha): CommitView => ({ sha, parents, subject, refs: [], worktreeHeads: [], attributions: [] });
const wt = (path: string, head: string, o: Partial<WorktreeView> = {}): WorktreeView => ({ path, head, detached: false, isMain: false, prunable: false, agentKeys: [], ...o });

describe('worktree names', () => {
  it('shortens Claude Code generated worktree names, keeps others', () => {
    expect(shortWorktreeLabel('worktree-agent-a4cffdc7db654a0a8')).toBe('agent-a4cffdc');
    expect(shortWorktreeLabel('agent-ac44c5076d9e3')).toBe('agent-ac44c50');
    expect(shortWorktreeLabel('feature/x')).toBe('feature/x');
    expect(shortWorktreeLabel('worktree-fix-login')).toBe('fix-login');
    expect(shortWorktreeLabel('agent-x')).toBe('agent-x');
  });
  it('detached worktrees name their folder', () => {
    expect(worktreeName(wt('/r/.claude/worktrees/agent-ac44c5076d9e3', 'a', { detached: true }))).toBe('detached · agent-ac44c50');
    expect(worktreeName(wt('/r', 'a', { branch: 'main' }))).toBe('main');
  });
});

describe('worktreeGlance', () => {
  // m1 ← m2 (main HEAD) ; m1 ← f1 ← f2 (feature HEAD) ; spike HEAD = m1 (nothing new)
  const git: GitView = {
    state: 'ok', limit: 100, truncated: false,
    commits: [c('f2', ['f1']), c('m2', ['m1']), c('f1', ['m1']), c('m1')],
    worktrees: [
      wt('/r', 'm2', { isMain: true, branch: 'main' }),
      wt('/r-wt/feat', 'f2', { branch: 'feat', agentKeys: ['s:a1'] }),
      wt('/r-wt/spike', 'm1', { branch: 'spike' }),
    ],
  };
  it('commits ahead of main per worktree, newest first; main has none', () => {
    const g = worktreeGlance(git);
    expect(g.map((w) => [w.name, w.ahead.map((x) => x.sha)])).toEqual([['main', []], ['feat', ['f2', 'f1']], ['spike', []]]);
    expect(g[1]!.headCommit?.sha).toBe('f2');
  });
  it('commitWorktrees maps ahead commits and HEADs to worktree paths', () => {
    const m = commitWorktrees(worktreeGlance(git));
    expect(m.get('f1')).toEqual(['/r-wt/feat']);
    expect(m.get('m2')).toEqual(['/r']);
    expect(m.get('m1')).toEqual(['/r-wt/spike']);
  });
  it('colours: main 0, linked by order', () => {
    expect(git.worktrees.map((w) => worktreeColor(w.path, git.worktrees))).toEqual([0, 1, 2]);
  });
});

describe('agentGlance', () => {
  const a = (status: AgentView['status'], toolCount = 1, errorCount = 0) => ({ status, toolCount, errorCount }) as AgentView;
  it('counts by status and sums tools/errors', () => {
    const g = agentGlance([a('unknown', 3, 1), a('completed'), a('failed', 2, 2)]);
    expect(g).toMatchObject({ total: 3, open: 1, completed: 1, failed: 1, toolCalls: 6, errors: 3 });
    expect(agentGlanceText(g)).toBe('1 not finished · 1 done · 1 failed');
    expect(agentGlanceText(agentGlance([]))).toBe('no agents');
  });
});
