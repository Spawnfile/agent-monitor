import { describe, expect, it } from 'vitest';
import { layoutGraph, type GraphLayout } from '../../src/shared/graphLayout';

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

function edgeSet(l: GraphLayout) {
  return l.edges.map((e) => `${l.rows[e.fromRow]?.sha}->${e.kind === 'offscreen' ? '…' : l.rows[e.toRow]?.sha}:${e.kind}`).sort();
}

describe('layoutGraph', () => {
  it('linear history stays in lane 0', () => {
    const l = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
    expect(l.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(l.laneCount).toBe(1);
    expect(edgeSet(l)).toEqual(['b->a:normal', 'c->b:normal']);
    expect(l.edges.every((e) => e.fromLane === 0 && e.toLane === 0 && e.color === 0)).toBe(true);
  });

  it('branch + merge: merge commit has two edges, branch gets its own lane', () => {
    // M merges b2 (feature) into m1; both fork from a
    const l = layoutGraph([c('M', 'm1', 'b1'), c('b1', 'a'), c('m1', 'a'), c('a')]);
    const lane = Object.fromEntries(l.rows.map((r) => [r.sha, r.lane]));
    expect(lane).toEqual({ M: 0, b1: 1, m1: 0, a: 0 });
    const fromM = l.edges.filter((e) => e.fromRow === 0);
    expect(fromM).toHaveLength(2);
    expect(fromM.map((e) => e.kind).sort()).toEqual(['merge', 'normal']);
    const merge = fromM.find((e) => e.kind === 'merge')!;
    expect(merge).toMatchObject({ toRow: 1, fromLane: 0, toLane: 1, color: 1 });
    // b1 -> a collapses back into lane 0
    const b1a = l.edges.find((e) => e.fromRow === 1)!;
    expect(b1a).toMatchObject({ toRow: 3, fromLane: 1, viaLane: 1, toLane: 0 });
    expect(l.laneCount).toBe(2);
    expect(l.rows.find((r) => r.sha === 'b1')!.color).toBe(1);
  });

  it('octopus merge: every parent has an edge', () => {
    const l = layoutGraph([c('O', 'p1', 'p2', 'p3'), c('p3', 'r'), c('p2', 'r'), c('p1', 'r'), c('r')]);
    const fromO = l.edges.filter((e) => e.fromRow === 0);
    expect(fromO).toHaveLength(3);
    expect(fromO.filter((e) => e.kind === 'merge')).toHaveLength(2);
    expect(new Set(fromO.map((e) => e.viaLane)).size).toBe(3);
    expect(l.laneCount).toBe(3);
    expect(l.rows.find((r) => r.sha === 'r')!.lane).toBe(0);
    expect(edgeSet(l)).toHaveLength(6);
  });

  it('offscreen parents get an edge to the history horizon', () => {
    const l = layoutGraph([c('M', 'b', 'x'), c('b', 'y')]);
    const off = l.edges.filter((e) => e.kind === 'offscreen');
    expect(off).toHaveLength(2);
    for (const e of off) expect(e.toRow).toBe(l.rows.length);
    expect(l.edges.filter((e) => e.fromRow === 0)).toHaveLength(2); // merge parent x still has an edge
    expect(off.find((e) => e.fromRow === 0)!.toLane).toBe(1);
  });

  it('two unrelated roots', () => {
    const l = layoutGraph([c('a2', 'a1'), c('b2', 'b1'), c('a1'), c('b1')]);
    const lane = Object.fromEntries(l.rows.map((r) => [r.sha, r.lane]));
    expect(lane.a2).toBe(lane.a1);
    expect(lane.b2).toBe(lane.b1);
    expect(lane.a1).not.toBe(lane.b1);
    expect(edgeSet(l)).toEqual(['a2->a1:normal', 'b2->b1:normal']);
  });

  it('frees lanes so later branches reuse them, colors wrap mod 8', () => {
    const commits = [c('M', 'm1', ...Array.from({ length: 9 }, (_, i) => `f${i}`)),
      ...Array.from({ length: 9 }, (_, i) => c(`f${8 - i}`, 'm1')), c('m1')];
    const l = layoutGraph(commits);
    expect(l.laneCount).toBe(10);
    for (const r of l.rows) expect(r.color).toBe(r.lane % 8);
    expect(l.rows.at(-1)!.lane).toBe(0);
  });

  it('is deterministic and handles empty input', () => {
    const input = [c('M', 'a', 'b'), c('b', 'r'), c('a', 'r'), c('r')];
    expect(layoutGraph(input)).toEqual(layoutGraph(input.map((x) => ({ ...x }))));
    expect(layoutGraph([])).toEqual({ rows: [], edges: [], laneCount: 0 });
  });
});
