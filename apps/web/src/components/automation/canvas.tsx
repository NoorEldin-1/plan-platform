'use client';

import {
  Background,
  Handle,
  Position,
  ReactFlow,
  applyNodeChanges,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Icon, type IconName } from '@plan/ui';
import type { Hook } from '../../lib/api/automation';
import { orderFromPositions, toGraph, type BuilderState, type StepRef } from './definition';
import { useFormatAt } from './common';
import { describeStep } from './step-label';

type StepNodeData = StepRef & {
  title: string;
  summary: string;
  active: boolean;
  invalid: boolean;
};
type StepNode = Node<StepNodeData, 'step'>;

const ICON: Record<StepRef['kind'], IconName> = {
  trigger: 'bolt',
  condition: 'filter',
  action: 'play',
};

function StepNodeView({ data }: NodeProps<StepNode>) {
  return (
    <div
      className="au-node"
      data-kind={data.kind}
      data-active={data.active || undefined}
      data-invalid={data.invalid || undefined}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <span className="au-node-ico" aria-hidden="true">
        <Icon name={ICON[data.kind]} size={16} />
      </span>
      <span className="au-node-txt">
        <span className="au-node-title">{data.title}</span>
        <span className="au-node-sum">{data.summary}</span>
      </span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
}

const nodeTypes = { step: StepNodeView };

/**
 * The visual canvas (React Flow): trigger -> conditions -> actions. Clicking a node selects it for the side panel;
 * dragging a condition or an action up or down reorders it within its group. The ordered step list next to it is
 * the keyboard alternative for everything done here.
 */
export function WorkflowCanvas({
  state,
  hooks,
  selected,
  invalid,
  editable,
  onSelect,
  onChange,
}: {
  state: BuilderState;
  hooks: Hook[];
  selected: string;
  invalid: ReadonlySet<string>;
  editable: boolean;
  onSelect: (id: string) => void;
  onChange: (next: BuilderState) => void;
}) {
  const t = useTranslations('automation');
  const formatAt = useFormatAt();
  const graph = useMemo(() => {
    const g = toGraph(state);
    return {
      nodes: g.nodes.map((n): StepNode => ({
        ...n,
        draggable: editable && n.data.kind !== 'trigger',
        data: {
          ...n.data,
          ...describeStep(t, state, n.data, hooks, formatAt),
          active: n.id === selected,
          invalid: invalid.has(n.id),
        },
      })),
      edges: g.edges.map((e) => ({ ...e, focusable: false, selectable: false })),
    };
  }, [state, hooks, selected, invalid, editable, t, formatAt]);
  const [nodes, setNodes] = useState<StepNode[]>(graph.nodes);
  useEffect(() => setNodes(graph.nodes), [graph.nodes]);

  return (
    <div className="au-canvas" data-testid="workflow-canvas">
      <ReactFlow<StepNode>
        nodes={nodes}
        edges={graph.edges}
        nodeTypes={nodeTypes}
        onNodesChange={(changes: NodeChange<StepNode>[]) =>
          setNodes((ns) => applyNodeChanges(changes, ns))
        }
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDragStop={(_, node) => {
          const positions = Object.fromEntries(nodes.map((n) => [n.id, n.position.y]));
          positions[node.id] = node.position.y;
          const next = orderFromPositions(state, node.id, positions);
          // Snap back into the column (and into the new order) whether or not the order changed.
          if (next === state) setNodes(graph.nodes);
          else onChange(next);
        }}
        nodesConnectable={false}
        // The ordered step list is the keyboard path: React Flow's own arrow-key moves would displace a node
        // without reordering it, so canvas nodes are pointer-only.
        nodesFocusable={false}
        disableKeyboardA11y
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        preventScrolling={false}
        panOnScroll={false}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
        minZoom={0.5}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
        aria-label={t('builder.canvas')}
      >
        <Background gap={18} size={1} />
      </ReactFlow>
    </div>
  );
}
