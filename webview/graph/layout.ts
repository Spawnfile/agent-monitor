// Agent graph layout: a left-aligned tree. Each agent sits on top of its own column (terminal runs and the
// commits they made); its subagents start to the right of that column, one subtree after another. Adding a
// run only lengthens a column and adding a subagent only adds a subtree on the right, so nodes already on
// screen stay where they are.
import { agentNodeId, type GraphNode, type GraphNodeData } from '../../src/shared/agentGraph';

export interface XY { x: number; y: number }

export const NODE_W = 260;
export function nodeHeight(d: GraphNodeData): number {
  switch (d.kind) {
    case 'agent': return 84;
    case 'terminal': return 28;
    case 'commit': return 48;
    case 'more': return 24;
  }
}

const COL_GAP = 8;       // between items in a column
const BELOW_AGENT = 14;  // agent to the first item of its column
const ROW_GAP = 52;      // agent to its subagents (room for the task label)
const SIDE_GAP = 36;     // between columns and subtrees

export function placeNodes(nodes: GraphNode[]): Map<string, XY> {
  const column = new Map<string, GraphNode[]>();
  const kids = new Map<string, GraphNode[]>();
  const roots: GraphNode[] = [];
  for (const n of nodes) {
    if (n.data.kind === 'agent') {
      if (n.parent) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
      else roots.push(n);
    } else {
      const owner = agentNodeId(n.data.agentKey);
      column.set(owner, [...(column.get(owner) ?? []), n]);
    }
  }
  const out = new Map<string, XY>();

  // Returns the subtree's width.
  const place = (agent: GraphNode, x: number, y: number): number => {
    out.set(agent.id, { x, y });
    const top = y + nodeHeight(agent.data);
    let right = x;
    const col = column.get(agent.id) ?? [];
    let cy = top + BELOW_AGENT;
    for (const item of col) {
      out.set(item.id, { x, y: cy });
      cy += nodeHeight(item.data) + COL_GAP;
    }
    if (col.length) right = x + NODE_W + SIDE_GAP;
    for (const k of kids.get(agent.id) ?? []) right += place(k, right, top + ROW_GAP) + SIDE_GAP;
    return Math.max(NODE_W, right - SIDE_GAP - x);
  };
  let x = 0;
  for (const r of roots) x += place(r, x, 0) + SIDE_GAP * 2;
  // Agents whose parent chain never reaches a root: still shown, as roots of their own.
  for (const n of nodes) if (n.data.kind === 'agent' && !out.has(n.id)) x += place(n, x, 0) + SIDE_GAP * 2;
  // Items of an agent that is not in the graph.
  for (const n of nodes) if (!out.has(n.id)) out.set(n.id, { x, y: 0 });
  return out;
}
