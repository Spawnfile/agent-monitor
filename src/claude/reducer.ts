// Incremental reducer: SourceOp stream → SessionSnapshot.
// Raw fields used are documented in docs/VALIDATION.md (C3–C13). Never throws on input data.
import { PREVIEW_CHARS } from '../shared/types';
import type { ActivityView, AgentStatus, AgentView, Diagnostics, ToolCategory, ToolResultSummary, ToolResultView, ToolState } from '../shared/types';
import { reportsCommitSha } from './commitReport';
import type { CommitClaim, FileRef, SessionSnapshot, SourceOp } from '../monitor/contracts';
import { LineSplitter, type LineRef } from './lines';
import { sanitizeText } from '../shared/sanitize';

export const MAX_FIELD = 64 * 1024;          // per stored text field (UTF-16 code units)
const SUMMARY_MAX = 300;
export const COMMAND_MAX = 2 * 1024;          // shell command text kept in memory

type Json = Record<string, unknown>;

interface AgentMeta {
  agentType?: string;
  description?: string;
  model?: string;
  toolUseId?: string;
  spawnDepth?: number;
  finished?: boolean;
  isFork?: boolean;
  parentAgentId?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  spawnedWithWorktree?: boolean;
  worktreeCleanlyRemoved?: boolean;
}

/** Parsed `<task-notification>` (background shell completion; CLI 2.1.333 evidence). */
interface TaskNotification { status?: string; summary?: string; exitCode?: number; taskId?: string; applied: boolean }

interface AgentState {
  key: string;
  sessionId: string;
  agentId: string | null;
  meta: AgentMeta;
  hasMeta: boolean;
  firstTs?: string; firstMs?: number;
  lastTs?: string; lastMs?: number;
  cwds: string[];
  cwdSet: Set<string>;
  toolCount: number;
  errorCount: number;
}

interface FileState { splitter: LineSplitter; seen: Set<string>; lastSortMs: number }

/** Where the full result lives in the source file (live mode). */
export interface DetailSource { file: FileRef; byteOffset: number; byteLength: number }

/** Changes applied on top of the transcript's result (background completion). */
export interface DetailOverlay { exitCode?: number; isError?: boolean; note?: string }

/** Facts about a tool result kept for status / claims / detail lookup. Full text only when no source offset. */
interface ResultFacts {
  summary: ToolResultSummary;
  inline?: ToolResultView;   // mock / offset-less data: bounded full text
  source?: DetailSource;     // live: re-read on demand
  overlay?: DetailOverlay;
  claimLines?: { line: string; sha: string }[];
  /** First output line that starts with a sha: a claim only when the command reports its commit (reportsCommitSha). */
  headLine?: { line: string; sha: string };
  ts?: string;
  agentId?: string;       // Agent tool result → spawned agent id (C12)
  agentStatus?: string;   // Agent tool result status (C12)
}

interface ActivityInternal {
  view: ActivityView;
  seq: number;
  sortMs: number;
  changed: number;          // s.changes value at the last change of this row
  // tool-only
  toolUseId?: string;
  command?: string;         // shell command, bounded at COMMAND_MAX
  commandCut?: boolean;
  /** Agent/Task launch prompt: inline when the record has no source offset, else re-read from `promptSource`. */
  prompt?: { text: string; truncated: boolean };
  promptSource?: DetailSource;
  facts?: ResultFacts;
}

export interface SessionState {
  files: Map<string, FileState>;
  agents: Map<string, AgentState>;
  activities: ActivityInternal[];
  /** `${sessionId}:${toolUseId}` → tool activity */
  tools: Map<string, ActivityInternal>;
  /** results whose tool_use has not arrived yet */
  orphanResults: Map<string, ResultFacts>;
  /** child agent key → launching toolUseId (from Agent toolUseResult.agentId) */
  resultLinks: Map<string, string>;
  /** `${sessionId}:${toolUseId}` → background completion notification */
  notifications: Map<string, TaskNotification>;
  /** activity id → activity */
  byId: Map<string, ActivityInternal>;
  /** shell activities whose command + output carry commit claims (kept incrementally; snapshot never scans all rows) */
  claimActs: ActivityInternal[];
  seq: number;
  /** Monotonic change counter (restarts at 0 on reset; `epoch` increments then). */
  changes: number;
  epoch: number;
  diagnostics: Diagnostics;
}

export function createState(): SessionState {
  return {
    files: new Map(),
    agents: new Map(),
    activities: [],
    tools: new Map(),
    orphanResults: new Map(),
    resultLinks: new Map(),
    notifications: new Map(),
    byId: new Map(),
    claimActs: [],
    seq: 0,
    changes: 0,
    epoch: 0,
    diagnostics: { records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 },
  };
}

export function agentKeyOf(sessionId: string, agentId: string | null): string {
  return `${sessionId}:${agentId ?? 'root'}`;
}

export function applyOp(s: SessionState, op: SourceOp): void {
  try {
    switch (op.kind) {
      case 'reset': {
        const epoch = s.epoch + 1;
        Object.assign(s, createState());
        s.epoch = epoch;
        return;
      }
      case 'meta':
        applyMeta(s, op.file, op.meta);
        return;
      case 'chunk': {
        const fs = fileState(s, op.file);
        for (const ref of fs.splitter.pushRefs(op.chunk, op.offset)) applyLine(s, op.file, fs, ref);
        return;
      }
    }
  } catch {
    // Defensive: a bug in normalization must never take down the host.
    s.diagnostics.malformed++;
  }
}

// ───────────────────────── internals ─────────────────────────

function fileState(s: SessionState, f: FileRef): FileState {
  const k = agentKeyOf(f.sessionId, f.agentId);
  let fs = s.files.get(k);
  if (!fs) {
    fs = { splitter: new LineSplitter(), seen: new Set(), lastSortMs: 0 };
    s.files.set(k, fs);
  }
  ensureAgent(s, f.sessionId, f.agentId);
  return fs;
}

function ensureAgent(s: SessionState, sessionId: string, agentId: string | null): AgentState {
  const key = agentKeyOf(sessionId, agentId);
  let a = s.agents.get(key);
  if (!a) {
    a = { key, sessionId, agentId, meta: {}, hasMeta: false, cwds: [], cwdSet: new Set(), toolCount: 0, errorCount: 0 };
    s.agents.set(key, a);
  }
  return a;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function applyMeta(s: SessionState, f: FileRef & { agentId: string }, raw: unknown): void {
  const a = ensureAgent(s, f.sessionId, f.agentId);
  if (!isObj(raw)) return;
  a.hasMeta = true;
  a.meta = {
    agentType: str(raw.agentType),
    description: str(raw.description),
    model: str(raw.model),
    toolUseId: str(raw.toolUseId),
    spawnDepth: typeof raw.spawnDepth === 'number' ? raw.spawnDepth : undefined,
    finished: typeof raw.finished === 'boolean' ? raw.finished : undefined,
    isFork: typeof raw.isFork === 'boolean' ? raw.isFork : undefined,
    parentAgentId: str(raw.parentAgentId),
    worktreePath: str(raw.worktreePath),
    worktreeBranch: str(raw.worktreeBranch),
    spawnedWithWorktree: typeof raw.spawnedWithWorktree === 'boolean' ? raw.spawnedWithWorktree : undefined,
    worktreeCleanlyRemoved: typeof raw.worktreeCleanlyRemoved === 'boolean' ? raw.worktreeCleanlyRemoved : undefined,
  };
}

function applyLine(s: SessionState, f: FileRef, fs: FileState, ref: LineRef): void {
  const line = ref.line;
  let rec: unknown;
  try {
    rec = JSON.parse(line);
  } catch {
    s.diagnostics.malformed++;
    return;
  }
  if (!isObj(rec)) {
    s.diagnostics.malformed++;
    return;
  }
  const uuid = str(rec.uuid);
  if (uuid) {
    if (fs.seen.has(uuid)) {
      s.diagnostics.duplicates++;
      return;
    }
    fs.seen.add(uuid);
  }
  s.diagnostics.records++;
  const type = str(rec.type) ?? '(none)';
  if (type !== 'user' && type !== 'assistant') {
    // Background completion notices: subagent `attachment{type:queued_command}` and/or main `queue-operation` enqueue.
    let carrier: string | undefined;
    if (type === 'attachment' && isObj(rec.attachment) && rec.attachment.type === 'queued_command') carrier = str(rec.attachment.prompt);
    else if (type === 'queue-operation' && rec.operation === 'enqueue') carrier = str(rec.content);
    if (carrier && carrier.includes('<task-notification>') && applyNotifications(s, f.sessionId, carrier)) return;
    s.diagnostics.ignoredTypes[type] = (s.diagnostics.ignoredTypes[type] ?? 0) + 1;
    return;
  }

  const agent = ensureAgent(s, f.sessionId, f.agentId);
  const ts = str(rec.timestamp);
  const ms = ts !== undefined ? Date.parse(ts) : NaN;
  if (!Number.isNaN(ms)) {
    fs.lastSortMs = ms;
    if (agent.firstMs === undefined || ms < agent.firstMs) { agent.firstMs = ms; agent.firstTs = ts; }
    if (agent.lastMs === undefined || ms > agent.lastMs) { agent.lastMs = ms; agent.lastTs = ts; }
  }
  const cwd = str(rec.cwd);
  if (cwd && !agent.cwdSet.has(cwd)) {
    agent.cwdSet.add(cwd);
    agent.cwds.push(cwd);
  }
  const ctx: Ctx = { s, agent, file: f, ref, ts, sortMs: fs.lastSortMs, cwd, uuid: uuid ?? `seq${s.seq}` };

  const msg = isObj(rec.message) ? rec.message : undefined;
  const content = msg?.content;
  if (type === 'assistant') {
    if (typeof content === 'string') addMessage(ctx, 'assistant', content, 0);
    else if (Array.isArray(content)) {
      content.forEach((b, i) => {
        if (!isObj(b)) return;
        if (b.type === 'text' && typeof b.text === 'string') addMessage(ctx, 'assistant', b.text, i);
        else if (b.type === 'tool_use') addToolUse(ctx, b);
        // thinking / redacted_thinking / unknown blocks: skipped
      });
    }
    return;
  }
  // user
  const isMeta = rec.isMeta === true;
  if (typeof content === 'string') {
    if (!isMeta) addMessage(ctx, 'user', content, 0);
  } else if (Array.isArray(content)) {
    const tur = rec.toolUseResult;
    const resultBlocks = content.filter((b): b is Json => isObj(b) && b.type === 'tool_result');
    content.forEach((b, i) => {
      if (!isObj(b)) return;
      if (b.type === 'tool_result') {
        // toolUseResult is record-level; only attributable when the record holds a single result (C8/C10).
        // toolUseResult may be an object, a string ("Error: Exit code N\n…") or absent (subagent Bash success).
        const one = resultBlocks.length === 1;
        addToolResult(ctx, b, one && isObj(tur) ? tur : undefined, one && typeof tur === 'string' ? tur : undefined);
      } else if (b.type === 'text' && typeof b.text === 'string' && !isMeta && resultBlocks.length === 0) {
        addMessage(ctx, 'user', b.text, i);
      }
    });
  }
}

interface Ctx { s: SessionState; agent: AgentState; file: FileRef; ref: LineRef; ts?: string; sortMs: number; cwd?: string; uuid: string }

function push(s: SessionState, a: ActivityInternal): void {
  s.activities.push(a);
  s.byId.set(a.view.id, a);
}

function touch(s: SessionState, a: ActivityInternal): void {
  a.changed = ++s.changes;
}

function addMessage(ctx: Ctx, role: 'user' | 'assistant', text: string, idx: number): void {
  const summary = own(clip(sanitizeText(text.slice(0, SUMMARY_MAX * 4)).trim(), SUMMARY_MAX));
  if (!summary) return;
  const view: ActivityView = {
    id: `${ctx.agent.key}:msg:${ctx.uuid}:${idx}`,
    seq: 0,
    agentKey: ctx.agent.key,
    kind: 'message',
    role,
    summary,
  };
  if (ctx.ts) view.ts = ctx.ts;
  if (ctx.cwd) view.cwd = ctx.cwd;
  if (ctx.s.byId.has(view.id)) return;
  const seq = ctx.s.seq++;
  view.seq = seq;
  push(ctx.s, { view, seq, sortMs: ctx.sortMs, changed: ++ctx.s.changes });
}

export function categorize(name: string): ToolCategory {
  switch (name) {
    case 'Bash': case 'PowerShell': return 'shell';
    case 'Read': return 'read';
    case 'Write': return 'write';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return 'edit';
    case 'Agent': case 'Task': case 'SubagentHandback': case 'SendMessage': return 'agent';
    case 'Glob': case 'Grep': case 'ToolSearch': return 'search';
    case 'WebFetch': case 'WebSearch': return 'web';
    default: return name.startsWith('mcp__') ? 'mcp' : 'other';
  }
}

const isLaunchTool = (name: string): boolean => name === 'Agent' || name === 'Task';

function toolSummary(name: string, cat: ToolCategory, input: Json): string {
  let raw: string | undefined;
  if (cat === 'shell') raw = str(input.command)?.split('\n')[0];
  else if (cat === 'read' || cat === 'write' || cat === 'edit') raw = str(input.file_path) ?? str(input.notebook_path);
  else if (cat === 'agent') {
    // Agent/Task: description. SubagentHandback/SendMessage: first non-empty line of message/summary.
    const firstLine = (v: unknown) => str(v)?.split('\n').map(l => l.trim()).find(l => l.length > 0);
    raw = str(input.description) ?? firstLine(input.message) ?? firstLine(input.summary) ?? firstLine(input.content);
  }
  if (raw === undefined) {
    try {
      raw = JSON.stringify(input, (_k, v) => (typeof v === 'string' && v.length > 120 ? v.slice(0, 120) + '…' : v)) ?? '';
    } catch {
      raw = Object.keys(input).join(', ');
    }
  }
  return own(clip(sanitizeText(raw.slice(0, SUMMARY_MAX * 4)).trim(), SUMMARY_MAX)) || name;
}

function addToolUse(ctx: Ctx, b: Json): void {
  const id = str(b.id);
  const name = str(b.name) ?? '(unknown)';
  if (!id) return;
  const tkey = `${ctx.agent.sessionId}:${id}`;
  if (ctx.s.tools.has(tkey)) return; // same tool_use re-emitted under another uuid
  const input = isObj(b.input) ? b.input : {};
  const category = categorize(name);
  const seq = ctx.s.seq++;
  const view: ActivityView = {
    id: `${ctx.agent.sessionId}:tool:${id}`,
    seq,
    agentKey: ctx.agent.key,
    kind: 'tool',
    role: 'assistant',
    tool: name,
    category,
    summary: toolSummary(name, category, input),
    state: 'pending',
  };
  if (ctx.ts) view.ts = ctx.ts;
  if (ctx.cwd) view.cwd = ctx.cwd;
  const act: ActivityInternal = { view, seq, sortMs: ctx.sortMs, changed: ++ctx.s.changes, toolUseId: id };
  if (category === 'shell') {
    const cmd = str(input.command);
    if (cmd) {
      act.command = own(cmd.length > COMMAND_MAX ? cmd.slice(0, COMMAND_MAX) : cmd);
      if (cmd.length > COMMAND_MAX) act.commandCut = true;
    }
  }
  const prompt = isLaunchTool(name) ? str(input.prompt) : undefined;
  if (prompt !== undefined) {
    if (ctx.ref.byteOffset !== undefined && ctx.ref.byteLength !== undefined) {
      act.promptSource = { file: { sessionId: ctx.file.sessionId, agentId: ctx.file.agentId }, byteOffset: ctx.ref.byteOffset, byteLength: ctx.ref.byteLength };
    } else {
      const p = boundText(prompt);
      act.prompt = { text: own(p.text), truncated: p.truncated };
    }
  }
  ctx.s.tools.set(tkey, act);
  push(ctx.s, act);
  ctx.agent.toolCount++;
  const orphan = ctx.s.orphanResults.get(tkey);
  if (orphan) {
    ctx.s.orphanResults.delete(tkey);
    attachResult(ctx.s, act, orphan);
  }
}

/**
 * Full, sanitized, MAX_FIELD-bounded result for one tool_result block. Shared by ingestion and detailFromLine
 * so live (re-read) and mock (inline) details are identical.
 * `tur` = record-level toolUseResult when attributable (object), `turText` = same when it is a string.
 */
function buildResultView(b: Json, tur: Json | undefined, turText: string | undefined): ToolResultView {
  let truncated = false;
  const bound = (v: string | undefined): string | undefined => {
    if (v === undefined) return undefined;
    const r = boundText(v);
    if (r.truncated) truncated = true;
    return r.text;
  };
  const rawPreview = contentText(b.content);
  const exitM = turText !== undefined ? /^Error: Exit code (\d+)/.exec(turText) : null;
  const view: ToolResultView = {
    preview: bound(rawPreview) ?? '',
    truncated: false,
    sourceTruncated: tur?.truncated === true,
    interrupted: tur?.interrupted === true,
    isError: b.is_error === true,
    exitCode: exitM?.[1] !== undefined ? Number(exitM[1]) : 'not-recorded',
  };
  const stdout = bound(str(tur?.stdout));
  const stderr = bound(str(tur?.stderr));
  if (stdout !== undefined) view.stdout = stdout;
  if (stderr !== undefined) view.stderr = stderr;
  const bgMatch = /^Command running in background with ID: ([^\s.]+)/.exec(rawPreview);
  const bg = str(tur?.backgroundTaskId) ?? bgMatch?.[1];
  if (bg) view.background = own(sanitizeText(bg).slice(0, 200));
  view.truncated = truncated;
  return view;
}

/** Light summary of a full result: preview from stdout (else content), ≤ PREVIEW_CHARS. */
function summarize(v: ToolResultView): ToolResultSummary {
  const primary = v.stdout ? v.stdout : v.preview;
  const preview = own(primary.length > PREVIEW_CHARS ? primary.slice(0, PREVIEW_CHARS - 1) + '…' : primary);
  const hasStderr = !!v.stderr && v.stderr.length > 0;
  const sum: ToolResultSummary = {
    preview,
    hasMore: primary.length > PREVIEW_CHARS || hasStderr || (!!v.stdout && v.preview.length > 0 && v.preview !== v.stdout),
    hasStderr,
    truncated: v.truncated,
    sourceTruncated: v.sourceTruncated,
    interrupted: v.interrupted,
    isError: v.isError,
    exitCode: v.exitCode,
  };
  if (v.background !== undefined) sum.background = v.background;
  return sum;
}

function addToolResult(ctx: Ctx, b: Json, tur: Json | undefined, turText: string | undefined): void {
  const id = str(b.tool_use_id);
  if (!id) return;
  const tkey = `${ctx.agent.sessionId}:${id}`;
  const existing = ctx.s.tools.get(tkey);
  if (existing?.facts || (!existing && ctx.s.orphanResults.has(tkey))) return; // first result wins

  const full = buildResultView(b, tur, turText);
  const facts: ResultFacts = { summary: summarize(full), ts: ctx.ts };
  if (ctx.ref.byteOffset !== undefined && ctx.ref.byteLength !== undefined) {
    facts.source = { file: { sessionId: ctx.file.sessionId, agentId: ctx.file.agentId }, byteOffset: ctx.ref.byteOffset, byteLength: ctx.ref.byteLength };
  } else {
    facts.inline = full;
  }
  const claimText = full.stdout ?? full.preview;
  if (claimText.includes('[')) {
    for (const m of claimText.matchAll(CLAIM_OUT_RE)) {
      if (m[2]) (facts.claimLines ??= []).push({ line: own(m[0]), sha: own(m[2]) });
    }
  }
  if (!facts.claimLines) {
    const m = HEAD_OUT_RE.exec(claimText);
    if (m?.[1]) facts.headLine = { line: own(m[0]), sha: own(m[1]) };
  }
  const childId = str(tur?.agentId);
  if (childId) {
    facts.agentId = childId;
    ctx.s.resultLinks.set(agentKeyOf(ctx.agent.sessionId, childId), id);
  }
  const st = str(tur?.status);
  if (st) facts.agentStatus = st;

  if (existing) attachResult(ctx.s, existing, facts);
  else ctx.s.orphanResults.set(tkey, facts);
}

function attachResult(s: SessionState, act: ActivityInternal, f: ResultFacts): void {
  // A launched background command is still running until a completion notification says otherwise.
  const r = f.summary;
  const state: ToolState = r.interrupted ? 'interrupted' : r.isError ? 'error' : r.background ? 'pending' : 'ok';
  act.view.state = state;
  act.view.result = r;
  if (f.ts) act.view.resultTs = f.ts;
  act.facts = f;
  touch(s, act);
  if (act.view.category === 'shell' && act.command) {
    const failed = r.isError || (r.exitCode !== 'not-recorded' && r.exitCode !== 0);
    if (f.headLine && !failed && reportsCommitSha(act.command)) f.claimLines = [f.headLine];
    if (f.claimLines && CLAIM_CMD_RE.test(act.command)) s.claimActs.push(act);
  }
  if (state === 'error') {
    const a = s.agents.get(act.view.agentKey);
    if (a) a.errorCount++;
  }
  if (act.toolUseId) {
    const sid = s.agents.get(act.view.agentKey)?.sessionId;
    const n = sid !== undefined ? s.notifications.get(`${sid}:${act.toolUseId}`) : undefined;
    if (n) applyNotification(s, act, n);
  }
}

const tag = (body: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body);
  return m?.[1]?.trim();
};

function applyNotifications(s: SessionState, sessionId: string, text: string): boolean {
  let any = false;
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const body = m[1] ?? '';
    const toolUseId = tag(body, 'tool-use-id');
    if (!toolUseId) continue;
    any = true;
    const tkey = `${sessionId}:${toolUseId}`;
    if (s.notifications.has(tkey)) continue; // same notice is echoed in several records
    const summary = tag(body, 'summary');
    const ec = summary ? /exit code (\d+)/i.exec(summary) : null;
    const n: TaskNotification = { status: tag(body, 'status'), summary, taskId: tag(body, 'task-id'), applied: false };
    if (ec?.[1] !== undefined) n.exitCode = Number(ec[1]);
    s.notifications.set(tkey, n);
    const act = s.tools.get(tkey);
    if (act?.facts) applyNotification(s, act, n);
  }
  return any;
}

export const BG_NOTE = 'Output only in background output file (not read)';

function applyNotification(s: SessionState, act: ActivityInternal, n: TaskNotification): void {
  const f = act.facts;
  if (n.applied || !f || act.view.state !== 'pending') return;
  let state: ToolState | undefined;
  if (n.status === 'completed') state = n.exitCode !== undefined && n.exitCode !== 0 ? 'error' : 'ok';
  else if (n.status === 'failed') state = 'error';
  if (!state) return; // unverified status values: leave pending
  n.applied = true;
  act.view.state = state;
  const summary = n.summary ? sanitizeText(n.summary).slice(0, SUMMARY_MAX) : `background status: ${n.status ?? 'unknown'}`;
  const overlay: DetailOverlay = { note: `${summary}\n${BG_NOTE}` };
  if (n.exitCode !== undefined) overlay.exitCode = n.exitCode;
  if (state === 'error') overlay.isError = true;
  f.overlay = overlay;
  // Light row: keep the note visible inside PREVIEW_CHARS.
  const r = { ...f.summary };
  if (overlay.exitCode !== undefined) r.exitCode = overlay.exitCode;
  if (overlay.isError) r.isError = true;
  const room = Math.max(0, PREVIEW_CHARS - overlay.note!.length - 1);
  const base = r.preview.length > room ? r.preview.slice(0, Math.max(0, room - 1)) + '…' : r.preview;
  r.preview = (base ? `${base}\n` : '') + overlay.note;
  if (r.preview.length > PREVIEW_CHARS) r.preview = r.preview.slice(r.preview.length - PREVIEW_CHARS);
  r.preview = own(r.preview);
  f.summary = r;
  act.view.result = r;
  if (f.inline) f.inline = applyOverlay(f.inline, overlay);
  touch(s, act);
  if (state === 'error') {
    const a = s.agents.get(act.view.agentKey);
    if (a) a.errorCount++;
  }
}

/** Applies a background-completion overlay to a full result (pure). */
export function applyOverlay(v: ToolResultView, o: DetailOverlay | undefined): ToolResultView {
  if (!o) return v;
  const out: ToolResultView = { ...v };
  if (o.exitCode !== undefined) out.exitCode = o.exitCode;
  if (o.isError) out.isError = true;
  if (o.note && !out.preview.endsWith(o.note)) out.preview = clip(`${out.preview}\n${o.note}`, MAX_FIELD);
  return out;
}

function contentText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  const parts: string[] = [];
  let len = 0;
  for (const b of c) {
    if (!isObj(b)) continue;
    let p: string | undefined;
    if (b.type === 'text' && typeof b.text === 'string') p = b.text;
    else if (b.type === 'image') p = '[image]';
    else if (b.type === 'tool_reference') p = str(b.tool_name) ? `[tool ${String(b.tool_name)}]` : '[tool reference]';
    if (p === undefined) continue;
    parts.push(p);
    len += p.length;
    if (len > MAX_FIELD * 2) break;
  }
  return parts.join('\n');
}

/** Sanitize then bound to MAX_FIELD. Pre-slices so huge payloads are not regex-scanned in full. */
export function boundText(raw: string): { text: string; truncated: boolean } {
  const pre = raw.length > MAX_FIELD * 2 ? raw.slice(0, MAX_FIELD * 2) : raw;
  const clean = sanitizeText(pre);
  if (clean.length > MAX_FIELD || pre.length < raw.length) {
    return { text: clean.slice(0, MAX_FIELD), truncated: true };
  }
  return { text: clean, truncated: false };
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/**
 * Flat, independent copy of a string. V8 substrings/concats can keep their (large) parent alive; everything
 * stored long-term in the state goes through this so per-result payloads can be collected.
 */
function own(s: string): string {
  return s.length < 13 ? s : (JSON.parse(JSON.stringify(s)) as string);
}

// ───────────────────────── snapshot ─────────────────────────

const CLAIM_CMD_RE = /\bgit\b[^\n]*\b(?:commit|merge)\b/;
const CLAIM_OUT_RE = /^\[(detached HEAD|[^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\]/gm;
const HEAD_OUT_RE = /^(?:commit )?([0-9a-f]{7,40})(?=\s|$)/m;

export interface SnapshotOptions {
  /** false → `activities: []` and no per-row copy (use activityDelta for rows). Default true. */
  activities?: boolean;
}

/** Agents, claims and diagnostics are built without iterating activity rows; rows only when requested. */
export function snapshot(s: SessionState, opts: SnapshotOptions = {}): SessionSnapshot {
  const agents: AgentView[] = [];
  for (const a of s.agents.values()) agents.push(agentView(s, a));

  const activities: ActivityView[] = opts.activities === false ? [] : s.activities.slice().sort(byTsSeq).map(lightCopy);

  const claims: CommitClaim[] = [];
  for (const act of s.claimActs.slice().sort(byTsSeq)) {
    const lines = act.facts?.claimLines;
    if (!lines || !act.command) continue;
    for (const m of lines) {
      const c: CommitClaim = {
        agentKey: act.view.agentKey,
        sha: m.sha,
        activityId: act.view.id,
        evidence: `${act.view.tool ?? 'shell'} output line "${m.line}" after \`${clip(act.view.summary, 80)}\``,
      };
      if (act.view.cwd) c.cwd = act.view.cwd;
      claims.push(c);
    }
  }

  return {
    agents,
    activities,
    claims,
    diagnostics: { ...s.diagnostics, ignoredTypes: { ...s.diagnostics.ignoredTypes } },
  };
}

const byTsSeq = (x: ActivityInternal, y: ActivityInternal): number => x.sortMs - y.sortMs || x.seq - y.seq;

function lightCopy(a: ActivityInternal): ActivityView {
  const v: ActivityView = { ...a.view };
  if (a.view.result) v.result = { ...a.view.result };
  return v;
}

/**
 * Rows changed after `sinceMark`, sorted by (ts, seq). sinceMark 0 → all rows. A mark from before a reset
 * (greater than the current counter) is treated as 0. `epoch` increments on every reset.
 */
export function activityDelta(s: SessionState, sinceMark: number): { rows: ActivityView[]; mark: number; total: number; epoch: number } {
  const since = sinceMark > s.changes ? 0 : sinceMark;
  const changed: ActivityInternal[] = [];
  if (since === 0) changed.push(...s.activities);
  else for (const a of s.activities) if (a.changed > since) changed.push(a);
  changed.sort(byTsSeq);
  return { rows: changed.map(lightCopy), mark: s.changes, total: s.activities.length, epoch: s.epoch };
}

/** Number of finished (non-pending) shell activities whose summary matches `re`; reads state directly, no row copies. */
export function finishedShellCount(s: SessionState, re: RegExp): number {
  let n = 0;
  for (const a of s.activities) {
    const v = a.view;
    if (v.category === 'shell' && v.state && v.state !== 'pending' && re.test(v.summary)) n++;
  }
  return n;
}

/** Newest row per agent key by (ts, seq). A tool call wins over any message of the same agent. */
export function latestByAgent(s: SessionState): Map<string, ActivityView> {
  const best = new Map<string, ActivityInternal>();
  for (const a of s.activities) {
    const cur = best.get(a.view.agentKey);
    const better = !cur || (a.view.kind === 'tool' && cur.view.kind !== 'tool') ||
      (a.view.kind === cur.view.kind && byTsSeq(a, cur) > 0);
    if (better) best.set(a.view.agentKey, a);
  }
  return new Map([...best].map(([k, a]) => [k, lightCopy(a)]));
}

export interface DetailLocation {
  command?: string;
  commandTruncated?: boolean;
  inline?: ToolResultView;
  source?: DetailSource & { toolUseId: string };
  /** Agent/Task launch whose prompt (returned as `command`) must be re-read from its tool_use record. */
  promptSource?: DetailSource & { toolUseId: string };
  /** Background-completion changes to apply on top of a re-read source (see applyOverlay). */
  overlay?: DetailOverlay;
}

/** Where to get an activity's full detail. null = unknown id. Message rows / pending calls → {} or {command}. */
export function locateDetail(s: SessionState, id: string): DetailLocation | null {
  const a = s.byId.get(id);
  if (!a) return null;
  const out: DetailLocation = {};
  if (a.command !== undefined) out.command = a.command;
  if (a.commandCut) out.commandTruncated = true;
  if (a.prompt) {
    out.command = a.prompt.text;
    if (a.prompt.truncated) out.commandTruncated = true;
  } else if (a.promptSource && a.toolUseId) {
    out.promptSource = { ...a.promptSource, toolUseId: a.toolUseId };
  }
  const f = a.facts;
  if (!f) return out;
  if (f.inline) out.inline = { ...f.inline };
  else if (f.source && a.toolUseId) {
    out.source = { ...f.source, toolUseId: a.toolUseId };
    if (f.overlay) out.overlay = { ...f.overlay };
  }
  return out;
}

/**
 * Pure: full result for `toolUseId` from one raw transcript line (a user record holding that tool_result).
 * Same rules as ingestion. null when the line is not JSON or holds no such tool_result.
 */
export function detailFromLine(line: string, toolUseId: string): ToolResultView | null {
  let rec: unknown;
  try {
    rec = JSON.parse(line.endsWith('\r') ? line.slice(0, -1) : line);
  } catch {
    return null;
  }
  if (!isObj(rec) || rec.type !== 'user' || !isObj(rec.message) || !Array.isArray(rec.message.content)) return null;
  const blocks = rec.message.content.filter((b): b is Json => isObj(b) && b.type === 'tool_result');
  const b = blocks.find(x => x.tool_use_id === toolUseId);
  if (!b) return null;
  const tur = rec.toolUseResult;
  const one = blocks.length === 1;
  return buildResultView(b, one && isObj(tur) ? tur : undefined, one && typeof tur === 'string' ? tur : undefined);
}

/** Pure: sanitized, MAX_FIELD-bounded `input.prompt` of tool_use `toolUseId` in one raw assistant line. */
export function promptFromLine(line: string, toolUseId: string): { text: string; truncated: boolean } | null {
  let rec: unknown;
  try {
    rec = JSON.parse(line.endsWith('\r') ? line.slice(0, -1) : line);
  } catch {
    return null;
  }
  if (!isObj(rec) || rec.type !== 'assistant' || !isObj(rec.message) || !Array.isArray(rec.message.content)) return null;
  const b = rec.message.content.find((x): x is Json => isObj(x) && x.type === 'tool_use' && x.id === toolUseId);
  const prompt = b && isObj(b.input) ? str(b.input.prompt) : undefined;
  return prompt === undefined ? null : boundText(prompt);
}

/** Convenience: locate + (re-read via `read` when needed) + parse + overlay. */
export async function resolveDetail(
  s: SessionState,
  id: string,
  read: (file: FileRef, byteOffset: number, byteLength: number) => Promise<string>,
): Promise<{ command?: string; commandTruncated?: boolean; result: ToolResultView | null }> {
  const loc = locateDetail(s, id);
  if (!loc) throw new Error('unknown activity');
  const base = { command: loc.command, commandTruncated: loc.commandTruncated };
  if (loc.promptSource) {
    const p = promptFromLine(await read(loc.promptSource.file, loc.promptSource.byteOffset, loc.promptSource.byteLength), loc.promptSource.toolUseId);
    if (!p) throw new Error('transcript record changed or moved; refresh the session');
    base.command = p.text;
    if (p.truncated) base.commandTruncated = true;
  }
  if (loc.inline) return { ...base, result: loc.inline };
  if (!loc.source) return { ...base, result: null };
  const line = await read(loc.source.file, loc.source.byteOffset, loc.source.byteLength);
  const v = detailFromLine(line, loc.source.toolUseId);
  if (!v) throw new Error('transcript record changed or moved; refresh the session');
  return { ...base, result: applyOverlay(v, loc.overlay) };
}

function agentView(s: SessionState, a: AgentState): AgentView {
  const v: AgentView = {
    key: a.key,
    agentId: a.agentId,
    parentKey: null,
    parentResolved: false,
    status: 'unknown',
    statusEvidence: '',
    launched: false,
    cwds: a.cwds.slice(),
    worktreePaths: [],
    toolCount: a.toolCount,
    errorCount: a.errorCount,
  };
  if (a.firstTs) v.firstTs = a.firstTs;
  if (a.lastTs) v.lastTs = a.lastTs;
  if (a.agentId === null) {
    v.parentResolved = true; // root has no parent by definition
    v.statusEvidence = 'lead transcript has no lifecycle record';
    return v;
  }
  const m = a.meta;
  if (m.agentType) v.agentType = sanitizeText(m.agentType).slice(0, 200);
  if (m.description) v.description = sanitizeText(m.description).slice(0, SUMMARY_MAX);
  if (m.model) v.model = sanitizeText(m.model).slice(0, 200);

  const metaLaunch = m.toolUseId ? s.tools.get(`${a.sessionId}:${m.toolUseId}`) : undefined;
  const linkId = s.resultLinks.get(a.key);
  const linkLaunch = linkId ? s.tools.get(`${a.sessionId}:${linkId}`) : undefined;
  let launch = metaLaunch ?? linkLaunch;
  if (launch && launch.view.agentKey === a.key) launch = undefined; // self-reference is not evidence
  if (launch) {
    v.launchActivityId = launch.view.id;
    v.parentKey = launch.view.agentKey;
    v.parentResolved = true;
    v.launched = true;
  } else if (m.parentAgentId && m.parentAgentId !== a.agentId) {
    // meta.parentAgentId (nested agents, CLI 2.1.333) is explicit parent evidence even before the tool_use is loaded.
    v.parentKey = agentKeyOf(a.sessionId, m.parentAgentId);
    v.parentResolved = true;
  }
  if (m.worktreePath && !a.cwdSet.has(m.worktreePath)) v.cwds.push(m.worktreePath);
  if (!v.description && launch) v.description = launch.view.summary;

  const facts = launch?.facts;
  let status: AgentStatus = 'unknown';
  let ev: string;
  if (m.finished === true) {
    status = 'completed';
    ev = 'meta.finished = true';
  } else if (facts?.agentStatus === 'completed') {
    status = 'completed';
    ev = 'Agent tool result status "completed"';
  } else if (facts?.summary.interrupted) {
    status = 'cancelled';
    ev = 'launching tool result marked interrupted';
  } else if (facts?.summary.isError) {
    status = 'failed';
    ev = 'launching tool result is_error = true';
  } else if (facts?.agentStatus) {
    ev = `Agent tool result status "${sanitizeText(facts.agentStatus).slice(0, 40)}"; no completion record`;
  } else if (launch) {
    ev = 'launch seen; no result or completion record';
  } else if (m.toolUseId) {
    ev = 'launching tool_use not found in loaded transcripts';
  } else {
    ev = a.hasMeta ? 'meta has no toolUseId; no lifecycle record' : 'no meta and no lifecycle record';
  }
  v.status = status;
  v.statusEvidence = ev;
  return v;
}
