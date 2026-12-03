// Normalized product model + serializable view model shared by host and webview.
// These are NOT Claude Code's raw schema; see docs/VALIDATION.md for the raw fields used.

export type SourceMode = 'live' | 'mock';
export type AgentStatus = 'completed' | 'failed' | 'cancelled' | 'unknown';
export type ToolState = 'pending' | 'ok' | 'error' | 'interrupted';
export type ToolCategory = 'shell' | 'read' | 'write' | 'edit' | 'agent' | 'search' | 'web' | 'mcp' | 'other';
export type Confidence = 'verified' | 'inferred' | 'unknown';

export interface AgentView {
  key: string;               // `${sessionId}:${agentId ?? 'root'}`
  agentId: string | null;    // null = lead/root transcript
  parentKey: string | null;
  parentResolved: boolean;   // false → parent link not proven by evidence
  agentType?: string;
  description?: string;
  model?: string;
  status: AgentStatus;
  statusEvidence: string;
  launched: boolean;         // a launch record exists
  firstTs?: string;
  lastTs?: string;
  cwds: string[];
  worktreePaths: string[];   // matched enclosing worktrees (from cwd evidence)
  launchActivityId?: string; // id of the parent's Agent tool activity that started this agent
  toolCount: number;
  errorCount: number;
}

export interface ToolResultView {
  preview: string;           // sanitized, bounded
  stdout?: string;
  stderr?: string;
  truncated: boolean;        // we cut it
  sourceTruncated: boolean;  // source says it was cut / persisted elsewhere
  interrupted: boolean;
  isError: boolean;
  exitCode: number | 'not-recorded'; // number only when the source records it (e.g. "Error: Exit code N")
  background?: string;       // background task id if any
}

/** Light result summary carried in every model/delta. Full text is fetched on demand (activityDetail). */
export interface ToolResultSummary {
  preview: string;           // sanitized, ≤ PREVIEW_CHARS (first lines of stdout or content)
  hasMore: boolean;          // full detail has more than the preview (stdout/stderr/longer text)
  hasStderr: boolean;
  truncated: boolean;        // full text was cut at MAX_FIELD in memory/on read
  sourceTruncated: boolean;
  interrupted: boolean;
  isError: boolean;
  exitCode: number | 'not-recorded';
  background?: string;
}

export const PREVIEW_CHARS = 400;

export interface ActivityView {
  id: string;
  seq: number;               // arrival order from the reducer; webview sorts by (ts, seq)
  agentKey: string;
  kind: 'tool' | 'message';
  ts?: string;
  role?: 'user' | 'assistant';
  tool?: string;
  category?: ToolCategory;
  summary: string;
  state?: ToolState;
  cwd?: string;
  result?: ToolResultSummary;
  resultTs?: string;
}

export interface WorktreeView {
  path: string;
  head?: string;
  branch?: string;
  detached: boolean;
  isMain: boolean;
  prunable: boolean;
  agentKeys: string[];
}

export interface CommitView {
  sha: string;
  parents: string[];
  subject: string;
  authorTs?: number;
  refs: string[];
  worktreeHeads: string[];   // worktree paths whose HEAD is this commit
  /** activityId: the tool activity whose output proves the commit (e.g. the `git commit` run). */
  attributions: { agentKey: string; confidence: Confidence; evidence: string; activityId?: string }[];
}

export interface GitView {
  state: 'ok' | 'no-repo' | 'git-missing' | 'error' | 'disabled';
  message?: string;
  repoRoot?: string;
  /** HEAD of the main worktree, kept even when the scope hides main from `worktrees`. */
  mainHead?: string;
  worktrees: WorktreeView[];
  /** Worktrees the scope hides. Only for naming (agent chips, refs); never listed as worktrees. */
  hiddenWorktrees?: WorktreeView[];
  commits: CommitView[];
  limit: number;
  truncated: boolean;
}

export interface SessionInfo {
  sessionId: string;
  title?: string;
  cwd?: string;
  mtimeMs: number;
  file: string;
}

export interface ReplayView {
  scenario: string;
  scenarios: { id: string; label: string }[];
  playing: boolean;
  speed: number;
  t: number;
  end: number;
}

export interface Diagnostics {
  records: number;
  malformed: number;
  ignoredTypes: Record<string, number>;
  duplicates: number;
}

export interface ViewModel {
  mode: SourceMode | 'none';
  state: 'ok' | 'empty' | 'loading' | 'no-session' | 'error' | 'untrusted';
  message?: string;
  session?: SessionInfo;
  project?: string;
  agents: AgentView[];
  activities: ActivityView[];
  git: GitView;
  replay?: ReplayView;
  updatedAt: number;
  diagnostics: Diagnostics;
}

/** Which worktrees a session shows. 'committed' (default): only worktrees this session committed into. */
export type WorktreeScope = 'committed' | 'active' | 'all';

/** What the user chose to see. Persisted by the host in the `claudeAgentLens.view` setting. */
export interface ViewPrefs {
  sections: {
    glance: boolean;      // at-a-glance strip above the detail view
    agents: boolean;      // agent tree
    activity: boolean;    // timeline + terminal tabs
    worktrees: boolean;   // worktree list
    commits: boolean;     // commit graph
    sessionInfo: boolean; // "Session info" disclosure
    graph: boolean;       // agent graph (phase 2)
    inspector: boolean;   // node inspector (phase 2)
  };
  fields: {
    agentIds: boolean;    // short agent ids next to agent type
    model: boolean;       // model name
    timestamps: boolean;  // times on rows
    errorCounts: boolean; // "N errors" on agents
    paths: boolean;       // worktree paths next to branch names
  };
  worktreeScope: WorktreeScope;
  /** Docking layout (dockview JSON), opaque to the host. Absent = default layout. */
  layout?: unknown;
}

export const DEFAULT_VIEW_PREFS: ViewPrefs = {
  sections: { glance: true, agents: true, activity: true, worktrees: true, commits: true, sessionInfo: true, graph: true, inspector: true },
  fields: { agentIds: true, model: false, timestamps: true, errorCounts: true, paths: false },
  worktreeScope: 'committed',
};

/** One agent line on a board pane. */
export interface BoardAgent {
  key: string;
  name: string;              // agentType or "Lead agent"
  shortId?: string;          // first 7 chars of agentId
  status: AgentStatus;
  depth: number;             // 0 = lead
  latest?: { tool?: string; summary: string; state?: ToolState; ts?: string };
  worktree?: string;         // display name of the worktree it works in, if any
}

/** One worktree line on a board pane (already scoped by ViewPrefs.worktreeScope). */
export interface BoardWorktree {
  path: string;
  name: string;              // worktreeName()
  isMain: boolean;
  commits: number;           // commits this session made in it (attributed)
  lastCommit?: { sha: string; subject: string };
}

/** Compact summary of one tracked session. */
export interface BoardPane {
  id: string;                // sessionId, or `mock:<scenario>` in Mock Mode
  title: string;
  project?: string;
  mode: SourceMode;
  state: ViewModel['state'];
  message?: string;
  running: boolean;          // the Claude Code process is alive (live) / replay playing (mock)
  updatedAt: number;
  agents: BoardAgent[];      // lead first, depth-first order
  worktrees: BoardWorktree[];
  /** This session's newest attributed commits (max 3, newest first). ts = author time in Unix seconds. */
  recentCommits: { sha: string; subject: string; agentKey: string; agentName: string; worktree?: string; ts?: number }[];
}

export interface BoardModel {
  panes: BoardPane[];
  /** Pane whose full detail is shown (its ViewModel travels as 'model'); null = board overview. */
  focus: string | null;
}

// Host → webview
// Multi-session (0.2 phase 3): every per-session message carries `session` (a BoardPane id). The host streams
// full data (model, activities, select, inspect) for the FOCUSED session plus every session in the webview's
// latest `subscribe` list (cap MAX_SUBSCRIBED). Activity epochs are per session.
export type HostMessage =
  // `model.activities` is ALWAYS [] here; activities travel only as deltas below.
  | { type: 'model'; session: string; model: ViewModel }
  | { type: 'board'; board: BoardModel }
  | { type: 'prefs'; prefs: ViewPrefs }
  // epoch changes on every source switch/reset; reset:true → drop all rows first. rows = new or changed rows only.
  | { type: 'activities'; session: string; epoch: number; reset: boolean; rows: ActivityView[]; total: number }
  | { type: 'activityDetail'; session: string; id: string; command?: string; result: ToolResultView | null; error?: string }
  | { type: 'select'; session: string; agentKey: string | null }
  // Last inspect target stored for that session (sent after its model/activities/select on ready / subscribe).
  | { type: 'inspect'; session: string; target: InspectTarget | null }
  | { type: 'commitDetail'; session: string; sha: string; text: string };

export const MAX_SUBSCRIBED = 6;

// Webview → host. `session` absent = the focused session.
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'subscribe'; sessions: string[] }      // sessions whose panels are in the layout (replaces the previous list)
  | { type: 'selectAgent'; agentKey: string | null; session?: string }
  | { type: 'commitDetail'; sha: string; session?: string }
  | { type: 'activityDetail'; id: string; session?: string }
  | { type: 'loadMoreCommits'; session?: string }
  | { type: 'refresh' }
  | { type: 'replay'; action: 'play' | 'pause' | 'step' | 'reset' | 'speed' | 'scenario'; value?: string | number; session?: string }
  | { type: 'focusSession'; id: string | null }   // null = back to the board
  | { type: 'untrackSession'; id: string }
  | { type: 'trackSession'; id?: string }         // id: track that session again; absent: host opens its picker
  | { type: 'setPrefs'; prefs: ViewPrefs }
  | { type: 'inspect'; target: InspectTarget | null; session?: string };

export function isWebviewMessage(m: unknown): m is WebviewMessage {
  if (!m || typeof m !== 'object') return false;
  const o = m as Record<string, unknown>;
  const id = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length < 300;
  if (o.session !== undefined && !id(o.session)) return false;
  switch (o.type) {
    case 'ready':
    case 'refresh':
    case 'loadMoreCommits':
    case 'trackSession':
      return o.id === undefined || id(o.id);
    case 'subscribe':
      return Array.isArray(o.sessions) && o.sessions.length <= MAX_SUBSCRIBED && o.sessions.every(id);
    case 'activityDetail':
      return id(o.id);
    case 'selectAgent':
      return o.agentKey === null || (typeof o.agentKey === 'string' && o.agentKey.length < 300);
    case 'commitDetail':
      return typeof o.sha === 'string' && /^[0-9a-f]{7,40}$/.test(o.sha);
    case 'focusSession':
      return o.id === null || id(o.id);
    case 'untrackSession':
      return id(o.id);
    case 'inspect':
      return isInspectTarget(o.target);
    case 'setPrefs':
      return isViewPrefs(o.prefs);
    case 'replay':
      return ['play', 'pause', 'step', 'reset', 'speed', 'scenario'].includes(o.action as string) &&
        (o.value === undefined || typeof o.value === 'number' || (typeof o.value === 'string' && o.value.length < 100));
    default:
      return false;
  }
}

/** Strict shape check for prefs coming from the webview. */
export function isViewPrefs(p: unknown): p is ViewPrefs {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  const flags = (v: unknown, keys: readonly string[]): boolean =>
    !!v && typeof v === 'object' && keys.every((k) => typeof (v as Record<string, unknown>)[k] === 'boolean');
  return (
    flags(o.sections, Object.keys(DEFAULT_VIEW_PREFS.sections)) &&
    flags(o.fields, Object.keys(DEFAULT_VIEW_PREFS.fields)) &&
    (o.worktreeScope === 'committed' || o.worktreeScope === 'active' || o.worktreeScope === 'all') &&
    (o.layout === undefined || layoutSize(o.layout) <= MAX_LAYOUT_CHARS)
  );
}

export const MAX_LAYOUT_CHARS = 65_536;

function layoutSize(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? Infinity;
  } catch {
    return Infinity;
  }
}

export interface InspectTarget { kind: 'agent' | 'commit' | 'activity'; id: string }

function isInspectTarget(t: unknown): t is InspectTarget | null {
  if (t === null) return true;
  if (!t || typeof t !== 'object') return false;
  const o = t as Record<string, unknown>;
  return (o.kind === 'agent' || o.kind === 'commit' || o.kind === 'activity') &&
    typeof o.id === 'string' && o.id.length > 0 && o.id.length < 300;
}
