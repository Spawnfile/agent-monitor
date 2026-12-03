// SVG commit graph. Lanes/edges come from the shared pure layout; this file only draws.
// The SVG is decorative (aria-hidden); each commit is an accessible HTML button row beside it.
// Monochrome: every lane is drawn in --am-ink-3; the selected worktree's commits and edges are drawn in --am-ink.
import { layoutGraph, type GraphLayout } from '../src/shared/graphLayout';
import { shortWorktreeLabel } from '../src/shared/glance';
import type { CommitView, Confidence } from '../src/shared/types';
import { h, s, cls, shortSha, fmtDateTime, shortPath, midText } from './render/dom';

export const ROW_H = 24;
const LANE_W = 14;
const PAD_X = 6;
const NODE_R = 4;

export interface GraphOptions {
  commits: CommitView[];
  limit: number;
  truncated: boolean;
  selectedSha: string | null;
  /** commits claimed by the selected agent (verified or inferred) */
  agentShas: Map<string, Confidence>;
  /** HEAD sha of the selected worktree */
  worktreeHead: string | null;
  agentLabel: (key: string) => string;
  /** visible tail length for agentLabel (keeps the short id when truncated) */
  agentTail?: (key: string) => number;
  onSelect: (sha: string) => void;
  /** names of the worktrees a commit belongs to (ahead of main or HEAD), for the accessible label */
  commitWorktrees?: (sha: string) => string[];
  /** commits ahead of main in the selected worktree (row highlight) */
  worktreeShas?: Set<string>;
  /** show the commit time column */
  timestamps?: boolean;
  /** present when older history can be requested */
  onLoadMore?: () => void;
  loadingMore?: boolean;
}

const laneX = (lane: number): number => PAD_X + lane * LANE_W + LANE_W / 2;
const rowY = (row: number): number => row * ROW_H + ROW_H / 2;

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const my = (y1 + y2) / 2;
  return `C ${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
}

const CONF_GLYPH: Record<Confidence, string> = { verified: '✓', inferred: '≈', unknown: '?' };
const CONF_TEXT: Record<Confidence, string> = {
  verified: 'Proven',
  inferred: 'Likely, not proven',
  unknown: 'Unclear',
};

export function attributionBadge(a: { agentKey: string; confidence: Confidence; evidence: string }, label: string, tail = 0): HTMLElement {
  return h('span', {
    class: cls('attr', `attr-${a.confidence}`),
    title: `${CONF_TEXT[a.confidence]}: ${a.evidence}`,
  }, h('span', { class: 'attr-glyph', 'aria-hidden': 'true' }, CONF_GLYPH[a.confidence]), h('span', { class: 'sr-only' }, `${CONF_TEXT[a.confidence]} attribution: `), tail ? midText(label, { tail, title: false }) : label);
}

export function renderGraph(o: GraphOptions): HTMLElement {
  const layout: GraphLayout = layoutGraph(o.commits);
  const bySha = new Map(o.commits.map((c) => [c.sha, c]));
  const n = layout.rows.length;
  const hasOffscreen = layout.edges.some((e) => e.kind === 'offscreen');
  const width = Math.max(1, layout.laneCount) * LANE_W + PAD_X * 2;
  const height = n * ROW_H + (hasOffscreen ? ROW_H : 0);

  const hot = new Set(o.worktreeShas ?? []);
  if (o.worktreeHead) hot.add(o.worktreeHead);
  const hotRow = (row: number): boolean => hot.has(layout.rows[row]?.sha ?? '');

  const svg = s('svg', { class: 'graph-svg', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', focusable: 'false' });

  // Edges first (under nodes).
  const edgeG = s('g', { class: 'edges' });
  for (const e of layout.edges) {
    const x0 = laneX(e.fromLane);
    const y0 = rowY(e.fromRow);
    const xv = laneX(e.viaLane);
    let d = `M ${x0} ${y0}`;
    let yCur = y0;
    if (e.viaLane !== e.fromLane) {
      const y1 = y0 + ROW_H / 2;
      d += ' ' + curve(x0, y0, xv, y1);
      yCur = y1;
    }
    if (e.kind === 'offscreen') {
      const yEnd = n * ROW_H;
      if (yEnd > yCur) d += ` L ${xv} ${yEnd}`;
      const hotE = hotRow(e.fromRow);
      edgeG.appendChild(s('path', { d, class: cls('edge', hotE && 'is-hot') }));
      // continuation: dashed stub + chevron into the horizon band
      edgeG.appendChild(s('path', { d: `M ${xv} ${yEnd} L ${xv} ${yEnd + ROW_H * 0.55}`, class: cls('edge', 'edge-offscreen', hotE && 'is-hot') }));
      const cy = yEnd + ROW_H * 0.55;
      edgeG.appendChild(s('path', { d: `M ${xv - 3.5} ${cy - 3} L ${xv} ${cy + 1} L ${xv + 3.5} ${cy - 3}`, class: cls('edge', 'edge-chevron', hotE && 'is-hot') }));
      continue;
    }
    const xt = laneX(e.toLane);
    const yt = rowY(e.toRow);
    if (e.toLane !== e.viaLane) {
      const yb = yt - ROW_H / 2;
      if (yb > yCur) d += ` L ${xv} ${yb}`;
      d += ' ' + curve(xv, Math.max(yb, yCur), xt, yt);
    } else {
      d += ` L ${xt} ${yt}`;
    }
    // An edge is "hot" when both ends belong to the selected worktree's line of work.
    const hotE = hotRow(e.fromRow) && hotRow(e.toRow);
    edgeG.appendChild(s('path', { d, class: cls('edge', e.kind === 'merge' && 'edge-merge', hotE && 'is-hot') }));
  }
  svg.appendChild(edgeG);

  const nodeG = s('g', { class: 'nodes' });
  layout.rows.forEach((r, i) => {
    const c = bySha.get(r.sha);
    const x = laneX(r.lane);
    const y = rowY(i);
    const isMerge = (c?.parents.length ?? 0) > 1;
    if (c && c.worktreeHeads.length > 0) {
      nodeG.appendChild(s('circle', { cx: x, cy: y, r: NODE_R + 3, class: 'node-head-ring' }));
    }
    if (r.sha === o.selectedSha || r.sha === o.worktreeHead) {
      nodeG.appendChild(s('circle', { cx: x, cy: y, r: NODE_R + 5.5, class: r.sha === o.selectedSha ? 'node-selected-ring' : 'node-wt-ring' }));
    }
    nodeG.appendChild(s('circle', { cx: x, cy: y, r: NODE_R, class: cls('node', isMerge && 'node-merge', hot.has(r.sha) && 'is-hot') }));
  });
  svg.appendChild(nodeG);

  const list = h('div', { class: 'graph-rows', role: 'list', 'aria-label': 'Commits, newest first' });
  layout.rows.forEach((r) => {
    const c = bySha.get(r.sha);
    if (!c) return;
    const claimed = o.agentShas.get(c.sha);
    const isWtHead = c.sha === o.worktreeHead;
    // At most one chip + "+N" so the subject always keeps its space; the full list is in the title.
    const refItems = c.refs.map((ref) => ({
      text: shortWorktreeLabel(ref.replace(/^HEAD -> /, '').replace(/^tag: /, '')),
      head: ref.startsWith('HEAD -> ') || ref === 'HEAD',
      tag: ref.startsWith('tag: '),
      wt: false,
      title: ref,
    }));
    const hasBranchRef = refItems.some((x) => !x.tag);
    // Worktree HEAD chip only when no branch ref already names it (e.g. detached worktrees).
    if (!hasBranchRef) for (const p of c.worktreeHeads) refItems.push({ text: `wt ${shortWorktreeLabel(shortPath(p, 1).replace(/^…\//, ''))}`, head: false, tag: false, wt: true, title: `HEAD of worktree ${p}` });
    refItems.sort((a, b) => Number(b.head) - Number(a.head) || Number(a.tag) - Number(b.tag));
    const first = refItems[0];
    const refs = first
      ? [h('span', { class: cls('ref', hot.has(c.sha) && 'is-hot', first.head && 'ref-head', first.tag && 'ref-tag', first.wt && 'ref-wt'), title: refItems.map((x) => x.title).join('\n') },
          midText(first.text, { tail: 8, title: false })),
         refItems.length > 1 ? h('span', { class: 'ref ref-more', title: refItems.slice(1).map((x) => x.title).join('\n') }, `+${refItems.length - 1}`) : null]
      : [];
    const badges = c.attributions.map((a) => attributionBadge(a, o.agentLabel(a.agentKey), o.agentTail?.(a.agentKey) ?? 0));
    const attrs = badges.length > 1
      ? [badges[0]!, h('span', { class: 'attr attr-more', title: `${badges.length - 1} more attribution(s); select the commit for details` }, `+${badges.length - 1}`)]
      : badges;
    const wts = o.commitWorktrees?.(c.sha) ?? [];
    const inWt = o.worktreeShas?.has(c.sha) ?? false;
    const label = `${shortSha(c.sha)} ${c.subject}${wts.length ? `, worktree ${wts.join(', ')}` : ''}${claimed ? ', claimed by selected agent' : ''}${isWtHead ? ', HEAD of selected worktree' : ''}`;
    const row = h('div', { role: 'listitem', class: 'graph-li' },
      h('button', {
        type: 'button',
        class: cls('commit-row', c.sha === o.selectedSha && 'is-selected', claimed && 'is-claimed', claimed && `claimed-${claimed}`, isWtHead && 'is-wt-head', inWt && 'is-in-wt', o.timestamps === false && 'no-time'),
        'data-focus': `commit:${c.sha}`,
        'data-sha': c.sha,
        'aria-pressed': c.sha === o.selectedSha ? 'true' : 'false',
        'aria-label': label,
        onclick: () => o.onSelect(c.sha),
      },
      h('span', { class: 'c-sha mono' }, shortSha(c.sha)),
      h('span', { class: 'c-main' }, refs.length ? h('span', { class: 'c-refs' }, refs) : null, h('span', { class: 'c-subject', title: c.subject }, c.subject)),
      h('span', { class: 'c-attrs' }, attrs),
      o.timestamps === false ? null : h('span', { class: 'c-time' }, c.authorTs ? fmtDateTime(c.authorTs * 1000).slice(5, 16) : '')),
    );
    list.appendChild(row);
  });

  const wrap = h('div', { class: 'graph' });
  wrap.style.setProperty('--graph-w', `${width}px`);
  wrap.append(svg, list);

  const out = h('div', { class: 'graph-wrap' }, wrap);
  if (hasOffscreen || o.truncated) {
    out.appendChild(h('div', { class: 'horizon' },
      h('span', { class: 'horizon-mark', 'aria-hidden': 'true' }),
      h('span', null, `Showing the latest ${n} commits. Dashed lines continue into older history that is not loaded.`),
      o.truncated && o.onLoadMore
        ? h('button', {
            type: 'button', class: 'btn', 'data-focus': 'load-more-commits', disabled: o.loadingMore,
            'aria-busy': o.loadingMore ? 'true' : null, onclick: () => o.onLoadMore?.(),
          }, o.loadingMore ? 'Loading older commits…' : 'Load older commits')
        : null));
  }
  return out;
}
