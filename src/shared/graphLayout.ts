// Pure lane layout for the commit graph. No Node / DOM imports: bundled into the webview.
// Input must be in topological order (children before parents), as produced by `git log --topo-order`.

export const PALETTE_SIZE = 8;

export interface GraphRow { sha: string; lane: number; color: number }

export interface GraphEdge {
  fromRow: number;   // child row
  toRow: number;     // parent row; === rows.length for 'offscreen' (history horizon at the bottom)
  fromLane: number;  // child lane
  toLane: number;    // parent lane (for offscreen: the lane the line runs down)
  /** Lane the edge travels in between the rows (leave child → run down viaLane → join parent). */
  viaLane: number;
  color: number;     // palette index (viaLane mod PALETTE_SIZE)
  kind: 'normal' | 'merge' | 'offscreen';
}

export interface GraphLayout { rows: GraphRow[]; edges: GraphEdge[]; laneCount: number }

export function layoutGraph(commits: { sha: string; parents: string[] }[]): GraphLayout {
  const rowOf = new Map<string, number>();
  commits.forEach((c, i) => { if (!rowOf.has(c.sha)) rowOf.set(c.sha, i); });

  const lanes: (string | null)[] = []; // sha each lane is waiting for
  const rows: GraphRow[] = [];
  const pending: { fromRow: number; fromLane: number; via: number; parent: string; merge: boolean }[] = [];
  let laneCount = 0;

  const freeLane = (): number => {
    const i = lanes.indexOf(null);
    if (i >= 0) return i;
    lanes.push(null);
    return lanes.length - 1;
  };

  const seen = new Set<string>();
  commits.forEach((c, row) => {
    if (seen.has(c.sha)) return; // duplicate input row: ignore (keeps rows aligned with rowOf)
    seen.add(c.sha);

    // Lane: leftmost lane expecting this commit; other lanes expecting it collapse into it.
    let lane = -1;
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === c.sha) {
        if (lane < 0) lane = i;
        else lanes[i] = null;
      }
    }
    if (lane < 0) lane = freeLane();
    lanes[lane] = null;
    rows[row] = { sha: c.sha, lane, color: lane % PALETTE_SIZE };

    const parents = [...new Set(c.parents)];
    parents.forEach((p, idx) => {
      let via: number;
      const pRow = rowOf.get(p);
      if (pRow !== undefined && pRow <= row) {
        via = lane; // malformed order (parent above child): draw, but don't reserve a lane
      } else if (idx === 0) {
        via = lane; // first parent continues this lane
        lanes[lane] = p;
      } else {
        const existing = lanes.indexOf(p);
        via = existing >= 0 ? existing : freeLane();
        lanes[via] = p;
      }
      pending.push({ fromRow: row, fromLane: lane, via, parent: p, merge: idx > 0 });
    });

    // keep width minimal
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
    laneCount = Math.max(laneCount, lane + 1, lanes.length);
  });

  const compactRows = rows.filter((r): r is GraphRow => r !== undefined);
  // If duplicates were dropped, row indices must be remapped to compact positions.
  const remap = new Map<number, number>();
  let k = 0;
  rows.forEach((r, i) => { if (r) remap.set(i, k++); });
  const bottom = compactRows.length;

  const edges: GraphEdge[] = pending.map((e) => {
    const pRow = rowOf.get(e.parent);
    const color = e.via % PALETTE_SIZE;
    const fromRow = remap.get(e.fromRow) ?? e.fromRow;
    if (pRow === undefined) {
      return { fromRow, toRow: bottom, fromLane: e.fromLane, toLane: e.via, viaLane: e.via, color, kind: 'offscreen' };
    }
    const target = rows[pRow];
    return {
      fromRow,
      toRow: remap.get(pRow) ?? pRow,
      fromLane: e.fromLane,
      toLane: target ? target.lane : e.via,
      viaLane: e.via,
      color,
      kind: e.merge ? 'merge' : 'normal',
    };
  });

  return { rows: compactRows, edges, laneCount };
}
