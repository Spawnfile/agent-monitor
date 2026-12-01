// Regression (live smoke test, CLI 2.1.333): worktree subagents must never pick up the lead's / main-worktree cwd,
// whatever the file growth order. Synthetic copy of the observed shape: every subagent record carries the worktree
// cwd from record 0, `gitBranch` stays stale "main", meta.json (with worktreePath) may arrive after the first lines,
// the nested agent's meta has `inheritedWorktreePath` but no `worktreePath`.
import { describe, expect, it } from 'vitest';
import { applyOp, createState, snapshot } from '../../src/claude/reducer';
import type { SourceOp } from '../../src/monitor/contracts';

const SID = 'c0000000-0000-4000-8000-000000000001';
const REPO = '/mock/live/demo-repo';
const wt = (id: string) => `${REPO}/.claude/worktrees/agent-${id}`;
let n = 0;
let t = Date.parse('2026-12-01T10:18:19.000Z');

function rec(type: string, cwd: string, extra: Record<string, unknown>, agentId?: string): string {
  t += 37;
  const r: Record<string, unknown> = {
    parentUuid: null, isSidechain: !!agentId, type, uuid: `u-${++n}`, timestamp: new Date(t).toISOString(),
    sessionId: SID, cwd, gitBranch: 'main', version: '2.1.333', ...extra,
  };
  if (agentId) r.agentId = agentId;
  return JSON.stringify(r) + '\n';
}
const user = (cwd: string, text: string, a?: string) => rec('user', cwd, { message: { role: 'user', content: text } }, a);
const att = (cwd: string, a?: string) => rec('attachment', cwd, { attachment: { type: 'date', date: '2026-12-01' } }, a);
const use = (cwd: string, id: string, name: string, input: unknown, a?: string) =>
  rec('assistant', cwd, { message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }, a);
const res = (cwd: string, id: string, text: string, a?: string) =>
  rec('user', cwd, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }, a);

/** Splits text into irregular byte-ish slices so lines straddle chunk boundaries. */
function slices(text: string, sizes: number[]): string[] {
  const out: string[] = [];
  let i = 0, k = 0;
  while (i < text.length) {
    const sz = sizes[k++ % sizes.length]!;
    out.push(text.slice(i, i + sz));
    i += sz;
  }
  return out;
}

describe('worktree subagent cwd under live file growth', () => {
  it('agent cwds come only from own records + meta.worktreePath at every intermediate step', () => {
    const A = 'a4cffdc7db654a0a8', B = 'a9ec5d3beadf678b4', NEST = 'af1a92bbad1b32fb0';
    const main =
      user(REPO, 'launch two worktree agents') +
      use(REPO, 'tu_A', 'Agent', { description: 'A', isolation: 'worktree', prompt: 'p' }) +
      use(REPO, 'tu_B', 'Agent', { description: 'B', isolation: 'worktree', prompt: 'p' });
    const mainTail = res(REPO, 'tu_A', 'done A') + res(REPO, 'tu_B', 'done B');
    const fileA =
      user(wt(A), 'task A', A) + att(wt(A), A) + att(wt(A), A) +
      use(wt(A), 'a1', 'Bash', { command: 'git commit -m x' }, A) + res(wt(A), 'a1', `[worktree-agent-${A} 1234567] x`, A) +
      use(wt(A), 'a2', 'SubagentHandback', { message: 'Done.\n\nCommitted.' }, A) + res(wt(A), 'a2', 'ok', A);
    const fileB =
      user(wt(B), 'task B', B) + att(wt(B), B) +
      use(wt(B), 'tu_N', 'Agent', { description: 'nested', prompt: 'p' }, B) + res(wt(B), 'tu_N', 'done N', B);
    const fileN = user(wt(B), 'nested task', NEST) + use(wt(B), 'n1', 'Bash', { command: 'echo hi' }, NEST) + res(wt(B), 'n1', 'hi', NEST);

    const ch = (agentId: string | null, chunk: string): SourceOp => ({ kind: 'chunk', file: { sessionId: SID, agentId }, chunk });
    const meta = (agentId: string, m: Record<string, unknown>): SourceOp => ({ kind: 'meta', file: { sessionId: SID, agentId }, meta: m });
    const sA = slices(fileA, [97, 13, 401, 7, 260]);
    const sB = slices(fileB, [55, 333, 21]);
    const sN = slices(fileN, [150, 41]);

    // Observed growth order: lead's Agent calls → subagent files start (partial lines) → meta later → nested → results.
    const ops: SourceOp[] = [ch(null, main)];
    const longest = Math.max(sA.length, sB.length);
    for (let i = 0; i < longest; i++) {
      if (sA[i] !== undefined) ops.push(ch(A, sA[i]!));
      if (sB[i] !== undefined) ops.push(ch(B, sB[i]!));
      if (i === 3) ops.push(meta(A, { agentType: 'general-purpose', toolUseId: 'tu_A', worktreePath: wt(A), spawnedWithWorktree: true, worktreeBranch: `worktree-agent-${A}`, spawnDepth: 1 }));
      if (i === 4) for (const s of sN) ops.push(ch(NEST, s));
      if (i === 5) ops.push(meta(NEST, { agentType: 'general-purpose', toolUseId: 'tu_N', parentAgentId: B, inheritedWorktreePath: wt(B), spawnedWithWorktree: true, spawnDepth: 2 }));
    }
    ops.push(meta(B, { agentType: 'general-purpose', toolUseId: 'tu_B', worktreePath: wt(B), spawnedWithWorktree: true, spawnDepth: 1 }));
    ops.push(ch(null, mainTail));
    ops.push(meta(A, { agentType: 'general-purpose', toolUseId: 'tu_A', worktreePath: wt(A), spawnedWithWorktree: true, spawnDepth: 1, finished: true }));

    const allowed: Record<string, string[]> = { root: [REPO], [A]: [wt(A)], [B]: [wt(B)], [NEST]: [wt(B)] };
    const s = createState();
    for (const op of ops) {
      applyOp(s, op);
      for (const a of snapshot(s).agents) {
        const id = a.agentId ?? 'root';
        for (const c of a.cwds) expect(allowed[id], `${id} got cwd ${c}`).toContain(c);
        if (a.agentId) expect(a.cwds).not.toContain(REPO);
      }
    }
    const snap = snapshot(s);
    const by = (id: string | null) => snap.agents.find(a => a.agentId === id)!;
    expect(by(A).cwds).toEqual([wt(A)]);
    expect(by(B).cwds).toEqual([wt(B)]);
    expect(by(NEST).cwds).toEqual([wt(B)]);
    expect(by(NEST).parentKey).toBe(`${SID}:${B}`);
    expect(by(null).cwds).toEqual([REPO]);
    expect(snap.claims).toEqual([expect.objectContaining({ sha: '1234567', agentKey: `${SID}:${A}`, cwd: wt(A) })]);
    // Readable SubagentHandback summary, never raw JSON.
    const hb = snap.activities.find(a => a.tool === 'SubagentHandback')!;
    expect(hb.summary).toBe('Done.');
    expect(hb.category).toBe('agent');
  });

  it('a subagent with only a partial first line has no cwd (not the parent cwd)', () => {
    const s = createState();
    applyOp(s, { kind: 'chunk', file: { sessionId: SID, agentId: null }, chunk: user(REPO, 'x') });
    const line = user(wt('p'), 'task', 'p');
    applyOp(s, { kind: 'chunk', file: { sessionId: SID, agentId: 'p' }, chunk: line.slice(0, 40) });
    expect(snapshot(s).agents.find(a => a.agentId === 'p')!.cwds).toEqual([]);
    applyOp(s, { kind: 'chunk', file: { sessionId: SID, agentId: 'p' }, chunk: line.slice(40) });
    expect(snapshot(s).agents.find(a => a.agentId === 'p')!.cwds).toEqual([wt('p')]);
  });
});
