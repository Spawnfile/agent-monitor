// Shared render context: current model, persisted UI state, and actions.
import type { AgentStatus, AgentView, ToolState, ViewModel, WebviewMessage } from '../../src/shared/types';
import { h, icon, cls } from './dom';
import type { ActivityStore, DetailCache } from './store';

export type Tab = 'timeline' | 'terminal';
export type Pane = 'agents' | 'activity' | 'git';

export interface UiState {
  v: 1;
  selectedAgent: string | null;
  tab: Tab;
  pane: Pane;
  collapsed: string[];
  expanded: string[];
  selectedCommit: string | null;
  selectedWorktree: string | null;
  follow: boolean;
  filters: { category: string; status: string; q: string };
  rowLimit: number;
  detailsOpen: boolean;
  sessionInfoOpen: boolean;
  /** identity of the data source the selection belongs to: mode | session | replay scenario */
  ident?: string;
}

export const DEFAULT_UI: UiState = {
  v: 1,
  selectedAgent: null,
  tab: 'timeline',
  pane: 'agents',
  collapsed: [],
  expanded: [],
  selectedCommit: null,
  selectedWorktree: null,
  follow: false,
  filters: { category: 'all', status: 'all', q: '' },
  rowLimit: 400,
  detailsOpen: false,
  sessionInfoOpen: false,
};

export interface Ctx {
  model: ViewModel;
  ui: UiState;
  agents: Map<string, AgentView>;
  commitDetails: Map<string, string>;
  /** activity ids that arrived since the previous render (for the arrival highlight) */
  fresh: Set<string>;
  store: ActivityStore;
  details: DetailCache;
  /** commit count when 'Load older commits' was pressed; null when idle */
  loadingMoreFrom: number | null;
  loadMoreCommits(): void;
  update(patch: Partial<UiState>): void;
  post(msg: WebviewMessage): void;
  selectAgent(key: string | null): void;
  selectCommit(sha: string | null): void;
}

/** Short but distinguishing id: hex ids → first 7; short ids as-is; long other ids → last 8. */
export function shortAgentId(id: string): string {
  if (/^[0-9a-f]{8,}$/i.test(id)) return id.slice(0, 7);
  return id.length <= 16 ? id : '…' + id.slice(-8);
}

export function agentName(a: AgentView | undefined): string {
  if (!a) return 'Agent not in session';
  if (a.agentId === null) return 'Lead agent';
  return a.agentType || 'Subagent';
}

/** Short, human label: name plus short id for subagents. */
export function agentLabel(ctx: Ctx, key: string): string {
  const a = ctx.agents.get(key);
  if (!a) return 'agent not in session';
  if (a.agentId === null) return 'Lead';
  return `${a.agentType || 'subagent'} ${shortAgentId(a.agentId)}`;
}

/** Characters at the end of agentLabel() that must stay visible when truncated (the short id). */
export function agentLabelTail(ctx: Ctx, key: string): number {
  const a = ctx.agents.get(key);
  return a?.agentId ? shortAgentId(a.agentId).length + 1 : 0;
}

const STATUS: Record<AgentStatus, { text: string; icon: Parameters<typeof icon>[0] }> = {
  completed: { text: 'Completed', icon: 'check' },
  failed: { text: 'Failed', icon: 'x' },
  cancelled: { text: 'Cancelled', icon: 'slash' },
  unknown: { text: 'No end recorded', icon: 'question' },
};

export const NO_END_EXPLANATION = 'No completion, failure or cancellation record found in the logs yet. The agent may still be running.';

export function statusTag(status: AgentStatus, compact = false): HTMLElement {
  const st = STATUS[status];
  const tip = status === 'unknown' ? `${st.text}: ${NO_END_EXPLANATION}` : compact ? st.text : null;
  return h('span', { class: cls('status', `st-${status}`, compact && 'status-compact'), title: tip },
    icon(st.icon), compact ? h('span', { class: 'sr-only' }, st.text) : h('span', { class: 'status-text' }, st.text));
}

const TOOL_STATE: Record<ToolState, { text: string; icon: Parameters<typeof icon>[0] }> = {
  pending: { text: 'Pending', icon: 'pending' },
  ok: { text: 'OK', icon: 'check' },
  error: { text: 'Error', icon: 'x' },
  interrupted: { text: 'Interrupted', icon: 'pause' },
};

export function toolStateTag(state: ToolState | undefined): HTMLElement | null {
  if (!state) return null;
  const st = TOOL_STATE[state];
  return h('span', { class: cls('status', `ts-${state}`) }, icon(st.icon), h('span', { class: 'status-text' }, st.text));
}

export function sectionHead(title: string, ...extra: (Node | string | null | false)[]): HTMLElement {
  return h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, title), ...extra.filter((x): x is Node | string => !!x));
}

export function emptyNote(title: string, body?: string, kind: 'info' | 'warning' = 'info'): HTMLElement {
  return h('div', { class: cls('note', `note-${kind}`), role: kind === 'warning' ? 'status' : null },
    icon(kind === 'warning' ? 'warning' : 'info'),
    h('div', null, h('p', { class: 'note-title' }, title), body ? h('p', { class: 'note-body' }, body) : null));
}
