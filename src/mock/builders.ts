// Pure helpers that build SYNTHETIC Claude Code transcript records and Git snapshots for Mock Mode.
// No I/O: this module (and every file in src/mock) must not import fs, child_process or vscode.
// Record shapes follow docs/VALIDATION.md (C3, C4, C7, C8, C10, C12). Nothing here is real data.
import type { FileRef, GitSnapshot, SourceOp } from '../monitor/contracts';

// ---------------------------------------------------------------------------------------------
// Deterministic pseudo-hashes (NOT cryptographic; only for stable, well-formed fake ids)
// ---------------------------------------------------------------------------------------------

/** 32-bit FNV-1a with a salt. */
function fnv1a(input: string, salt: number): number {
  let h = (0x811c9dc5 ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // final avalanche
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** `n` hex chars derived purely from `seed`. */
export function hexFrom(seed: string, n: number): string {
  let out = '';
  for (let i = 0; out.length < n; i++) out += fnv1a(seed, i).toString(16).padStart(8, '0');
  return out.slice(0, n);
}

/** Fake but well-formed 40-hex commit SHA, deterministically derived from a seed string. */
export const fakeSha = (seed: string): string => hexFrom(`mock-sha:${seed}`, 40);

/** Fake RFC-4122-looking uuid (version nibble 4). */
export function fakeUuid(seed: string): string {
  const h = hexFrom(`mock-uuid:${seed}`, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Fixed synthetic epoch for all mock timestamps (2026-01-01T09:00:00Z). Never wall-clock time. */
export const MOCK_EPOCH_MS = 1767258000000;
export const isoAt = (tMs: number): string => new Date(MOCK_EPOCH_MS + tMs).toISOString();

export const MOCK_VERSION = '2.1.322-mock';
export const MOCK_MODEL = 'mock-model';

// ---------------------------------------------------------------------------------------------
// Timeline: collects ops/git snapshots keyed by scenario time (ms)
// ---------------------------------------------------------------------------------------------

export interface MockEvent { t: number; ops: SourceOp[]; git?: GitSnapshot }

export class Timeline {
  private readonly byT = new Map<number, MockEvent>();
  private counter = 0;
  constructor(readonly seed: string) {}

  /** Monotonic, scenario-unique seed suffix for ids. */
  nextSeed(kind: string): string { return `${this.seed}:${kind}:${this.counter++}`; }

  private slot(t: number): MockEvent {
    if (!Number.isInteger(t) || t < 0) throw new Error(`bad mock time ${t}`);
    let e = this.byT.get(t);
    if (!e) { e = { t, ops: [] }; this.byT.set(t, e); }
    return e;
  }
  op(t: number, op: SourceOp): void { this.slot(t).ops.push(op); }
  chunk(t: number, file: FileRef, chunk: string): void { this.op(t, { kind: 'chunk', file, chunk }); }
  meta(t: number, file: FileRef & { agentId: string }, meta: AgentMeta): void {
    this.op(t, { kind: 'meta', file: { ...file }, meta: { ...meta } });
  }
  git(t: number, snap: GitSnapshot): void { this.slot(t).git = snap; }
  build(): MockEvent[] { return [...this.byT.values()].sort((a, b) => a.t - b.t); }
}

/** Shape of `agent-<id>.meta.json` (VALIDATION C4). */
export interface AgentMeta {
  agentType: string;
  description: string;
  toolUseId: string;
  spawnDepth: number;
  model?: string;
  finished?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Transcript: one JSONL file (root or subagent); keeps the parentUuid chain
// ---------------------------------------------------------------------------------------------

export interface TranscriptOpts {
  sessionId: string;
  agentId: string | null;
  cwd: string;
  gitBranch: string;
}

export type Block = Record<string, unknown>;
export type RawRecord = Record<string, unknown>;

export interface BashResult {
  stdout: string;
  stderr: string;
  interrupted: boolean;
  isImage: false;
  noOutputExpected: false;
  backgroundTaskId?: string;
}

export interface AgentResult {
  agentId: string;
  status: 'async_launched' | 'completed';
  description: string;
  prompt: string;
  outputFile: string;
  isAsync: boolean;
}

export class Transcript {
  readonly file: FileRef;
  cwd: string;
  gitBranch: string;
  private last: string | null = null;

  constructor(private readonly tl: Timeline, readonly opts: TranscriptOpts) {
    this.file = { sessionId: opts.sessionId, agentId: opts.agentId };
    this.cwd = opts.cwd;
    this.gitBranch = opts.gitBranch;
  }

  get metaFile(): FileRef & { agentId: string } {
    if (this.file.agentId === null) throw new Error('root transcript has no meta file');
    return { sessionId: this.file.sessionId, agentId: this.file.agentId };
  }

  newToolId(): string { return `toolu_mock${hexFrom(this.tl.nextSeed('tool'), 20)}`; }

  /** Build a record with the verified envelope fields; advances the parentUuid chain. */
  record(t: number, type: string, extra: RawRecord): RawRecord {
    const uuid = fakeUuid(this.tl.nextSeed('uuid'));
    const rec: RawRecord = {
      parentUuid: this.last,
      ...(this.file.agentId !== null ? { isSidechain: true, agentId: this.file.agentId } : {}),
      type,
      uuid,
      timestamp: isoAt(t),
      sessionId: this.file.sessionId,
      cwd: this.cwd,
      gitBranch: this.gitBranch,
      version: MOCK_VERSION,
      ...extra,
    };
    this.last = uuid;
    return rec;
  }

  /** Emit records as complete JSONL lines in one chunk. */
  emit(t: number, ...recs: RawRecord[]): void {
    this.tl.chunk(t, this.file, recs.map((r) => JSON.stringify(r) + '\n').join(''));
  }

  /** Emit raw text (may be partial / malformed / CRLF). */
  raw(t: number, text: string): void { this.tl.chunk(t, this.file, text); }

  userRec(t: number, text: string): RawRecord {
    return this.record(t, 'user', { message: { role: 'user', content: [{ type: 'text', text }] } });
  }
  assistantRec(t: number, content: Block[]): RawRecord {
    return this.record(t, 'assistant', { message: { role: 'assistant', model: MOCK_MODEL, content } });
  }
  toolUseRec(t: number, id: string, name: string, input: Record<string, unknown>): RawRecord {
    return this.assistantRec(t, [{ type: 'tool_use', id, name, input }]);
  }
  toolResultRec(t: number, toolUseId: string, content: string | Block[], isError: boolean, toolUseResult?: unknown): RawRecord {
    const block: Block = { type: 'tool_result', tool_use_id: toolUseId, content };
    if (isError) block.is_error = true;
    return this.record(t, 'user', {
      message: { role: 'user', content: [block] },
      ...(toolUseResult !== undefined ? { toolUseResult } : {}),
    });
  }

  prompt(t: number, text: string): void { this.emit(t, this.userRec(t, text)); }
  say(t: number, text: string): void { this.emit(t, this.assistantRec(t, [{ type: 'text', text }])); }

  call(t: number, name: string, input: Record<string, unknown>): string {
    const id = this.newToolId();
    this.emit(t, this.toolUseRec(t, id, name, input));
    return id;
  }
  result(t: number, toolUseId: string, content: string | Block[], opts: { isError?: boolean; toolUseResult?: unknown } = {}): void {
    this.emit(t, this.toolResultRec(t, toolUseId, content, opts.isError ?? false, opts.toolUseResult));
  }

  /** Shell call + result. `tool` defaults to Bash (PowerShell for Windows scenario). */
  shell(t0: number, t1: number, command: string, out: { stdout?: string; stderr?: string; isError?: boolean; interrupted?: boolean; tool?: string; description?: string }): string {
    const id = this.call(t0, out.tool ?? 'Bash', { command, description: out.description ?? command.slice(0, 40) });
    const stdout = out.stdout ?? '';
    const stderr = out.stderr ?? '';
    const tur: BashResult = { stdout, stderr, interrupted: out.interrupted ?? false, isImage: false, noOutputExpected: false };
    const content = out.isError ? [stdout, stderr].filter(Boolean).join('\n') : stdout || '(no output)';
    this.result(t1, id, content, { isError: out.isError ?? false, toolUseResult: tur });
    return id;
  }

  /** A simple non-shell tool call with a text result. */
  tool(t0: number, t1: number, name: string, input: Record<string, unknown>, text: string): string {
    const id = this.call(t0, name, input);
    this.result(t1, id, text);
    return id;
  }
}

// ---------------------------------------------------------------------------------------------
// Agent spawning: Agent tool_use in parent + tool_result + meta + child transcript
// ---------------------------------------------------------------------------------------------

export interface SpawnOpts {
  agentId: string;
  agentType: string;
  description: string;
  prompt: string;
  cwd: string;
  gitBranch: string;
  spawnDepth: number;
  async: boolean;
}

export function spawn(tl: Timeline, parent: Transcript, t: number, o: SpawnOpts): { child: Transcript; toolUseId: string; meta: AgentMeta } {
  const toolUseId = parent.call(t, 'Agent', {
    description: o.description,
    prompt: o.prompt,
    subagent_type: o.agentType,
    ...(o.async ? { run_in_background: true } : {}),
  });
  const meta: AgentMeta = { agentType: o.agentType, description: o.description, toolUseId, spawnDepth: o.spawnDepth, model: MOCK_MODEL };
  const child = new Transcript(tl, { sessionId: parent.file.sessionId, agentId: o.agentId, cwd: o.cwd, gitBranch: o.gitBranch });
  tl.meta(t + 20, child.metaFile, meta);
  child.prompt(t + 30, o.prompt);
  if (o.async) {
    parent.result(t + 40, toolUseId, [{ type: 'text', text: `Async agent launched successfully. agentId: ${o.agentId} (mock)` }], {
      toolUseResult: agentResult(o, 'async_launched'),
    });
  }
  return { child, toolUseId, meta };
}

export function agentResult(o: SpawnOpts, status: AgentResult['status']): AgentResult {
  return {
    agentId: o.agentId,
    status,
    description: o.description,
    prompt: o.prompt,
    outputFile: `/mock/tmp/tasks/${o.agentId}.output`,
    isAsync: o.async,
  };
}

// ---------------------------------------------------------------------------------------------
// Git snapshot helpers
// ---------------------------------------------------------------------------------------------

export type MockCommit = GitSnapshot['commits'][number];
export type MockWorktree = GitSnapshot['worktrees'][number];

export function commit(seed: string, parents: string[], subject: string, tSec: number, refs: string[] = []): MockCommit {
  return { sha: fakeSha(seed), parents, subject, authorTs: Math.floor(MOCK_EPOCH_MS / 1000) + tSec, refs };
}

export function wt(path: string, head: string | undefined, branch: string | undefined, extra: Partial<MockWorktree> = {}): MockWorktree {
  return { path, head, branch, detached: branch === undefined, isMain: false, prunable: false, bare: false, ...extra };
}

/** Commits are given oldest→newest for readability; snapshot lists newest first like `git log`. */
export function gitOk(repoRoot: string, worktrees: MockWorktree[], commitsOldestFirst: MockCommit[], limit = 100): GitSnapshot {
  const commits = [...commitsOldestFirst].reverse().slice(0, limit).map((c) => ({ ...c, parents: [...c.parents], refs: [...c.refs] }));
  return {
    state: 'ok',
    repoRoot,
    worktrees: worktrees.map((w) => ({ ...w })),
    commits,
    limit,
    truncated: commitsOldestFirst.length > limit,
  };
}

export const gitNoRepo = (message = 'Mock: no Git repository in this scenario.'): GitSnapshot => ({
  state: 'no-repo', message, worktrees: [], commits: [], limit: 100, truncated: false,
});

/** Deterministic filler text of at least `bytes` characters (ASCII). */
export function bigOutput(seed: string, bytes: number): string {
  const lines: string[] = [];
  let n = 0;
  for (let i = 0; n < bytes; i++) {
    const line = `mock-build [${String(i).padStart(5, '0')}] compiled module_${(fnv1a(`${seed}:${i}`, 7) % 100000).toString().padStart(5, '0')}.ts ok (no hashes here)`;
    lines.push(line);
    n += line.length + 1;
  }
  return lines.join('\n') + '\n';
}
