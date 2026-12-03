import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeRoot, isPidAlive, listPickerSessions, listRunning, listSessions, LogAccessError, matchesWorkspace, workspaceMatchRoots, type HeadCache } from '../../src/claude/discovery';
import { jsonl, userPrompt } from './fixtures';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-disc-')); });
afterEach(() => {
  try { fs.chmodSync(path.join(tmp, 'projects'), 0o755); } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeSession(dirName: string, id: string, lines: string, mtime: number): string {
  const dir = path.join(tmp, 'projects', dirName);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, lines);
  fs.utimesSync(f, mtime, mtime);
  return f;
}

describe('claudeRoot', () => {
  it('override > CLAUDE_CONFIG_DIR > ~/.claude', () => {
    const prev = process.env.CLAUDE_CONFIG_DIR;
    try {
      process.env.CLAUDE_CONFIG_DIR = '/env/dir';
      expect(claudeRoot('/over')).toBe('/over');
      expect(claudeRoot('')).toBe('/env/dir');
      delete process.env.CLAUDE_CONFIG_DIR;
      expect(claudeRoot()).toBe(path.join(os.homedir(), '.claude'));
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    }
  });
});

describe('listSessions', () => {
  it('matches by record cwd (not dir name), reads ai-title, sorts by mtime desc', async () => {
    writeSession('-misleading-name', 'inside', jsonl(
      { type: 'summary', summary: 'x' },
      userPrompt('hi', { cwd: '/ws/repo/sub' }),
      { type: 'ai-title', aiTitle: 'Fix the parser', sessionId: 'inside' },
    ), 1000);
    writeSession('-ws-repo', 'parent-cwd', jsonl(userPrompt('hi', { cwd: '/ws' })), 3000);
    writeSession('-ws-repo-2', 'other', jsonl(userPrompt('hi', { cwd: '/elsewhere' })), 2000);
    writeSession('C--Users-dev-repo', 'win', jsonl(userPrompt('hi', { cwd: 'C:\\Users\\dev\\repo' })), 4000);
    writeSession('-ws-repo-3', 'nocwd', jsonl({ type: 'summary' }, '{broken'), 5000);
    fs.writeFileSync(path.join(tmp, 'projects', '-ws-repo', 'notes.txt'), 'x');

    const res = await listSessions(tmp, ['/ws/repo']);
    expect(res.map(r => r.sessionId)).toEqual(['parent-cwd', 'inside']);
    expect(res[1]!.title).toBe('Fix the parser');
    expect(res[1]!.cwd).toBe('/ws/repo/sub');
    expect(res[1]!.file).toBe(path.join(tmp, 'projects', '-misleading-name', 'inside.jsonl'));
    expect(res[0]!.mtimeMs).toBeGreaterThan(res[1]!.mtimeMs);
  });

  it('Windows-style cwd matches a Windows workspace case-insensitively', async () => {
    writeSession('C--Users-dev-repo', 'win', jsonl(userPrompt('hi', { cwd: 'C:\\Users\\dev\\repo' })), 4000);
    expect((await listSessions(tmp, ['c:/users/DEV/repo'])).map(r => r.sessionId)).toEqual(['win']);
    expect(await listSessions(tmp, ['/Users/dev/repo'])).toEqual([]);
  });

  it('only reads the first 256 KiB', async () => {
    const filler = { type: 'attachment', pad: 'p'.repeat(300 * 1024) };
    writeSession('-x', 'late-cwd', jsonl(filler, userPrompt('hi', { cwd: '/ws/repo' })), 1000);
    expect(await listSessions(tmp, ['/ws/repo'])).toEqual([]);
  });

  it('missing root → []', async () => {
    expect(await listSessions(path.join(tmp, 'nope'), ['/ws'])).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('permission error → LogAccessError', async () => {
    fs.mkdirSync(path.join(tmp, 'projects'));
    fs.chmodSync(path.join(tmp, 'projects'), 0o000);
    await expect(listSessions(tmp, ['/ws'])).rejects.toBeInstanceOf(LogAccessError);
  });
});

describe('workspaceMatchRoots', () => {
  it('a session in a sibling linked worktree of the open repo is in this workspace', () => {
    const roots = workspaceMatchRoots(['/smoke-repo/repo'], [['/smoke-repo/repo', '/smoke-repo/wt-a']]);
    expect(roots).toEqual(['/smoke-repo/repo', '/smoke-repo/wt-a']);
    expect(matchesWorkspace('/smoke-repo/wt-a/src', ['/smoke-repo/repo'], '/home/dev')).toBe(false);
    expect(matchesWorkspace('/smoke-repo/wt-a/src', roots, '/home/dev')).toBe(true);
    expect(matchesWorkspace('/smoke-repo/other', roots, '/home/dev')).toBe(false);
  });

  it('Windows: git forward-slash worktree paths, folder with backslashes and other case', () => {
    const roots = workspaceMatchRoots(['C:\\Work\\Repo'], [['C:/work/repo', 'C:/work/wt-a'], []]);
    expect(roots).toEqual(['C:\\Work\\Repo', 'C:/work/wt-a']);
    expect(matchesWorkspace('c:\\WORK\\WT-A\\src', roots, 'C:\\Users\\dev')).toBe(true);
  });
});

describe('matchesWorkspace', () => {
  const HOME = '/home/dev';
  it('cwd inside workspace root always matches', () => {
    expect(matchesWorkspace('/home/dev/repo', ['/home/dev/repo'], HOME)).toBe(true);
    expect(matchesWorkspace('/home/dev/repo/a/b/c/d', ['/home/dev/repo'], HOME)).toBe(true);
    expect(matchesWorkspace('/home/dev/repo/.claude/worktrees/agent-x', ['/home/dev/repo'], HOME)).toBe(true);
    expect(matchesWorkspace('/home/dev/repo2', ['/home/dev/repo'], HOME)).toBe(false);
  });
  it('reverse match only up to 2 levels above, never home or filesystem root', () => {
    expect(matchesWorkspace('/work/a', ['/work/a/b'], HOME)).toBe(true);
    expect(matchesWorkspace('/work/a', ['/work/a/b/c'], HOME)).toBe(true);
    expect(matchesWorkspace('/work/a', ['/work/a/b/c/d'], HOME)).toBe(false);
    expect(matchesWorkspace('/home/dev', ['/home/dev/repo'], HOME)).toBe(false);
    expect(matchesWorkspace('/home/dev/', ['/home/dev/repo'], HOME)).toBe(false);
    expect(matchesWorkspace('/', ['/repo'], HOME)).toBe(false);
  });
  it('Windows-aware: case-insensitive, drive roots and Windows home rejected', () => {
    const WHOME = 'C:\\Users\\dev';
    expect(matchesWorkspace('c:\\users\\DEV\\repo\\src', ['C:\\Users\\dev\\repo'], WHOME)).toBe(true);
    expect(matchesWorkspace('C:\\work', ['c:/WORK/repo'], WHOME)).toBe(true);
    expect(matchesWorkspace('C:\\', ['C:\\repo'], WHOME)).toBe(false);
    expect(matchesWorkspace('D:/', ['D:\\x'], WHOME)).toBe(false);
    expect(matchesWorkspace('c:\\USERS\\Dev', ['C:\\Users\\dev\\repo'], WHOME)).toBe(false);
    expect(matchesWorkspace('\\\\srv\\share', ['\\\\srv\\share\\repo'], WHOME)).toBe(false);
    expect(matchesWorkspace('C:\\Users\\dev\\repo', ['/Users/dev/repo'], WHOME)).toBe(false);
  });
});

describe('listSessions: home-dir sessions and symlinks', () => {
  it('a session started in the home dir does not match every workspace', async () => {
    writeSession('-home', 'home-session', jsonl(userPrompt('hi', { cwd: os.homedir() })), 1000);
    writeSession('-ws', 'ws-session', jsonl(userPrompt('hi', { cwd: path.join(os.homedir(), 'some', 'repo') })), 2000);
    const res = await listSessions(tmp, [path.join(os.homedir(), 'some', 'repo')]);
    expect(res.map(r => r.sessionId)).toEqual(['ws-session']);
  });

  it.skipIf(process.platform === 'win32')('follows symlinked project directories; ignores dangling links', async () => {
    const real = path.join(tmp, 'elsewhere', 'proj');
    fs.mkdirSync(real, { recursive: true });
    fs.writeFileSync(path.join(real, 'linked.jsonl'), jsonl(userPrompt('hi', { cwd: '/ws/repo' })));
    fs.mkdirSync(path.join(tmp, 'projects'), { recursive: true });
    fs.symlinkSync(real, path.join(tmp, 'projects', '-ws-repo-link'), 'dir');
    fs.symlinkSync(path.join(tmp, 'missing'), path.join(tmp, 'projects', '-dangling'), 'dir');
    const res = await listSessions(tmp, ['/ws/repo']);
    expect(res.map(r => r.sessionId)).toEqual(['linked']);
    expect(res[0]!.file).toBe(path.join(tmp, 'projects', '-ws-repo-link', 'linked.jsonl'));
  });
});

describe('session title', () => {
  it('ai-title wins; otherwise first non-meta user prompt (80 chars, sanitized); tool results ignored', async () => {
    writeSession('-a', 'titled', jsonl(userPrompt('the prompt', { cwd: '/ws/repo' }), { type: 'ai-title', aiTitle: 'AI title', sessionId: 'titled' }), 3000);
    const long = '\x1b[1mBuild\x1b[0m   the\nthing ' + 'x'.repeat(200);
    writeSession('-b', 'print-mode', jsonl(
      userPrompt('<system-reminder>meta</system-reminder>', { cwd: '/ws/repo', isMeta: true }),
      { type: 'user', uuid: 'r1', cwd: '/ws/repo', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'no' }] } },
      userPrompt(long, { cwd: '/ws/repo' }),
    ), 2000);
    writeSession('-c', 'blocks', jsonl({ type: 'user', uuid: 'b1', cwd: '/ws/repo', message: { role: 'user', content: [{ type: 'text', text: 'array prompt' }] } }), 1000);
    writeSession('-d', 'untitled', jsonl({ type: 'system', uuid: 's1', cwd: '/ws/repo' }), 500);
    const res = await listSessions(tmp, ['/ws/repo']);
    const t = Object.fromEntries(res.map(r => [r.sessionId, r.title]));
    expect(t.titled).toBe('AI title');
    expect(t['print-mode']!.startsWith('Build the thing xxx')).toBe(true);
    expect(t['print-mode']!.length).toBe(80);
    expect(t['print-mode']).not.toContain('\x1b');
    expect(t.blocks).toBe('array prompt');
    expect(t.untitled).toBeUndefined();
  });
});

describe('resume-style titles and running sessions', () => {
  it('/rename (custom-title) beats ai-title; titles past the head are read from the tail', async () => {
    writeSession('-a', 'renamed', jsonl(
      userPrompt('prompt', { cwd: '/ws/repo' }),
      { type: 'ai-title', aiTitle: 'AI', sessionId: 'renamed' },
      { type: 'custom-title', customTitle: 'My name', sessionId: 'renamed' },
    ), 2000);
    const pad = { type: 'attachment', pad: 'p'.repeat(300 * 1024) };
    writeSession('-b', 'long', jsonl(userPrompt('first', { cwd: '/ws/repo' }), pad, { type: 'ai-title', aiTitle: 'Late title', sessionId: 'long' }), 1000);
    const t = Object.fromEntries((await listSessions(tmp, ['/ws/repo'])).map(r => [r.sessionId, r.title]));
    expect(t.renamed).toBe('My name');
    expect(t.long).toBe('Late title');
  });

  it('head cache: grown file only refreshes titles from the tail', async () => {
    const f = writeSession('-a', 's1', jsonl(userPrompt('first', { cwd: '/ws/repo' })), 1000);
    const cache: HeadCache = new Map();
    expect((await listSessions(tmp, ['/ws/repo'], cache))[0]!.title).toBe('first');
    fs.appendFileSync(f, jsonl({ type: 'ai-title', aiTitle: 'Now titled', sessionId: 's1' }));
    expect((await listSessions(tmp, ['/ws/repo'], cache))[0]!.title).toBe('Now titled');
  });

  it('listRunning skips dead pids and malformed entries; picker puts running sessions first', async () => {
    const dir = path.join(tmp, 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const reg = (pid: number, o: object) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, ...o }));
    reg(11, { sessionId: 'live-here', cwd: '/ws/repo', name: 'repo-1', status: 'busy', updatedAt: 5 });
    reg(12, { sessionId: 'live-else', cwd: '/other', name: 'other-2', status: 'idle', updatedAt: 9 });
    reg(13, { sessionId: 'dead', cwd: '/ws/repo' });
    reg(14, { sessionId: '../evil', cwd: '/ws/repo' });
    fs.writeFileSync(path.join(dir, '15.json'), '{broken');
    const alive = (pid: number) => pid !== 13;
    expect((await listRunning(tmp, alive)).map(r => r.sessionId)).toEqual(['live-else', 'live-here']);

    writeSession('-ws-repo', 'live-here', jsonl(userPrompt('a', { cwd: '/ws/repo' })), 1000);
    writeSession('-other', 'live-else', jsonl(userPrompt('b', { cwd: '/other' })), 1000);
    writeSession('-ws-repo', 'dead', jsonl(userPrompt('c', { cwd: '/ws/repo' })), 3000);
    const res = await listPickerSessions(tmp, ['/ws/repo'], undefined, alive);
    expect(res.map(r => [r.sessionId, !!r.running, r.inWorkspace])).toEqual([
      ['live-here', true, true], ['live-else', true, false], ['dead', false, true],
    ]);
    expect(res[0]!.running?.name).toBe('repo-1');
  });

  it('isPidAlive: own process yes, nonsense no', () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(-1)).toBe(false);
  });
});
