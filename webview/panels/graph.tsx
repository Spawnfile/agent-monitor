// "Agent graph" panel: lead agent on top, subagents below, and under each agent its terminal runs and
// commits. Click or Enter on a node shows it in the Inspector (ctx.setInspect).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Panel, useReactFlow, type Viewport } from '@xyflow/react';
import { buildAgentGraph, FOLD_CATS, agentNodeId, commitNodeId, terminalNodeId, type GraphNodeData } from '../../src/shared/agentGraph';
import type { Ctx, InspectTarget } from '../render/ctx';
import { placeNodes, NODE_W, nodeHeight, type XY } from '../graph/layout';
import { nodeTypes, type FlowNode } from '../graph/nodes';
import { mountReact } from '../graph/mount';
import { useTween } from '../graph/tween';
import { activityIndex } from '../graph/activityIndex';
import { edgeTypes, type FlowEdge } from '../graph/edges';
import { sessionKey } from '../graph/session';

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
const LABEL_MAX = 44;
const FIT_ZOOM_MIN = 0.75;
const ANCHOR_ZOOM = 0.85;
const MARGIN = 24;
const ORIGIN: XY = { x: 0, y: 0 };
const clip = (s: string): string => (s.length > LABEL_MAX ? s.slice(0, LABEL_MAX - 1) + '…' : s);

function targetOf(d: GraphNodeData): InspectTarget {
  switch (d.kind) {
    case 'agent': return { kind: 'agent', id: d.agentKey };
    case 'terminal': return { kind: 'activity', id: d.activityId };
    case 'commit': return { kind: 'commit', id: d.sha };
    case 'more': return { kind: 'agent', id: d.agentKey };
  }
}

function nodeIdOf(t: InspectTarget | null): string | null {
  if (!t) return null;
  return t.kind === 'agent' ? agentNodeId(t.id) : t.kind === 'commit' ? commitNodeId(t.id) : terminalNodeId(t.id);
}

/** Viewports of the sessions this panel has shown, so switching back restores where the user was. */
type Views = Map<string, Viewport>;

function GraphView({ ctx, sid, views }: { ctx: Ctx; sid: string; views: Views }) {
  const rf = useReactFlow<FlowNode, FlowEdge>();
  const { agents, git } = ctx.model;
  const version = ctx.store.version;
  const live = ctx.running === true;
  const showIds = ctx.prefs.fields.agentIds;
  const selectedId = nodeIdOf(ctx.inspect);

  const wrap = useRef<HTMLDivElement>(null);
  const graph = useMemo(() => buildAgentGraph(agents, activityIndex(ctx.store), git), [agents, git, version]);

  // Lay the tree out again only when its shape changes; nodes that moved slide to their new place.
  const shape = useMemo(() => graph.nodes.map((n) => `${n.id}<${n.parent ?? ''}`).join('\n'), [graph]);
  const pos = useRef(new Map<string, XY>());
  const target = useMemo(() => (pos.current = placeNodes(graph.nodes)), [shape]);
  const positions = useTween(target, reducedMotion());

  // Reuse node objects whose content did not change, so memoised node components skip rendering.
  const prevNodes = useRef(new Map<string, { key: string; node: FlowNode }>());
  const nodes = useMemo(() => {
    const next = new Map<string, { key: string; node: FlowNode }>();
    const out: FlowNode[] = [];
    for (const n of graph.nodes) {
      const p = positions.get(n.id) ?? target.get(n.id) ?? ORIGIN;
      const isLive = live && n.data.kind === 'agent' && n.data.status === 'unknown';
      const sel = n.id === selectedId;
      const key = `${contentKey(n.data)}|${p.x},${p.y}|${isLive}|${sel}|${showIds}`;
      const old = prevNodes.current.get(n.id);
      const node: FlowNode = old && old.key === key ? old.node : {
        id: n.id, type: n.data.kind, position: { x: p.x, y: p.y }, selected: sel,
        width: NODE_W, height: nodeHeight(n.data),
        data: { g: n.data, live: isLive, showIds },
        ariaLabel: ariaFor(n.data),
      };
      next.set(n.id, { key, node });
      out.push(node);
    }
    prevNodes.current = next;
    return out;
  }, [graph, positions, target, live, selectedId, showIds]);

  const edges = useMemo<FlowEdge[]>(() => {
    const running = new Set(graph.nodes.filter((n) => live && n.data.kind === 'agent' && n.data.status === 'unknown').map((n) => n.id));
    return graph.edges.map((e) => ({
      id: e.id, source: e.source, target: e.target, type: e.kind === 'task' ? 'task' : 'step',
      ...(e.kind === 'task' ? { sourceHandle: 'task' } : {}),
      className: `ge ge-${e.kind}${e.dashed ? ' is-dashed' : ''}${e.kind === 'task' && running.has(e.target) ? ' is-live' : ''}`,
      selectable: false, focusable: false,
      data: e.label ? { label: clip(e.label), full: e.label, live: running.has(e.target) } : {},
    }));
  }, [graph, live]);

  const inspect = useCallback((d: GraphNodeData) => ctx.setInspect(targetOf(d)), [ctx]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
    const id = el?.dataset.id;
    const n = id ? graph.nodes.find((x) => x.id === id) : undefined;
    if (n) { e.preventDefault(); inspect(n.data); }
  }, [graph, inspect]);

  // A selection made elsewhere (tree, timeline, commits) scrolls its node into view.
  useEffect(() => {
    const el = wrap.current;
    const p = selectedId ? pos.current.get(selectedId) : undefined;
    const n = selectedId ? graph.nodes.find((x) => x.id === selectedId) : undefined;
    if (!el || !p || !n) return;
    const { x, y, zoom } = rf.getViewport();
    const sx = p.x * zoom + x, sy = p.y * zoom + y;
    if (sx >= 0 && sy >= 0 && sx + NODE_W * zoom <= el.clientWidth && sy + nodeHeight(n.data) * zoom <= el.clientHeight) return;
    userMoved.current = true;
    void rf.setCenter(p.x + NODE_W / 2, p.y + nodeHeight(n.data) / 2, { zoom, duration: reducedMotion() ? 0 : 300 });
  }, [selectedId]);

  // Follow live: centre on the newest tool call of an agent that is still running.
  const [follow, setFollow] = useState(false);
  const followId = useMemo(() => {
    if (!live) return null;
    const ids = new Set(graph.nodes.map((n) => n.id));
    const order = ctx.store.order;
    for (let i = order.length - 1; i >= 0 && i >= order.length - 400; i--) {
      const a = order[i]!;
      if (ctx.agents.get(a.agentKey)?.status !== 'unknown') continue;
      if (ids.has(terminalNodeId(a.id))) return terminalNodeId(a.id);
      if (ids.has(agentNodeId(a.agentKey))) return agentNodeId(a.agentKey);
    }
    return null;
  }, [graph, live, version]);
  useEffect(() => {
    if (!follow || !followId) return;
    const p = pos.current.get(followId);
    const n = graph.nodes.find((x) => x.id === followId);
    if (!p || !n) return;
    userMoved.current = true;
    void rf.setCenter(p.x + NODE_W / 2, p.y + nodeHeight(n.data) / 2, { zoom: Math.max(rf.getZoom(), 0.8), duration: reducedMotion() ? 0 : 400 });
  }, [follow, followId]);

  const fit = (): void => { userMoved.current = true; void rf.fitView({ padding: 0.12, duration: reducedMotion() ? 0 : 300, maxZoom: 1.2 }); };

  // First view (also when the panel is opened again): the whole tree if it fits at FIT_ZOOM_MIN or more,
  // else zoom ANCHOR_ZOOM with the lead at the top left. Waits until the panel has a size.
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState(0);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(el.clientWidth * el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [agents.length > 0]);
  const [placed, setPlaced] = useState(false); // hides the canvas until the first view is set
  const placedFor = useRef<string | null>(null); // root node id the view was placed for (new root = new view)
  const placedSize = useRef(0); // panel size the first view was computed for
  const userMoved = useRef(false); // the user panned / zoomed since the first view
  useEffect(() => {
    const el = wrap.current;
    const root = graph.nodes[0];
    if (!ready || !root || !el || !size) return;
    // Place once per root; place again when the panel's real size arrives (dock layout settles in steps)
    // as long as the user has not moved the view yet.
    const newRoot = placedFor.current !== root.id;
    if (!newRoot && (size === placedSize.current || userMoved.current)) return;
    const first = placedFor.current === null;
    placedFor.current = root.id;
    placedSize.current = size;
    if (newRoot) userMoved.current = false;
    setPlaced(true);
    const saved = first ? views.get(sid) : undefined;
    if (saved) { userMoved.current = true; void rf.setViewport(saved); return; }
    initialView(el, root.id);
  }, [ready, size, graph, target]);

  // The whole tree if it fits at FIT_ZOOM_MIN or more, else its full width from the top, else zoom ANCHOR_ZOOM
  // with the lead at the top left.
  function initialView(el: HTMLElement, rootId: string): void {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of graph.nodes) {
      const p = target.get(n.id) ?? ORIGIN;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x + NODE_W); y1 = Math.max(y1, p.y + nodeHeight(n.data));
    }
    const w = el.clientWidth - 2 * MARGIN, h = el.clientHeight - 2 * MARGIN;
    const z = Math.min(1, w / (x1 - x0), h / (y1 - y0));
    if (z >= FIT_ZOOM_MIN) {
      void rf.setViewport({ zoom: z, x: MARGIN + (w - (x1 - x0) * z) / 2 - x0 * z, y: MARGIN + (h - (y1 - y0) * z) / 2 - y0 * z });
      return;
    }
    // Too tall: fit the width and start at the top, so every column is in view and the rest scrolls.
    const zw = Math.min(1, w / (x1 - x0));
    if (zw >= FIT_ZOOM_MIN) {
      void rf.setViewport({ zoom: zw, x: MARGIN + (w - (x1 - x0) * zw) / 2 - x0 * zw, y: MARGIN - y0 * zw });
      return;
    }
    const r = target.get(rootId) ?? ORIGIN;
    void rf.setViewport({ zoom: ANCHOR_ZOOM, x: MARGIN - r.x * ANCHOR_ZOOM, y: MARGIN + 8 - r.y * ANCHOR_ZOOM });
  }

  if (!agents.length) {
    return <div className="graph-empty">No agents in this session yet. The graph fills in when the lead agent starts working.</div>;
  }

  return (
    <div className="agent-graph-wrap" ref={wrap} onKeyDown={onKeyDown} style={placed ? undefined : { visibility: 'hidden' }}>
      <ReactFlow<FlowNode, FlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        onInit={() => setReady(true)}
        onMoveStart={(e) => { if (e) userMoved.current = true; }}
        onMoveEnd={(_, vp) => { if (userMoved.current) views.set(sid, vp); }}
        onNodeClick={(_, n) => inspect(n.data.g)}
        nodesConnectable={false}
        elementsSelectable
        nodesFocusable
        edgesFocusable={false}
        minZoom={0.1}
        maxZoom={2}
        onlyRenderVisibleElements={graph.nodes.length > 150}
        attributionPosition="bottom-left"
        aria-label="Agent graph"
      >
        <Panel position="top-right" className="graph-tools">
          <button type="button" className={`graph-btn${follow ? ' is-on' : ''}`} aria-pressed={follow}
            onClick={() => setFollow((f) => !f)} disabled={!live}
            title={live ? 'Keep the newest running step in view' : 'The session is not running'}>
            <span className="graph-btn-dot" aria-hidden="true" />Follow live
          </button>
          <button type="button" className="graph-btn" onClick={fit} title="Fit the whole graph in view">Fit</button>
        </Panel>
      </ReactFlow>
    </div>
  );
}

/** Everything a node component shows, as one string: equal key = nothing to re-render. */
function contentKey(d: GraphNodeData): string {
  switch (d.kind) {
    case 'agent': {
      const f = FOLD_CATS.map((c) => d.folds[c] ?? 0).join(',');
      return `${d.name}|${d.status}|${d.current?.tool}|${d.current?.summary}|${d.current?.state}|${f}|${d.errorCount}|${d.task}`;
    }
    case 'terminal': return `${d.command}|${d.state}|${d.exitCode}`;
    case 'commit': return `${d.subject}|${d.confidence}|${d.worktrees.join(',')}`;
    case 'more': return String(d.hidden);
  }
}

function ariaFor(d: GraphNodeData): string {
  switch (d.kind) {
    case 'agent': return `${d.name}${d.task ? `, task: ${d.task}` : ''}`;
    case 'terminal': return `Terminal run: ${d.command}${d.state === 'pending' ? ', running' : d.state === 'error' ? ', failed' : ''}`;
    case 'commit': return `Commit ${d.sha.slice(0, 7)}: ${d.subject}`;
    case 'more': return `${d.hidden} more ${d.of === 'terminal' ? 'terminal runs' : 'commits'}`;
  }
}

export const panel = {
  id: 'graph',
  title: 'Agent graph',
  create(el: HTMLElement, ctx: Ctx) {
    el.classList.add('graph-panel');
    // Own React root per panel instance: two graph panels never share state. When the Ctx switches sessions
    // in place the graph remounts under a new key, so positions, tweens and the first-view rule start fresh;
    // the viewport of each session this panel showed is kept in `views`.
    const views: Views = new Map();
    const m = mountReact(el, () => {
      const sid = sessionKey(ctx);
      return <ReactFlowProvider key={sid}><GraphView ctx={ctx} sid={sid} views={views} /></ReactFlowProvider>;
    });
    return {
      update: m.update,
      dispose() { m.dispose(); el.classList.remove('graph-panel'); },
    };
  },
};
