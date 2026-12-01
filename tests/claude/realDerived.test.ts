// Loads the sanitized real-run fixture (fixtures/sessions/real-derived, CLI 2.1.333) through the reducer.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyOp, BG_NOTE, createState, snapshot } from '../../src/claude/reducer';

const DIR = path.resolve(__dirname, '../../fixtures/sessions/real-derived');

function load(sessionId: string) {
  const s = createState();
  applyOp(s, { kind: 'chunk', file: { sessionId, agentId: null }, chunk: fs.readFileSync(path.join(DIR, `${sessionId}.jsonl`), 'utf8') });
  const sub = path.join(DIR, sessionId, 'subagents');
  for (const n of fs.readdirSync(sub).sort()) {
    const t = /^agent-(.+)\.jsonl$/.exec(n);
    if (t?.[1]) applyOp(s, { kind: 'chunk', file: { sessionId, agentId: t[1] }, chunk: fs.readFileSync(path.join(sub, n), 'utf8') });
    const m = /^agent-(.+)\.meta\.json$/.exec(n);
    if (m?.[1]) applyOp(s, { kind: 'meta', file: { sessionId, agentId: m[1] }, meta: JSON.parse(fs.readFileSync(path.join(sub, n), 'utf8')) });
  }
  return snapshot(s);
}

describe('real-derived fixture', () => {
  it('session 1: 3 parallel agents, nested depth-2, worktree commit, failed + background Bash', () => {
    const sid = 'be631131-9b12-4115-93ca-aa30650ad52c';
    const snap = load(sid);
    const k = (id: string | null) => `${sid}:${id ?? 'root'}`;
    const ag = (id: string | null) => snap.agents.find(a => a.key === k(id))!;
    expect(snap.agents).toHaveLength(5);
    expect(snap.diagnostics.malformed).toBe(0);
    for (const id of ['a3146c4ac3da65369', 'a710b3bf5c6c33ced', 'ae9661c4e4daaef53']) {
      expect(ag(id).parentKey).toBe(k(null));
      expect(ag(id).parentResolved).toBe(true);
      expect(ag(id).launched).toBe(true);
      expect(ag(id).status).toBe('completed');
    }
    expect(ag('a6281147f4e44283b').parentKey).toBe(k('ae9661c4e4daaef53'));
    expect(ag('a6281147f4e44283b').launched).toBe(true);
    expect(ag(null).status).toBe('unknown');

    const wt = ag('a3146c4ac3da65369');
    expect(wt.cwds).toContain('/mock/repo/.claude/worktrees/agent-a3146c4ac3da65369');

    expect(snap.claims.map(c => [c.sha, c.agentKey])).toEqual([['213fd96', k('a3146c4ac3da65369')]]);
    expect(snap.claims[0]!.cwd).toBe('/mock/repo/.claude/worktrees/agent-a3146c4ac3da65369');

    const tool = (id: string) => snap.activities.find(a => a.id === `${sid}:tool:${id}`)!;
    const ls = tool('toolu_01QQBC8YSX1RguAxYfcUzHaP');
    expect(ls.state).toBe('error');
    expect(ls.result!.exitCode).toBe(2);
    const echo = tool('toolu_01A3ZjcvjHgqsSpFyANz82PZ');
    expect(echo.state).toBe('ok');
    expect(echo.result!.preview).toBe('nested');
    expect(echo.result!.hasStderr).toBe(false);
    expect(echo.result!.exitCode).toBe('not-recorded');
    const bg = tool('toolu_01RVteza64H37QCRvqDbhRLf');
    expect(bg.result!.background).toBe('bta4i4uo7');
    expect(bg.state).toBe('ok');
    expect(bg.result!.exitCode).toBe(0);
    expect(bg.result!.preview).toContain(BG_NOTE);
    expect(bg.result!.hasStderr).toBe(false);
    expect(JSON.stringify(snap)).not.toContain('[redacted]'); // thinking skipped
  });

  it('session 2: invalid subagent_type is a failed delegation activity, not an agent', () => {
    const sid = 'fe42a2a6-1b3b-4dd9-94ed-e517063f05c0';
    const snap = load(sid);
    expect(snap.agents.map(a => a.agentId).sort()).toEqual(['a71ed18c731c4ef6a', null].sort());
    const bad = snap.activities.find(a => a.id === `${sid}:tool:toolu_011qVtfhUzLpVqkQtNK8FhY2`)!;
    expect(bad.category).toBe('agent');
    expect(bad.state).toBe('error');
    expect(bad.result!.exitCode).toBe('not-recorded');
    const clean = snap.agents.find(a => a.agentId === 'a71ed18c731c4ef6a')!;
    expect(clean.status).toBe('completed');
    expect(clean.parentKey).toBe(`${sid}:root`);
  });
});
