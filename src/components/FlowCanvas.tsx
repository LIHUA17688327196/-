import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getSmoothStepPath,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Node,
  type NodeProps,
  type NodeTypes,
  type OnNodesChange,
  type XYPosition,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LayoutGrid, Maximize2, MousePointerClick, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphEdgeView, NodeView, PipelineNodeKey } from '../../shared/types';
import { useApp } from '../store';
import { NodeGlyph, ProgressBar, StatusGlyph } from './Ui';

const NODE_WIDTH = 188;
const NODE_HEIGHT = 136;
const GAP_X = 86;
const GAP_Y = 86;

interface FlowHandleSpec {
  id: 'l' | 'r' | 't' | 'b';
  type: 'source' | 'target';
  position: Position;
}

interface PipelineNodeData extends Record<string, unknown> {
  view: NodeView;
  handles: FlowHandleSpec[];
}

interface FlowEdgeData extends Record<string, unknown> {
  active: boolean;
  skipped: boolean;
}

type PipelineFlowNode = Node<PipelineNodeData, 'pipeline'>;
type PipelineFlowEdge = Edge<FlowEdgeData, 'flow'>;

function layoutFor(keys: PipelineNodeKey[]): Record<string, XYPosition> {
  const positions: Record<string, XYPosition> = {};
  const row1 = keys.slice(0, 3);
  const down = keys.slice(3);
  row1.forEach((key, column) => {
    positions[key] = { x: column * (NODE_WIDTH + GAP_X), y: 0 };
  });
  down.forEach((key, index) => {
    positions[key] = { x: (2 - index) * (NODE_WIDTH + GAP_X), y: NODE_HEIGHT + GAP_Y };
  });
  return positions;
}

function handlesFor(keys: PipelineNodeKey[], key: PipelineNodeKey): FlowHandleSpec[] {
  const index = keys.indexOf(key);
  const down = keys.slice(3);
  if (index < 0) return [];
  if (index === 0) return [{ id: 'r', type: 'source', position: Position.Right }];
  if (index === 1) {
    return [
      { id: 'l', type: 'target', position: Position.Left },
      { id: 'r', type: 'source', position: Position.Right },
    ];
  }
  if (index === 2) {
    return [
      { id: 'l', type: 'target', position: Position.Left },
      { id: 'b', type: 'source', position: Position.Bottom },
    ];
  }
  const downIndex = index - 3;
  const handles: FlowHandleSpec[] = [];
  if (downIndex === 0) handles.push({ id: 't', type: 'target', position: Position.Top });
  else handles.push({ id: 'r', type: 'target', position: Position.Right });
  if (downIndex < down.length - 1) handles.push({ id: 'l', type: 'source', position: Position.Left });
  return handles;
}

function edgeHandles(
  keys: PipelineNodeKey[],
  edge: GraphEdgeView,
): { sourceHandle: string; targetHandle: string } {
  const sourceIndex = keys.indexOf(edge.source);
  const targetIndex = keys.indexOf(edge.target);
  if (sourceIndex === 2 && targetIndex === 3) return { sourceHandle: 'b', targetHandle: 't' };
  if (sourceIndex < 3 && targetIndex < 3) return { sourceHandle: 'r', targetHandle: 'l' };
  return { sourceHandle: 'l', targetHandle: 'r' };
}

function PipelineNode({ data }: NodeProps<PipelineFlowNode>) {
  const { view, handles } = data;
  const selectedNode = useApp((state) => state.selectedNode);
  const selectNode = useApp((state) => state.selectNode);
  const selected = selectedNode === view.key;
  const optional = view.key === 'output' || view.key === 'audio';
  const showProgress = view.status === 'running' && view.progress != null;

  return (
    <div
      className={`pipeline-node status-${view.status} ${selected ? 'is-selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${view.name}：${view.statusLabel}，${view.summary}`}
      onClick={() => selectNode(view.key)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectNode(view.key);
        }
      }}
    >
      {handles.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type={handle.type}
          position={handle.position}
          isConnectable={false}
          className="flow-handle"
        />
      ))}

      <div className="pipeline-node__top">
        <span className={`node-glyph tone-tile tone-tile--${view.key}`}>
          <NodeGlyph nodeKey={view.key} size={17} />
        </span>
        <span className={`node-status node-status--${view.status}`}>
          <StatusGlyph status={view.status} size={13} />
          <span>{view.statusLabel}</span>
        </span>
      </div>

      <div className="pipeline-node__title-row">
        <span className="pipeline-node__name">{view.name}</span>
        {optional ? <span className="optional-tag">可选</span> : null}
      </div>
      <div className="pipeline-node__summary">{view.summary}</div>

      <div className="pipeline-node__foot">
        {showProgress ? (
          <>
            <ProgressBar value={view.progress} className="node-progress" label={`${view.name} 进度`} />
            <span className="pipeline-node__percent">{Math.round(view.progress ?? 0)}%</span>
          </>
        ) : (
          <span className="pipeline-node__meta">{view.meta}</span>
        )}
      </div>
    </div>
  );
}

function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }: EdgeProps<PipelineFlowEdge>) {
  const [edgePath] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 18,
    offset: 18,
  });
  const active = Boolean(data?.active);
  const skipped = Boolean(data?.skipped);
  const baseStyle = {
    stroke: active ? '#eb5a35' : skipped ? '#d2ccc0' : '#b8b2a6',
    strokeWidth: active ? 2 : 1.6,
    strokeDasharray: skipped ? '4 6' : undefined,
  };
  return (
    <g className={`flow-edge ${active ? 'flow-edge--active' : ''} ${skipped ? 'flow-edge--skipped' : ''}`} data-edge-id={id}>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={baseStyle} interactionWidth={0} />
      {active ? <path d={edgePath} className="flow-edge__flow" /> : null}
    </g>
  );
}

const nodeTypes: NodeTypes = { pipeline: PipelineNode };
const edgeTypes: EdgeTypes = { flow: FlowEdge };

function FlowInner() {
  const project = useApp((state) => state.project);
  const selectedNode = useApp((state) => state.selectedNode);
  const selectNode = useApp((state) => state.selectNode);
  const reactFlow = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);

  const keys = useMemo<PipelineNodeKey[]>(
    () => project?.graph.nodes.map((node) => node.id) ?? [],
    [project?.graph.nodes],
  );
  const keySignature = keys.join(',');
  const hasDock = Boolean(project?.asset || project?.currentRun);
  const views = useMemo(() => new Map((project?.nodeViews ?? []).map((view) => [view.key, view])), [project?.nodeViews]);
  const fallbackLayout = useMemo(() => layoutFor(keys), [keySignature]); // eslint-disable-line react-hooks/exhaustive-deps
  const [positions, setPositions] = useState<Record<string, XYPosition>>(() => layoutFor(keys));
  const previousKeysRef = useRef(keySignature);
  const previousDockRef = useRef(hasDock);

  useEffect(() => {
    if (previousKeysRef.current !== keySignature) {
      previousKeysRef.current = keySignature;
      setPositions(layoutFor(keys));
    }
  }, [keySignature, keys]);

  const fitCanvas = useCallback(
    (duration = 300, delay = 30) => {
      window.setTimeout(() => {
        // Reserve room for the canvas caption/ toolbar (top) and tiny legend (bottom).
        void reactFlow.fitBounds(
          { x: -34, y: -78, width: NODE_WIDTH * 3 + GAP_X * 2 + 68, height: NODE_HEIGHT * 2 + GAP_Y + 112 },
          { padding: 0.03, duration },
        );
      }, delay);
    },
    [reactFlow],
  );

  useEffect(() => {
    const timers = [
      window.setTimeout(
        () =>
          void reactFlow.fitBounds(
            { x: -34, y: -78, width: NODE_WIDTH * 3 + GAP_X * 2 + 68, height: NODE_HEIGHT * 2 + GAP_Y + 112 },
            { padding: 0.03, duration: 0 },
          ),
        60,
      ),
      window.setTimeout(() => fitCanvas(240, 0), 300),
    ];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [keySignature, hasDock, reactFlow, fitCanvas]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let timer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (previousDockRef.current !== hasDock) {
          previousDockRef.current = hasDock;
        }
        void reactFlow.fitBounds(
          { x: -34, y: -78, width: NODE_WIDTH * 3 + GAP_X * 2 + 68, height: NODE_HEIGHT * 2 + GAP_Y + 112 },
          { padding: 0.03, duration: 0 },
        );
      }, 130);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [hasDock, reactFlow]);

  const nodes = useMemo<PipelineFlowNode[]>(() => {
    const list: PipelineFlowNode[] = [];
    for (const key of keys) {
      const view = views.get(key);
      if (!view) continue;
      list.push({
        id: key,
        type: 'pipeline',
        position: positions[key] ?? fallbackLayout[key] ?? { x: 0, y: 0 },
        data: { view, handles: handlesFor(keys, key) },
        draggable: true,
        selectable: false,
        connectable: false,
        focusable: false,
        deletable: false,
        className: 'pipeline-rf-node',
      });
    }
    return list;
  }, [fallbackLayout, keySignature, keys, positions, views]); // eslint-disable-line react-hooks/exhaustive-deps

  const edges = useMemo<PipelineFlowEdge[]>(() => {
    if (!project) return [];
    return project.graph.edges.map((edge) => {
      const handles = edgeHandles(keys, edge);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: handles.sourceHandle,
        targetHandle: handles.targetHandle,
        type: 'flow' as const,
        data: { active: edge.active, skipped: edge.skipped },
        selectable: false,
        focusable: false,
        deletable: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 15,
          height: 15,
          color: edge.active ? '#e95732' : edge.skipped ? '#d2ccc0' : '#b8b2a6',
        },
      } satisfies PipelineFlowEdge;
    });
  }, [keySignature, keys, project?.graph.edges]); // eslint-disable-line react-hooks/exhaustive-deps

  const onNodesChange = useCallback<OnNodesChange<PipelineFlowNode>>((changes) => {
    const updates: Record<string, XYPosition> = {};
    let hasUpdate = false;
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        updates[change.id] = change.position;
        hasUpdate = true;
      }
    }
    if (hasUpdate) setPositions((previous) => ({ ...previous, ...updates }));
  }, []);

  const arrange = () => {
    setPositions(layoutFor(keys));
    fitCanvas(350, 50);
  };

  return (
    <div className="canvas-card">
      <div ref={containerRef} className="canvas-card__flow">
        <ReactFlow<PipelineFlowNode, PipelineFlowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          nodesDraggable
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          zoomOnScroll={false}
          zoomOnPinch
          zoomOnDoubleClick={false}
          panOnScroll={false}
          panOnDrag
          minZoom={0.55}
          maxZoom={1.05}
          proOptions={{ hideAttribution: false }}
        >
          <Background id="flow-dots" variant={BackgroundVariant.Dots} gap={22} size={1.15} color="#d4cec2" />
        </ReactFlow>
      </div>

      <div className="canvas-caption">
        <span className="canvas-caption__dot" aria-hidden="true" />
        <div>
          <span className="micro-label">FLOW CANVAS</span>
          <strong>工作流画布</strong>
        </div>
        <span className="canvas-caption__meta">{project?.graph.nodes.length ?? 0} 个节点 · 固定主流程</span>
      </div>

      <div className="canvas-toolbar" role="toolbar" aria-label="画布工具">
        <button type="button" className="canvas-tool canvas-tool--text" onClick={arrange} title="按固定流程重新整理节点位置">
          <LayoutGrid size={14} aria-hidden="true" />
          <span>自动整理</span>
        </button>
        <span className="canvas-toolbar__divider" aria-hidden="true" />
        <button type="button" className="canvas-tool" onClick={() => void reactFlow.zoomIn({ duration: 160 })} aria-label="放大画布" title="放大">
          <ZoomIn size={15} aria-hidden="true" />
        </button>
        <button type="button" className="canvas-tool" onClick={() => void reactFlow.zoomOut({ duration: 160 })} aria-label="缩小画布" title="缩小">
          <ZoomOut size={15} aria-hidden="true" />
        </button>
        <button type="button" className="canvas-tool" onClick={() => fitCanvas(220, 0)} aria-label="适应画布" title="适应画布">
          <Maximize2 size={14} aria-hidden="true" />
        </button>
      </div>

      {project && !project.asset ? (
        <button type="button" className="canvas-empty-hint" onClick={() => selectNode('import')}>
          <span className="canvas-empty-hint__icon" aria-hidden="true">
            <MousePointerClick size={17} />
          </span>
          <span>
            <strong>从右侧「素材导入」开始</strong>
            <small>选择本地视频即可自动解析；网页链接为实验性增强路径。</small>
          </span>
        </button>
      ) : null}

      <div className="canvas-legend" aria-hidden="true">
        <span><i className="legend-dot legend-dot--active" /> 任务运行时高亮</span>
        <span><i className="legend-dot" /> 固定连线</span>
        {selectedNode === 'export' && project?.currentRun ? <span className="canvas-legend__tip">交付台已同步打开</span> : null}
      </div>
    </div>
  );
}

export function FlowCanvas() {
  return (
    <div className="canvas-wrap">
      <ReactFlowProvider>
        <FlowInner />
      </ReactFlowProvider>
    </div>
  );
}

export function GraphEdgeSummary({ edge }: { edge: GraphEdgeView }) {
  return <span>{edge.source} → {edge.target}</span>;
}
