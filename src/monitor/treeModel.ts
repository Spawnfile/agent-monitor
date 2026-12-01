// Pure agent-tree shaping for the sidebar (src/ui/tree.ts renders it with the VS Code API).
import type { AgentStatus, AgentView, ViewModel } from '../shared/types';

export const UNRESOLVED_ID = '__unresolved__';

export interface AgentTree {
  roots: AgentView[];
  /** Agents whose parent link is not proven (or whose parent is not in the model). Never placed under a root. */
  unresolved: AgentView[];
  children: Map<string, AgentView[]>;
  parentOf: Map<string, string | null>; // agent key → parent agent key, null = top level, UNRESOLVED_ID = group
}

export function buildAgentTree(agents: AgentView[]): AgentTree {
  const byKey = new Map(agents.map((a) => [a.key, a]));
  const roots: AgentView[] = [];
  const unresolved: AgentView[] = [];
  const children = new Map<string, AgentView[]>();
  const parentOf = new Map<string, string | null>();
  for (const a of agents) {
    if (a.agentId === null) {
      roots.push(a);
      parentOf.set(a.key, null);
    } else if (a.parentResolved && a.parentKey && a.parentKey !== a.key && byKey.has(a.parentKey)) {
      const list = children.get(a.parentKey) ?? [];
      list.push(a);
      children.set(a.parentKey, list);
      parentOf.set(a.key, a.parentKey);
    } else {
      unresolved.push(a);
      parentOf.set(a.key, UNRESOLVED_ID);
    }
  }
  // Guard against parent cycles (would hide agents): anything not reachable from a top-level node goes to "unresolved".
  const reachable = new Set<string>();
  const walk = (k: string): void => {
    if (reachable.has(k)) return;
    reachable.add(k);
    for (const c of children.get(k) ?? []) walk(c.key);
  };
  for (const r of [...roots, ...unresolved]) walk(r.key);
  for (const a of agents) {
    if (reachable.has(a.key)) continue;
    const p = parentOf.get(a.key);
    if (p) children.set(p, (children.get(p) ?? []).filter((c) => c.key !== a.key));
    unresolved.push(a);
    parentOf.set(a.key, UNRESOLVED_ID);
    walk(a.key);
  }
  return { roots, unresolved, children, parentOf };
}

export const baseName = (p: string): string => {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
};

export const agentLabel = (a: AgentView): string => (a.agentId === null ? 'Lead agent' : a.agentType || 'Agent');

/** User-facing status wording. The internal enum stays 'unknown'; users see "No end recorded". */
export const STATUS_TEXT: Record<AgentStatus, string> = {
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  unknown: 'No end recorded',
};
export const NO_END_EXPLANATION = 'No completion, failure or cancellation record found in the logs yet. The agent may still be running.';
export const statusText = (s: AgentStatus): string => STATUS_TEXT[s];
/** Tooltip line for a status: the wording, plus the explanation for 'unknown'. */
export const statusTooltip = (s: AgentStatus): string => (s === 'unknown' ? `${STATUS_TEXT[s]}: ${NO_END_EXPLANATION}` : STATUS_TEXT[s]);

export function agentDescription(a: AgentView): string {
  const wt = a.worktreePaths[0];
  const st = statusText(a.status);
  return wt ? `${st} · ${baseName(wt)}` : st;
}

export type StatusIcon = 'pass' | 'error' | 'circle-slash' | 'question';
export function statusIcon(a: AgentView): StatusIcon {
  switch (a.status) {
    case 'completed': return 'pass';
    case 'failed': return 'error';
    case 'cancelled': return 'circle-slash';
    default: return 'question';
  }
}

/** Subagent counts for the view badge. "Open" = no end recorded yet (no completion/failure/cancellation record; may still be running). */
export function agentCounts(vm: ViewModel): { total: number; subagents: number; open: number; failed: number } {
  let subagents = 0, open = 0, failed = 0;
  for (const a of vm.agents) {
    if (a.agentId === null) continue;
    subagents++;
    if (a.status === 'unknown') open++;
    if (a.status === 'failed') failed++;
  }
  return { total: vm.agents.length, subagents, open, failed };
}

/** view.description: mode badge. */
export function modeDescription(vm: ViewModel): string | undefined {
  if (vm.mode === 'mock') {
    const label = vm.replay?.scenarios.find((s) => s.id === vm.replay?.scenario)?.label ?? vm.replay?.scenario ?? '';
    return `Mock: ${label}`;
  }
  if (vm.mode === 'live') {
    const s = vm.session;
    const t = s?.title || (s ? s.sessionId.slice(0, 8) : '');
    return `Live: ${t.length > 40 ? `${t.slice(0, 39)}…` : t}`;
  }
  return undefined;
}

/**
 * Stable TreeItem id. It changes only when a node gains/loses children, so VS Code renders a node that just
 * became a parent Expanded once, and otherwise keeps the user's own collapse state across refreshes.
 */
export function treeItemId(agentKey: string, hasChildren: boolean): string {
  return hasChildren ? `${agentKey}#parent` : agentKey;
}

/**
 * Argument of the tree's internal select command (fired only by user click / Enter, never by refreshes).
 * Returns the agent key when it names an agent in the current model, else undefined.
 */
export function agentKeyFromCommandArg(arg: unknown, vm: ViewModel | undefined): string | undefined {
  if (typeof arg !== 'string' || !vm) return undefined;
  return vm.agents.some((a) => a.key === arg) ? arg : undefined;
}
