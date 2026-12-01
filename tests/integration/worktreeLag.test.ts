// Claude-created worktrees (<repo>/.claude/worktrees/agent-<id>) appear without any shell command, so Git may not
// list them yet when the agent's first records arrive. They must never be shown on main meanwhile.
import { describe, it, expect } from 'vitest';
import { correlate, isUnlistedClaudeWorktree } from '../../src/monitor/correlate';
import { CWD_GIT_DEBOUNCE_MS, CWD_GIT_MAX_TRIES } from '../../src/monitor/controller';
import { Timeline, Transcript, spawn, wt, gitOk, commit } from '../../src/mock/builders';
import type { GitSnapshot, SessionSnapshot, SourceOp } from '../../src/monitor/contracts';
import type { AgentView } from '../../src/shared/types';
import { SESSION, flush, liveHarness } from './helpers';

const REPO = '/work/repo';
const WT = `${REPO}/.claude/worktrees/agent-a1`;
const c0 = commit('lag:c0', [], 'init', 0);
const mainOnly = gitOk(REPO, [wt(REPO, c0.sha, 'main', { isMain: true })], [c0]);
const withWt = gitOk(REPO, [wt(REPO, c0.sha, 'main', { isMain: true }), wt(WT, c0.sha, 'worktree-agent-a1')], [c0]);

const agent = (cwds: string[]): AgentView => ({
  key: 's:a', agentId: 'a', parentKey: 's:root', parentResolved: true, status: 'unknown', statusEvidence: '', launched: true,
  cwds, worktreePaths: [], toolCount: 0, errorCount: 0,
});
const snap = (cwds: string[]): SessionSnapshot => ({ agents: [agent(cwds)], activities: [], claims: [], diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 } });

describe('correlate: unlisted Claude worktrees are not attributed to main', () => {
  it('leaves worktreePaths empty until Git lists the worktree, then matches it', () => {
    const before = correlate(snap([`${WT}/src`]), mainOnly);
    expect(before.agents[0]!.worktreePaths).toEqual([]);
    expect(before.git.worktrees[0]!.agentKeys).toEqual([]);
    const after = correlate(snap([`${WT}/src`]), withWt);
    expect(after.agents[0]!.worktreePaths).toEqual([WT]);
  });

  it('ordinary subdirectories of main (incl. other .claude dirs) still map to main', () => {
    expect(correlate(snap([`${REPO}/src`]), mainOnly).agents[0]!.worktreePaths).toEqual([REPO]);
    expect(correlate(snap([`${REPO}/.claude/commands`]), mainOnly).agents[0]!.worktreePaths).toEqual([REPO]);
    expect(correlate(snap([`${REPO}/.claude/worktrees`]), mainOnly).agents[0]!.worktreePaths).toEqual([REPO]);
    expect(correlate(snap([`${REPO}/x/.claude/worktrees/agent-b`]), mainOnly).agents[0]!.worktreePaths).toEqual([REPO]);
  });

  it('path-segment and Windows aware', () => {
    expect(isUnlistedClaudeWorktree('C:\\Work\\Repo\\.Claude\\Worktrees\\agent-a1\\src', 'C:/work/repo')).toBe(true);
    expect(isUnlistedClaudeWorktree('c:\\work\\repo\\.claude\\worktrees\\agent-a1', 'C:\\work\\repo')).toBe(true);
    expect(isUnlistedClaudeWorktree('/work/repo/.claude/worktrees-old/agent-a1', '/work/repo')).toBe(false);
    expect(isUnlistedClaudeWorktree('/work/repo/.Claude/worktrees/agent-a1', '/work/repo')).toBe(false); // POSIX is case-sensitive
    expect(isUnlistedClaudeWorktree('/work/repo2/.claude/worktrees/a', '/work/repo')).toBe(false);
    const g: GitSnapshot = gitOk('C:/work/repo', [wt('C:/work/repo', c0.sha, 'main', { isMain: true })], [c0]);
    expect(correlate(snap(['C:\\work\\repo\\.claude\\worktrees\\agent-a1']), g).agents[0]!.worktreePaths).toEqual([]);
  });
});

function agentOps(cwd: string, agentId = 'agent-a1'): SourceOp[] {
  const tl = new Timeline('lag');
  const root = new Transcript(tl, { sessionId: SESSION.sessionId, agentId: null, cwd: REPO, gitBranch: 'main' });
  root.prompt(0, 'synthetic');
  const { child } = spawn(tl, root, 100, { agentId, agentType: 'general-purpose', description: 'd', prompt: 'p', cwd, gitBranch: 'main', spawnDepth: 1, async: true });
  child.say(500, 'working');
  return tl.build().flatMap((e) => e.ops);
}

describe('controller: Git refresh when an agent cwd is not placed yet', () => {
  it('refreshes Git shortly after a cwd in an unlisted Claude worktree appears (no shell command involved)', async () => {
    const queue = [mainOnly, withWt];
    const h = liveHarness(async () => queue.shift() ?? withWt);
    h.c.openLive(SESSION, '/claude', [REPO]);
    await flush();
    expect(h.gitCalls).toHaveLength(1);
    h.sources[0]!.push(agentOps(WT));
    const a = () => h.last().agents.find((x) => x.agentId === 'agent-a1')!;
    expect(a().worktreePaths).toEqual([]); // never on main
    expect(h.gitCalls).toHaveLength(1);
    h.clock.advance(CWD_GIT_DEBOUNCE_MS - 1);
    expect(h.gitCalls).toHaveLength(1);
    h.clock.advance(1);
    expect(h.gitCalls).toHaveLength(2); // well before the 5 s interval
    await flush();
    expect(a().worktreePaths).toEqual([WT]);
    h.sources[0]!.push([]);
    h.clock.advance(CWD_GIT_DEBOUNCE_MS);
    expect(h.gitCalls).toHaveLength(2); // placed now: no further cwd-triggered refreshes
  });

  it('cwds seen before the first Git result are checked once Git arrives', async () => {
    let resolveFirst!: (g: GitSnapshot) => void;
    let n = 0;
    const h = liveHarness(() => (n++ === 0 ? new Promise<GitSnapshot>((r) => { resolveFirst = r; }) : Promise.resolve(withWt)));
    h.c.openLive(SESSION, '/claude', [REPO]);
    h.sources[0]!.push(agentOps(WT));
    resolveFirst(mainOnly);
    await flush();
    h.clock.advance(CWD_GIT_DEBOUNCE_MS);
    expect(h.gitCalls).toHaveLength(2);
  });

  it('a removed / never-listed worktree causes a bounded number of refreshes; plain main subdirs trigger once', async () => {
    const h = liveHarness(async () => mainOnly);
    h.c.openLive(SESSION, '/claude', [REPO]);
    await flush();
    h.sources[0]!.push(agentOps(`${REPO}/src`, 'agent-plain'));
    h.clock.advance(CWD_GIT_DEBOUNCE_MS);
    await flush();
    expect(h.gitCalls).toHaveLength(2);
    h.sources[0]!.push(agentOps(WT));
    for (let i = 0; i < 10; i++) {
      h.clock.advance(CWD_GIT_DEBOUNCE_MS);
      await flush();
      h.sources[0]!.push([]);
    }
    expect(h.gitCalls).toHaveLength(2 + CWD_GIT_MAX_TRIES);
  });
});
