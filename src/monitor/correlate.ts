// Joins Claude session evidence with Git data. Only evidence-backed links:
//  - agent ↔ worktree: agent cwd lies inside the worktree root (longest enclosing root wins)
//  - agent ↔ commit: a CommitClaim (hash seen in the agent's own tool output) that resolves to a commit in the graph.
// Branch names / timestamps alone never attribute a commit.
import type { AgentView, CommitView, Confidence, GitView, WorktreeView } from '../shared/types';
import { detectFlavor, enclosingRoot, isInside, normalizeKey, samePath } from '../shared/paths';
import type { CommitClaim, GitSnapshot, SessionSnapshot } from './contracts';

const CLAIM_SHA = /^[0-9a-f]{7,64}$/;

export function correlate(s: SessionSnapshot, g: GitSnapshot): { agents: AgentView[]; git: GitView } {
  const base: GitView = {
    state: g.state,
    message: g.message,
    repoRoot: g.repoRoot,
    worktrees: [],
    commits: [],
    limit: g.limit,
    truncated: g.truncated,
  };

  if (g.state !== 'ok') {
    return { agents: s.agents.map((a) => ({ ...a, worktreePaths: [] })), git: { ...base, truncated: false } };
  }

  const roots = g.worktrees.map((w) => w.path);

  const agents: AgentView[] = s.agents.map((a) => {
    const matched: string[] = [];
    for (const cwd of a.cwds) {
      const root = enclosingRoot(cwd, roots);
      // A Claude-managed worktree (<root>/.claude/worktrees/<name>) that Git does not list yet must not be
      // attributed to the enclosing worktree (usually main); leave it unmatched until Git lists it.
      if (root !== undefined && isUnlistedClaudeWorktree(cwd, root)) continue;
      if (root !== undefined && !matched.some((m) => samePath(m, root))) matched.push(root);
    }
    return { ...a, worktreePaths: matched };
  });

  const worktrees: WorktreeView[] = g.worktrees.map((w) => ({
    path: w.path,
    head: w.head,
    branch: w.branch,
    detached: w.detached,
    isMain: w.isMain,
    prunable: w.prunable,
    agentKeys: agents.filter((a) => a.worktreePaths.some((p) => samePath(p, w.path))).map((a) => a.key),
  }));

  // Resolve claims → commit sha. A short sha matching several listed commits is ambiguous and attributes nothing.
  const claimsByCommit = new Map<string, CommitClaim[]>();
  const ambiguous = new Map<string, CommitClaim[]>();
  for (const c of s.claims) {
    const prefix = c.sha.toLowerCase();
    if (!CLAIM_SHA.test(prefix)) continue;
    const hits = g.commits.filter((k) => k.sha.toLowerCase().startsWith(prefix));
    const target = hits.length === 1 ? hits[0]!.sha : undefined;
    if (target) push(claimsByCommit, target, c);
    else for (const h of hits) push(ambiguous, h.sha, c);
  }

  const commits: CommitView[] = g.commits.map((c) => {
    const attributions: CommitView['attributions'] = [];
    const claims = claimsByCommit.get(c.sha) ?? [];
    const agentKeys = [...new Set(claims.map((x) => x.agentKey))];
    if (agentKeys.length === 1) {
      const k = agentKeys[0]!;
      const ev = claims.find((x) => x.agentKey === k)!;
      attributions.push({ agentKey: k, confidence: 'verified', evidence: ev.evidence });
    } else if (agentKeys.length > 1) {
      for (const k of agentKeys) {
        attributions.push({
          agentKey: k,
          confidence: 'unknown' as Confidence,
          evidence: `conflicting claims: ${agentKeys.length} agents reported this commit`,
        });
      }
    }
    for (const k of new Set((ambiguous.get(c.sha) ?? []).map((x) => x.agentKey))) {
      if (attributions.some((a) => a.agentKey === k)) continue;
      attributions.push({ agentKey: k, confidence: 'unknown', evidence: 'ambiguous short sha: matches several commits' });
    }
    return {
      sha: c.sha,
      parents: c.parents,
      subject: c.subject,
      authorTs: c.authorTs,
      refs: c.refs,
      worktreeHeads: g.worktrees.filter((w) => w.head === c.sha).map((w) => w.path),
      attributions,
    };
  });

  return { agents, git: { ...base, worktrees, commits } };
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
}

/**
 * True when `cwd` lies inside `<root>/.claude/worktrees/<name>` (path segments; Windows: case-insensitive, either
 * separator). Used when `root` is the longest listed worktree enclosing `cwd`, i.e. the nested worktree is not listed.
 */
export function isUnlistedClaudeWorktree(cwd: string, root: string): boolean {
  const flavor = detectFlavor(root);
  if (detectFlavor(cwd) !== flavor || !isInside(cwd, root)) return false;
  const c = normalizeKey(cwd, flavor);
  const r = normalizeKey(root, flavor);
  const segs = c.slice(r.length).split(/[\\/]+/).filter(Boolean);
  const eq = (a: string | undefined, b: string): boolean => (flavor === 'win32' ? a?.toLowerCase() === b : a === b);
  return segs.length >= 3 && eq(segs[0], '.claude') && eq(segs[1], 'worktrees');
}

