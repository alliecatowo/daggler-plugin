import { JobNodeCard, StemAction } from "./atlas/job-node";
import type { WorkflowInspection } from "@daggler/workflow";
import type { RunWorkflowOrigin } from "@daggler/ci-contracts";
import {
  matchingGraphExecution,
  projectJobEvidence,
  type GraphExecution,
  type JobEvidence,
} from "./workflow-graph-evidence";
import {
  Branch,
  Expand,
  Minus,
  Plus,
} from "@openai/apps-sdk-ui/components/Icon";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BaseEdge,
  getSmoothStepPath,
  type EdgeProps,
  type OnConnectEnd,
  type ReactFlowInstance,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
  type XYPosition,
  useReactFlow,
  useNodesInitialized,
  useStore,
  useUpdateNodeInternals,
} from "@xyflow/react";
import { z } from "zod";
import "./investigation.css";

type WorkflowJob = WorkflowInspection["jobs"][number];
type JobNode = Node<
  {
    job: WorkflowJob;
    evidence: JobEvidence;
    selected: boolean;
    pending?: boolean;
    vertical?: boolean;
    hasIncoming: boolean;
    hasOutgoing: boolean;
    editable?: boolean;
    onAddDependent?: () => void;
    onReviewJob?: (jobId: number) => void;
  },
  "job"
>;

function JobTile({
  id,
  data: {
    job,
    evidence,
    selected,
    pending,
    vertical,
    hasIncoming,
    hasOutgoing,
    editable,
    onAddDependent,
    onReviewJob,
  },
}: NodeProps<JobNode>) {
  const { rerunJobId } = evidence;
  const targetVisible = Boolean(hasIncoming || editable);
  const sourceVisible = Boolean(hasOutgoing || editable);
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    // A workflow edit can add ports without changing the measured card size.
    updateNodeInternals(id);
  }, [
    id,
    targetVisible,
    sourceVisible,
    editable,
    vertical,
    updateNodeInternals,
  ]);
  return (
    <JobNodeCard
      job={job}
      evidence={evidence}
      selected={selected}
      pending={pending}
      vertical={vertical}
      onReviewJob={
        onReviewJob && rerunJobId ? () => onReviewJob(rerunJobId) : undefined
      }
    >
      {targetVisible && (
        <Handle
          type="target"
          position={vertical ? Position.Top : Position.Left}
          isConnectable={editable}
        />
      )}
      {sourceVisible && (
        <Handle
          type="source"
          title={
            editable
              ? "Drag to connect a job or create one on the canvas"
              : undefined
          }
          position={vertical ? Position.Bottom : Position.Right}
          isConnectable={editable}
        >
          {onAddDependent && (
            <div className="atlas-outlet">
              <StemAction
                label={"Add job after " + job.name}
                onActivate={onAddDependent}
              />
            </div>
          )}
        </Handle>
      )}
    </JobNodeCard>
  );
}

type Dependency = Edge<
  { onInsert?: (source: string, target: string) => void },
  "dependency"
>;

function DependencyEdge(props: EdgeProps<Dependency>) {
  const [path, x, y] = getSmoothStepPath(props);
  const insert = props.data?.onInsert;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        style={props.style}
        interactionWidth={28}
      />
      {insert && (
        <foreignObject
          className="atlas-edge-outlet"
          x={x - 16}
          y={y - 16}
          width={32}
          height={32}
        >
          <StemAction
            label={`Insert job between ${props.source} and ${props.target}`}
            onActivate={() => insert(props.source, props.target)}
          />
        </foreignObject>
      )}
    </>
  );
}

export const JOB_DRAG_TYPE = "application/x-daggler-job";
export type JobPlacement = { jobId: string; position: XYPosition };

function layoutCoordinates(position: XYPosition, vertical: boolean) {
  return vertical ? { x: position.y / 0.6, y: position.x / 0.88 } : position;
}

function clientPoint(event: MouseEvent | TouchEvent) {
  const pointer = "changedTouches" in event ? event.changedTouches[0] : event;
  return pointer ? { x: pointer.clientX, y: pointer.clientY } : null;
}

const edgeTypes = { dependency: DependencyEdge };
const nodeTypes = { job: JobTile };
const fitOptions = { padding: 0.18, maxZoom: 1.1 };
const edgeOptions = {
  type: "dependency",
  markerEnd: {
    type: MarkerType.ArrowClosed,
    color: "var(--atlas-edge, var(--color-text-tertiary))",
  },
};

function wouldCreateCycle(
  edges: ReadonlyArray<{ source: string; target: string }>,
  source: string,
  target: string,
): boolean {
  if (source === target) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.source) ?? [];
    list.push(edge.target);
    adjacency.set(edge.source, list);
  }
  const visited = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === source) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

function GraphControls({ dragging }: { dragging: boolean }) {
  const flow = useReactFlow();
  const initialized = useNodesInitialized();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const lastSize = useRef({ width: 0, height: 0 });
  useEffect(() => {
    if (
      !initialized ||
      !flow.viewportInitialized ||
      dragging ||
      width < 2 ||
      height < 2
    )
      return;
    if (width === lastSize.current.width && height === lastSize.current.height)
      return;
    // Hosts can mount the graph while its enclosing sheet is still collapsed.
    const frame = requestAnimationFrame(() => {
      lastSize.current = { width, height };
      void flow.fitView(fitOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [width, height, initialized, dragging, flow]);
  return (
    <div className="atlas-graph-controls" role="group" aria-label="Graph zoom">
      <Button
        size="sm"
        color="secondary"
        variant="ghost"
        uniform
        aria-label="Zoom out"
        title="Zoom out"
        onClick={() => void flow.zoomOut()}
      >
        <Minus aria-hidden="true" />
      </Button>
      <Button
        size="sm"
        color="secondary"
        variant="ghost"
        uniform
        aria-label="Zoom in"
        title="Zoom in"
        onClick={() => void flow.zoomIn()}
      >
        <Plus aria-hidden="true" />
      </Button>
      <Button
        size="sm"
        color="secondary"
        variant="ghost"
        uniform
        title="Fit graph"
        aria-label="Fit graph"
        onClick={() => void flow.fitView(fitOptions)}
      >
        <Expand aria-hidden="true" />
      </Button>
    </div>
  );
}

function initialNodes(
  inspection: WorkflowInspection,
  evidence: ReadonlyMap<string, JobEvidence>,
): JobNode[] {
  const incoming = new Map(inspection.jobs.map(({ id }) => [id, 0]));
  const outgoing = new Map<string, string[]>();
  const hasIncoming = new Set<string>();
  for (const { source, target } of inspection.edges) {
    if (!incoming.has(source) || !incoming.has(target)) continue;
    incoming.set(target, incoming.get(target)! + 1);
    hasIncoming.add(target);
    const next = outgoing.get(source) ?? [];
    next.push(target);
    outgoing.set(source, next);
  }

  const queue = inspection.jobs
    .filter(({ id }) => !incoming.get(id))
    .map(({ id }) => id);
  const column = new Map(queue.map((id) => [id, 0]));
  for (let position = 0; position < queue.length; position++) {
    const id = queue[position];
    for (const target of outgoing.get(id) ?? []) {
      const remaining = incoming.get(target)! - 1;
      incoming.set(target, remaining);
      column.set(
        target,
        Math.max(column.get(target) ?? 0, column.get(id)! + 1),
      );
      if (remaining === 0) queue.push(target);
    }
  }

  // Move short branches closer to their downstream jobs so their edges cross fewer columns.
  for (const id of [...queue].reverse()) {
    const targets = outgoing.get(id);
    if (
      targets?.length &&
      targets.every((target) => incoming.get(target) === 0)
    ) {
      column.set(
        id,
        targets.reduce(
          (rank, target) => Math.min(rank, column.get(target)!),
          Infinity,
        ) - 1,
      );
    }
  }

  const fallbackColumn =
    queue.reduce((max, id) => Math.max(max, column.get(id)!), -1) + 1;
  const groupSizes = new Map<number, number>();
  const groupIndices = new Map<number, number>();
  const columnFor = (id: string) =>
    incoming.get(id) === 0 ? column.get(id)! : fallbackColumn;

  for (const { id } of inspection.jobs) {
    const index = columnFor(id);
    groupSizes.set(index, (groupSizes.get(index) ?? 0) + 1);
  }
  return inspection.jobs.map((job) => {
    const index = columnFor(job.id);
    const row = groupIndices.get(index) ?? 0;
    groupIndices.set(index, row + 1);
    return {
      id: job.id,
      type: "job",
      ariaLabel: `Inspect ${job.name} job`,
      position: {
        x: index * 275,
        y: (row - (groupSizes.get(index)! - 1) / 2) * 188,
      },
      data: {
        job,
        evidence: evidence.get(job.id)!,
        selected: false,
        hasIncoming: hasIncoming.has(job.id),
        hasOutgoing: outgoing.has(job.id),
      },
    };
  });
}

const storedLayout = z.array(
  z.tuple([z.string(), z.object({ x: z.number(), y: z.number() })]),
);

function readLayout(key?: string): Map<string, XYPosition> {
  if (key) {
    try {
      const value = sessionStorage.getItem(key);
      if (value) {
        const saved = storedLayout.safeParse(JSON.parse(value));
        if (saved.success) return new Map(saved.data);
      }
    } catch {
      // Embedded hosts can disable browser storage.
    }
  }
  return new Map();
}

type WorkflowGraphProps = {
  inspection: WorkflowInspection;
  source: string;
  origin?: RunWorkflowOrigin;
  execution?: GraphExecution;
  onReviewExecution?: () => void;
  onReviewJob?: (jobId: number) => void;
  draftId?: string;
  selectedJobId: string | null;
  pendingJob?: { prerequisite?: string };
  theme: "dark" | "light";
  onSelect: (id: string | null, picker?: HTMLSelectElement) => void;
  onConnect?: (from: string, to: string) => void;
  onDisconnect?: (from: string, to: string) => Promise<boolean>;
  onAddDependent?: (id: string) => void;
  onInsertBetween?: (source: string, target: string) => void;
  onCreateAt?: (position: XYPosition, prerequisite?: string) => void;
  placement?: JobPlacement | null;
  onPlacementApplied?: () => void;
};

export function WorkflowGraph({
  inspection,
  source,
  origin,
  execution,
  onReviewExecution,
  onReviewJob,
  draftId,
  selectedJobId,
  pendingJob,
  theme,
  onSelect,
  onConnect,
  onDisconnect,
  onAddDependent,
  onInsertBetween,
  onCreateAt,
  placement,
  onPlacementApplied,
}: WorkflowGraphProps) {
  const [vertical, setVertical] = useState(
    () => window.matchMedia("(max-width: 600px)").matches,
  );
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 600px)");
    const change = () => {
      setVertical(narrow.matches);
      setMeasurements(new Map());
      setDragging(false);
    };
    narrow.addEventListener("change", change);
    return () => narrow.removeEventListener("change", change);
  }, []);
  // Keep one saved layout. A rotated projection gives narrow hosts readable stages.
  const project = (position: XYPosition) =>
    vertical ? { x: position.y * 0.88, y: position.x * 0.6 } : position;
  const layoutKey = draftId ? `daggler:layout:${draftId}` : undefined;
  const [positions, setPositions] = useState(() => readLayout(layoutKey));
  const [measurements, setMeasurements] = useState(
    () => new Map<string, JobNode["measured"]>(),
  );
  const [dragging, setDragging] = useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  useEffect(() => {
    if (!layoutKey || dragging || positions.size === 0) return;
    try {
      sessionStorage.setItem(layoutKey, JSON.stringify([...positions]));
    } catch {
      // The graph remains usable when storage is unavailable.
    }
  }, [dragging, layoutKey, positions]);
  const exactExecution = matchingGraphExecution(origin, execution);
  const nodes = useMemo(
    () =>
      initialNodes(
        inspection,
        projectJobEvidence(source, inspection, exactExecution, Boolean(origin)),
      ),
    [source, inspection, exactExecution, origin],
  );
  const pendingId = ":new-job";
  const pendingParent = pendingJob?.prerequisite
    ? nodes.find(({ id }) => id === pendingJob.prerequisite)
    : undefined;
  const parentPosition = pendingParent
    ? (positions.get(pendingParent.id) ?? pendingParent.position)
    : undefined;
  const canvasNodes: JobNode[] = pendingJob
    ? [
        ...nodes,
        {
          id: pendingId,
          type: "job",
          ariaLabel: "New job, not yet added to YAML",
          draggable: false,
          selectable: false,
          position: parentPosition
            ? { x: parentPosition.x + 275, y: parentPosition.y + 145 }
            : {
                x: 0,
                y:
                  Math.max(
                    0,
                    ...nodes.map(
                      ({ id, position }) => (positions.get(id) ?? position).y,
                    ),
                  ) + 164,
              },
          data: {
            job: { id: pendingId, name: "New job", runsOn: null, steps: [] },
            evidence: {
              source: "missing",
              tone: "quiet",
              label: "No run",
              steps: [],
            },
            pending: true,
            selected: true,
            hasIncoming: Boolean(pendingParent),
            hasOutgoing: false,
          },
        },
      ]
    : nodes;
  const flow = useRef<ReactFlowInstance<JobNode, Dependency> | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const connectionStart = useRef<XYPosition | null>(null);
  const [placedNode, setPlacedNode] = useState<string | null>(null);
  useEffect(() => {
    if (pendingJob) setPlacedNode(pendingId);
    else setPlacedNode((prior) => (prior === pendingId ? null : prior));
  }, [pendingJob, pendingId]);
  useEffect(() => {
    if (!placement || !nodes.some((node) => node.id === placement.jobId))
      return;
    setPositions((prior) =>
      new Map(prior).set(placement.jobId, placement.position),
    );
    setPlacedNode(placement.jobId);
    onPlacementApplied?.();
  }, [placement, nodes, onPlacementApplied]);
  useEffect(() => {
    if (!placedNode || !measurements.get(placedNode)?.width) return;
    const frame = requestAnimationFrame(() => {
      void flow.current?.fitView(fitOptions);
      setPlacedNode(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [measurements, placedNode]);

  function createAt(point: XYPosition, prerequisite?: string) {
    const pane = container.current?.querySelector(".react-flow__pane");
    const hit = document.elementFromPoint(point.x, point.y);
    if (
      !pane ||
      !hit ||
      !(
        hit === pane ||
        (pane.contains(hit) &&
          !hit.closest(
            ".react-flow__node, .react-flow__edge, .react-flow__panel",
          ))
      ) ||
      !flow.current
    )
      return;
    const { x, y } = flow.current.screenToFlowPosition(point);
    // Place the dependency's input port at the drop. Center an independent job.
    const topLeft = {
      x: x - (vertical ? 74 : prerequisite ? 0 : 93),
      y: y - (vertical && prerequisite ? 0 : 45),
    };
    onCreateAt?.(layoutCoordinates(topLeft, vertical), prerequisite);
  }

  const endConnection: OnConnectEnd = (event, connection) => {
    const start = connectionStart.current;
    connectionStart.current = null;
    const point = clientPoint(event);
    if (
      !onCreateAt ||
      !point ||
      !start ||
      connection.toNode ||
      connection.isValid ||
      connection.fromHandle?.type !== "source" ||
      !connection.fromNode
    )
      return;
    if (Math.hypot(point.x - start.x, point.y - start.y) < 6) return;
    createAt(point, connection.fromNode.id);
  };
  const nodeIds = new Set(nodes.map(({ id }) => id));
  const edges = inspection.edges
    .filter(({ source, target }) => nodeIds.has(source) && nodeIds.has(target))
    .map(({ source, target }): Dependency => {
      const id = JSON.stringify([source, target]);
      return {
        id,
        source,
        target,
        type: "dependency",
        data: { onInsert: onInsertBetween },
        ariaLabel: `Dependency from ${source} to ${target}`,
        selected:
          Boolean(onDisconnect || onInsertBetween) && id === selectedEdgeId,
        selectable: Boolean(onDisconnect || onInsertBetween),
        focusable: Boolean(onDisconnect || onInsertBetween),
      };
    });
  if (pendingParent) {
    edges.push({
      id: pendingId,
      source: pendingParent.id,
      target: pendingId,
      type: "dependency",
      selectable: false,
      focusable: false,
      style: { strokeDasharray: "4 4" },
    });
  }
  const selectedEdge = edges.find(({ selected }) => selected);

  const updateEdges: OnEdgesChange<Dependency> = (changes) => {
    const selection = changes.find(
      (change) => change.type === "select" && change.selected,
    );
    if (selection?.type === "select") {
      setSelectedEdgeId(selection.id);
      onSelect(null);
    } else if (changes.some((change) => change.type === "select")) {
      setSelectedEdgeId(null);
    }
  };

  async function disconnect() {
    if (!selectedEdge || !onDisconnect || disconnecting) return;
    const { id, source, target } = selectedEdge;
    setDisconnecting(true);
    try {
      if (await onDisconnect(source, target)) {
        setSelectedEdgeId((prior) => (prior === id ? null : prior));
      }
    } finally {
      setDisconnecting(false);
    }
  }

  const updateNodes: OnNodesChange<JobNode> = (changes) => {
    const selectionChanges = changes.filter(
      (change) => change.type === "select",
    );
    const selected = selectionChanges.find((change) => change.selected);
    if (selected?.type === "select") {
      setSelectedEdgeId(null);
      onSelect(selected.id);
    } else if (selectionChanges.length > 0) {
      onSelect(null);
    }
    const dimensions = changes.filter((change) => change.type === "dimensions");
    if (dimensions.length) {
      setMeasurements((prior) => {
        let next = prior;
        for (const { id, dimensions: measured } of dimensions) {
          const old = next.get(id);
          if (
            measured &&
            (old?.width !== measured.width || old?.height !== measured.height)
          ) {
            if (next === prior) next = new Map(prior);
            next.set(id, measured);
          }
        }
        return next;
      });
    }
    const moved = changes.filter((change) => change.type === "position");
    if (moved.some(({ position }) => position)) {
      setPositions((prior) => {
        const next = new Map(prior);
        for (const { id, position } of moved) {
          if (position) next.set(id, layoutCoordinates(position, vertical));
        }
        return next;
      });
    }
  };

  return (
    <div
      ref={container}
      className="graph"
      onDragOver={(event) => {
        if (!onCreateAt || !event.dataTransfer.types.includes(JOB_DRAG_TYPE))
          return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        if (!onCreateAt || event.dataTransfer.getData(JOB_DRAG_TYPE) !== "job")
          return;
        event.preventDefault();
        createAt({ x: event.clientX, y: event.clientY });
      }}
      data-vertical={vertical}
      aria-label="GitHub Actions job dependencies"
    >
      <div className="graph-canvas">
        <ReactFlow<JobNode, Dependency>
          key={vertical ? "vertical" : "horizontal"}
          nodes={canvasNodes.map((node) => ({
            ...node,
            position: project(positions.get(node.id) ?? node.position),
            // React Flow hides nodes and their edges when controlled measurements are lost.
            measured: measurements.get(node.id),
            selected: node.id === selectedJobId || node.data.pending,
            data: {
              ...node.data,
              vertical,
              editable: Boolean(onConnect) && !node.data.pending,
              onReviewJob,
              onAddDependent:
                !node.data.pending && onAddDependent
                  ? () => onAddDependent(node.id)
                  : undefined,
              selected: node.id === selectedJobId || Boolean(node.data.pending),
            },
          }))}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={edgeOptions}
          colorMode={theme}
          minZoom={0.05}
          maxZoom={2}
          deleteKeyCode={null}
          nodesConnectable={Boolean(onConnect)}
          isValidConnection={({ source, target }) =>
            Boolean(source && target) &&
            !inspection.edges.some(
              (edge) => edge.source === source && edge.target === target,
            ) &&
            !wouldCreateCycle(inspection.edges, source, target)
          }
          onInit={(instance) => {
            flow.current = instance;
          }}
          onConnectStart={(event) => {
            connectionStart.current = clientPoint(event);
          }}
          onConnectEnd={endConnection}
          onConnect={({ source, target }) => onConnect?.(source, target)}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          onNodeDragStart={() => setDragging(true)}
          onNodeDragStop={() => setDragging(false)}
          onNodesChange={updateNodes}
          onEdgesChange={updateEdges}
          onPaneClick={() => {
            setSelectedEdgeId(null);
            onSelect(null);
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={12} size={0.8} color="var(--atlas-dot)" />
          <Panel position="top-left" className="graph-canvas-tools">
            {(!vertical || inspection.jobs.length < 2 || exactExecution) && (
              <div className="graph-label">
                <Branch aria-hidden="true" />
                {exactExecution
                  ? `Run ${exactExecution.run.id} · Attempt ${exactExecution.run.attempt}`
                  : "Dependencies"}
              </div>
            )}
            {vertical && inspection.jobs.length > 1 && (
              <select
                className="graph-label graph-job-picker"
                aria-label="Inspect a graph job"
                value={selectedJobId ?? ""}
                onChange={(event) => {
                  setSelectedEdgeId(null);
                  onSelect(
                    event.currentTarget.value || null,
                    event.currentTarget,
                  );
                }}
              >
                <option value="">Choose job</option>
                {inspection.jobs.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name === id ? name : `${name} (${id})`}
                  </option>
                ))}
              </select>
            )}
          </Panel>
          {exactExecution && onReviewExecution && (
            <Panel position="top-right" className="graph-run-actions">
              <Button
                size="sm"
                color="secondary"
                variant="outline"
                onClick={onReviewExecution}
              >
                {exactExecution.sandboxControls?.rerun
                  ? "Review rerun"
                  : "View attempt"}
              </Button>
            </Panel>
          )}
          {selectedEdge && onDisconnect && (
            <Panel position="bottom-left">
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                aria-label={`Disconnect ${selectedEdge.source} from ${selectedEdge.target}`}
                disabled={disconnecting}
                onClick={() => void disconnect()}
              >
                Disconnect dependency
              </Button>
            </Panel>
          )}
          <Panel position="bottom-right">
            <GraphControls dragging={dragging} />
          </Panel>
        </ReactFlow>
      </div>
    </div>
  );
}
