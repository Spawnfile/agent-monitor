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
export async function readSessionHead(file: string): Promise<{ cwd?: string; title?: string }> {
  const fh = await fs.promises.open(file, 'r');
  let text: string;
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    text = buf.subarray(0, bytesRead).toString('utf8');
    if (bytesRead === HEAD_BYTES) {
      const nl = text.lastIndexOf('\n');
      text = nl >= 0 ? text.slice(0, nl) : '';
    }
  } finally {
    await fh.close();
  }
  let cwd: string | undefined;
  let title: string | undefined;
  let prompt: string | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line) continue;
    const quickCwd = cwd === undefined && line.includes('"cwd"');
    const quickTitle = line.includes('"ai-title"') || (prompt === undefined && line.includes('"user"'));
    if (!quickCwd && !quickTitle) continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const r = o as Record<string, unknown>;
    if (cwd === undefined && typeof r.cwd === 'string' && r.cwd) cwd = r.cwd;
    if (r.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) title = sanitizeText(r.aiTitle).trim().slice(0, 200);
    if (prompt === undefined) prompt = promptText(r);
  }
  return { cwd, title: title ?? prompt };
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

export async function listSessions(root: string, workspaceRoots: string[]): Promise<SessionInfo[]> {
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
        const head = await readSessionHead(file);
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
