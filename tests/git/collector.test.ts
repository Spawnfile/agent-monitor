import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectGit, collectGitShared, resetGitShare, gitShareSize, GIT_SHARE_TTL_MS, commitDetail, listWorktreePaths, parseLog, parseWorktreePorcelain } from '../../src/git/collector';
import { samePath } from '../../src/shared/paths';

// All mutating git commands below run ONLY inside a fresh mkdtemp directory.
let base: string;
let repo: string;
let wt1: string; // linked, branch feat-a
let wt2: string; // linked, detached
const sha: Record<string, string> = {};

const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '',
  HOME: '',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

function git(cwd: string, ...args: string[]): string {
  if (!cwd.startsWith(base)) throw new Error('refusing to run git outside temp dir');
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commit(cwd: string, file: string, msg: string): string {
  writeFileSync(join(cwd, file), msg + '\n');
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', msg);
  return git(cwd, 'rev-parse', 'HEAD');
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'claude-agent-lens-git-')));
  env.HOME = base;
  env.GIT_CONFIG_GLOBAL = join(base, 'no-global-gitconfig');
  repo = join(base, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  sha.c1 = commit(repo, 'a.txt', 'c1');
  sha.c2 = commit(repo, 'b.txt', 'c2');
  git(repo, 'branch', 'feat-a');
  git(repo, 'branch', 'feat-b');
  sha.m3 = commit(repo, 'c.txt', 'main-3');

  wt1 = join(base, 'wt1');
  git(repo, 'worktree', 'add', '-q', wt1, 'feat-a');
  sha.a1 = commit(wt1, 'fa.txt', 'feat-a-1');
  sha.a2 = commit(wt1, 'fa2.txt', 'feat-a-2');

  // divergent branch feat-b, merged into main
  git(repo, 'checkout', '-q', 'feat-b');
  sha.b1 = commit(repo, 'fb.txt', 'feat-b-1');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge feat-b', 'feat-b');
  sha.merge = git(repo, 'rev-parse', 'HEAD');

  // detached worktree at c2 with an extra commit not on any branch
  wt2 = join(base, 'wt2');
  git(repo, 'worktree', 'add', '-q', '--detach', wt2, sha.c2!);
  sha.d1 = commit(wt2, 'd.txt', 'detached-1');
});

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe('collectGit', () => {
  it('lists main + linked + detached worktrees', async () => {
    const g = await collectGit(repo, 100);
    expect(g.state).toBe('ok');
    expect(samePath(g.repoRoot!, repo)).toBe(true);
    expect(g.worktrees).toHaveLength(3);
    const [main, a, d] = g.worktrees;
    expect(main!.isMain).toBe(true);
    expect(main!.branch).toBe('main');
    expect(main!.head).toBe(sha.merge);
    expect(samePath(a!.path, wt1)).toBe(true);
    expect(a!.isMain).toBe(false);
    expect(a!.branch).toBe('feat-a');
    expect(a!.head).toBe(sha.a2);
    expect(a!.detached).toBe(false);
    expect(samePath(d!.path, wt2)).toBe(true);
    expect(d!.detached).toBe(true);
    expect(d!.branch).toBeUndefined();
    expect(d!.head).toBe(sha.d1);
  });

  it('collects all commits incl. divergent branches, detached tip and merge parents', async () => {
    const g = await collectGit(wt1, 100);
    expect(g.state).toBe('ok');
    expect(g.truncated).toBe(false);
    const shas = g.commits.map((c) => c.sha);
    for (const k of ['c1', 'c2', 'm3', 'a1', 'a2', 'b1', 'merge', 'd1']) expect(shas).toContain(sha[k]);
    expect(shas).toHaveLength(8);
    const m = g.commits.find((c) => c.sha === sha.merge)!;
    expect(m.parents).toEqual([sha.m3, sha.b1]);
    expect(m.subject).toBe('merge feat-b');
    expect(m.refs).toContain('main');
    expect(m.authorTs).toBeTypeOf('number');
    // topo order: every child before its parents
    const idx = new Map(shas.map((s, i) => [s, i]));
    for (const c of g.commits) for (const p of c.parents) expect(idx.get(p)!).toBeGreaterThan(idx.get(c.sha)!);
    // run from the linked worktree: HEAD decoration resolved, no raw "HEAD -> "
    const a2 = g.commits.find((c) => c.sha === sha.a2)!;
    expect(a2.refs).toEqual(['feat-a']);
    const root = g.commits.find((c) => c.sha === sha.c1)!;
    expect(root.parents).toEqual([]);
  });

  it('truncates at the commit limit', async () => {
    const g = await collectGit(repo, 3);
    expect(g.state).toBe('ok');
    expect(g.limit).toBe(3);
    expect(g.commits).toHaveLength(3);
    expect(g.truncated).toBe(true);
  });

  it('handles a repo with no commits (unborn HEAD)', async () => {
    const r = join(base, 'emptyrepo');
    mkdirSync(r);
    git(r, 'init', '-q', '-b', 'main');
    const g = await collectGit(r, 10);
    expect(g.state).toBe('ok');
    expect(g.commits).toEqual([]);
    expect(g.worktrees[0]!.head).toBeUndefined();
    expect(g.worktrees[0]!.branch).toBe('main');
  });

  it('reports no-repo for a plain directory and a missing directory', async () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);
    // GIT_CEILING_DIRECTORIES is not needed: base is outside any repo under tmpdir
    expect((await collectGit(plain, 10)).state).toBe('no-repo');
    expect((await collectGit(join(base, 'does-not-exist'), 10)).state).toBe('no-repo');
  });

  it('reports git-missing when the executable cannot be found', async () => {
    const g = await collectGit(repo, 10, { gitPath: join(base, 'no-such-git-binary') });
    expect(g.state).toBe('git-missing');
    expect(g.commits).toEqual([]);
  });

  it('did not create lock files or change the repo', async () => {
    const before = git(repo, 'status', '--porcelain');
    await collectGit(repo, 100);
    expect(git(repo, 'status', '--porcelain')).toBe(before);
  });
});

describe('listWorktreePaths', () => {
  it('lists every worktree of the repo from any of its worktrees; [] outside a repo or for a missing folder', async () => {
    for (const from of [repo, wt1]) {
      const paths = await listWorktreePaths(from);
      expect(paths).toHaveLength(3);
      expect(samePath(paths[0]!, repo) && samePath(paths[1]!, wt1) && samePath(paths[2]!, wt2)).toBe(true);
    }
    expect(await listWorktreePaths(base)).toEqual([]);
    expect(await listWorktreePaths(join(base, 'missing'))).toEqual([]);
  });
});

describe('commitDetail', () => {
  it('returns header + stat for a valid sha', async () => {
    const t = await commitDetail(repo, sha.merge!);
    expect(t).toContain(`commit ${sha.merge}`);
    expect(t).toContain(`Parents: ${sha.m3} ${sha.b1}`);
    expect(t).toContain('merge feat-b');
    const t2 = await commitDetail(repo, sha.a1!.slice(0, 10));
    expect(t2).toContain('fa.txt');
  });

  it('rejects bad shas without running git', async () => {
    for (const bad of ['', 'HEAD', '--output=/tmp/x', 'abc', 'ABCDEF1', 'g123456', '1234567; rm -rf /', 'a'.repeat(41)]) {
      await expect(commitDetail(repo, bad)).rejects.toThrow(/invalid commit sha/);
    }
  });

  it('throws for an unknown sha', async () => {
    await expect(commitDetail(repo, 'deadbeefdeadbeef')).rejects.toThrow();
  });
});

describe('parsers', () => {
  it('parses porcelain with bare, prunable and CRLF', () => {
    const out = [
      'worktree C:/work/repo', 'bare', '',
      'worktree C:/work/repo-wt1', 'HEAD ' + 'a'.repeat(40), 'branch refs/heads/feature/x', '',
      'worktree C:/work/gone', 'HEAD ' + 'b'.repeat(40), 'detached', 'prunable gitdir file points to non-existent location', '',
    ].join('\r\n');
    const w = parseWorktreePorcelain(out);
    expect(w).toHaveLength(3);
    expect(w[0]).toMatchObject({ path: 'C:/work/repo', bare: true, isMain: true });
    expect(w[1]).toMatchObject({ path: 'C:/work/repo-wt1', branch: 'feature/x', isMain: false, detached: false });
    expect(w[2]).toMatchObject({ detached: true, prunable: true });
  });

  it('parses log records and decorations', () => {
    const a = 'a'.repeat(40), b = 'b'.repeat(40);
    const out = `${a}\x1f${b}\x1f1700000000\x1fsubj, with comma\x1fHEAD -> main, tag: v1, feat\x1e\n${b}\x1f\x1f1600000000\x1froot\x1f\x1e\n`;
    const c = parseLog(out);
    expect(c).toEqual([
      { sha: a, parents: [b], subject: 'subj, with comma', authorTs: 1700000000, refs: ['main', 'tag: v1', 'feat'] },
      { sha: b, parents: [], subject: 'root', authorTs: 1600000000, refs: [] },
    ]);
  });
});

describe('collectGitShared', () => {
  it('shares one collection per repo root (subfolders included) within the TTL; fresh and TTL expiry refresh', async () => {
    resetGitShare();
    const r = join(base, 'share-repo');
    mkdirSync(join(r, 'sub'), { recursive: true });
    git(r, 'init', '-q', '-b', 'main');
    commit(r, 'a.txt', 's1');
    let t = 1000;
    const now = () => t;
    const [a, b] = await Promise.all([collectGitShared(r, 50, {}, false, now), collectGitShared(join(r, 'sub'), 50, {}, false, now)]);
    expect(a.commits).toHaveLength(1);
    expect(b.commits).toBe(a.commits); // the very same collection
    commit(r, 'b.txt', 's2');
    t += GIT_SHARE_TTL_MS - 1;
    expect((await collectGitShared(r, 50, {}, false, now)).commits).toHaveLength(1); // cached
    expect((await collectGitShared(r, 50, {}, true, now)).commits).toHaveLength(2); // fresh bypasses
    commit(r, 'c.txt', 's3');
    expect((await collectGitShared(r, 50, {}, false, now)).commits).toHaveLength(2); // fresh result was cached
    t += GIT_SHARE_TTL_MS;
    expect((await collectGitShared(r, 50, {}, false, now)).commits).toHaveLength(3); // expired
    expect((await collectGitShared(r, 10, {}, false, now)).limit).toBe(10); // limit is part of the key
    resetGitShare();
  });

  it('evicts expired entries on insert so only live ones are held', async () => {
    resetGitShare();
    const r = join(base, 'share-repo');
    let t = 1000;
    const now = () => t;
    await collectGitShared(r, 50, {}, false, now);
    await collectGitShared(r, 60, {}, false, now);
    await collectGitShared(r, 70, {}, false, now);
    expect(gitShareSize()).toBe(3);
    t += GIT_SHARE_TTL_MS;
    await collectGitShared(r, 80, {}, false, now);
    expect(gitShareSize()).toBe(1);
    resetGitShare();
  });
});
