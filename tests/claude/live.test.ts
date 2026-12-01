import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LiveSource } from '../../src/claude/live';
import { applyOp, createState, snapshot } from '../../src/claude/reducer';
import type { SourceOp } from '../../src/monitor/contracts';
import type { SessionInfo } from '../../src/shared/types';
import { jsonl, SID, toolUse, userPrompt } from './fixtures';

let tmp: string;
let src: LiveSource | undefined;
let ops: SourceOp[];
let session: SessionInfo;
let subDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-live-'));
  const proj = path.join(tmp, 'projects', '-ws');
  subDir = path.join(proj, SID, 'subagents');
  fs.mkdirSync(proj, { recursive: true });
  session = { sessionId: SID, mtimeMs: 0, file: path.join(proj, `${SID}.jsonl`) };
  ops = [];
});
afterEach(() => {
  src?.dispose();
  src = undefined;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function make(): LiveSource {
  src = new LiveSource(tmp, session, o => ops.push(...o), 60_000);
  return src;
}
const chunks = () => ops.filter(o => o.kind === 'chunk').map(o => (o.kind === 'chunk' ? o.chunk : '')).join('');

describe('LiveSource', () => {
  it('reads appended bytes only, keeps partial lines for the reducer', async () => {
    const line1 = JSON.stringify(userPrompt('first')) + '\n';
    const line2 = JSON.stringify(userPrompt('second')) + '\n';
    fs.writeFileSync(session.file, line1 + line2.slice(0, 10));
    const s = make();
    await s.pollNow();
    expect(chunks()).toBe(line1 + line2.slice(0, 10));
    await s.pollNow();
    expect(ops).toHaveLength(1); // nothing new
    fs.appendFileSync(session.file, line2.slice(10));
    await s.pollNow();
    expect(chunks()).toBe(line1 + line2);
    const st = createState();
    for (const o of ops) applyOp(st, o);
    expect(snapshot(st).activities.map(a => a.summary)).toEqual(['first', 'second']);
  });

  it('decodes UTF-8 split across reads', async () => {
    const text = JSON.stringify(userPrompt('héllo ✓ 😀')) + '\n';
    const buf = Buffer.from(text, 'utf8');
    const cut = buf.indexOf(Buffer.from('😀', 'utf8')) + 2;
    fs.writeFileSync(session.file, buf.subarray(0, cut));
    const s = make();
    await s.pollNow();
    fs.appendFileSync(session.file, buf.subarray(cut));
    await s.pollNow();
    expect(chunks()).toBe(text);
  });

  it('truncation emits reset then re-reads everything', async () => {
    fs.writeFileSync(session.file, jsonl(userPrompt('a'), userPrompt('b')));
    const s = make();
    await s.pollNow();
    fs.writeFileSync(session.file, jsonl(userPrompt('c')));
    await s.pollNow();
    const kinds = ops.map(o => o.kind);
    expect(kinds).toEqual(['chunk', 'reset', 'chunk']);
    const st = createState();
    for (const o of ops) applyOp(st, o);
    expect(snapshot(st).activities.map(a => a.summary)).toEqual(['c']);
  });

  it('replaced file (new inode, larger) emits reset', async () => {
    fs.writeFileSync(session.file, jsonl(userPrompt('a')));
    const s = make();
    await s.pollNow();
    const tmpFile = session.file + '.tmp';
    fs.writeFileSync(tmpFile, jsonl(userPrompt('x'), userPrompt('y'), userPrompt('z')));
    fs.renameSync(tmpFile, session.file);
    await s.pollNow();
    expect(ops.map(o => o.kind)).toEqual(['chunk', 'reset', 'chunk']);
  });

  it('tracks subagent transcripts and meta (re-read on mtime change)', async () => {
    fs.writeFileSync(session.file, jsonl(toolUse('tu1', 'Agent', { description: 'd' })));
    const s = make();
    await s.pollNow();
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, 'agent-abc.jsonl'), jsonl(userPrompt('sub', { agentId: 'abc' })));
    fs.writeFileSync(path.join(subDir, 'agent-abc.meta.json'), JSON.stringify({ agentType: 'x', toolUseId: 'tu1' }));
    fs.writeFileSync(path.join(subDir, 'agent-bad.meta.json'), '{partial');
    await s.pollNow();
    const metaOps = ops.filter(o => o.kind === 'meta');
    expect(metaOps).toHaveLength(1);
    expect(ops.some(o => o.kind === 'chunk' && o.file.agentId === 'abc')).toBe(true);
    await s.pollNow();
    expect(ops.filter(o => o.kind === 'meta')).toHaveLength(1);
    const mf = path.join(subDir, 'agent-abc.meta.json');
    fs.writeFileSync(mf, JSON.stringify({ agentType: 'x', toolUseId: 'tu1', finished: true }));
    fs.utimesSync(mf, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    await s.pollNow();
    expect(ops.filter(o => o.kind === 'meta')).toHaveLength(2);
    const st = createState();
    for (const o of ops) applyOp(st, o);
    const a = snapshot(st).agents.find(x => x.agentId === 'abc')!;
    expect(a.parentKey).toBe(`${SID}:root`);
    expect(a.status).toBe('completed');
  });

  it('start() polls, watch triggers, no overlap, dispose stops', async () => {
    const s = make();
    s.start();
    fs.writeFileSync(session.file, jsonl(userPrompt('w')));
    const deadline = Date.now() + 3000;
    while (!chunks().includes('"w"') && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
    expect(chunks()).toContain('"w"'); // via fs.watch trigger (pollMs is 60s)
    await Promise.all([s.pollNow(), s.pollNow(), s.pollNow()]);
    s.dispose();
    const n = ops.length;
    fs.appendFileSync(session.file, jsonl(userPrompt('after')));
    await s.pollNow();
    await new Promise(r => setTimeout(r, 250));
    expect(ops.length).toBe(n);
  });
});
