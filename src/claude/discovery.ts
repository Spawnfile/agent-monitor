// Session discovery. Sessions are matched to the workspace by the `cwd` field inside records (C1),
// never by the encoded project directory name (encoding differs on Windows).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SessionInfo } from '../shared/types';
import { sanitizeText } from '../shared/sanitize';
import { detectFlavor, isInside, normalizeKey, samePath } from '../shared/paths';

export const HEAD_BYTES = 256 * 1024;

/** Thrown when the log root (or a project dir) exists but cannot be read. Message names the source, not its content. */
export class LogAccessError extends Error {
  readonly code: string;
  readonly target: string;
  constructor(target: string, code: string) {
    super(`Cannot read Claude Code logs at ${target} (${code}). Check file permissions or the claudeAgentLens.claudeConfigDir setting.`);
    this.name = 'LogAccessError';
    this.code = code;
    this.target = target;
  }
}

export function claudeRoot(override?: string): string {
  const o = override?.trim();
  if (o) return o;
  const env = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (env) return env;
  return path.join(os.homedir(), '.claude');
}

const errCode = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
const isAccess = (e: unknown): boolean => ['EACCES', 'EPERM'].includes(errCode(e));
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(errCode(e));

async function readDirSafe(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (isMissing(e)) return [];
    if (isAccess(e)) throw new LogAccessError(dir, errCode(e));
    throw e;
  }
}

/** Reads at most HEAD_BYTES and extracts the first cwd and the last ai-title seen there. */
const PROMPT_TITLE_MAX = 80;

/** First line-ish of a user prompt (string content or text blocks), sanitized; undefined for meta/tool-result records. */
function promptText(r: Record<string, unknown>): string | undefined {
  if (r.type !== 'user' || r.isMeta === true) return undefined;
  const msg = r.message;
  if (!msg || typeof msg !== 'object') return undefined;
  const c = (msg as Record<string, unknown>).content;
  let text: string | undefined;
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    if (c.some(b => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'tool_result')) return undefined;
    const t = c.find(b => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text') as Record<string, unknown> | undefined;
    if (typeof t?.text === 'string') text = t.text;
  }
  if (!text) return undefined;
  const clean = sanitizeText(text.slice(0, 2000)).replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > PROMPT_TITLE_MAX ? clean.slice(0, PROMPT_TITLE_MAX - 1) + '…' : clean;
}

/**
 * Reads at most HEAD_BYTES and extracts the first cwd and a title: the last ai-title seen there, else the first
 * user prompt text (sessions from `claude -p` have no ai-title).
 */
export const TAIL_BYTES = 64 * 1024;

export interface SessionHead { cwd?: string; title?: string; customTitle?: string; aiTitle?: string; prompt?: string }

const cleanTitle = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? sanitizeText(v).trim().slice(0, 200) || undefined : undefined;

/** Scans JSONL text for cwd, titles and the first prompt. Later title records win (as in `claude --resume`). */
function scanTitles(text: string, acc: SessionHead, titlesOnly = false): void {
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line) continue;
    const quickCwd = !titlesOnly && acc.cwd === undefined && line.includes('"cwd"');
    const quickTitle = line.includes('"ai-title"') || line.includes('"custom-title"') || (!titlesOnly && acc.prompt === undefined && line.includes('"user"'));
    if (!quickCwd && !quickTitle) continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const r = o as Record<string, unknown>;
    if (!titlesOnly && acc.cwd === undefined && typeof r.cwd === 'string' && r.cwd) acc.cwd = r.cwd;
    if (r.type === 'ai-title') acc.aiTitle = cleanTitle(r.aiTitle) ?? acc.aiTitle;
    if (r.type === 'custom-title') acc.customTitle = cleanTitle(r.customTitle) ?? acc.customTitle;
    if (!titlesOnly && acc.prompt === undefined) acc.prompt = promptText(r);
  }
}

async function readRange(fh: fs.promises.FileHandle, start: number, len: number): Promise<string> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, start);
  return buf.subarray(0, bytesRead).toString('utf8');
}

const finish = (h: SessionHead): SessionHead => ({ ...h, title: h.customTitle ?? h.aiTitle ?? h.prompt });

/**
 * Reads the first HEAD_BYTES (cwd, first prompt, titles) and, for larger files, the last TAIL_BYTES (titles written
 * later). Title = /rename name, else the latest ai-title, else the first user prompt — the name `claude --resume` shows.
 */
export async function readSessionHead(file: string): Promise<SessionHead> {
  const fh = await fs.promises.open(file, 'r');
  const acc: SessionHead = {};
  try {
    let text = await readRange(fh, 0, HEAD_BYTES);
    const full = Buffer.byteLength(text) < HEAD_BYTES;
    if (!full) {
      const nl = text.lastIndexOf('\n');
      text = nl >= 0 ? text.slice(0, nl) : '';
    }
    scanTitles(text, acc);
    if (!full) await scanTail(fh, acc);
  } finally {
    await fh.close();
  }
  return finish(acc);
}

async function scanTail(fh: fs.promises.FileHandle, acc: SessionHead): Promise<void> {
  const size = (await fh.stat()).size;
  if (size <= HEAD_BYTES) return;
  const start = Math.max(HEAD_BYTES, size - TAIL_BYTES);
  let text = await readRange(fh, start, size - start);
  const nl = text.indexOf('\n');
  text = nl >= 0 ? text.slice(nl + 1) : ''; // drop the partial first line
  scanTitles(text, acc, true);
}

/** Refreshes only the title records from the tail of a grown file (cached head keeps cwd/prompt). */
async function refreshTail(file: string, prev: SessionHead): Promise<SessionHead> {
  const fh = await fs.promises.open(file, 'r');
  const acc: SessionHead = { ...prev };
  try {
    const size = (await fh.stat()).size;
    if (size <= HEAD_BYTES) return readSessionHead(file);
    await scanTail(fh, acc);
  } finally {
    await fh.close();
  }
  return finish(acc);
}

/** Max directory levels a session cwd may sit above a workspace root and still match. */
export const MAX_LEVELS_ABOVE = 2;

function isFsRoot(p: string): boolean {
  const flavor = detectFlavor(p);
  const lib = flavor === 'win32' ? path.win32 : path.posix;
  const n = normalizeKey(p, flavor);
  return n === normalizeKey(lib.parse(n).root || n, flavor);
}

/**
 * Primary rule: session cwd is inside a workspace root.
 * Reverse rule (workspace root inside cwd) only when cwd is not the home dir, not a filesystem/drive/UNC root,
 * and at most MAX_LEVELS_ABOVE levels above the workspace root — so a session started in ~ or / does not match everything.
 */
export function matchesWorkspace(cwd: string, workspaceRoots: string[], home: string = os.homedir()): boolean {
  for (const ws of workspaceRoots) {
    if (isInside(cwd, ws)) return true;
    if (!isInside(ws, cwd)) continue;
    if (isFsRoot(cwd) || (home && samePath(cwd, home))) continue;
    const flavor = detectFlavor(cwd);
    const sep = flavor === 'win32' ? '\\' : '/';
    const rel = normalizeKey(ws, flavor).slice(normalizeKey(cwd, flavor).length).split(sep).filter(Boolean);
    if (rel.length <= MAX_LEVELS_ABOVE) return true;
  }
  return false;
}

/** Per-file head cache for repeated scans. Unchanged size → cached; grown → only the tail is re-read for new titles. */
export type HeadCache = Map<string, { size: number; head: SessionHead }>;

/**
 * Roots a session cwd is matched against: the workspace folders plus every worktree of their Git repositories, so a
 * session in a sibling linked worktree of an open repo counts as in this workspace. Duplicates dropped.
 */
export function workspaceMatchRoots(workspaceRoots: string[], worktreesPerRoot: string[][]): string[] {
  const out: string[] = [];
  for (const p of [...workspaceRoots, ...worktreesPerRoot.flat()]) if (!out.some((o) => samePath(o, p))) out.push(p);
  return out;
}

export async function listSessions(root: string, workspaceRoots: string[], cache?: HeadCache): Promise<SessionInfo[]> {
  const projects = path.join(root, 'projects');
  const dirs = await readDirSafe(projects);
  const out: SessionInfo[] = [];
  for (const d of dirs) {
    const dir = path.join(projects, d.name);
    if (!d.isDirectory()) {
      if (!d.isSymbolicLink()) continue;
      try {
        if (!(await fs.promises.stat(dir)).isDirectory()) continue; // follow symlinked project dirs
      } catch {
        continue; // dangling link
      }
    }
    const entries = await readDirSafe(dir);
    for (const e of entries) {
      if (!(e.isFile() || e.isSymbolicLink()) || !e.name.endsWith('.jsonl')) continue;
      const file = path.join(dir, e.name);
      try {
        const st = await fs.promises.stat(file);
        if (!st.isFile()) continue;
        const hit = cache?.get(file);
        let head: SessionHead;
        if (hit && hit.size === st.size) head = hit.head;
        else {
          head = hit?.head.cwd && st.size > hit.size ? await refreshTail(file, hit.head) : await readSessionHead(file);
          cache?.set(file, { size: st.size, head });
        }
        if (!head.cwd || !matchesWorkspace(head.cwd, workspaceRoots)) continue;
        const info: SessionInfo = { sessionId: e.name.slice(0, -'.jsonl'.length), cwd: head.cwd, mtimeMs: st.mtimeMs, file };
        if (head.title) info.title = head.title;
        out.push(info);
      } catch (err) {
        if (isMissing(err) || isAccess(err)) continue; // vanished or unreadable single file: skip, keep the rest
        throw err;
      }
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

// ───────────── running sessions (~/.claude/sessions/<pid>.json, written by interactive Claude Code) ─────────────

export interface RunningSession {
  pid: number;
  sessionId: string;
  cwd?: string;
  /** Short session name Claude Code shows (e.g. "cc-vis-11"). */
  name?: string;
  status?: string;
  startedAt?: number;
  updatedAt?: number;
}

/** true if a process with this pid exists (signal 0 only checks; works on Windows too). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errCode(e) === 'EPERM';
  }
}

const SESSION_ID_RE = /^[0-9a-zA-Z_-]{1,128}$/;

/** Live interactive sessions from the registry; stale entries (dead pid) are skipped. Never throws on bad entries. */
export async function listRunning(root: string, alive: (pid: number) => boolean = isPidAlive): Promise<RunningSession[]> {
  let names: string[];
  try {
    names = (await fs.promises.readdir(path.join(root, 'sessions'))).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  const out: RunningSession[] = [];
  for (const n of names) {
    let r: Record<string, unknown>;
    try {
      const o: unknown = JSON.parse(await fs.promises.readFile(path.join(root, 'sessions', n), 'utf8'));
      if (!o || typeof o !== 'object') continue;
      r = o as Record<string, unknown>;
    } catch {
      continue;
    }
    const pid = typeof r.pid === 'number' ? r.pid : Number(n.slice(0, -5));
    const sessionId = typeof r.sessionId === 'string' ? r.sessionId : '';
    if (!SESSION_ID_RE.test(sessionId) || !alive(pid)) continue;
    const rs: RunningSession = { pid, sessionId };
    if (typeof r.cwd === 'string' && r.cwd) rs.cwd = r.cwd;
    const name = cleanTitle(r.name);
    if (name) rs.name = name.slice(0, 80);
    if (typeof r.status === 'string') rs.status = sanitizeText(r.status).slice(0, 20);
    if (typeof r.startedAt === 'number') rs.startedAt = r.startedAt;
    if (typeof r.updatedAt === 'number') rs.updatedAt = r.updatedAt;
    out.push(rs);
  }
  out.sort((a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0));
  return out;
}

/** Finds <root>/projects/<any>/<sessionId>.jsonl (project dir encoding differs per OS, so all dirs are probed). */
export async function findSessionFile(root: string, sessionId: string): Promise<string | undefined> {
  const projects = path.join(root, 'projects');
  for (const d of await readDirSafe(projects)) {
    const f = path.join(projects, d.name, `${sessionId}.jsonl`);
    try {
      if ((await fs.promises.stat(f)).isFile()) return f;
    } catch { /* not here */ }
  }
  return undefined;
}

export interface PickerSession extends SessionInfo {
  running?: RunningSession;
  inWorkspace: boolean;
}

/**
 * Sessions for the picker: every running session (this workspace first, then other folders) followed by the
 * recent, not-running sessions of this workspace. A running session without a transcript yet is skipped.
 */
export async function listPickerSessions(
  root: string, workspaceRoots: string[], cache?: HeadCache, alive?: (pid: number) => boolean,
): Promise<PickerSession[]> {
  const [running, recent] = await Promise.all([
    listRunning(root, alive),
    workspaceRoots.length ? listSessions(root, workspaceRoots, cache) : Promise.resolve([]),
  ]);
  const byId = new Map(recent.map((s) => [s.sessionId, s]));
  const live: PickerSession[] = [];
  const seen = new Set<string>();
  for (const r of running) {
    if (seen.has(r.sessionId)) continue;
    seen.add(r.sessionId);
    let info: SessionInfo | undefined = byId.get(r.sessionId);
    if (!info) {
      const file = await findSessionFile(root, r.sessionId);
      if (!file) continue;
      try {
        const st = await fs.promises.stat(file);
        const hit = cache?.get(file);
        const head = hit && hit.size === st.size ? hit.head : await readSessionHead(file);
        cache?.set(file, { size: st.size, head });
        info = { sessionId: r.sessionId, cwd: head.cwd ?? r.cwd, mtimeMs: st.mtimeMs, file };
        if (head.title) info.title = head.title;
      } catch {
        continue;
      }
    }
    const cwd = info.cwd ?? r.cwd;
    live.push({ ...info, running: r, inWorkspace: !!cwd && matchesWorkspace(cwd, workspaceRoots) });
  }
  live.sort((a, b) => Number(b.inWorkspace) - Number(a.inWorkspace));
  const rest: PickerSession[] = recent.filter((s) => !seen.has(s.sessionId)).map((s) => ({ ...s, inWorkspace: true }));
  return [...live, ...rest];
}
