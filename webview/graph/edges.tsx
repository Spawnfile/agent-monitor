// Edges of the agent graph. A task edge leaves the parent agent on its right side (its own column is below
// it) and carries the task as a label just above the subagent.
import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps, type Edge } from '@xyflow/react';

export type FlowEdge = Edge<{ label?: string; full?: string; live?: boolean }>;

export const TaskEdge = memo(function TaskEdge(p: EdgeProps<FlowEdge>) {
  const [path] = getSmoothStepPath({
    sourceX: p.sourceX, sourceY: p.sourceY, sourcePosition: p.sourcePosition,
    targetX: p.targetX, targetY: p.targetY, targetPosition: p.targetPosition,
    borderRadius: 8,
  });
  return (
    <>
      <BaseEdge path={path} />
      {p.data?.label && (
        <EdgeLabelRenderer>
          <div className={`ge-label${p.data.live ? ' is-live' : ''}`} title={p.data.full}
            style={{ transform: `translate(-50%, -100%) translate(${p.targetX}px, ${p.targetY - 8}px)` }}>
            {p.data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

export const StepEdge = memo(function StepEdge(p: EdgeProps<FlowEdge>) {
  const [path] = getSmoothStepPath({
    sourceX: p.sourceX, sourceY: p.sourceY, sourcePosition: p.sourcePosition,
    targetX: p.targetX, targetY: p.targetY, targetPosition: p.targetPosition, borderRadius: 6,
  });
  return <BaseEdge path={path} />;
});

export const edgeTypes = { task: TaskEdge, step: StepEdge };
