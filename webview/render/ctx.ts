// Shared render context: current model, persisted UI state, and actions.
//
// Ctx API for panel authors (webview/panels/<id>.ts(x)):
//   A panel is `{ id, title, create(el, ctx) => { update(), dispose() } }`. Every panel instance is bound to a
//   session: "focused" (follows the switcher) or one pinned session id. The layout shell owns one live Ctx per
//   binding and mutates it in place before every update(): keep the reference, but read fields at update()
//   time, never cache ctx.model/ctx.ui/ctx.agents/ctx.session across updates (a focus-bound Ctx switches
//   sessions in place). Several instances of one panel type may be mounted at once.
//   update() runs after a model / activity delta / prefs / selection change of the panel's session. `ctx.changed`
//   says why: 'activity' = only activity rows or fetched details changed (model, ui, prefs are the same objects).
//
//   Session   ctx.session: { id, title, index, running } of the session this Ctx shows now; index is the 1–6
//             glyph shown on tabs and board panes (0 when only one session is tracked).
//             A focus-bound Inspector shows the session of the last node clicked in any panel.
//   Data      ctx.model (ViewModel of the panel's session; activities are in ctx.store, not model.activities)
//             ctx.store.order (ActivityView[] in time order), ctx.store.byId, ctx.store.latestByAgent
//             ctx.agents (key → AgentView), ctx.prefs (ViewPrefs), ctx.running (session alive; null = unknown)
//   Inspect   ctx.inspect: { kind: 'agent' | 'commit' | 'activity'; id } | null
//               agent → AgentView.key, commit → CommitView.sha, activity → ActivityView.id
//             ctx.setInspect(t): show t in the Inspector. Kept in sync with the selection:
//               setInspect(agent)  = selectAgent(key)   (tree, timeline filter, git highlight follow)
//               setInspect(commit) = selectCommit(sha)  (commit graph highlight, commit detail fetched)
//               setInspect(activity) leaves agent/commit selection as is
//               setInspect(null)   clears the inspect target only
//             ctx.selectAgent / ctx.selectCommit also set ctx.inspect (null selection leaves inspect alone
//             unless it pointed at that same thing).
//   Details   ctx.activityDetail(id): Detail | undefined; requests it from the host when not cached.
//               Detail = { state: 'loading' } | { state: 'done'; command?; result: ToolResultView | null; error? }
//               For an Agent tool launch, `command` is the full prompt the parent gave.
//             ctx.commitDetail(sha): string | undefined (git show --stat text); requests it when missing.
//             Both trigger another update() when the answer arrives.
//   Layout    ctx.shown: ids of the panels in the layout; ctx.board: tracked sessions or null
//   Actions   ctx.post(msg) (WebviewMessage to the host, tagged with the panel's session), ctx.update(patch)
//             (UiState of the panel's session), ctx.setPrefs(next)
import type { AgentStatus, BoardModel, InspectTarget, AgentView, ToolState, ViewModel, ViewPrefs, WebviewMessage, WorktreeView } from '../../src/shared/types';
import { h, icon, cls } from './dom';
import type { ActivityStore, Detail, DetailCache } from './store';

export type Tab = 'timeline' | 'terminal';

export interface UiState {
  v: 1;
  selectedAgent: string | null;
  tab: Tab;
  collapsed: string[];
  expanded: string[];
  selectedCommit: string | null;
  selectedWorktree: string | null;
  follow: boolean;
  filters: { category: string; status: string; q: string };
  rowLimit: number;
  detailsOpen: boolean;
  /** What the Inspector panel shows. */
  inspect: InspectTarget | null;
  /** identity of the data source the selection belongs to: mode | session | replay scenario */
  ident?: string;
}

export type { InspectTarget };

/** Which session a Ctx shows. index = glyph 1–6 (0 when the session has none, e.g. only one is tracked). */
export interface SessionLabel { id: string; title: string; index: number; running: boolean }

export const DEFAULT_UI: UiState = {
  v: 1,
  selectedAgent: null,
  tab: 'timeline',
  collapsed: [],
  expanded: [],
  selectedCommit: null,
  selectedWorktree: null,
  follow: false,
  filters: { category: 'all', status: 'all', q: '' },
  rowLimit: 400,
  detailsOpen: false,
  inspect: null,
};

export interface Ctx {
  session: SessionLabel;
  model: ViewModel;
  ui: UiState;
  /** What the user chose to see (Customize view). */
  prefs: ViewPrefs;
  /** Whether this session is still running; null when the host does not say (no board). */
  running: boolean | null;
  setPrefs(next: ViewPrefs): void;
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
  /** Shortcut for ui.inspect. */
  inspect: InspectTarget | null;
  setInspect(t: InspectTarget | null): void;
  activityDetail(id: string): Detail | undefined;
  commitDetail(sha: string): string | undefined;
  /** Why this update runs: 'activity' = only activity rows / fetched details changed. */
  changed: 'all' | 'activity';
  /** Tracked sessions (null when the host sent none). */
  board: BoardModel | null;
  /** Ids of the panels currently in the layout (e.g. the agent list folds its own details away when the Inspector is open). */
  shown: ReadonlySet<string>;
}

/** A worktree by path, including the ones the worktree scope hides, so names do not change with the scope. */
export function knownWorktree(ctx: Ctx, path: string): WorktreeView | undefined {
  const g = ctx.model.git;
  return g.worktrees.find((w) => w.path === path) ?? g.hiddenWorktrees?.find((w) => w.path === path);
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

/** Short, human label: name plus short id for subagents (the id only when "Agent ids" is on). */
export function agentLabel(ctx: Ctx, key: string): string {
  const a = ctx.agents.get(key);
  if (!a) return 'agent not in session';
  if (a.agentId === null) return 'Lead';
  const type = a.agentType || 'subagent';
  return ctx.prefs.fields.agentIds ? `${type} ${shortAgentId(a.agentId)}` : type;
}

/** Characters at the end of agentLabel() that must stay visible when truncated (the short id). */
export function agentLabelTail(ctx: Ctx, key: string): number {
  const a = ctx.agents.get(key);
  return a?.agentId && ctx.prefs.fields.agentIds ? shortAgentId(a.agentId).length + 1 : 0;
}

const STATUS: Record<AgentStatus, { text: string; icon: Parameters<typeof icon>[0] }> = {
  completed: { text: 'Done', icon: 'check' },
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
  pending: { text: 'Pending', icon: 'dot' },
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

/** Head row of a dock panel: the tab already names the panel, so the title is for screen readers only. */
export function panelHead(title: string, ...extra: (Node | string | null | false)[]): HTMLElement {
  return h('div', { class: 'section-head panel-head' }, h('h2', { class: 'sr-only' }, title), ...extra.filter((x): x is Node | string => !!x));
}

export function emptyNote(title: string, body?: string, kind: 'info' | 'warning' = 'info'): HTMLElement {
  return h('div', { class: cls('note', `note-${kind}`), role: kind === 'warning' ? 'status' : null },
    icon(kind === 'warning' ? 'warning' : 'info'),
    h('div', null, h('p', { class: 'note-title' }, title), body ? h('p', { class: 'note-body' }, body) : null));
}
