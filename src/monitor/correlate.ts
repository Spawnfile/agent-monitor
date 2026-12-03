// Joins Claude session evidence with Git data. Only evidence-backed links:
//  - agent ↔ worktree: agent cwd lies inside the worktree root (longest enclosing root wins)
//  - agent ↔ commit: a CommitClaim (hash seen in the agent's own tool output) that resolves to a commit in the graph.
// Branch names / timestamps alone never attribute a commit.
//  - worktree scope: which worktrees the session shows ('committed' / 'active' / 'all', see committedWorktrees).
import type { AgentView, CommitView, Confidence, GitView, WorktreeScope, WorktreeView } from '../shared/types';
import { detectFlavor, enclosingRoot, isInside, normalizeKey, samePath } from '../shared/paths';
import type { CommitClaim, GitSnapshot, SessionSnapshot } from './contracts';

const CLAIM_SHA = /^[0-9a-f]{7,64}$/;

export function correlate(s: SessionSnapshot, g: GitSnapshot, scope: WorktreeScope = 'all'): { agents: AgentView[]; git: GitView } {
  const base: GitView = {
    state: g.state,
    message: g.message,
    repoRoot: g.repoRoot,
    mainHead: g.worktrees.find((w) => w.isMain)?.head,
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

  const agentKeysIn = (path: string): string[] => agents.filter((a) => a.worktreePaths.some((p) => samePath(p, path))).map((a) => a.key);
  const committed = scope === 'all' ? undefined : committedWorktrees(s.claims, g);
  const shown = g.worktrees.filter((w) => !committed || committed.has(w.path) || (scope === 'active' && agentKeysIn(w.path).length > 0));
  const view = (w: GitSnapshot['worktrees'][number]): WorktreeView => ({
    path: w.path,
    head: w.head,
    branch: w.branch,
    detached: w.detached,
    isMain: w.isMain,
    prunable: w.prunable,
    agentKeys: agentKeysIn(w.path),
  });
  const worktrees = shown.map(view);
  const hidden = g.worktrees.filter((w) => !shown.includes(w)).map(view);

  // Resolve claims → commit sha. A short sha matching several listed commits is ambiguous and attributes nothing.
  const claimsByCommit = new Map<string, CommitClaim[]>();
  const ambiguous = new Map<string, CommitClaim[]>();
  for (const c of s.claims) {
    const hits = claimHits(c, g);
    if (hits.length === 1) push(claimsByCommit, hits[0]!, c);
    else for (const h of hits) push(ambiguous, h, c);
  }

  const commits: CommitView[] = g.commits.map((c) => {
    const attributions: CommitView['attributions'] = [];
    const claims = claimsByCommit.get(c.sha) ?? [];
    const agentKeys = [...new Set(claims.map((x) => x.agentKey))];
    if (agentKeys.length === 1) {
      const k = agentKeys[0]!;
      const ev = claims.find((x) => x.agentKey === k)!;
      attributions.push({ agentKey: k, confidence: 'verified', evidence: ev.evidence, activityId: ev.activityId });
    } else if (agentKeys.length > 1) {
      for (const k of agentKeys) {
        attributions.push({
          agentKey: k,
          confidence: 'unknown' as Confidence,
          evidence: `conflicting claims: ${agentKeys.length} agents reported this commit`,
          activityId: claims.find((x) => x.agentKey === k)!.activityId,
        });
      }
    }
    for (const x of ambiguous.get(c.sha) ?? []) {
      if (attributions.some((a) => a.agentKey === x.agentKey)) continue;
      attributions.push({ agentKey: x.agentKey, confidence: 'unknown', evidence: 'ambiguous short sha: matches several commits', activityId: x.activityId });
    }
    return {
      sha: c.sha,
      parents: c.parents,
      subject: c.subject,
      authorTs: c.authorTs,
      refs: c.refs,
      worktreeHeads: shown.filter((w) => w.head === c.sha).map((w) => w.path),
      attributions,
    };
  });

  const git: GitView = { ...base, worktrees, commits };
  if (hidden.length) git.hiddenWorktrees = hidden;
  return { agents, git };
}

/** Shas of listed commits a claim's (possibly short) sha matches. One hit = resolved; several = ambiguous. */
function claimHits(c: CommitClaim, g: GitSnapshot): string[] {
  const prefix = c.sha.toLowerCase();
  if (!CLAIM_SHA.test(prefix)) return [];
  return g.commits.filter((k) => k.sha.toLowerCase().startsWith(prefix)).map((k) => k.sha);
}

/** Loaded commits reachable from `sha` (inclusive). */
function reachable(sha: string | undefined, parents: Map<string, string[]>): Set<string> {
  const out = new Set<string>();
  const stack = sha ? [sha] : [];
  while (stack.length) {
    const s = stack.pop()!;
    const p = parents.get(s);
    if (out.has(s) || !p) continue;
    out.add(s);
    stack.push(...p);
  }
  return out;
}

/**
 * Worktrees this session committed into: worktree path (as Git lists it) → shas of its resolved commits there
 * (possibly empty when the claim's sha is not in the loaded graph). Per claim, first rule that matches:
 *  1. the claim's cwd lies inside a listed worktree (longest root; a cwd in an unlisted Claude worktree is skipped);
 *  2. the commit is a linked worktree's HEAD, or reachable from it and not from main's HEAD (every such worktree);
 *  3. the commit is reachable from main's HEAD → main.
 */
export function committedWorktrees(claims: CommitClaim[], g: GitSnapshot): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (g.state !== 'ok') return out;
  const add = (path: string, sha: string | undefined): void => {
    const shas = out.get(path) ?? [];
    if (sha && !shas.includes(sha)) shas.push(sha);
    out.set(path, shas);
  };
  const roots = g.worktrees.map((w) => w.path);
  const listedRoot = (cwd: string): string | undefined => {
    const r = enclosingRoot(cwd, roots);
    return r !== undefined && !isUnlistedClaudeWorktree(cwd, r) ? r : undefined;
  };
  const parents = new Map(g.commits.map((c) => [c.sha, c.parents]));
  const main = g.worktrees.find((w) => w.isMain);
  const onMain = reachable(main?.head, parents);
  const linked = g.worktrees.filter((w) => !w.isMain).map((w) => ({ path: w.path, head: w.head, own: reachable(w.head, parents) }));
  for (const c of claims) {
    const hits = claimHits(c, g);
    const sha = hits.length === 1 ? hits[0] : undefined;
    const root = c.cwd === undefined ? undefined : listedRoot(c.cwd);
    if (root !== undefined) {
      add(root, sha);
      continue;
    }
    if (!sha) continue;
    const owners = linked.filter((w) => w.head === sha || (w.own.has(sha) && !onMain.has(sha)));
    for (const w of owners) add(w.path, sha);
    if (!owners.length && main && onMain.has(sha)) add(main.path, sha);
  }
  return out;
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

