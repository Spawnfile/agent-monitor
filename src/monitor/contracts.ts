// Module contracts. Owners must keep these signatures; change only via the manager.
import type { AgentView, ActivityView, Diagnostics, GitView } from '../shared/types';

/** Which transcript a chunk/meta belongs to. agentId null = lead/root transcript. */
export interface FileRef { sessionId: string; agentId: string | null }

/**
 * Raw source operations. Live and Mock sources both emit these; the SAME reducer consumes them.
 * `chunk` is raw appended text and may contain partial lines, CRLF, malformed JSON.
 */
export type SourceOp =
  // offset = byte offset of chunk start in the source file (live only; absent in mock). Lets the reducer
  // remember where each result record lives so full output can be re-read on demand instead of kept in memory.
  | { kind: 'chunk'; file: FileRef; chunk: string; offset?: number }
  | { kind: 'meta'; file: FileRef & { agentId: string }; meta: unknown }
  | { kind: 'reset' };

/** Evidence that an agent's shell command produced a commit (e.g. "[main abc1234] msg" in git commit stdout). */
export interface CommitClaim { agentKey: string; sha: string; activityId: string; evidence: string; cwd?: string }

/** Output of src/claude/reducer.ts (owner: Claude source). worktreePaths are left [] — filled by correlate. */
export interface SessionSnapshot {
  agents: AgentView[];
  activities: ActivityView[];
  claims: CommitClaim[];
  diagnostics: Diagnostics;
}

/** Raw read-only Git data (owner: Git). Mock sources construct this directly. */
export interface GitSnapshot {
  state: GitView['state'];
  message?: string;
  repoRoot?: string;
  worktrees: { path: string; head?: string; branch?: string; detached: boolean; isMain: boolean; prunable: boolean; bare: boolean }[];
  commits: { sha: string; parents: string[]; subject: string; authorTs?: number; refs: string[] }[];
  limit: number;
  truncated: boolean;
}

/*
 * Required exports per module:
 *
 * src/claude/lines.ts     export class LineSplitter { push(chunk: string): string[]; flush(): string[]; reset(): void }
 * src/claude/reducer.ts   export function createState(): SessionState
 *                         export function applyOp(s: SessionState, op: SourceOp): void
 *                         export function snapshot(s: SessionState): SessionSnapshot
 * src/claude/discovery.ts export function claudeRoot(override?: string): string
 *                         export async function listSessions(root: string, workspaceRoots: string[]): Promise<SessionInfo[]>
 * src/claude/live.ts      export class LiveSource { constructor(root, session: SessionInfo, onOps: (ops: SourceOp[]) => void, pollMs: number); start(); dispose() }
 * src/git/collector.ts    export async function collectGit(cwd: string, limit: number): Promise<GitSnapshot>
 *                         export async function commitDetail(repoRoot: string, sha: string): Promise<string>
 * src/monitor/correlate.ts export function correlate(s: SessionSnapshot, g: GitSnapshot): { agents: AgentView[]; git: GitView }
 * src/shared/graphLayout.ts export function layoutGraph(commits: {sha: string; parents: string[]}[]): GraphLayout  (pure, used by webview)
 * src/mock/scenarios.ts   export const scenarios: MockScenario[]
 * src/mock/replay.ts      export class Replay { ... play/pause/step/reset/setSpeed; emits SourceOp[] + GitSnapshot }
 */
