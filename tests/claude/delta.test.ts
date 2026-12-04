// Light activity rows, change-mark deltas, byte offsets and on-demand detail (long-session memory design).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as v8 from 'node:v8';
import * as vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { activityDelta, applyOp, createState, detailFromLine, locateDetail, MAX_FIELD, resolveDetail, snapshot } from '../../src/claude/reducer';
import { LineSplitter } from '../../src/claude/lines';
import { LiveSource } from '../../src/claude/live';
import type { FileRef, SourceOp } from '../../src/monitor/contracts';
import { PREVIEW_CHARS } from '../../src/shared/types';
import { chunk, jsonl, resetIds, SID, toolResult, toolUse, userPrompt } from './fixtures';

beforeEach(resetIds);

describe('LineSplitter byte offsets', () => {
  it('tracks offsets across CRLF, empty lines and multibyte text split across chunks', () => {
    const text = 'aé\r\n\r\n{"x":"日本😀"}\r\nlast✓\n';
    const bytes = Buffer.from(text, 'utf8');
    const sp = new LineSplitter();
    const got: { line: string; byteOffset?: number; byteLength?: number }[] = [];
    // split at every char boundary of the string, offsets from the byte position of each piece
    let off = 0;
    for (const piece of ['a', 'é\r', '\n\r\n{"x":"日', '本😀"}\r', '\nlast', '✓\n']) {
      got.push(...sp.pushRefs(piece, off));
      off += Buffer.byteLength(piece);
    }
    expect(got.map(g => g.line)).toEqual(['aé', '{"x":"日本😀"}', 'last✓']);
    for (const g of got) expect(bytes.subarray(g.byteOffset!, g.byteOffset! + g.byteLength!).toString('utf8')).toBe(g.line);
  });

  it('non-contiguous offsets make positions unknown instead of wrong', () => {
    const sp = new LineSplitter();
    sp.pushRefs('abc', 0);
    const r = sp.pushRefs('def\nxyz\n', 99);
    expect(r[0]).toEqual({ line: 'abcdef' });
    expect(r[1]).toEqual({ line: 'xyz' });
  });
});

describe('activityDelta', () => {
  it('new rows, result arrival, background completion, reset', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(userPrompt('go'), toolUse('a', 'Bash', { command: 'ls' }), toolUse('b', 'Bash', { command: 'srv', run_in_background: true }))));
    const d0 = activityDelta(s, 0);
    expect(d0.rows.map(r => r.summary)).toEqual(['go', 'ls', 'srv']);
    expect(d0.total).toBe(3);
    expect(d0.rows.map(r => r.seq)).toEqual([0, 1, 2]);
    expect(activityDelta(s, d0.mark).rows).toEqual([]);

    applyOp(s, chunk(jsonl(toolResult('a', 'x\ny'))));
    const d1 = activityDelta(s, d0.mark);
    expect(d1.rows.map(r => [r.summary, r.state])).toEqual([['ls', 'ok']]);
    expect(d1.mark).toBeGreaterThan(d0.mark);

    applyOp(s, chunk(jsonl(toolResult('b', 'Command running in background with ID: bg9. Output is being written to: /tmp/o'))));
    const d2 = activityDelta(s, d1.mark);
    expect(d2.rows.map(r => [r.summary, r.state, r.result?.background])).toEqual([['srv', 'pending', 'bg9']]);

    applyOp(s, chunk(jsonl({ type: 'queue-operation', operation: 'enqueue', sessionId: SID, content: '<task-notification><tool-use-id>b</tool-use-id><status>completed</status><summary>done (exit code 0)</summary></task-notification>' })));
    const d3 = activityDelta(s, d2.mark);
    expect(d3.rows.map(r => [r.summary, r.state, r.result?.exitCode])).toEqual([['srv', 'ok', 0]]);
    expect(d3.total).toBe(3);

    const epoch = d3.epoch;
    applyOp(s, { kind: 'reset' });
    const d4 = activityDelta(s, d3.mark); // stale mark from before the reset
    expect(d4).toEqual({ rows: [], mark: 0, total: 0, epoch: epoch + 1 });
    applyOp(s, chunk(jsonl(userPrompt('again'))));
    const d5 = activityDelta(s, d3.mark); // mark > counter → treated as 0 → everything
    expect(d5.rows.map(r => r.summary)).toEqual(['again']);
    expect(d5.mark).toBe(1);
  });

  it('snapshot rows are light: preview ≤ PREVIEW_CHARS, no stdout/stderr', () => {
    const s = createState();
    const out = 'line\n'.repeat(2000);
    applyOp(s, chunk(jsonl(toolUse('a', 'Bash', { command: 'x' }), toolResult('a', out, { toolUseResult: { stdout: out, stderr: 'e' } }))));
    const r = snapshot(s).activities[0]!.result!;
    expect(r.preview.length).toBeLessThanOrEqual(PREVIEW_CHARS);
    expect(r.hasMore).toBe(true);
    expect(r.hasStderr).toBe(true);
    expect(Object.keys(r)).not.toContain('stdout');
    expect(Object.keys(r)).not.toContain('stderr');
  });

  it('commands are kept bounded at 2 KB with a flag', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(toolUse('a', 'Bash', { command: 'echo ' + 'x'.repeat(5000) }))));
    const d = locateDetail(s, `${SID}:tool:a`)!;
    expect(d.command!.length).toBe(2048);
    expect(d.commandTruncated).toBe(true);
    expect(locateDetail(s, 'nope')).toBeNull();
  });

  it('Agent/Task launch prompts are the detail command: sanitized, bounded at MAX_FIELD', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(
      toolUse('a', 'Agent', { description: 'd', prompt: 'line 1\nkey sk-ant-abcdefghijkl\nline 3' }),
      toolUse('t', 'Task', { description: 'd', prompt: 'y'.repeat(MAX_FIELD + 10) }),
    )));
    const a = locateDetail(s, `${SID}:tool:a`)!;
    expect(a.command).toMatch(/^line 1\nkey .*\nline 3$/);
    expect(a.command).not.toContain('sk-ant-abcdefghijkl');
    const t = locateDetail(s, `${SID}:tool:t`)!;
    expect(t.command!.length).toBe(MAX_FIELD);
    expect(t.commandTruncated).toBe(true);
  });
});

const DIR = path.resolve(__dirname, '../../fixtures/sessions/real-derived');

describe('detail parity on the real-derived fixture', () => {
  for (const sid of ['be631131-9b12-4115-93ca-aa30650ad52c', 'fe42a2a6-1b3b-4dd9-94ed-e517063f05c0']) {
    it(`re-read detail equals inline detail (${sid.slice(0, 8)})`, async () => {
      const files = new Map<string | null, Buffer>([[null, fs.readFileSync(path.join(DIR, `${sid}.jsonl`))]]);
      const sub = path.join(DIR, sid, 'subagents');
      const metas: SourceOp[] = [];
      for (const n of fs.readdirSync(sub).sort()) {
        const t = /^agent-(.+)\.jsonl$/.exec(n)?.[1];
        if (t) files.set(t, fs.readFileSync(path.join(sub, n)));
        const m = /^agent-(.+)\.meta\.json$/.exec(n)?.[1];
        if (m) metas.push({ kind: 'meta', file: { sessionId: sid, agentId: m }, meta: JSON.parse(fs.readFileSync(path.join(sub, n), 'utf8')) });
      }
      const live = createState();
      const mock = createState();
      for (const [agentId, buf] of files) {
        const file: FileRef = { sessionId: sid, agentId };
        // live: irregular byte slices (may split UTF-8), decoded like LiveSource does
        const { StringDecoder } = await import('node:string_decoder');
        const dec = new StringDecoder('utf8');
        let textOff = 0;
        for (let i = 0; i < buf.length; i += 4093) {
          const text = dec.write(buf.subarray(i, i + 4093));
          if (!text) continue;
          applyOp(live, { kind: 'chunk', file, chunk: text, offset: textOff });
          textOff += Buffer.byteLength(text);
        }
        applyOp(mock, { kind: 'chunk', file, chunk: buf.toString('utf8') });
      }
      for (const m of metas) { applyOp(live, m); applyOp(mock, m); }
      const read = async (f: FileRef, off: number, len: number) => files.get(f.agentId)!.subarray(off, off + len).toString('utf8');
      expect(snapshot(live)).toEqual(snapshot(mock));
      let compared = 0;
      let prompts = 0;
      for (const a of snapshot(mock).activities) {
        if (a.kind !== 'tool' || !a.result) continue;
        const loc = locateDetail(live, a.id)!;
        expect(loc.inline).toBeUndefined();
        expect(loc.source).toBeDefined();
        const viaRead = await resolveDetail(live, a.id, read);
        const inline = await resolveDetail(mock, a.id, read);
        expect(viaRead).toEqual(inline);
        if (a.tool === 'Agent') {
          expect(viaRead.command).toBeTruthy();
          prompts++;
        }
        compared++;
      }
      expect(compared).toBeGreaterThan(3);
      expect(prompts).toBeGreaterThan(0);
    });
  }

  it('detailFromLine: null for other ids / garbage', () => {
    const line = JSON.stringify(toolResult('t1', 'out', { toolUseResult: { stdout: 'out', stderr: '' } }));
    expect(detailFromLine(line, 't1')!.stdout).toBe('out');
    expect(detailFromLine(line, 't2')).toBeNull();
    expect(detailFromLine('{bad', 't1')).toBeNull();
  });
});

describe('LiveSource.readRange', () => {
  let tmp: string;
  let src: LiveSource | undefined;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-range-')); });
  afterEach(() => { src?.dispose(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('offsets survive CRLF + multibyte split across polls; detail re-read matches; errors are clear', async () => {
    const proj = path.join(tmp, 'projects', '-ws');
    fs.mkdirSync(proj, { recursive: true });
    const file = path.join(proj, `${SID}.jsonl`);
    const ops: SourceOp[] = [];
    src = new LiveSource(tmp, { sessionId: SID, mtimeMs: 0, file }, o => ops.push(...o), 60_000);
    const text = (jsonl(
      userPrompt('çalışma ✓ 日本語'),
      toolUse('t1', 'Bash', { command: 'echo 😀' }),
      toolResult('t1', 'é😀\nok', { toolUseResult: { stdout: 'é😀\nok', stderr: 'wärn' } }),
    )).replace(/\n/g, '\r\n');
    const bytes = Buffer.from(text, 'utf8');
    const cut = bytes.indexOf(Buffer.from('😀', 'utf8'), bytes.indexOf(Buffer.from('tool_result'))) + 2; // inside the emoji
    fs.writeFileSync(file, bytes.subarray(0, cut));
    await src.pollNow();
    fs.appendFileSync(file, bytes.subarray(cut));
    await src.pollNow();
    expect(ops.every(o => o.kind !== 'chunk' || typeof o.offset === 'number')).toBe(true);

    const live = createState();
    for (const o of ops) applyOp(live, o);
    const mock = createState();
    applyOp(mock, chunk(text));
    const id = `${SID}:tool:t1`;
    const a = await resolveDetail(live, id, (f, o, l) => src!.readRange(f, o, l));
    const b = await resolveDetail(mock, id, async () => { throw new Error('unused'); });
    expect(a).toEqual(b);
    expect(a.result!.stderr).toBe('wärn');

    const loc = locateDetail(live, id)!.source!;
    await expect(src.readRange(loc.file, loc.byteOffset, 5 * 1024 * 1024)).rejects.toThrow(/4 MB/);
    await expect(src.readRange({ sessionId: SID, agentId: '../x' }, 0, 10)).rejects.toThrow(/invalid agent id/);
    await expect(src.readRange({ sessionId: SID, agentId: 'gone' }, 0, 10)).rejects.toThrow(/no longer exists/);
    fs.writeFileSync(file, 'short\n');
    await expect(src.readRange(loc.file, loc.byteOffset, loc.byteLength)).rejects.toThrow(/truncated/);
  });
});

function gcFn(): (() => void) | undefined {
  const g = (globalThis as { gc?: () => void }).gc;
  if (g) return g;
  try {
    v8.setFlagsFromString('--expose-gc');
    return vm.runInNewContext('gc') as () => void;
  } catch {
    return undefined;
  }
}

describe('long-session performance', () => {
  it('20k activities with 8 KB outputs fed with offsets: heap < 150 MB, delta of 1 row < 5 ms', { timeout: 120_000 }, () => {
    const gc = gcFn();
    gc?.(); gc?.();
    const before = process.memoryUsage().heapUsed;
    const s = createState();
    const out = ('0123456789abcdef'.repeat(4) + '\n').repeat(126); // ≈ 8 KB
    const offsets = new Map<string, number>();
    const AGENTS = 50, PER = 400;
    for (let i = 0; i < PER; i++) {
      for (let a = 0; a < AGENTS; a++) {
        const agentId = `ag${a}`;
        const o = { agentId };
        const text = jsonl(
          toolUse(`t${a}_${i}`, 'Bash', { command: `make step-${i} --agent ${a}` }, o),
          toolResult(`t${a}_${i}`, out, { ...o, toolUseResult: { stdout: out, stderr: '', interrupted: false, isImage: false } }),
        );
        const off = offsets.get(agentId) ?? 0;
        applyOp(s, { kind: 'chunk', file: { sessionId: SID, agentId }, chunk: text, offset: off });
        offsets.set(agentId, off + Buffer.byteLength(text));
      }
    }
    const first = activityDelta(s, 0);
    expect(first.total).toBe(AGENTS * PER);
    gc?.(); gc?.();
    const growthMb = (process.memoryUsage().heapUsed - before) / 1024 / 1024;
    const viewMb = Buffer.byteLength(JSON.stringify(first.rows)) / 1024 / 1024;
    // eslint-disable-next-line no-console
    console.log(`heap growth ${growthMb.toFixed(1)} MB (gc ${gc ? 'yes' : 'no'}), all-rows JSON ${viewMb.toFixed(1)} MB`);
    expect(growthMb).toBeLessThan(gc ? 150 : 400);

    applyOp(s, { kind: 'chunk', file: { sessionId: SID, agentId: 'ag0' }, chunk: jsonl(toolUse('extra', 'Bash', { command: 'one more' }, { agentId: 'ag0' })), offset: offsets.get('ag0') });
    // Best of 5: one timing on a shared CI runner can spike past the bound (a GC pause);
    // the bound is about the O(changed) cost of a delta, which the fastest run shows.
    let d = activityDelta(s, first.mark);
    let ms = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      d = activityDelta(s, first.mark);
      ms = Math.min(ms, performance.now() - t0);
    }
    // eslint-disable-next-line no-console
    console.log(`delta after 1 event: ${d.rows.length} row(s) in ${ms.toFixed(2)} ms (best of 5)`);
    expect(d.rows).toHaveLength(1);
    expect(ms).toBeLessThan(5);
  });
});

describe('snapshot({ activities: false })', () => {
  it('skips rows but agents/claims/diagnostics are identical', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(
      toolResult('g1', 'ok', { toolUseResult: { stdout: '[main 1a2b3c4] early result', stderr: '' } }), // result before call
      toolUse('g1', 'Bash', { command: 'git commit -m x' }),
      toolUse('g2', 'Bash', { command: 'echo "[main 7654321] not a commit"' }),
      toolResult('g2', 'ok', { toolUseResult: { stdout: '[main 7654321] not a commit', stderr: '' } }),
      toolUse('g3', 'Bash', { command: 'git merge feature' }),
      toolResult('g3', 'ok', { toolUseResult: { stdout: '[main abcdef0] merge', stderr: '' } }),
      '{bad',
    )));
    const full = snapshot(s);
    const lite = snapshot(s, { activities: false });
    expect(lite.activities).toEqual([]);
    expect(full.activities.length).toBeGreaterThan(0);
    expect({ ...lite, activities: full.activities }).toEqual(full);
    expect(lite.claims.map(c => c.sha)).toEqual(['1a2b3c4', 'abcdef0']);
    applyOp(s, { kind: 'reset' });
    expect(snapshot(s, { activities: false }).claims).toEqual([]);
  });
});
