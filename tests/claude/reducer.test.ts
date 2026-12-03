import { beforeEach, describe, expect, it } from 'vitest';
import { applyOp, createState, latestByAgent, locateDetail, resolveDetail, snapshot, MAX_FIELD } from '../../src/claude/reducer';
import { PREVIEW_CHARS } from '../../src/shared/types';
import type { SourceOp } from '../../src/monitor/contracts';
import { assistantText, chunk, CWD, jsonl, meta, resetIds, SID, toolResult, toolUse, userPrompt } from './fixtures';

function run(...ops: SourceOp[]) {
  const s = createState();
  for (const op of ops) applyOp(s, op);
  return { s, snap: snapshot(s) };
}
const agent = (snap: ReturnType<typeof snapshot>, id: string | null) =>
  snap.agents.find(a => a.key === `${SID}:${id ?? 'root'}`)!;

beforeEach(resetIds);

describe('reducer: agent tree', () => {
  it('root + 3 parallel subagents with completed / unknown status', () => {
    const lead = jsonl(
      userPrompt('do three things'),
      toolUse('tu_a', 'Agent', { description: 'A job', prompt: 'p', subagent_type: 'general-purpose' }),
      toolUse('tu_b', 'Agent', { description: 'B job', prompt: 'p' }),
      toolUse('tu_c', 'Task', { description: 'C job', prompt: 'p' }),
      toolResult('tu_a', [{ type: 'text', text: 'A done' }], { toolUseResult: { agentId: 'aaa', status: 'completed' } }),
      toolResult('tu_b', 'launched', { toolUseResult: { agentId: 'bbb', status: 'async_launched', isAsync: true } }),
    );
    const { snap } = run(
      chunk(lead),
      chunk(jsonl(userPrompt('A task', { agentId: 'aaa' })), 'aaa'),
      chunk(jsonl(userPrompt('B task', { agentId: 'bbb' })), 'bbb'),
      chunk(jsonl(userPrompt('C task', { agentId: 'ccc' })), 'ccc'),
      meta('aaa', { agentType: 'general-purpose', description: 'A job', toolUseId: 'tu_a', spawnDepth: 1 }),
      meta('bbb', { agentType: 'Explore', description: 'B job', toolUseId: 'tu_b', spawnDepth: 1 }),
      meta('ccc', { agentType: 'Plan', description: 'C job', toolUseId: 'tu_c', spawnDepth: 1, finished: true, model: 'm1' }),
    );
    expect(snap.agents).toHaveLength(4);
    const root = agent(snap, null);
    expect(root.status).toBe('unknown');
    expect(root.statusEvidence).toBe('lead transcript has no lifecycle record');
    expect(root.parentKey).toBeNull();
    for (const id of ['aaa', 'bbb', 'ccc']) {
      const a = agent(snap, id);
      expect(a.parentKey).toBe(root.key);
      expect(a.parentResolved).toBe(true);
      expect(a.launched).toBe(true);
    }
    expect(agent(snap, 'aaa').status).toBe('completed');
    expect(agent(snap, 'aaa').statusEvidence).toMatch(/completed/);
    expect(agent(snap, 'bbb').status).toBe('unknown');
    expect(agent(snap, 'bbb').statusEvidence).toMatch(/async_launched/);
    expect(agent(snap, 'ccc').status).toBe('completed');
    expect(agent(snap, 'ccc').statusEvidence).toBe('meta.finished = true');
    expect(agent(snap, 'ccc').model).toBe('m1');
    expect(agent(snap, 'ccc').agentType).toBe('Plan');
    expect(root.toolCount).toBe(3);
    expect(snap.activities.filter(a => a.category === 'agent').map(a => a.summary)).toEqual(['A job', 'B job', 'C job']);
  });

  it('nested depth-2 parent resolved via another subagent transcript (meta before transcript)', () => {
    const { snap } = run(
      meta('kid', { agentType: 'x', toolUseId: 'tu_nested', spawnDepth: 2 }),
      meta('mid', { agentType: 'x', toolUseId: 'tu_mid', spawnDepth: 1 }),
      chunk(jsonl(toolUse('tu_mid', 'Agent', { description: 'mid' }))),
      chunk(jsonl(userPrompt('mid task', { agentId: 'mid' }), toolUse('tu_nested', 'Agent', { description: 'nested' }, { agentId: 'mid' })), 'mid'),
      chunk(jsonl(userPrompt('kid task', { agentId: 'kid' })), 'kid'),
    );
    expect(agent(snap, 'kid').parentKey).toBe(`${SID}:mid`);
    expect(agent(snap, 'kid').parentResolved).toBe(true);
    expect(agent(snap, 'mid').parentKey).toBe(`${SID}:root`);
  });

  it('unresolved parent is not attached to root', () => {
    const { snap } = run(
      chunk(jsonl(userPrompt('hi'))),
      meta('orphan', { agentType: 'x', toolUseId: 'tu_missing' }),
      chunk(jsonl(userPrompt('t', { agentId: 'orphan' })), 'orphan'),
    );
    const o = agent(snap, 'orphan');
    expect(o.parentKey).toBeNull();
    expect(o.parentResolved).toBe(false);
    expect(o.launched).toBe(false);
    expect(o.status).toBe('unknown');
    expect(o.statusEvidence).toMatch(/not found/);
  });

  it('links via Agent toolUseResult.agentId when meta is missing', () => {
    const { snap } = run(
      chunk(jsonl(toolUse('tu_x', 'Agent', { description: 'x' }), toolResult('tu_x', 'ok', { toolUseResult: { agentId: 'zzz', status: 'completed' } }))),
      chunk(jsonl(userPrompt('t', { agentId: 'zzz' })), 'zzz'),
    );
    const z = agent(snap, 'zzz');
    expect(z.parentKey).toBe(`${SID}:root`);
    expect(z.status).toBe('completed');
    expect(z.description).toBe('x');
  });

  it('failed and cancelled from explicit evidence only', () => {
    const { snap } = run(
      chunk(jsonl(
        toolUse('tu_f', 'Agent', { description: 'f' }),
        toolUse('tu_c', 'Agent', { description: 'c' }),
        toolResult('tu_f', 'boom', { isError: true }),
        toolResult('tu_c', 'stopped', { isError: true, toolUseResult: { interrupted: true } }),
      )),
      meta('ff', { toolUseId: 'tu_f' }),
      meta('cc', { toolUseId: 'tu_c' }),
    );
    expect(agent(snap, 'ff').status).toBe('failed');
    expect(agent(snap, 'ff').statusEvidence).toMatch(/is_error/);
    expect(agent(snap, 'cc').status).toBe('cancelled');
    expect(agent(snap, 'cc').statusEvidence).toMatch(/interrupted/);
    expect(agent(snap, null).errorCount).toBe(1);
  });
});

describe('reducer: activities', () => {
  it('pairs call/result incl. result-before-call and parallel calls', () => {
    const { s, snap } = run(
      chunk(jsonl(
        toolResult('tu_2', 'second out', { ts: '2026-12-01T10:00:05.000Z' }),
        toolUse('tu_1', 'Bash', { command: 'ls -la\necho more' }, { ts: '2026-12-01T10:00:01.000Z' }),
        toolUse('tu_2', 'Read', { file_path: '/work/repo/a.ts' }, { ts: '2026-12-01T10:00:02.000Z' }),
        toolUse('tu_3', 'Grep', { pattern: 'foo', path: '.' }, { ts: '2026-12-01T10:00:03.000Z' }),
        toolResult('tu_1', 'x', { ts: '2026-12-01T10:00:04.000Z', toolUseResult: { stdout: 'file1\nfile2', stderr: 'warn', interrupted: false, isImage: false } }),
      )),
    );
    const tools = snap.activities.filter(a => a.kind === 'tool');
    expect(tools.map(t => t.tool)).toEqual(['Bash', 'Read', 'Grep']);
    const [bash, read, grep] = tools;
    expect(bash!.summary).toBe('ls -la');
    expect(bash!.category).toBe('shell');
    expect(bash!.state).toBe('ok');
    expect(bash!.result!.preview).toBe('file1\nfile2');
    expect(bash!.result!.hasStderr).toBe(true);
    expect(bash!.result!.hasMore).toBe(true);
    const d = locateDetail(s, bash!.id)!;
    expect(d.command).toBe('ls -la\necho more');
    expect(d.inline!.stdout).toBe('file1\nfile2');
    expect(d.inline!.stderr).toBe('warn');
    expect(bash!.result!.exitCode).toBe('not-recorded');
    expect(bash!.resultTs).toBe('2026-12-01T10:00:04.000Z');
    expect(bash!.cwd).toBe(CWD);
    expect(read!.summary).toBe('/work/repo/a.ts');
    expect(read!.state).toBe('ok');
    expect(read!.result!.preview).toBe('second out');
    expect(grep!.state).toBe('pending');
    expect(grep!.category).toBe('search');
    expect(grep!.summary).toContain('"pattern":"foo"');
  });

  it('error, interrupted and background results', () => {
    const { snap } = run(chunk(jsonl(
      toolUse('e', 'Edit', { file_path: '/a' }),
      toolResult('e', [{ type: 'text', text: 'no match' }], { isError: true }),
      toolUse('i', 'Bash', { command: 'sleep 99' }),
      toolResult('i', 'interrupted', { isError: true, toolUseResult: { stdout: '', stderr: '', interrupted: true } }),
      toolUse('b', 'Bash', { command: 'server', run_in_background: true }),
      toolResult('b', 'started', { toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg1' } }),
      toolUse('m', 'mcp__srv__do', { q: 1 }),
      toolUse('w', 'WebFetch', { url: 'https://x' }),
    )));
    const by = (id: string) => snap.activities.find(a => a.id === `${SID}:tool:${id}`)!;
    expect(by('e').state).toBe('error');
    expect(by('e').category).toBe('edit');
    expect(by('e').result!.preview).toBe('no match');
    expect(by('i').state).toBe('interrupted');
    expect(by('i').result!.interrupted).toBe(true);
    expect(by('b').result!.background).toBe('bg1');
    expect(by('m').category).toBe('mcp');
    expect(by('w').category).toBe('web');
    expect(agent(snap, null).errorCount).toBe(1);
    expect(agent(snap, null).toolCount).toBe(5);
  });

  it('messages: assistant text, user prompts; skips thinking and isMeta', () => {
    const long = 'y'.repeat(1000);
    const { snap } = run(chunk(jsonl(
      userPrompt('please do X'),
      userPrompt('<system-reminder>meta</system-reminder>', { isMeta: true }),
      assistantText(long),
    )));
    const msgs = snap.activities.filter(a => a.kind === 'message');
    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.role).toBe('user');
    expect(msgs[0]!.summary).toBe('please do X');
    expect(msgs[1]!.role).toBe('assistant');
    expect(msgs[1]!.summary.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(snap)).not.toContain('secret thoughts');
  });

  it('sorts by timestamp then arrival; ts never invented', () => {
    const { snap } = run(chunk(jsonl(
      assistantText('late', { ts: '2026-12-01T12:00:00.000Z' }),
      assistantText('early', { ts: '2026-12-01T09:00:00.000Z' }),
      assistantText('same-1', { ts: '2026-12-01T10:00:00.000Z' }),
      assistantText('same-2', { ts: '2026-12-01T10:00:00.000Z' }),
    )));
    expect(snap.activities.map(a => a.summary)).toEqual(['early', 'same-1', 'same-2', 'late']);
    const { snap: s2 } = run(chunk(jsonl({ type: 'user', uuid: 'q', message: { role: 'user', content: 'no ts' } })));
    expect(s2.activities[0]!.ts).toBeUndefined();
  });

  it('tracks distinct cwds and first/last ts', () => {
    const { snap } = run(chunk(jsonl(
      userPrompt('a', { cwd: '/w/one', ts: '2026-12-01T10:00:00.000Z' }),
      userPrompt('b', { cwd: '/w/two', ts: '2026-12-01T11:00:00.000Z' }),
      userPrompt('c', { cwd: '/w/one', ts: '2026-12-01T10:30:00.000Z' }),
    )));
    const r = agent(snap, null);
    expect(r.cwds).toEqual(['/w/one', '/w/two']);
    expect(r.firstTs).toBe('2026-12-01T10:00:00.000Z');
    expect(r.lastTs).toBe('2026-12-01T11:00:00.000Z');
  });
});

describe('reducer: robustness', () => {
  it('dedupes by uuid per file, counts malformed / unknown types, never throws', () => {
    const rec = userPrompt('once', { uuid: 'dup' });
    const s = createState();
    applyOp(s, chunk(jsonl(rec, rec, '{not json', '[1,2]', 'null', { type: 'attachment', uuid: 'att' }, { type: 'ai-title', aiTitle: 't', sessionId: SID })));
    applyOp(s, chunk(jsonl(rec)));
    applyOp(s, chunk(jsonl(rec), 'sub')); // same uuid in another file is not a duplicate
    applyOp(s, { kind: 'meta', file: { sessionId: SID, agentId: 'sub' }, meta: 'garbage' });
    const snap = snapshot(s);
    expect(snap.diagnostics.duplicates).toBe(2);
    expect(snap.diagnostics.malformed).toBe(3);
    expect(snap.diagnostics.ignoredTypes).toEqual({ attachment: 1, 'ai-title': 1 });
    expect(snap.activities.filter(a => a.summary === 'once')).toHaveLength(2);
  });

  it('handles chunks split mid-line and CRLF', () => {
    const text = jsonl(userPrompt('hello'), userPrompt('world')).replace(/\n/g, '\r\n');
    const s = createState();
    for (let i = 0; i < text.length; i += 7) applyOp(s, chunk(text.slice(i, i + 7)));
    expect(snapshot(s).activities.map(a => a.summary)).toEqual(['hello', 'world']);
    expect(snapshot(s).diagnostics.malformed).toBe(0);
  });

  it('reset clears everything', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(userPrompt('a'), '{bad')));
    applyOp(s, { kind: 'reset' });
    const snap = snapshot(s);
    expect(snap.agents).toHaveLength(0);
    expect(snap.activities).toHaveLength(0);
    expect(snap.diagnostics).toEqual({ records: 0, malformed: 0, ignoredTypes: {}, duplicates: 0 });
  });

  it('truncates large fields to 64 KiB and sanitizes previews/stdout/summaries', () => {
    const big = 'z'.repeat(MAX_FIELD + 5000);
    const { s, snap } = run(chunk(jsonl(
      toolUse('t', 'Bash', { command: 'echo \x1b[31mhi\x1b[0m sk-ant-api03-ABCDEFGHIJKLMNOP' }),
      toolResult('t', big, { toolUseResult: { stdout: 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 \x1b[1mbold\x1b[0m', stderr: '' } }),
    )));
    const t = snap.activities[0]!;
    expect(t.summary).toBe('echo hi ‹masked›');
    expect(t.result!.truncated).toBe(true);
    expect(t.result!.preview).toBe('‹masked› bold'); // light preview comes from stdout
    expect(t.result!.hasMore).toBe(true);
    const full = locateDetail(s, t.id)!.inline!;
    expect(full.preview.length).toBe(MAX_FIELD);
    expect(full.truncated).toBe(true);
    expect(full.stdout).toBe('‹masked› bold');
  });

  it('handles 10k events quickly', () => {
    const recs: unknown[] = [];
    for (let i = 0; i < 5000; i++) {
      recs.push(toolUse(`t${i}`, 'Bash', { command: `echo ${i}` }));
      recs.push(toolResult(`t${i}`, `${i}`, { toolUseResult: { stdout: `${i}`, stderr: '' } }));
    }
    const text = jsonl(...recs);
    const start = performance.now();
    const s = createState();
    for (let i = 0; i < text.length; i += 4096) applyOp(s, chunk(text.slice(i, i + 4096)));
    const snap = snapshot(s);
    const ms = performance.now() - start;
    expect(snap.activities).toHaveLength(5000);
    expect(snap.activities.every(a => a.state === 'ok')).toBe(true);
    expect(ms).toBeLessThan(3000);
  });
});

describe('reducer: commit claims', () => {
  it('extracts commit claims from git commit stdout', () => {
    const { snap } = run(
      chunk(jsonl(toolUse('tu_s', 'Agent', { description: 'sub' }))),
      meta('sub', { toolUseId: 'tu_s' }),
      chunk(jsonl(
        toolUse('g1', 'Bash', { command: 'git add -A && git commit -m "feat: x"' }, { agentId: 'sub', cwd: '/work/repo/.wt/a' }),
        toolResult('g1', 'ok', { agentId: 'sub', toolUseResult: { stdout: '[feature/a 1a2b3c4] feat: x\n 1 file changed', stderr: '' } }),
        toolUse('g2', 'Bash', { command: 'git commit --allow-empty -m init' }, { agentId: 'sub' }),
        toolResult('g2', 'ok', { agentId: 'sub', toolUseResult: { stdout: '[main (root-commit) abcdef0123456789abcdef0123456789abcdef01] init', stderr: '' } }),
        toolUse('g3', 'Bash', { command: 'echo "[main 1234567] fake"' }, { agentId: 'sub' }),
        toolResult('g3', 'ok', { agentId: 'sub', toolUseResult: { stdout: '[main 1234567] fake', stderr: '' } }),
      ), 'sub'),
    );
    expect(snap.claims.map(c => [c.sha, c.activityId, c.agentKey])).toEqual([
      ['1a2b3c4', `${SID}:tool:g1`, `${SID}:sub`],
      ['abcdef0123456789abcdef0123456789abcdef01', `${SID}:tool:g2`, `${SID}:sub`],
    ]);
    expect(snap.claims[0]!.cwd).toBe('/work/repo/.wt/a');
    expect(snap.claims[0]!.evidence).toContain('[feature/a 1a2b3c4]');
  });

  it('quiet commit chained with && to rev-parse HEAD / log -1: the printed sha is the claim', () => {
    const full = 'f'.repeat(8) + '0123456789abcdef0123456789abcdef';
    const { snap } = run(chunk(jsonl(
      toolUse('q1', 'Bash', { command: 'git add n.md && git commit -q -m "docs: n\n\nbody" && git log --oneline -1' }),
      toolResult('q1', 'ok', { toolUseResult: { stdout: '1a2b3c4 docs: n', stderr: '' } }),
      toolUse('q2', 'Bash', { command: 'git commit -q -m b && git rev-parse HEAD && git log --oneline -1' }),
      toolResult('q2', `${full}\n${full.slice(0, 7)} b`),
      toolUse('n1', 'Bash', { command: 'git commit -q -m c; git log --oneline -1' }),
      toolResult('n1', 'ok', { toolUseResult: { stdout: '2b3c4d5 c', stderr: '' } }),
      toolUse('n2', 'Bash', { command: 'git commit -q -m d && git log --oneline -5' }),
      toolResult('n2', 'ok', { toolUseResult: { stdout: '3c4d5e6 d\n2b3c4d5 c', stderr: '' } }),
      toolUse('n3', 'Bash', { command: 'git log --oneline -1' }),
      toolResult('n3', 'ok', { toolUseResult: { stdout: '3c4d5e6 d', stderr: '' } }),
      toolUse('n4', 'Bash', { command: 'git commit -q -m e && git rev-parse HEAD' }),
      toolResult('n4', full, { isError: true }),
    )));
    expect(snap.claims.map(c => [c.sha, c.activityId])).toEqual([
      ['1a2b3c4', `${SID}:tool:q1`],
      [full, `${SID}:tool:q2`],
    ]);
  });
});

describe('reducer: CLI 2.1.333 shapes', () => {
  it('string toolUseResult → exit code; absent toolUseResult → preview only', () => {
    const { snap } = run(chunk(jsonl(
      toolUse('f', 'Bash', { command: 'false' }, { agentId: 's' }),
      toolResult('f', 'Exit code 7\nboom', { agentId: 's', isError: true, toolUseResult: 'Error: Exit code 7\nboom' }),
      toolUse('o', 'Bash', { command: 'echo hi' }, { agentId: 's' }),
      toolResult('o', 'hi', { agentId: 's' }),
      toolUse('x', 'Bash', { command: 'weird' }, { agentId: 's' }),
      toolResult('x', 'nope', { agentId: 's', isError: true, toolUseResult: 'Error: something else' }),
    ), 's'));
    const by = (id: string) => snap.activities.find(a => a.id === `${SID}:tool:${id}`)!;
    expect(by('f').result!.exitCode).toBe(7);
    expect(by('f').state).toBe('error');
    expect(by('o').state).toBe('ok');
    expect(by('o').result!.hasStderr).toBe(false);
    expect(by('o').result!.preview).toBe('hi');
    expect(by('x').result!.exitCode).toBe('not-recorded');
  });

  it('meta.parentAgentId resolves parent before the nested tool_use is loaded', () => {
    const { snap } = run(meta('kid', { toolUseId: 'tu_later', parentAgentId: 'mid', spawnDepth: 2, worktreePath: '/w/.claude/worktrees/agent-kid' }));
    const kid = agent(snap, 'kid');
    expect(kid.parentKey).toBe(`${SID}:mid`);
    expect(kid.parentResolved).toBe(true);
    expect(kid.launched).toBe(false);
    expect(kid.cwds).toEqual(['/w/.claude/worktrees/agent-kid']);
  });

  it('background Bash: pending until task-notification, exit code from summary, no invented stdout', () => {
    const note = (status: string, code: number) =>
      `<task-notification>\n<task-id>bt1</task-id>\n<tool-use-id>bg</tool-use-id>\n<output-file>/tmp/x.output</output-file>\n<status>${status}</status>\n<summary>Background command "s" completed (exit code ${code})</summary>\n</task-notification>`;
    const s = createState();
    applyOp(s, chunk(jsonl(
      toolUse('bg', 'Bash', { command: 'sleep 3', run_in_background: true }, { agentId: 's' }),
      toolResult('bg', 'Command running in background with ID: bt1. Output is being written to: /tmp/x.output. If it exits…', { agentId: 's' }),
    ), 's'));
    let t = snapshot(s).activities[0]!;
    expect(t.state).toBe('pending');
    expect(t.result!.background).toBe('bt1');
    applyOp(s, chunk(jsonl({ type: 'attachment', uuid: 'att1', attachment: { type: 'queued_command', prompt: note('completed', 3) } }), 's'));
    applyOp(s, chunk(jsonl({ type: 'queue-operation', operation: 'enqueue', sessionId: SID, content: note('completed', 3) })));
    const snap = snapshot(s);
    t = snap.activities[0]!;
    expect(t.state).toBe('error');
    expect(t.result!.exitCode).toBe(3);
    expect(t.result!.preview).toContain('Output only in background output file (not read)');
    expect(t.result!.preview.length).toBeLessThanOrEqual(PREVIEW_CHARS);
    const full = locateDetail(s, t.id)!.inline!;
    expect(full.stdout).toBeUndefined();
    expect(full.exitCode).toBe(3);
    expect(full.preview).toContain('Output only in background output file (not read)');
    expect(agent(snap, 's').errorCount).toBe(1);
    expect(snap.diagnostics.ignoredTypes).toEqual({});
  });

  it('notification arriving before the tool call is applied later', () => {
    const { snap } = run(
      chunk(jsonl({ type: 'queue-operation', operation: 'enqueue', sessionId: SID, content: '<task-notification><tool-use-id>bg2</tool-use-id><status>completed</status><summary>done (exit code 0)</summary></task-notification>' })),
      chunk(jsonl(toolUse('bg2', 'Bash', { command: 'x', run_in_background: true }), toolResult('bg2', 'started', { toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b2' } }))),
    );
    const t = snap.activities.find(a => a.kind === 'tool')!;
    expect(t.state).toBe('ok');
    expect(t.result!.exitCode).toBe(0);
  });
});

describe('reducer: hand-back / message tool summaries', () => {
  it('SubagentHandback and SendMessage get a readable summary and category agent', () => {
    const { snap } = run(chunk(jsonl(
      toolUse('h', 'SubagentHandback', { message: '\n\nAll done: \x1b[31m3 files\x1b[0m changed sk-ant-api03-ABCDEFGHIJKLMNOP\nmore' }),
      toolUse('m', 'SendMessage', { to: 'agent-x', summary: 'Ping', message: 'details' }),
      toolUse('m2', 'SendMessage', { to: 'agent-x', summary: 'only summary' }),
    )));
    const [h, m, m2] = snap.activities;
    expect(h!.summary).toBe('All done: 3 files changed ‹masked›');
    expect(h!.category).toBe('agent');
    expect(m!.summary).toBe('details');
    expect(m!.category).toBe('agent');
    expect(m2!.summary).toBe('only summary');
  });
});

describe('reducer: latest activity per agent', () => {
  it('newest tool call per agent wins over later messages; agents without tools get their newest message', () => {
    const s = createState();
    applyOp(s, chunk(jsonl(
      userPrompt('go'),
      toolUse('t1', 'Bash', { command: 'npm test' }),
      toolUse('t2', 'Read', { file_path: `${CWD}/a.ts` }),
      assistantText('done'),
    )));
    applyOp(s, chunk(jsonl(assistantText('sub says hi', { agentId: 'sub1' })), 'sub1'));
    const latest = latestByAgent(s);
    expect(latest.get(`${SID}:root`)).toMatchObject({ kind: 'tool', tool: 'Read' });
    expect(latest.get(`${SID}:sub1`)).toMatchObject({ kind: 'message', summary: 'sub says hi' });
  });
});

describe('reducer: huge base64 lines', () => {
  const b64 = (n: number) => 'iVBORw0KGgoAAAANSUhEUgAA/+9='.repeat(Math.ceil(n / 27)).slice(0, n);
  const session = (n: number) => {
    resetIds();
    const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(n) } };
    return jsonl(
      toolUse('m1', 'mcp__shot__take', { data: b64(n), name: 'x' }),
      toolResult('m1', [{ type: 'text', text: 'shot "taken"' }, img]),
      toolUse('r1', 'Read', { file_path: '/work/repo/a.png' }),
      toolResult('r1', [img], { toolUseResult: { type: 'image', file: { base64: b64(n), type: 'image/png', originalSize: n } } }),
      { ...userPrompt('look'), message: { role: 'user', content: [{ type: 'text', text: 'see this' }, img] } },
    );
  };

  it('a session with multi-MB images reduces exactly like one with small images', async () => {
    const small = session(5000);
    const big = session(1_500_000);
    expect(small.length).toBeLessThan(64 * 1024 * 2);
    const a = run(chunk(small));
    const b = run(chunk(big));
    expect(b.snap).toEqual(a.snap);
    expect(b.snap.activities.find(x => x.tool === 'mcp__shot__take')!.summary).toContain(b64(120));
    for (const act of a.snap.activities) expect(locateDetail(b.s, act.id)).toEqual(locateDetail(a.s, act.id));

    // live (byte offsets): the detail re-read parses the full line and matches the inline result
    const live = createState();
    applyOp(live, { kind: 'chunk', file: { sessionId: SID, agentId: null }, chunk: big, offset: 0 });
    const buf = Buffer.from(big, 'utf8');
    const read = async (_f: unknown, off: number, len: number) => buf.subarray(off, off + len).toString('utf8');
    for (const id of [`${SID}:tool:m1`, `${SID}:tool:r1`]) {
      expect(await resolveDetail(live, id, read)).toEqual(await resolveDetail(b.s, id, read));
    }
  });
});
