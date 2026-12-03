// Board mini graph: a small read-only SVG tree of one session's agents (lead on top, subagents by depth) with
// a diamond for each recent commit next to the agent that made it. Vanilla DOM so a board of six panes stays
// light. Drawn at native pixel scale: the SVG measures its own width and lays itself out again on resize.
// Click or Enter/Space on a node calls onPick; the event does not reach the pane underneath.
import type { BoardPane, InspectTarget } from '../../src/shared/types';
import { layoutMiniGraph, type MiniStatus } from './miniLayout';

const NS = 'http://www.w3.org/2000/svg';
const STATUS_TEXT: Record<MiniStatus, string> = { running: 'running', failed: 'failed', done: 'done', idle: 'no end recorded' };
const FALLBACK_W = 320;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...kids: Node[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) el.appendChild(k);
  return el;
}

function tip(text: string): SVGTitleElement {
  const t = svg('title', {});
  t.textContent = text;
  return t;
}

function text(cls: string, x: number, y: number, s: string, anchor = 'start'): SVGTextElement {
  const t = svg('text', { class: cls, x, y, 'dominant-baseline': 'central', 'text-anchor': anchor });
  t.textContent = s;
  return t;
}

function pickable(g: SVGGElement, label: string, target: InspectTarget, onPick: (t: InspectTarget) => void): SVGGElement {
  g.setAttribute('tabindex', '0');
  g.setAttribute('role', 'button');
  g.setAttribute('aria-label', label);
  g.addEventListener('click', (e) => { e.stopPropagation(); onPick(target); });
  g.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    onPick(target);
  });
  return g;
}

function draw(root: SVGSVGElement, pane: BoardPane, width: number, onPick: (t: InspectTarget) => void): void {
  const L = layoutMiniGraph(pane, width);
  root.replaceChildren();
  root.setAttribute('viewBox', `0 0 ${L.width} ${L.height}`);
  root.setAttribute('height', String(L.height));

  const edges = svg('g', { class: 'mg-edges', 'aria-hidden': 'true' });
  for (const e of L.edges) edges.appendChild(svg('path', { d: e.d, class: e.running ? 'mg-edge is-running' : 'mg-edge' }));
  root.appendChild(edges);

  for (const a of L.agents) {
    const label = `${a.title}, ${STATUS_TEXT[a.status]}`;
    const g = svg('g', { class: `mg-node mg-agent is-${a.status}${a.lead ? ' is-lead' : ''}` }, tip(label));
    if (a.status === 'running') g.appendChild(svg('circle', { class: 'mg-ring', cx: a.x, cy: a.y, r: a.r + 3.5, 'aria-hidden': 'true' }));
    g.appendChild(svg('circle', { class: 'mg-hit', cx: a.x, cy: a.y, r: a.r + 4 }));
    g.appendChild(svg('circle', { class: 'mg-body', cx: a.x, cy: a.y, r: a.r - 0.75 }));
    if (a.label) g.appendChild(text('mg-label', a.x + a.r + 5, a.y, a.label));
    root.appendChild(pickable(g, label, { kind: 'agent', id: a.key }, onPick));
  }

  for (const c of L.commits) {
    const label = `Commit ${c.sha.slice(0, 7)}: ${c.subject}, by ${c.agentName}`;
    const g = svg('g', { class: 'mg-node mg-commit' },
      tip(label),
      svg('rect', { class: 'mg-hit', x: c.x - 4.5, y: c.y - 7, width: 9, height: 14 }),
      svg('rect', { class: 'mg-diamond', x: c.x - 2.75, y: c.y - 2.75, width: 5.5, height: 5.5, transform: `rotate(45 ${c.x} ${c.y})` }));
    root.appendChild(pickable(g, label, { kind: 'commit', id: c.sha }, onPick));
  }

  if (L.more > 0) {
    const t = text('mg-more', L.moreAt.x, L.moreAt.y, `+${L.more}`, L.moreAt.anchor);
    t.appendChild(tip(`${L.more} more agents not drawn`));
    root.appendChild(t);
  }
}

export function renderMiniGraph(pane: BoardPane, onPick: (target: InspectTarget) => void): SVGSVGElement {
  const root = svg('svg', { class: 'mini-graph', width: '100%', preserveAspectRatio: 'xMinYMin meet', role: 'group', 'aria-label': `Agents of ${pane.title}` });
  if (!pane.agents.length) {
    root.setAttribute('height', '28');
    root.appendChild(text('mg-empty', 10, 14, 'No agents yet'));
    return root;
  }
  let drawnW = 0;
  const redraw = (w: number): void => {
    if (Math.abs(w - drawnW) < 1) return;
    drawnW = w;
    draw(root, pane, w, onPick);
  };
  redraw(FALLBACK_W);
  // Lay out for the real width once the SVG is in the pane, and again whenever the pane is resized.
  new ResizeObserver((entries) => {
    const w = entries[entries.length - 1]?.contentRect.width ?? 0;
    if (w > 0) redraw(w);
  }).observe(root);
  return root;
}
