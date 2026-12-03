// Board mini graph layout (pure): a small left-aligned tree of a session's agents at native pixel scale.
// Rows by depth (ROW px apart); leaves take one slot each from left to right and a parent sits above its first
// child. A commit is a small diamond on its agent's row, right of the agent (and of its name when shown).
import type { BoardPane } from '../../src/shared/types';

export const MINI_MAX_AGENTS = 20;
export const MINI_MAX_H = 160;
export const MINI_NAMES_MAX = 8;  // names are drawn only when this many agents or fewer are drawn
const ROW = 22;
const PAD_X = 10;
const PAD_TOP = 10;
const PAD_BOTTOM = 10;
const CHAR_W = 6.2;               // approximate width of an 11px UI character
const COMMIT_W = 9;
const SLOT_MIN = 22;
const SLOT_MAX_DOTS = 48;
const SLOT_MAX_NAMES = 150;

export type MiniStatus = 'running' | 'failed' | 'done' | 'idle';

export interface MiniAgent {
  key: string;
  /** Full name for the tooltip / aria label. */
  title: string;
  /** Name drawn next to the dot (truncated), or null. */
  label: string | null;
  status: MiniStatus;
  lead: boolean;
  depth: number;
  x: number;
  y: number;
  r: number;
}

export interface MiniCommit {
  sha: string;
  subject: string;
  agentKey: string;
  agentName: string;
  x: number;
  y: number;
}

export interface MiniEdge { from: string; to: string; d: string; running: boolean }

export interface MiniLayout {
  /** viewBox width: the given width, or more when the tree needs it. */
  width: number;
  height: number;
  agents: MiniAgent[];
  edges: MiniEdge[];
  commits: MiniCommit[];
  /** Agents not drawn (beyond MINI_MAX_AGENTS or deeper than MINI_MAX_H allows). */
  more: number;
  /** Where the "+N" note goes. */
  moreAt: { x: number; y: number; anchor: 'start' | 'end' };
}

export function miniStatus(status: BoardPane['agents'][number]['status'], running: boolean): MiniStatus {
  if (status === 'failed') return 'failed';
  if (status === 'unknown') return running ? 'running' : 'idle';
  return 'done';
}

export function truncate(s: string, chars: number): string | null {
  if (chars < 3) return null;
  return s.length <= chars ? s : s.slice(0, chars - 1) + '…';
}

export function layoutMiniGraph(pane: Pick<BoardPane, 'agents' | 'recentCommits' | 'running'>, width: number,
  maxAgents = MINI_MAX_AGENTS, maxH = MINI_MAX_H): MiniLayout {
  const maxLevels = Math.max(1, Math.floor((maxH - PAD_TOP - PAD_BOTTOM) / ROW) + 1);

  // Parent = nearest earlier agent one level up (agents come lead first, depth first).
  const parent = new Map<string, string | null>();
  const kids = new Map<string, string[]>();
  const depth = new Map<string, number>();
  const drawn: BoardPane['agents'] = [];
  const stack: string[] = [];
  for (const a of pane.agents.slice(0, maxAgents)) {
    const d = Math.max(0, Math.min(a.depth, stack.length));
    stack.length = d;
    stack.push(a.key);
    if (d >= maxLevels) continue;
    const p = d > 0 ? stack[d - 1]! : null;
    if (p && !depth.has(p)) continue;
    parent.set(a.key, p);
    depth.set(a.key, d);
    if (p) kids.set(p, [...(kids.get(p) ?? []), a.key]);
    drawn.push(a);
  }
  const more = pane.agents.length - drawn.length;
  const names = drawn.length <= MINI_NAMES_MAX;

  const commitsOf = new Map<string, BoardPane['recentCommits']>();
  for (const c of pane.recentCommits) {
    if (!depth.has(c.agentKey)) continue;
    commitsOf.set(c.agentKey, [...(commitsOf.get(c.agentKey) ?? []), c]);
  }
  const extra = (k: string): number => (commitsOf.get(k)?.length ?? 0) * COMMIT_W;

  // Slot width: share the width among the leaves, within readable bounds.
  const leaves = drawn.filter((a) => !kids.has(a.key));
  const fixed = 2 * PAD_X + leaves.reduce((s, a) => s + extra(a.key), 0) + (more > 0 ? 30 : 0);
  const slot = Math.max(SLOT_MIN, Math.min(names ? SLOT_MAX_NAMES : SLOT_MAX_DOTS, (width - fixed) / Math.max(1, leaves.length)));

  const x = new Map<string, number>();
  let cursor = PAD_X;
  const place = (key: string): void => {
    const start = cursor;
    const ch = kids.get(key);
    if (ch?.length) for (const c of ch) place(c);
    const own = slot + extra(key);
    if (cursor - start < own) cursor = start + own;
    x.set(key, ch?.length ? x.get(ch[0]!)! : start + 6);
  };
  for (const a of drawn) if (parent.get(a.key) === null) place(a.key);

  const maxDepth = Math.max(0, ...depth.values());
  const height = PAD_TOP + maxDepth * ROW + PAD_BOTTOM;
  const labelChars = Math.floor((slot - 18) / CHAR_W);

  const agents: MiniAgent[] = drawn.map((a, i) => {
    const d = depth.get(a.key)!;
    const lead = i === 0 && d === 0;
    const title = lead ? 'Lead agent' : a.shortId ? `${a.name} ${a.shortId}` : a.name;
    return {
      key: a.key, title, label: names && d >= 1 ? truncate(a.name, labelChars) : null,
      status: miniStatus(a.status, pane.running), lead, depth: d,
      x: x.get(a.key)!, y: PAD_TOP + d * ROW, r: lead ? 6 : 5,
    };
  });
  const byKey = new Map(agents.map((a) => [a.key, a]));

  const edges: MiniEdge[] = [];
  for (const a of agents) {
    const p = byKey.get(parent.get(a.key) ?? '');
    if (!p) continue;
    const bus = p.y + ROW / 2;
    const d = p.x === a.x ? `M${p.x} ${p.y + p.r}V${a.y - a.r}` : `M${p.x} ${p.y + p.r}V${bus}H${a.x}V${a.y - a.r}`;
    edges.push({ from: p.key, to: a.key, d, running: a.status === 'running' });
  }

  const commits: MiniCommit[] = [];
  for (const [key, cs] of commitsOf) {
    const a = byKey.get(key)!;
    const x0 = a.x + a.r + 7 + (a.label ? a.label.length * CHAR_W + 6 : 0);
    cs.forEach((c, i) => commits.push({
      sha: c.sha, subject: c.subject, agentKey: key, agentName: c.agentName, x: x0 + i * COMMIT_W, y: a.y,
    }));
  }

  const contentW = cursor + PAD_X + (more > 0 ? 30 : 0);
  const w = Math.max(width, contentW);
  const moreAt = { x: cursor + 4, y: PAD_TOP + 4, anchor: 'start' as const };
  return { width: w, height, agents, edges, commits, more, moreAt };
}
