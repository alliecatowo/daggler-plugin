import type { WorkflowInspection } from "@daggler/workflow";
import { Branch, Expand, Terminal } from "@openai/apps-sdk-ui/components/Icon";
import { Button } from "@openai/apps-sdk-ui/components/Button";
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
  type OnNodesChange,
  useNodesState,
  useReactFlow,
} from "@xyflow/react";

type WorkflowJob = WorkflowInspection["jobs"][number];
type JobNode = Node<
  {
    job: WorkflowJob;
    selected: boolean;
    hasIncoming: boolean;
    hasOutgoing: boolean;
  },
  "job"
>;

export function stepCount(count: number) {
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

function JobTile({
  data: { job, selected, hasIncoming, hasOutgoing },
}: NodeProps<JobNode>) {
  return (
    <div className="job-tile" data-selected={selected}>
      {hasIncoming && (
        <Handle type="target" position={Position.Left} isConnectable={false} />
      )}
      <div className="job-tile-icon">
        <Terminal aria-hidden="true" />
      </div>
      <div className="job-tile-copy">
        <strong title={job.name}>{job.name}</strong>
        <span>{stepCount(job.steps.length)}</span>
      </div>
      {hasOutgoing && (
        <Handle type="source" position={Position.Right} isConnectable={false} />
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
        x: index * 218,
        y: (row - (groupSizes.get(index)! - 1) / 2) * 98,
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

type WorkflowGraphProps = {
  inspection: WorkflowInspection;
  selectedJobId: string | null;
  theme: "dark" | "light";
  onSelect: (id: string | null) => void;
};

export function WorkflowGraph({
  inspection,
  selectedJobId,
  theme,
  onSelect,
}: WorkflowGraphProps) {
  const [nodes, , onNodesChange] = useNodesState<JobNode>(
    initialNodes(inspection),
  );
  const nodeIds = new Set(nodes.map(({ id }) => id));
  const edges = inspection.edges
    .filter(({ source, target }) => nodeIds.has(source) && nodeIds.has(target))
    .map(({ source, target }): Edge => ({
      id: JSON.stringify([source, target]),
      source,
      target,
      selectable: false,
      focusable: false,
    }));

  const updateNodes: OnNodesChange<JobNode> = (changes) => {
    const selection = changes.find(
      (change) => change.type === "select" && change.selected,
    );
    if (selection?.type === "select") onSelect(selection.id);
    onNodesChange(changes);
  };

  return (
    <div className="graph" aria-label="GitHub Actions job dependencies">
      <ReactFlow
        nodes={nodes.map((node) => ({
          ...node,
          selected: node.id === selectedJobId,
          data: { ...node.data, selected: node.id === selectedJobId },
        }))}
        edges={edges}
        nodeTypes={nodeTypes}
        defaultEdgeOptions={edgeOptions}
        colorMode={theme}
        minZoom={0.05}
        maxZoom={2}
        fitView
        fitViewOptions={fitOptions}
        deleteKeyCode={null}
        nodesConnectable={false}
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        onNodesChange={updateNodes}
        onPaneClick={() => onSelect(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} size={1.1} color="var(--color-border-default)" />
        <Panel position="top-left" className="graph-label">
          <Branch aria-hidden="true" /> Dependencies
        </Panel>
        <Panel position="bottom-right">
          <FitButton />
        </Panel>
      </ReactFlow>
    </div>
  );
}
