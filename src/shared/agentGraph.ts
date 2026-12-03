// Agent graph model: lead agent on top, subagents below it, and under each agent its terminal runs and the
// commits attributed to it. Pure (no DOM, no layout), shared by the webview graph panel and tests.
import type { ActivityView, AgentStatus, AgentView, CommitView, Confidence, GitView, ToolState } from './types';
import { commitWorktrees, worktreeGlance, worktreeName } from './glance';

export type FoldCat = 'read' | 'edit' | 'write' | 'search' | 'web' | 'mcp';
export const FOLD_CATS: readonly FoldCat[] = ['read', 'edit', 'write', 'search', 'web', 'mcp'];

export interface AgentNodeData {
  kind: 'agent';
  agentKey: string;
  lead: boolean;
  name: string;
  agentId: string | null;
  status: AgentStatus;
  /** Task the parent gave (Agent tool description). */
  task?: string;
  model?: string;
  /** Latest tool call of this agent. */
  current?: { tool?: string; summary: string; state?: ToolState };
  /** Read/edit/write/search/web/mcp calls folded into counts. Only non-zero entries. */
  folds: Partial<Record<FoldCat, number>>;
  terminals: number;
  commits: number;
  errorCount: number;
  worktree?: string;
}

export interface TerminalNodeData {
  kind: 'terminal';
  activityId: string;
  agentKey: string;
  command: string;
  state?: ToolState;
  exitCode?: number;
  ts?: string;
}

export interface CommitNodeData {
  kind: 'commit';
  sha: string;
  subject: string;
  agentKey: string;
  activityId?: string;
  confidence: Confidence;
  worktrees: string[];
}

export interface MoreNodeData {
  kind: 'more';
  agentKey: string;
  of: 'terminal' | 'commit';
  hidden: number;
}

export type GraphNodeData = AgentNodeData | TerminalNodeData | CommitNodeData | MoreNodeData;

export interface GraphNode {
  id: string;
  /** Node this one hangs under (layout parent). Absent for roots. */
  parent?: string;
  data: GraphNodeData;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'task' | 'run' | 'commit';
  label?: string;
  /** Link not proven: unresolved parent or unverified commit attribution. */
  dashed: boolean;
}

export interface AgentGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphLimits {
  terminals: number;
  commits: number;
}

export const DEFAULT_LIMITS: GraphLimits = { terminals: 8, commits: 6 };

export const agentNodeId = (key: string): string => `a:${key}`;
export const terminalNodeId = (activityId: string): string => `t:${activityId}`;
export const commitNodeId = (sha: string): string => `c:${sha}`;

const RANK: Record<Confidence, number> = { verified: 0, inferred: 1, unknown: 2 };

/** The attribution a commit is drawn under: the most confident one. */
export function primaryAttribution(c: CommitView): CommitView['attributions'][number] | undefined {
  let best: CommitView['attributions'][number] | undefined;
  for (const a of c.attributions) if (!best || RANK[a.confidence] < RANK[best.confidence]) best = a;
  return best;
}

/** Per-agent summary of the activity rows the graph and the Inspector need. Updated incrementally. */
export interface ActivityIndex {
  shells: Map<string, ActivityView[]>;
  folds: Map<string, Partial<Record<FoldCat, number>>>;
  /** Latest tool call per agent. */
  current: Map<string, ActivityView>;
  /** First user message per agent: the prompt as the agent received it. */
  prompt: Map<string, ActivityView>;
}

/** Index of `rows` in (ts, seq) order, as the webview store keeps them. */
export function indexActivities(rows: readonly ActivityView[]): ActivityIndex {
  const ix: ActivityIndex = { shells: new Map(), folds: new Map(), current: new Map(), prompt: new Map() };
  addToIndex(ix, rows);
  return ix;
}

/** Adds rows that come after every row already indexed. */
export function addToIndex(ix: ActivityIndex, rows: readonly ActivityView[]): void {
  for (const act of rows) {
    if (act.kind === 'message') {
      if (act.role === 'user' && !ix.prompt.has(act.agentKey)) ix.prompt.set(act.agentKey, act);
      continue;
    }
    ix.current.set(act.agentKey, act);
    const cat = act.category;
    if (cat === 'shell') {
      const l = ix.shells.get(act.agentKey) ?? [];
      l.push(act);
      ix.shells.set(act.agentKey, l);
    } else if (cat && (FOLD_CATS as readonly string[]).includes(cat)) {
      const f = { ...ix.folds.get(act.agentKey) };
      f[cat as FoldCat] = (f[cat as FoldCat] ?? 0) + 1;
      ix.folds.set(act.agentKey, f);
    }
  }
}

/** Replaces rows that changed in place (same id, same position; e.g. a result arrived). */
export function patchIndex(ix: ActivityIndex, rows: readonly ActivityView[]): void {
  for (const r of rows) {
    if (ix.current.get(r.agentKey)?.id === r.id) ix.current.set(r.agentKey, r);
    if (ix.prompt.get(r.agentKey)?.id === r.id) ix.prompt.set(r.agentKey, r);
    const l = ix.shells.get(r.agentKey);
    if (!l) continue;
    for (let i = l.length - 1; i >= 0; i--) if (l[i]!.id === r.id) { l[i] = r; break; }
  }
}

/**
 * Builds the graph. Per agent the latest `limits.terminals` shell runs are shown; runs that prove a shown
 * commit are always kept.
 */
export function buildAgentGraph(
  agents: readonly AgentView[],
  ix: ActivityIndex,
  git: GitView,
  limits: GraphLimits = DEFAULT_LIMITS,
): AgentGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const byKey = new Map(agents.map((a) => [a.key, a]));
  const lead = agents.find((a) => a.agentId === null);
  const { shells, folds, current } = ix;

  // Commits by the agent they are drawn under (git.commits is newest first).
  const commits = new Map<string, { c: CommitView; at: CommitView['attributions'][number] }[]>();
  for (const c of git.commits) {
    const at = primaryAttribution(c);
    if (!at || !byKey.has(at.agentKey)) continue;
    const l = commits.get(at.agentKey) ?? [];
    l.push({ c, at });
    commits.set(at.agentKey, l);
  }
  const wtOf = commitWorktrees(worktreeGlance(git));
  const wtName = new Map([...git.worktrees, ...(git.hiddenWorktrees ?? [])].map((w) => [w.path, worktreeName(w)]));

  // Lead first, then parents before children (depth-first in input order).
  const children = new Map<string | null, AgentView[]>();
  const recorded = (a: AgentView): string | null =>
    a.agentId !== null && a.parentKey && byKey.has(a.parentKey) && a.parentKey !== a.key ? a.parentKey : null;
  // The recorded parent, unless following recorded parents from it leads back to `a` (a cycle in the
  // evidence): then the agent hangs under the lead with an unproven edge.
  const inCycle = (a: AgentView): boolean => {
    const seenUp = new Set<string>();
    for (let k = recorded(a); k && !seenUp.has(k); k = recorded(byKey.get(k)!)) {
      if (k === a.key) return true;
      seenUp.add(k);
    }
    return false;
  };
  const parents = new Map<string, string | null>();
  for (const a of agents) {
    const r = recorded(a);
    parents.set(a.key, a.agentId === null ? null : r && !inCycle(a) ? r : lead && lead.key !== a.key ? lead.key : null);
  }
  const parentOf = (a: AgentView): string | null => parents.get(a.key) ?? null;
  for (const a of agents) {
    const p = parentOf(a);
    const l = children.get(p) ?? [];
    l.push(a);
    children.set(p, l);
  }
  const ordered: AgentView[] = [];
  const seen = new Set<string>();
  const walk = (a: AgentView): void => {
    if (seen.has(a.key)) return;
    seen.add(a.key);
    ordered.push(a);
    for (const c of children.get(a.key) ?? []) walk(c);
  };
  for (const a of children.get(null) ?? []) walk(a);

  for (const a of ordered) {
    const id = agentNodeId(a.key);
    const p = parentOf(a);
    const mine = commits.get(a.key) ?? [];
    const shownCommits = mine.slice(0, limits.commits);
    const runs = shells.get(a.key) ?? [];
    const pinned = new Set(shownCommits.map((x) => x.at.activityId).filter((x): x is string => !!x));
    const latest = new Set(runs.slice(-limits.terminals).map((r) => r.id));
    const shownRuns = runs.filter((r) => latest.has(r.id) || pinned.has(r.id));
    const cur = current.get(a.key);

    const data: AgentNodeData = {
      kind: 'agent', agentKey: a.key, lead: a.agentId === null, agentId: a.agentId,
      name: a.agentId === null ? 'Lead agent' : a.agentType || 'Subagent',
      status: a.status, folds: folds.get(a.key) ?? {}, terminals: runs.length, commits: mine.length,
      errorCount: a.errorCount,
    };
    if (a.description) data.task = a.description;
    if (a.model) data.model = a.model;
    if (cur) data.current = { summary: cur.summary, ...(cur.tool ? { tool: cur.tool } : {}), ...(cur.state ? { state: cur.state } : {}) };
    const wt = a.worktreePaths[0];
    if (wt && wtName.has(wt)) data.worktree = wtName.get(wt)!;
    nodes.push(p ? { id, parent: agentNodeId(p), data } : { id, data });
    if (p) {
      const proven = a.parentKey === p && a.parentResolved;
      const e: GraphEdge = { id: `e:${agentNodeId(p)}>${id}`, source: agentNodeId(p), target: id, kind: 'task', dashed: !proven };
      if (a.description) e.label = a.description;
      edges.push(e);
    }

    // One column under the agent, oldest on top: its terminal runs, each followed by the commits it made,
    // then commits whose run is not shown. Every item hangs under the one above it.
    let prev = id;
    const push = (nid: string, data: GraphNodeData, kind: GraphEdge['kind'], dashed = false): void => {
      nodes.push({ id: nid, parent: prev, data });
      edges.push({ id: `e:${prev}>${nid}`, source: prev, target: nid, kind, dashed });
      prev = nid;
    };
    const commitData = ({ c, at }: { c: CommitView; at: CommitView['attributions'][number] }): CommitNodeData => {
      const cd: CommitNodeData = {
        kind: 'commit', sha: c.sha, subject: c.subject, agentKey: a.key, confidence: at.confidence,
        worktrees: (wtOf.get(c.sha) ?? []).map((p) => wtName.get(p) ?? p),
      };
      if (at.activityId) cd.activityId = at.activityId;
      return cd;
    };
    const byRun = new Map<string, typeof shownCommits>();
    const shownIds = new Set(shownRuns.map((r) => r.id));
    const loose: typeof shownCommits = [];
    for (const x of shownCommits) {
      const run = x.at.activityId;
      if (run && shownIds.has(run)) byRun.set(run, [...(byRun.get(run) ?? []), x]);
      else loose.push(x);
    }

    const hiddenRuns = runs.length - shownRuns.length;
    if (hiddenRuns > 0) push(`m:t:${a.key}`, { kind: 'more', agentKey: a.key, of: 'terminal', hidden: hiddenRuns }, 'run');
    for (const r of shownRuns) {
      const td: TerminalNodeData = { kind: 'terminal', activityId: r.id, agentKey: a.key, command: r.summary };
      if (r.state) td.state = r.state;
      if (r.result && typeof r.result.exitCode === 'number') td.exitCode = r.result.exitCode;
      if (r.ts) td.ts = r.ts;
      push(terminalNodeId(r.id), td, 'run');
      for (const x of byRun.get(r.id) ?? []) push(commitNodeId(x.c.sha), commitData(x), 'commit', x.at.confidence !== 'verified');
    }
    for (const x of loose) push(commitNodeId(x.c.sha), commitData(x), 'commit', x.at.confidence !== 'verified');
    if (mine.length > shownCommits.length) {
      push(`m:c:${a.key}`, { kind: 'more', agentKey: a.key, of: 'commit', hidden: mine.length - shownCommits.length }, 'commit');
    }
  }
  return { nodes, edges };
}
