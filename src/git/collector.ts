// Read-only Git source. Every call is `execFile(git, fixedArgs, { shell: false })` — no shell, no interpolation,
// no mutating subcommands. GIT_OPTIONAL_LOCKS=0 keeps git from taking the index lock for refreshes.
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { GitSnapshot } from '../monitor/contracts';
import { normalizeKey } from '../shared/paths';

export interface GitOptions {
  /** git executable; default 'git' (resolved via PATH, git.exe on Windows). Injectable for tests. */
  gitPath?: string;
  /** per-call timeout in ms (default 10 s) */
  timeoutMs?: number;
}

type Worktree = GitSnapshot['worktrees'][number];
type Commit = GitSnapshot['commits'][number];

const ZERO_SHA = /^0+$/;
const SHA_RE = /^[0-9a-f]{7,40}$/;
const FULL_SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/; // sha1 or sha256
const LOG_MAX_BUFFER = 32 * 1024 * 1024;
const DETAIL_CAP = 64 * 1024;
const MAX_LIMIT = 10_000;

interface RunResult { ok: boolean; stdout: string; stderr: string; code?: string | number; capped?: boolean }

class GitMissingError extends Error {}

function run(cwd: string, args: string[], opts: GitOptions, maxBuffer = LOG_MAX_BUFFER): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      opts.gitPath ?? 'git',
      args,
      {
        cwd,
        shell: false,
        windowsHide: true,
        timeout: opts.timeoutMs ?? 10_000,
        maxBuffer,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      (err, stdout, stderr) => {
        if (!err) return resolve({ ok: true, stdout, stderr });
        const e = err as NodeJS.ErrnoException & { code?: string | number };
        // ENOENT from spawn = executable not found (cwd existence is checked before calling).
        if (e.code === 'ENOENT' && (e as { syscall?: string }).syscall?.startsWith('spawn')) {
          return reject(new GitMissingError('git executable not found'));
        }
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return resolve({ ok: true, stdout, stderr, capped: true });
        }
        resolve({ ok: false, stdout, stderr, code: e.code });
      },
    );
  });
}

function empty(state: GitSnapshot['state'], limit: number, message?: string): GitSnapshot {
  return { state, message, worktrees: [], commits: [], limit, truncated: false };
}

/** Classify a failed git call without echoing raw stderr (may contain paths / repo data). */
function failureMessage(what: string, r: RunResult): string {
  if (/dubious ownership/i.test(r.stderr)) return `${what}: repository ownership not trusted by git (safe.directory)`;
  if (r.code === null || r.code === 'ETIMEDOUT' || /timed? ?out/i.test(String(r.code))) return `${what}: timed out`;
  return `${what} failed (exit ${String(r.code ?? '?')})`;
}

/** Paths of the worktrees of the repository containing `cwd` (bare and prunable ones left out); [] if none or git fails. */
export async function listWorktreePaths(cwd: string, opts: GitOptions = {}): Promise<string[]> {
  try {
    if (!(await stat(cwd)).isDirectory()) return [];
    const r = await run(cwd, ['worktree', 'list', '--porcelain'], opts);
    return r.ok ? parseWorktreePorcelain(r.stdout).filter((w) => !w.bare && !w.prunable).map((w) => w.path) : [];
  } catch {
    return [];
  }
}

export function parseWorktreePorcelain(out: string): Worktree[] {
  const result: Worktree[] = [];
  const blocks = out.replace(/\r\n/g, '\n').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.length > 0);
    const first = lines[0];
    if (!first || !first.startsWith('worktree ')) continue;
    const wt: Worktree = {
      path: first.slice('worktree '.length),
      detached: false,
      isMain: result.length === 0,
      prunable: false,
      bare: false,
    };
    for (const l of lines.slice(1)) {
      if (l.startsWith('HEAD ')) {
        const sha = l.slice(5).trim();
        if (!ZERO_SHA.test(sha)) wt.head = sha; // all-zero = unborn branch
      } else if (l.startsWith('branch ')) {
        const ref = l.slice(7).trim();
        wt.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (l === 'detached') wt.detached = true;
      else if (l === 'bare') wt.bare = true;
      else if (l === 'prunable' || l.startsWith('prunable ')) wt.prunable = true;
    }
    result.push(wt);
  }
  return result;
}

export function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of out.split('\x1e')) {
    const r = rec.replace(/^[\r\n]+/, '');
    if (!r) continue;
    const [sha = '', parents = '', at = '', subject = '', deco = ''] = r.split('\x1f');
    if (!FULL_SHA_RE.test(sha)) continue;
    const ts = Number(at);
    const refs = deco
      .split(', ')
      .map((s) => s.trim())
      .map((s) => (s.startsWith('HEAD -> ') ? s.slice('HEAD -> '.length) : s))
      .filter((s) => s.length > 0 && s !== 'HEAD');
    commits.push({
      sha,
      parents: parents.split(' ').filter((p) => p.length > 0),
      subject,
      authorTs: at !== '' && Number.isFinite(ts) ? ts : undefined,
      refs,
    });
  }
  return commits;
}

/** Longest a shared collection is reused. Kept below the default refresh interval (5 s) so data is never staler than a poll. */
export const GIT_SHARE_TTL_MS = 2500;

interface Shared { at: number; promise: Promise<GitSnapshot>; done: boolean }
const shared = new Map<string, Shared>();

function evictExpired(t: number): void {
  for (const [k, v] of shared) if (v.done && t - v.at >= GIT_SHARE_TTL_MS) shared.delete(k);
}

/** Number of retained shared collections (tests). */
export function gitShareSize(): number { return shared.size; }

/**
 * Sessions in the same repository share one collection: concurrent callers join the in-flight promise and a
 * successful result is reused for GIT_SHARE_TTL_MS. The key is the repository root git reports for the cwd (compared
 * case-insensitively on Windows via normalizeKey), so cwds in subfolders of one work tree coincide. `fresh` skips both
 * the cache and any in-flight run (a commit was just seen) and replaces the entry. Each caller still pays its own
 * `rev-parse --show-toplevel` to learn the root.
 */
export function collectGitShared(cwd: string, limit: number, opts: GitOptions = {}, fresh = false, now: () => number = Date.now): Promise<GitSnapshot> {
  return collectGit(cwd, limit, opts, (root, collect) => {
    const key = `${opts.gitPath ?? 'git'}\0${normalizeKey(root)}\0${limit}`;
    const hit = shared.get(key);
    if (!fresh && hit && (!hit.done || now() - hit.at < GIT_SHARE_TTL_MS)) return hit.promise;
    evictExpired(now());
    const entry: Shared = { at: now(), done: false, promise: collect() };
    shared.set(key, entry);
    void entry.promise.then(
      (g) => { entry.done = true; entry.at = now(); if (g.state !== 'ok' && shared.get(key) === entry) shared.delete(key); },
      () => { if (shared.get(key) === entry) shared.delete(key); },
    );
    return entry.promise;
  });
}

/** Drops every shared collection (tests). */
export function resetGitShare(): void { shared.clear(); }

export async function collectGit(
  cwd: string,
  limit: number,
  opts: GitOptions = {},
  share?: (repoRoot: string, collect: () => Promise<GitSnapshot>) => Promise<GitSnapshot>,
): Promise<GitSnapshot> {
  const lim = Number.isFinite(limit) ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit))) : 100;
  try {
    // A missing cwd makes spawn fail with ENOENT too; separate it from "git missing".
    try {
      if (!(await stat(cwd)).isDirectory()) return empty('no-repo', lim, 'folder is not a directory');
    } catch {
      return empty('no-repo', lim, 'folder does not exist');
    }

    const top = await run(cwd, ['rev-parse', '--show-toplevel'], opts);
    if (!top.ok) {
      if (/not a git repository/i.test(top.stderr)) return empty('no-repo', lim, 'not a git repository');
      return empty('error', lim, failureMessage('git rev-parse', top));
    }
    const repoRoot = top.stdout.trim();
    if (!repoRoot) return empty('no-repo', lim, 'no work tree (bare repository?)');

    const rest = async (): Promise<GitSnapshot> => {
      const wl = await run(cwd, ['worktree', 'list', '--porcelain'], opts);
      if (!wl.ok) return { ...empty('error', lim, failureMessage('git worktree list', wl)), repoRoot };
      const worktrees = parseWorktreePorcelain(wl.stdout);

      const tips: string[] = [];
      for (const w of worktrees) if (w.head && SHA_RE.test(w.head) && !tips.includes(w.head)) tips.push(w.head);
      const headOk = await run(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], opts);
      if (headOk.ok) tips.push('HEAD'); // unborn HEAD would make git log fail

      const logArgs = [
        'log', '--no-color', '--no-show-signature', '--topo-order',
        '--format=%H%x1f%P%x1f%at%x1f%s%x1f%D%x1e',
        '-n', String(lim + 1),
        '--branches', ...tips, '--',
      ];
      const log = await run(cwd, logArgs, opts);
      if (!log.ok) return { ...empty('error', lim, failureMessage('git log', log)), repoRoot, worktrees };
      let commits = parseLog(log.stdout);
      const truncated = commits.length > lim || !!log.capped;
      if (commits.length > lim) commits = commits.slice(0, lim);

      return { state: 'ok', repoRoot, worktrees, commits, limit: lim, truncated };
    };
    return await (share ? share(repoRoot, rest) : rest());
  } catch (e) {
    if (e instanceof GitMissingError) return empty('git-missing', lim, 'git executable not found on PATH');
    return empty('error', lim, 'git query failed');
  }
}

/** Read-only `git show --stat` for one commit. Output capped at 64 KiB. Throws on invalid sha / failure. */
export async function commitDetail(repoRoot: string, sha: string, opts: GitOptions = {}): Promise<string> {
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new Error('invalid commit sha');
  let r: RunResult;
  try {
    r = await run(
      repoRoot,
      [
        'show', '--no-color', '--no-ext-diff', '--no-show-signature', '--stat',
        '--format=commit %H%nParents: %P%nAuthor: %an%nDate: %aI%n%n%B',
        sha, '--',
      ],
      opts,
      DETAIL_CAP,
    );
  } catch (e) {
    if (e instanceof GitMissingError) throw new Error('git executable not found on PATH');
    throw new Error('git show failed');
  }
  if (!r.ok) throw new Error(failureMessage('git show', r));
  let text = r.stdout;
  if (r.capped || text.length > DETAIL_CAP) text = text.slice(0, DETAIL_CAP) + '\n… (truncated)';
  return text;
}
