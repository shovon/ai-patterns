import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  NODE_SPECS,
  type AnyFlowNode,
  type FlowEdge,
  type FlowGraph,
  type NodeKind,
  type PortDef,
  type PortDirection,
  type PortKind,
} from "../../shared/graph.ts";
import {
  NODE_WIDTH,
  NodeCard,
  PORT_ROW_HEIGHT,
  PORTS_TOP,
  type NodeRuntimeState,
} from "./NodeCard.tsx";

type CanvasProps = {
  graph: FlowGraph;
  activeNodeIds: ReadonlySet<string>;
  nodeStates: Readonly<Record<string, NodeRuntimeState>>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onMoveNode: (id: string, x: number, y: number) => void;
  onDropNewNode: (kind: NodeKind, x: number, y: number) => void;
  onAddEdge: (
    fromNode: string,
    fromPort: string,
    toNode: string,
    toPort: string,
  ) => void;
  onDeleteNode: (id: string) => void;
  onDeleteEdge: (id: string) => void;
  fitTrigger: number;
};

type ConnectingState = {
  nodeId: string;
  portId: string;
  direction: PortDirection;
  kind: PortKind;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
};

const getPortPosition = (
  node: AnyFlowNode,
  portId: string,
  direction: PortDirection,
): { x: number; y: number } => {
  const spec = NODE_SPECS[node.kind];
  const list = direction === "in" ? spec.inputs : spec.outputs;
  const idx = Math.max(
    0,
    list.findIndex((p) => p.id === portId),
  );
  return {
    x: direction === "in" ? node.x : node.x + NODE_WIDTH,
    y: node.y + PORTS_TOP + idx * PORT_ROW_HEIGHT + PORT_ROW_HEIGHT / 2,
  };
};

const bezierPath = (x1: number, y1: number, x2: number, y2: number): string => {
  const dx = Math.max(60, Math.abs(x2 - x1) * 0.52);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
};

export function Canvas({
  graph,
  activeNodeIds,
  nodeStates,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onMoveNode,
  onDropNewNode,
  onAddEdge,
  onDeleteNode,
  onDeleteEdge,
  fitTrigger,
}: CanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef(graph.nodes);
  nodesRef.current = graph.nodes;
  const [pan, setPan] = useState({ x: 30, y: 30 });
  const [zoom, setZoom] = useState(0.92);

  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [panning, setPanning] = useState<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  const [connecting, setConnecting] = useState<ConnectingState | null>(null);

  const screenToCanvas = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan, zoom],
  );

  const fitView = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    const nodes = nodesRef.current;
    if (!rect || nodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + NODE_WIDTH);
      maxY = Math.max(maxY, n.y + 152);
    }
    const padding = 36;
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(200, maxY - minY);
    const nextZoom = Math.max(
      0.42,
      Math.min(
        1.05,
        Math.min(
          (rect.width - padding * 2) / contentW,
          (rect.height - padding * 2) / contentH,
        ),
      ),
    );
    setZoom(nextZoom);
    setPan({
      x: (rect.width - contentW * nextZoom) / 2 - minX * nextZoom,
      y: (rect.height - contentH * nextZoom) / 2 - minY * nextZoom,
    });
  }, []);

  // Auto-fit when preset changes or user clicks Fit View
  useEffect(() => {
    const raf = requestAnimationFrame(() => fitView());
    return () => cancelAnimationFrame(raf);
  }, [fitTrigger, graph.id, fitView]);

  // Global pointer move/up handlers for smooth dragging & wiring
  useEffect(() => {
    if (!draggingNode && !panning && !connecting) return;

    const handleMove = (e: PointerEvent) => {
      if (draggingNode) {
        const dx = (e.clientX - draggingNode.startClientX) / zoom;
        const dy = (e.clientY - draggingNode.startClientY) / zoom;
        onMoveNode(
          draggingNode.id,
          Math.round(draggingNode.origX + dx),
          Math.round(draggingNode.origY + dy),
        );
      } else if (panning) {
        setPan({
          x: panning.origPanX + (e.clientX - panning.startClientX),
          y: panning.origPanY + (e.clientY - panning.startClientY),
        });
      } else if (connecting) {
        const pt = screenToCanvas(e.clientX, e.clientY);
        setConnecting((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
      }
    };

    const handleUp = () => {
      setDraggingNode(null);
      setPanning(null);
      setConnecting(null);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [draggingNode, panning, connecting, zoom, onMoveNode, screenToCanvas]);

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    onSelectNode(null);
    onSelectEdge(null);
    setPanning({
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    });
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    const nextZoom = Math.max(0.35, Math.min(1.6, zoom * factor));
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const worldX = (mouseX - pan.x) / zoom;
    const worldY = (mouseY - pan.y) / zoom;
    setZoom(nextZoom);
    setPan({
      x: mouseX - worldX * nextZoom,
      y: mouseY - worldY * nextZoom,
    });
  };

  const handlePointerDownNode = (e: ReactPointerEvent, node: AnyFlowNode) => {
    e.stopPropagation();
    onSelectNode(node.id);
    onSelectEdge(null);
    setDraggingNode({
      id: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.x,
      origY: node.y,
    });
  };

  const handleStartConnect = (
    e: ReactPointerEvent,
    nodeId: string,
    port: PortDef,
    direction: PortDirection,
  ) => {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const pos = getPortPosition(node, port.id, direction);
    const cur = screenToCanvas(e.clientX, e.clientY);
    setConnecting({
      nodeId,
      portId: port.id,
      direction,
      kind: port.kind,
      startX: pos.x,
      startY: pos.y,
      curX: cur.x,
      curY: cur.y,
    });
  };

  const handleFinishConnect = (
    targetNodeId: string,
    targetPort: PortDef,
    targetDirection: PortDirection,
  ) => {
    if (!connecting) return;
    if (
      connecting.nodeId !== targetNodeId &&
      connecting.direction !== targetDirection &&
      connecting.kind === targetPort.kind
    ) {
      if (connecting.direction === "out") {
        onAddEdge(connecting.nodeId, connecting.portId, targetNodeId, targetPort.id);
      } else {
        onAddEdge(targetNodeId, targetPort.id, connecting.nodeId, connecting.portId);
      }
    }
    setConnecting(null);
  };

  const handleDragOver = (e: ReactDragEvent) => {
    if (e.dataTransfer.types.includes("application/x-flow-node-kind")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDrop = (e: ReactDragEvent) => {
    const kind = e.dataTransfer.getData("application/x-flow-node-kind") as NodeKind;
    if (!kind || !(kind in NODE_SPECS)) return;
    e.preventDefault();
    const pt = screenToCanvas(e.clientX, e.clientY);
    onDropNewNode(kind, pt.x - NODE_WIDTH / 2, pt.y - 45);
  };

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const isEdgeActive = (edge: FlowEdge): boolean => {
    const fromState = nodeStates[edge.fromNode]?.status;
    const toState = nodeStates[edge.toNode]?.status;
    return (
      fromState === "running" ||
      toState === "running" ||
      fromState === "fallback" ||
      toState === "fallback"
    );
  };

  return (
    <div
      ref={containerRef}
      onPointerDown={handleCanvasPointerDown}
      onWheel={handleWheel}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className="studio-grid relative h-full flex-1 overflow-hidden select-none"
      style={{
        cursor: panning ? "grabbing" : connecting ? "crosshair" : "default",
      }}
    >
      {/* Transformed world layer */}
      <div
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: "0 0",
        }}
        className="absolute top-0 left-0 h-0 w-0"
      >
        {/* SVG Edges Layer */}
        <svg
          className="pointer-events-none absolute top-0 left-0 overflow-visible"
          width="1"
          height="1"
        >
          {graph.edges.map((edge) => {
            const from = byId.get(edge.fromNode);
            const to = byId.get(edge.toNode);
            if (!from || !to) return null;
            const p1 = getPortPosition(from, edge.fromPort, "out");
            const p2 = getPortPosition(to, edge.toPort, "in");
            const d = bezierPath(p1.x, p1.y, p2.x, p2.y);

            const outSpec = NODE_SPECS[from.kind].outputs.find(
              (o) => o.id === edge.fromPort,
            );
            const isTool = outSpec?.kind === "tool";
            const active = isEdgeActive(edge);
            const selected = selectedEdgeId === edge.id;
            const strokeColor = selected
              ? "#f43f5e"
              : isTool
                ? active
                  ? "#34d399"
                  : "#10b981aa"
                : active
                  ? "#c4b5fd"
                  : "#8b5cf6aa";

            return (
              <g key={edge.id}>
                {/* Wide invisible hit target for easy click-to-select/delete */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  className="pointer-events-auto cursor-pointer"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onSelectNode(null);
                    onSelectEdge(edge.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onDeleteEdge(edge.id);
                  }}
                />
                {/* Soft glow under active or selected wire */}
                {(active || selected) && (
                  <path
                    d={d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={6}
                    strokeOpacity={0.28}
                  />
                )}
                {/* Primary wire */}
                <path
                  d={d}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={active || selected ? 3 : 2.25}
                  className={active ? "wire-active" : undefined}
                />
              </g>
            );
          })}

          {/* Live wire preview while dragging from a port */}
          {connecting && (
            <path
              d={
                connecting.direction === "out"
                  ? bezierPath(
                      connecting.startX,
                      connecting.startY,
                      connecting.curX,
                      connecting.curY,
                    )
                  : bezierPath(
                      connecting.curX,
                      connecting.curY,
                      connecting.startX,
                      connecting.startY,
                    )
              }
              fill="none"
              stroke={connecting.kind === "tool" ? "#34d399" : "#a78bfa"}
              strokeWidth={2.5}
              strokeDasharray="6 4"
            />
          )}
        </svg>

        {/* HTML Nodes Layer */}
        {graph.nodes.map((node) => (
          <NodeCard
            key={node.id}
            node={node}
            selected={selectedNodeId === node.id}
            inActiveGraph={activeNodeIds.has(node.id)}
            runtime={nodeStates[node.id]}
            connectingFrom={connecting}
            onPointerDownNode={handlePointerDownNode}
            onStartConnect={handleStartConnect}
            onFinishConnect={handleFinishConnect}
            onDeleteNode={onDeleteNode}
          />
        ))}
      </div>

      {/* Bottom-left zoom controls & selected-edge quick delete */}
      <div className="pointer-events-auto absolute bottom-3 left-3 flex items-center gap-2">
        <div className="flex items-center overflow-hidden rounded-lg border border-slate-800 bg-[#0d1018]/90 text-xs text-slate-300 backdrop-blur">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.1).toFixed(2)))}
            className="px-2.5 py-1.5 hover:bg-slate-800"
          >
            −
          </button>
          <span className="min-w-[46px] text-center font-mono text-[11px] text-slate-400">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}
            className="px-2.5 py-1.5 hover:bg-slate-800"
          >
            +
          </button>
          <button
            type="button"
            onClick={fitView}
            className="border-l border-slate-800 px-2.5 py-1.5 text-[11px] hover:bg-slate-800"
          >
            Fit
          </button>
        </div>

        {selectedEdgeId && (
          <button
            type="button"
            onClick={() => onDeleteEdge(selectedEdgeId)}
            className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
          >
            Delete Wire
          </button>
        )}
      </div>

      {/* Bottom-right subtle legend */}
      <div className="pointer-events-none absolute right-3 bottom-3 hidden items-center gap-3 rounded-lg border border-slate-800/80 bg-[#0d1018]/85 px-3 py-1.5 text-[11px] text-slate-400 backdrop-blur xl:flex">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-violet-400" />
          Provider
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          Tool
        </span>
        <span className="text-slate-600">·</span>
        <span className="text-slate-500">Double-click wire to disconnect</span>
      </div>
    </div>
  );
}
