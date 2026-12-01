import { describe, it, expect } from 'vitest';
import { scenarios, getScenario, FAKE_SECRET, type MockScenario } from '../../src/mock/scenarios';
import type { SourceOp } from '../../src/monitor/contracts';

type Rec = Record<string, unknown>;
const HEX40 = /^[0-9a-f]{40}$/;
const fileKey = (f: { sessionId: string; agentId: string | null }) => `${f.sessionId}/${f.agentId ?? 'root'}`;

function allOps(s: MockScenario): SourceOp[] {
  return s.events.flatMap((e) => e.ops);
}

/** Concatenate chunks per file, split on \n, strip \r, parse. */
function parseFiles(s: MockScenario): { records: Map<string, Rec[]>; malformed: string[]; texts: Map<string, string> } {
  const texts = new Map<string, string>();
  for (const op of allOps(s)) {
    if (op.kind !== 'chunk') continue;
    const k = fileKey(op.file);
    texts.set(k, (texts.get(k) ?? '') + op.chunk);
  }
  const records = new Map<string, Rec[]>();
  const malformed: string[] = [];
  for (const [k, text] of texts) {
    const lines = text.split('\n');
    expect(lines[lines.length - 1], `${s.id}:${k} ends with a complete line`).toBe('');
    const recs: Rec[] = [];
    for (const raw of lines.slice(0, -1)) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      try {
        const v: unknown = JSON.parse(line);
        if (v && typeof v === 'object' && !Array.isArray(v)) recs.push(v as Rec);
      } catch {
        malformed.push(line);
      }
    }
    records.set(k, recs);
  }
  return { records, malformed, texts };
}

function blocks(rec: Rec): Rec[] {
  const m = rec.message as { content?: unknown } | undefined;
  return Array.isArray(m?.content) ? (m.content as Rec[]) : [];
}

function metas(s: MockScenario): { agentId: string; meta: Rec }[] {
  return allOps(s).flatMap((op) => (op.kind === 'meta' ? [{ agentId: op.file.agentId, meta: op.meta as Rec }] : []));
}

describe('mock scenarios', () => {
  it('has the required scenarios with M-ids in descriptions', () => {
    expect(scenarios.map((s) => s.id)).toEqual(['parallel-worktrees', 'merge-detached', 'robustness', 'windows-paths', 'empty']);
    for (const s of scenarios) {
      expect(s.mIds.length).toBeGreaterThan(0);
      for (const m of s.mIds) expect(s.description).toContain(m);
    }
    expect(getScenario('empty')?.events).toEqual([]);
    expect(getScenario('empty')?.initialGit.state).toBe('no-repo');
  });

  it('is deterministic across module evaluations (no wall-clock data)', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const again = (await import('../../src/mock/scenarios')).scenarios;
    expect(JSON.stringify(again)).toBe(JSON.stringify(scenarios));
  });

  for (const s of scenarios) {
    describe(s.id, () => {
      it('events are chronological with integer times', () => {
        let prev = -1;
        for (const e of s.events) {
          expect(Number.isInteger(e.t)).toBe(true);
          expect(e.t).toBeGreaterThan(prev);
          prev = e.t;
        }
      });

      it('chunks parse as JSON lines except the deliberate malformed ones', () => {
        const { malformed } = parseFiles(s);
        expect(malformed.length).toBe(s.intentional?.malformedLines ?? 0);
      });

      it('records have the verified envelope; subagent records carry agentId + isSidechain', () => {
        const { records } = parseFiles(s);
        for (const [k, recs] of records) {
          const agentId = k.split('/')[1]!;
          for (const r of recs) {
            for (const f of ['type', 'uuid', 'timestamp', 'sessionId', 'cwd', 'gitBranch', 'version']) expect(r, `${k} ${f}`).toHaveProperty(f);
            expect(r).toHaveProperty('parentUuid');
            expect(String(r.sessionId)).toMatch(/^mock-\d{4}-/);
            expect(new Date(String(r.timestamp)).toISOString()).toBe(r.timestamp);
            if (agentId === 'root') {
              expect(r.agentId).toBeUndefined();
            } else {
              expect(r.agentId).toBe(agentId);
              expect(r.isSidechain).toBe(true);
            }
            if (r.type === 'user' || r.type === 'assistant') {
              const m = r.message as Rec;
              expect(m.role).toBe(r.type);
              expect(Array.isArray(m.content)).toBe(true);
            }
          }
        }
      });

      it('uuids are unique except deliberate duplicates; parentUuid chains resolve', () => {
        const { records } = parseFiles(s);
        const seen = new Map<string, number>();
        for (const recs of records.values()) for (const r of recs) seen.set(String(r.uuid), (seen.get(String(r.uuid)) ?? 0) + 1);
        const dups = [...seen].filter(([, n]) => n > 1).map(([u]) => u).sort();
        expect(dups).toEqual([...(s.intentional?.duplicateUuids ?? [])].sort());
        for (const recs of records.values()) {
          for (const r of recs) if (r.parentUuid !== null) expect(seen.has(String(r.parentUuid))).toBe(true);
        }
      });

      it('mock paths only (/mock or C:\\mock)', () => {
        const { records } = parseFiles(s);
        for (const recs of records.values()) for (const r of recs) expect(String(r.cwd)).toMatch(/^(\/mock\/|[cC]:\\[mM]ock\\)/);
        for (const w of s.events.flatMap((e) => e.git?.worktrees ?? []).concat(s.initialGit.worktrees)) {
          expect(w.path).toMatch(/^(\/mock\/|C:\/mock\/)/);
        }
      });

      it('tool_results reference existing tool_use ids (except deliberate orphans)', () => {
        const { records } = parseFiles(s);
        const uses = new Map<string, Rec>();
        const results = new Set<string>();
        for (const recs of records.values()) {
          for (const r of recs) {
            for (const b of blocks(r)) {
              if (b.type === 'tool_use') {
                expect(String(b.id)).toMatch(/^toolu_/);
                expect(typeof b.name).toBe('string');
                expect(typeof b.input).toBe('object');
                uses.set(String(b.id), b);
              }
              if (b.type === 'tool_result') results.add(String(b.tool_use_id));
            }
          }
        }
        const orphans = [...results].filter((id) => !uses.has(id)).sort();
        expect(orphans).toEqual([...(s.intentional?.orphanToolResultIds ?? [])].sort());
        const pending = [...uses.keys()].filter((id) => !results.has(id)).sort();
        for (const p of s.intentional?.pendingToolUseIds ?? []) expect(pending).toContain(p);
        // meta.toolUseId must point to an Agent tool_use (except deliberate orphans)
        for (const { meta } of metas(s)) {
          const id = String(meta.toolUseId);
          if (s.intentional?.orphanMetaToolUseIds?.includes(id)) {
            expect(uses.has(id)).toBe(false);
          } else {
            expect(uses.get(id)?.name).toBe('Agent');
          }
          expect(typeof meta.agentType).toBe('string');
          expect(typeof meta.description).toBe('string');
          expect(Number.isInteger(meta.spawnDepth)).toBe(true);
        }
      });

      it('shell toolUseResult and Agent toolUseResult follow the verified shape', () => {
        const { records } = parseFiles(s);
        const names = new Map<string, string>();
        for (const recs of records.values()) for (const r of recs) for (const b of blocks(r)) if (b.type === 'tool_use') names.set(String(b.id), String(b.name));
        for (const recs of records.values()) {
          for (const r of recs) {
            const tr = blocks(r).find((b) => b.type === 'tool_result');
            if (!tr || r.toolUseResult === undefined) continue;
            const name = names.get(String(tr.tool_use_id));
            const tur = r.toolUseResult as Rec;
            if (name === 'Bash' || name === 'PowerShell') {
              expect(Object.keys(tur).sort()).toEqual(['interrupted', 'isImage', 'noOutputExpected', 'stderr', 'stdout']);
              expect(tur.isImage).toBe(false);
            }
            if (name === 'Agent') {
              expect(Object.keys(tur).sort()).toEqual(['agentId', 'description', 'isAsync', 'outputFile', 'prompt', 'status']);
              expect(['async_launched', 'completed']).toContain(tur.status);
            }
          }
        }
      });

      it('git snapshots: 40-hex SHAs, parents exist or are intentionally offscreen, heads exist', () => {
        const snaps = [s.initialGit, ...s.events.flatMap((e) => (e.git ? [e.git] : []))];
        const off = new Set(s.intentional?.offscreenShas ?? []);
        for (const g of snaps) {
          const shas = new Set(g.commits.map((c) => c.sha));
          expect(shas.size).toBe(g.commits.length);
          for (const c of g.commits) {
            expect(c.sha).toMatch(HEX40);
            for (const p of c.parents) {
              expect(p).toMatch(HEX40);
              expect(shas.has(p) || off.has(p), `${s.id} parent ${p}`).toBe(true);
            }
          }
          for (const w of g.worktrees) {
            if (w.head !== undefined) {
              expect(w.head).toMatch(HEX40);
              expect(shas.has(w.head)).toBe(true);
            }
            expect(w.detached).toBe(w.branch === undefined);
          }
          if (g.state === 'ok') expect(g.worktrees.filter((w) => w.isMain).length).toBe(1);
        }
      });
    });
  }
});

describe('scenario-specific coverage', () => {
  const lastGit = (s: MockScenario) => [...s.events].reverse().find((e) => e.git)!.git!;

  it('parallel-worktrees: tree, worktrees, outputs, attribution, lifecycle', () => {
    const s = getScenario('parallel-worktrees')!;
    const ms = metas(s);
    const agents = new Set(ms.map((m) => m.agentId));
    expect(agents.size).toBe(4);
    expect(ms.filter((m) => m.meta.spawnDepth === 2).length).toBeGreaterThan(0);
    // nested child's toolUseId lives in a subagent transcript, not root
    const { records, texts } = parseFiles(s);
    const nested = ms.find((m) => m.meta.spawnDepth === 2)!;
    const owner = [...records].find(([, recs]) => recs.some((r) => blocks(r).some((b) => b.id === nested.meta.toolUseId)))![0];
    expect(owner).not.toMatch(/\/root$/);
    // finished arrives later than first meta, for 3 of 4 agents; one agent never finishes (failed)
    const finished = new Set(ms.filter((m) => m.meta.finished === true).map((m) => m.agentId));
    expect(finished.size).toBe(3);
    const failedResult = records.get('mock-0001-parallel-worktrees/root')!.flatMap(blocks).find((b) => b.type === 'tool_result' && b.is_error === true);
    expect(failedResult).toBeDefined();
    // large output
    expect([...texts.values()].some((t) => t.length > 64 * 1024)).toBe(true);
    // worktrees: main + 2 linked
    const g = lastGit(s);
    expect(g.worktrees.length).toBe(3);
    expect(g.worktrees.filter((w) => !w.isMain).map((w) => w.branch)).toEqual(['agent/feat-a', 'agent/feat-b']);
    // verified claims: every "[branch short]" from git commit stdout matches a commit
    const claims = [...texts.values()].join('').match(/\[agent\/feat-a ([0-9a-f]{7})\]/g) ?? [];
    expect(claims.length).toBeGreaterThanOrEqual(2);
    for (const c of claims) {
      const sh = c.slice(-8, -1);
      expect(g.commits.filter((x) => x.sha.startsWith(sh)).length).toBe(1);
    }
    // feat-b commit has no claim anywhere
    const bHead = g.worktrees.find((w) => w.branch === 'agent/feat-b')!.head!;
    const outputs = [...records.values()].flat().filter((r) => r.toolUseResult !== undefined).map((r) => JSON.stringify(r.toolUseResult) + JSON.stringify(blocks(r)));
    expect(outputs.join('\n')).not.toContain(bHead.slice(0, 7));
    // git evolves
    expect(s.events.filter((e) => e.git).length).toBeGreaterThanOrEqual(5);
    expect(s.events.length).toBeGreaterThanOrEqual(40);
    expect(s.events.length).toBeLessThanOrEqual(80);
    expect(s.events[s.events.length - 1]!.t).toBeGreaterThanOrEqual(50_000);
  });

  it('merge-detached: merge with two parents, detached and prunable worktrees', () => {
    const g = lastGit(getScenario('merge-detached')!);
    expect(g.commits.some((c) => c.parents.length === 2)).toBe(true);
    expect(g.worktrees.some((w) => w.detached && w.head)).toBe(true);
    expect(g.worktrees.some((w) => w.prunable)).toBe(true);
    expect(getScenario('merge-detached')!.initialGit.worktrees.some((w) => w.prunable)).toBe(false);
  });

  it('robustness: split line, CRLF, hostile content', () => {
    const s = getScenario('robustness')!;
    const chunks = allOps(s).flatMap((o) => (o.kind === 'chunk' ? [o.chunk] : []));
    expect(chunks.some((c) => !c.endsWith('\n'))).toBe(true);
    expect(chunks.some((c) => c.includes('\r\n'))).toBe(true);
    const all = chunks.join('');
    expect(all).toContain('<script>alert(1)</script>');
    expect(all).toContain('\\u001b[31m');
    expect(all).toContain(FAKE_SECRET);
    expect(FAKE_SECRET).toMatch(/^sk-ant-FAKE/);
    const types = new Set(parseFiles(s).records.get('mock-0003-robustness/root')!.map((r) => r.type));
    expect(types.has('mock-future-record')).toBe(true);
  });

  it('windows-paths: backslash cwd, forward-slash worktrees, PowerShell', () => {
    const s = getScenario('windows-paths')!;
    const { records } = parseFiles(s);
    const all = [...records.values()].flat();
    expect(all.some((r) => r.cwd === 'C:\\mock\\repo')).toBe(true);
    expect(all.flatMap(blocks).some((b) => b.type === 'tool_use' && b.name === 'PowerShell')).toBe(true);
    expect(lastGit(s).worktrees.every((w) => w.path.startsWith('C:/mock/'))).toBe(true);
  });

  it('only the robustness scenario carries secret-like text', () => {
    for (const s of scenarios) {
      const text = JSON.stringify(s);
      if (s.id !== 'robustness') expect(text).not.toMatch(/sk-ant-/);
    }
  });
});
