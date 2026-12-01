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
  attributions: { agentKey: string; confidence: Confidence; evidence: string }[];
}

export interface GitView {
  state: 'ok' | 'no-repo' | 'git-missing' | 'error' | 'disabled';
  message?: string;
  repoRoot?: string;
  worktrees: WorktreeView[];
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

// Host → webview
export type HostMessage =
  // `model.activities` is ALWAYS [] here; activities travel only as deltas below.
  | { type: 'model'; model: ViewModel }
  // epoch changes on every source switch/reset; reset:true → drop all rows first. rows = new or changed rows only.
  | { type: 'activities'; epoch: number; reset: boolean; rows: ActivityView[]; total: number }
  | { type: 'activityDetail'; id: string; command?: string; result: ToolResultView | null; error?: string }
  | { type: 'select'; agentKey: string | null }
  | { type: 'commitDetail'; sha: string; text: string };

// Webview → host
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'selectAgent'; agentKey: string | null }
  | { type: 'commitDetail'; sha: string }
  | { type: 'activityDetail'; id: string }
  | { type: 'loadMoreCommits' }
  | { type: 'refresh' }
  | { type: 'replay'; action: 'play' | 'pause' | 'step' | 'reset' | 'speed' | 'scenario'; value?: string | number };

export function isWebviewMessage(m: unknown): m is WebviewMessage {
  if (!m || typeof m !== 'object') return false;
  const o = m as Record<string, unknown>;
  switch (o.type) {
    case 'ready':
    case 'refresh':
    case 'loadMoreCommits':
      return true;
    case 'activityDetail':
      return typeof o.id === 'string' && o.id.length > 0 && o.id.length < 300;
    case 'selectAgent':
      return o.agentKey === null || (typeof o.agentKey === 'string' && o.agentKey.length < 300);
    case 'commitDetail':
      return typeof o.sha === 'string' && /^[0-9a-f]{7,40}$/.test(o.sha);
    case 'replay':
      return ['play', 'pause', 'step', 'reset', 'speed', 'scenario'].includes(o.action as string) &&
        (o.value === undefined || typeof o.value === 'number' || (typeof o.value === 'string' && o.value.length < 100));
    default:
      return false;
  }
}
