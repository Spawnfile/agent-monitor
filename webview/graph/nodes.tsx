// Custom React Flow nodes for the agent graph: agent, terminal run, commit, and the "N more" stub.
import { memo } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { FOLD_CATS, type AgentNodeData, type CommitNodeData, type GraphNodeData, type MoreNodeData, type TerminalNodeData } from '../../src/shared/agentGraph';
import { shortAgentId } from '../render/ctx';

export interface FlowData extends Record<string, unknown> {
  g: GraphNodeData;
  /** The session is alive and this agent has no end record: draw it as running. */
  live: boolean;
  showIds: boolean;
}
export type FlowNode = Node<FlowData>;

const FOLD_LABEL: Record<string, [string, string]> = {
  read: ['read', 'reads'], edit: ['edit', 'edits'], write: ['write', 'writes'],
  search: ['search', 'searches'], web: ['web call', 'web calls'], mcp: ['MCP call', 'MCP calls'],
};

function agentState(d: AgentNodeData, live: boolean): { cls: string; text: string } {
  switch (d.status) {
    case 'completed': return { cls: 'done', text: 'Done' };
    case 'failed': return { cls: 'failed', text: 'Failed' };
    case 'cancelled': return { cls: 'cancelled', text: 'Cancelled' };
    default: return live ? { cls: 'running', text: 'Running' } : { cls: 'open', text: 'No end recorded' };
  }
}

const Handles = () => (
  <>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </>
);

export const AgentNode = memo(function AgentNode({ data, selected }: NodeProps<FlowNode>) {
  const d = data.g as AgentNodeData;
  const st = agentState(d, data.live);
  const folds = FOLD_CATS.filter((c) => d.folds[c]);
  const cur = d.current;
  return (
    <div className={`gn gn-agent is-${st.cls}${d.lead ? ' is-lead' : ''}${selected ? ' is-selected' : ''}`}>
      <Handles />
      <Handle type="source" id="task" position={Position.Right} isConnectable={false} />
      <div className="gn-head">
        <span className="gn-dot" aria-hidden="true" />
        <span className="gn-name">{d.name}</span>
        {data.showIds && d.agentId && <span className="gn-id">{shortAgentId(d.agentId)}</span>}
        <span className="gn-pill">{st.text}</span>
      </div>
      <div className={`gn-now${cur?.state === 'pending' ? ' is-pending' : cur?.state === 'error' ? ' is-error' : ''}`} title={cur ? `${cur.tool ?? ''} ${cur.summary}` : undefined}>
        {cur ? <><span className="gn-tool">{cur.tool}</span> {cur.summary}</> : <span className="gn-muted">No tool calls yet</span>}
      </div>
      <div className="gn-chips">
        {folds.map((c) => {
          const n = d.folds[c]!;
          return <span key={c} className={`gn-chip c-${c}`} title={`${n} ${FOLD_LABEL[c]![n === 1 ? 0 : 1]}`}><b>{n}</b> {FOLD_LABEL[c]![n === 1 ? 0 : 1]}</span>;
        })}
        {d.errorCount > 0 && <span className="gn-chip c-err"><b>{d.errorCount}</b> {d.errorCount === 1 ? 'error' : 'errors'}</span>}
      </div>
    </div>
  );
});

export const TerminalNode = memo(function TerminalNode({ data, selected }: NodeProps<FlowNode>) {
  const d = data.g as TerminalNodeData;
  const state = d.state ?? 'ok';
  return (
    <div className={`gn gn-term is-${state}${selected ? ' is-selected' : ''}`} title={d.command}>
      <Handles />
      <span className="gn-prompt" aria-hidden="true">$</span>
      <span className="gn-cmd">{d.command}</span>
      {d.exitCode !== undefined && d.exitCode !== 0 && <span className="gn-exit" title={`Exit code ${d.exitCode}`}>{d.exitCode}</span>}
      {state === 'pending' && <span className="gn-pend" title="Waiting for the result" />}
      <span className="sr-only">{state === 'pending' ? 'running' : state === 'error' ? 'failed' : state === 'interrupted' ? 'interrupted' : ''}</span>
    </div>
  );
});

export const CommitNode = memo(function CommitNode({ data, selected }: NodeProps<FlowNode>) {
  const d = data.g as CommitNodeData;
  return (
    <div className={`gn gn-commit conf-${d.confidence}${selected ? ' is-selected' : ''}`} title={d.subject}>
      <Handles />
      <div className="gn-commit-top">
        <span className="gn-commit-mark" aria-hidden="true" />
        <span className="gn-sha">{d.sha.slice(0, 7)}</span>
        {d.worktrees.slice(0, 1).map((w) => <span key={w} className="gn-wt" title={d.worktrees.join(', ')}>{w}</span>)}
      </div>
      <div className="gn-subject">{d.subject}</div>
    </div>
  );
});

export const MoreNode = memo(function MoreNode({ data }: NodeProps<FlowNode>) {
  const d = data.g as MoreNodeData;
  const text = d.of === 'terminal'
    ? `${d.hidden} earlier ${d.hidden === 1 ? 'run' : 'runs'}`
    : `${d.hidden} older ${d.hidden === 1 ? 'commit' : 'commits'}`;
  return (
    <div className="gn gn-more">
      <Handles />
      {text}
    </div>
  );
});

export const nodeTypes = { agent: AgentNode, terminal: TerminalNode, commit: CommitNode, more: MoreNode };
