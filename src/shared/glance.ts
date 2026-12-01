// "At a glance" summaries computed from the ViewModel. Pure (no DOM), shared by the webview and tests.
import type { AgentView, CommitView, GitView, WorktreeView } from './types';

export const WT_COLORS = 8;

/** Stable colour slot per worktree: main = 0, linked worktrees in list order. */
export function worktreeColor(path: string, worktrees: WorktreeView[]): number {
  const linked = worktrees.filter((w) => !w.isMain);
  const main = worktrees.find((w) => w.isMain);
  if (main && main.path === path) return 0;
  const i = linked.findIndex((w) => w.path === path);
  return i < 0 ? 0 : (i + 1) % WT_COLORS;
}

const lastSeg = (p: string): string => p.split(/[\\/]+/).filter(Boolean).pop() ?? p;

/**
 * Short readable form of generated names: Claude Code's "worktree-agent-<long id>" (branch) and
 * "agent-<long id>" (folder) become "agent-<7 chars>". Other names are kept as they are.
 */
export function shortWorktreeLabel(name: string): string {
  const m = /^(?:worktree-)?agent-([0-9a-zA-Z]{9,})$/.exec(name);
  if (m) return `agent-${m[1]!.slice(0, 7)}`;
  return name.replace(/^worktree-(?=.)/, '');
}

/** Human name of a worktree: its branch, "detached · folder", or the folder name — generated ids shortened. */
export function worktreeName(w: WorktreeView): string {
  if (w.detached) return `detached · ${shortWorktreeLabel(lastSeg(w.path))}`;
  return shortWorktreeLabel(w.branch ?? lastSeg(w.path));
}

/** Ancestors of `sha` (inclusive) within the loaded commits. */
function ancestors(sha: string | undefined, bySha: Map<string, CommitView>): Set<string> {
  const out = new Set<string>();
  const stack = sha ? [sha] : [];
  while (stack.length) {
    const s = stack.pop()!;
    if (out.has(s)) continue;
    const c = bySha.get(s);
    if (!c) continue;
    out.add(s);
    stack.push(...c.parents);
  }
  return out;
}

export interface WorktreeGlance {
  path: string;
  name: string;
  color: number;
  isMain: boolean;
  head?: string;
  /** Loaded commits reachable from this worktree's HEAD but not from the main worktree's HEAD (newest first). */
  ahead: CommitView[];
  /** The commit at HEAD, if loaded. */
  headCommit?: CommitView;
  agentKeys: string[];
  prunable: boolean;
}

/** Per worktree: what it changed relative to main (in the loaded history) and who worked there. */
export function worktreeGlance(git: GitView): WorktreeGlance[] {
  const bySha = new Map(git.commits.map((c) => [c.sha, c]));
  const main = git.worktrees.find((w) => w.isMain);
  const base = ancestors(main?.head, bySha);
  const order = new Map(git.commits.map((c, i) => [c.sha, i]));
  return git.worktrees.map((w) => {
    const mine = w.isMain ? new Set<string>() : ancestors(w.head, bySha);
    const ahead = [...mine].filter((s) => !base.has(s)).map((s) => bySha.get(s)!).sort((a, b) => order.get(a.sha)! - order.get(b.sha)!);
    const g: WorktreeGlance = {
      path: w.path, name: worktreeName(w), color: worktreeColor(w.path, git.worktrees), isMain: w.isMain,
      ahead, agentKeys: w.agentKeys, prunable: w.prunable,
    };
    if (w.head) g.head = w.head;
    const hc = w.head ? bySha.get(w.head) : undefined;
    if (hc) g.headCommit = hc;
    return g;
  });
}

/** sha → worktree paths whose "ahead of main" set or HEAD contains that commit. */
export function commitWorktrees(glance: WorktreeGlance[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (sha: string, p: string): void => {
    const l = out.get(sha) ?? [];
    if (!l.includes(p)) l.push(p);
    out.set(sha, l);
  };
  for (const g of glance) {
    for (const c of g.ahead) add(c.sha, g.path);
    if (g.head) add(g.head, g.path);
  }
  return out;
}

export interface AgentGlance {
  total: number;
  /** No end recorded yet: running or unknown. */
  open: number;
  completed: number;
  failed: number;
  cancelled: number;
  toolCalls: number;
  errors: number;
}

export function agentGlance(agents: AgentView[]): AgentGlance {
  const g: AgentGlance = { total: agents.length, open: 0, completed: 0, failed: 0, cancelled: 0, toolCalls: 0, errors: 0 };
  for (const a of agents) {
    if (a.status === 'unknown') g.open++;
    else g[a.status]++;
    g.toolCalls += a.toolCount;
    g.errors += a.errorCount;
  }
  return g;
}

/** "2 not finished · 3 done · 1 failed" — only non-zero parts ("not finished" = no end record yet, not proof of running). */
export function agentGlanceText(g: AgentGlance): string {
  const parts: string[] = [];
  if (g.open) parts.push(`${g.open} not finished`);
  if (g.completed) parts.push(`${g.completed} done`);
  if (g.failed) parts.push(`${g.failed} failed`);
  if (g.cancelled) parts.push(`${g.cancelled} cancelled`);
  return parts.join(' · ') || 'no agents';
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
