import type { WorkflowEdge, WorkflowInspection } from "@daggler/workflow";
import {
  Branch,
  Expand,
  PlusSm12px,
  Code,
} from "@openai/apps-sdk-ui/components/Icon";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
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
  useNodesInitialized,
  useReactFlow,
  useStore,
} from "@xyflow/react";
import { z } from "zod";
import "./investigation.css";

type WorkflowJob = WorkflowInspection["jobs"][number];
type JobNode = Node<
  {
    job: WorkflowJob;
    selected: boolean;
    vertical?: boolean;
    hasIncoming: boolean;
    hasOutgoing: boolean;
    editable?: boolean;
    onAddDependent?: (trigger: HTMLButtonElement) => void;
  },
  "job"
>;

export function stepCount(count: number) {
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

function JobTile({
  data: {
    job,
    selected,
    vertical,
    hasIncoming,
    hasOutgoing,
    editable,
    onAddDependent,
  },
}: NodeProps<JobNode>) {
  return (
    <div className="job-tile" data-selected={selected}>
      {(hasIncoming || editable) && (
        <Handle
          type="target"
          position={vertical ? Position.Top : Position.Left}
          isConnectable={editable}
        />
      )}
      <div className="node-heading">
        <strong title={job.name}>{job.name}</strong>
        <code title={job.runsOn ?? undefined}>
          {job.runsOn ?? "Reusable workflow"}
        </code>
      </div>
      <div className="node-outline">
        {job.steps.slice(0, 2).map((step, i) => (
          <div className="node-step" key={i}>
            <Code aria-hidden="true" />
            <span title={step.name}>{step.name}</span>
          </div>
        ))}
        {job.steps.length > 2 && (
          <small>+{job.steps.length - 2} more steps</small>
        )}
        {job.steps.length === 0 && <small>{stepCount(0)}</small>}
      </div>
      {onAddDependent && (
        <div className="job-stem nodrag nopan">
          <Button
            className="job-stem-add"
            color="secondary"
            variant="outline"
            size="xs"
            uniform
            title={`Add job after ${job.name}`}
            aria-label={`Add job after ${job.name}`}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ")
                event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onAddDependent(event.currentTarget);
            }}
          >
            <PlusSm12px aria-hidden="true" />
          </Button>
        </div>
      )}
      {(hasOutgoing || editable) && (
        <Handle
          type="source"
          position={vertical ? Position.Bottom : Position.Right}
          isConnectable={editable}
        />
      )}
    </div>
  );
}

const nodeTypes = { job: JobTile };
const fitOptions = { padding: 0.18, maxZoom: 1.15 };
const edgeOptions = {
  type: "smoothstep",
  markerEnd: {
    type: MarkerType.ArrowClosed,
    color: "var(--color-text-tertiary)",
  },
};

function FitButton() {
  const flow = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const canvasMeasured = useStore(
    ({ width, height }) => width > 0 && height > 0,
  );
  const initiallyFitted = useRef(false);
  useEffect(() => {
    // The canvas mounts hidden when a file opens in YAML. Wait for its visible size.
    if (
      initiallyFitted.current ||
      !flow.viewportInitialized ||
      !canvasMeasured ||
      !nodesInitialized
    )
      return;
    initiallyFitted.current = true;
    void flow.fitView(fitOptions);
  }, [canvasMeasured, flow, nodesInitialized]);

  return (
    <Button
      size="md"
      color="secondary"
      variant="outline"
      uniform
      title="Fit graph"
      aria-label="Fit graph"
      onClick={() => void flow.fitView(fitOptions)}
    >
      <Expand aria-hidden="true" />
    </Button>
  );
}

function initialNodes(inspection: WorkflowInspection): JobNode[] {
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
  draftId?: string;
  selectedJobId: string | null;
  theme: "dark" | "light";
  onSelect: (id: string | null) => void;
  onConnect?: (from: string, to: string) => void;
  onDisconnect?: (from: string, to: string) => Promise<boolean>;
  onAddDependent?: (id: string, trigger: HTMLButtonElement) => void;
  onInsertOnEdge?: (edge: WorkflowEdge, trigger: HTMLButtonElement) => void;
};

export function WorkflowGraph({
  inspection,
  draftId,
  selectedJobId,
  theme,
  onSelect,
  onConnect,
  onDisconnect,
  onAddDependent,
  onInsertOnEdge,
}: WorkflowGraphProps) {
  const [vertical, setVertical] = useState(
    () => window.matchMedia("(max-width: 600px)").matches,
  );
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 600px)");
    const change = () => setVertical(narrow.matches);
    narrow.addEventListener("change", change);
    return () => narrow.removeEventListener("change", change);
  }, []);
  // Keep one saved layout. A rotated projection gives narrow hosts readable stages.
  const project = (position: XYPosition) =>
    vertical ? { x: position.y * 0.88, y: position.x * 0.54 } : position;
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
  const nodes = useMemo(() => initialNodes(inspection), [inspection]);
  const nodeIds = new Set(nodes.map(({ id }) => id));
  const edges = inspection.edges
    .filter(({ source, target }) => nodeIds.has(source) && nodeIds.has(target))
    .map(({ source, target }): Edge => {
      const id = JSON.stringify([source, target]);
      return {
        id,
        source,
        target,
        selected: Boolean(onDisconnect) && id === selectedEdgeId,
        selectable: Boolean(onDisconnect),
        focusable: Boolean(onDisconnect),
      };
    });
  const selectedEdge = edges.find(({ selected }) => selected);

  const updateEdges: OnEdgesChange<Edge> = (changes) => {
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
    const selection = changes.find(
      (change) => change.type === "select" && change.selected,
    );
    if (selection?.type === "select") {
      setSelectedEdgeId(null);
      onSelect(selection.id);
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
          if (position)
            next.set(
              id,
              vertical
                ? { x: position.y / 0.54, y: position.x / 0.88 }
                : position,
            );
        }
        return next;
      });
    }
  };

  return (
    <div
      className="graph"
      data-vertical={vertical}
      aria-label="GitHub Actions job dependencies"
    >
      <ReactFlow
        key={vertical ? "vertical" : "horizontal"}
        nodes={nodes.map((node) => ({
          ...node,
          position: project(positions.get(node.id) ?? node.position),
          // React Flow hides nodes and their edges when controlled measurements are lost.
          measured: measurements.get(node.id),
          selected: node.id === selectedJobId,
          data: {
            ...node.data,
            vertical,
            editable: Boolean(onConnect),
            onAddDependent:
              onAddDependent &&
              ((trigger: HTMLButtonElement) =>
                onAddDependent(node.id, trigger)),
            selected: node.id === selectedJobId,
          },
        }))}
        edges={edges}
        nodeTypes={nodeTypes}
        defaultEdgeOptions={edgeOptions}
        colorMode={theme}
        minZoom={0.05}
        maxZoom={2}
        deleteKeyCode={null}
        nodesConnectable={Boolean(onConnect)}
        isValidConnection={({ source, target }) =>
          source !== target &&
          !inspection.edges.some(
            (edge) => edge.source === source && edge.target === target,
          )
        }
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
        <Background gap={18} size={1.1} color="var(--color-border-default)" />
        <Panel position="top-left" className="graph-label">
          <Branch aria-hidden="true" /> Dependencies
        </Panel>
        {selectedEdge && (
          <Panel position="bottom-left" className="dependency-actions">
            {onInsertOnEdge && (
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                aria-label={`Insert job between ${selectedEdge.source} and ${selectedEdge.target}`}
                onClick={(event) => {
                  const { source, target } = selectedEdge;
                  onInsertOnEdge({ source, target }, event.currentTarget);
                }}
              >
                Insert job
              </Button>
            )}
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
          <FitButton />
        </Panel>
      </ReactFlow>
    </div>
  );
}
