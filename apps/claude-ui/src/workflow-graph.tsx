import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { WorkflowInspection, WorkflowJob } from "@daggler/workflow";
import { useMemo } from "react";
import { Badge } from "./ui/primitives";
import type { JobEvidence } from "./workflow-graph-evidence";

type JobNodeData = {
  job: WorkflowJob;
  selected: boolean;
  tone: "neutral" | "success" | "warning" | "failure" | "info";
  badge: string;
  onSelect: (id: string) => void;
};

function JobNode({ data }: NodeProps<Node<JobNodeData>>) {
  const { job, selected, tone, badge, onSelect } = data;
  return (
    <div
      className="d-job-node"
      data-selected={selected || undefined}
      role="group"
      aria-label={`Inspect ${job.name} job`}
      tabIndex={0}
      onClick={() => onSelect(job.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(job.id);
        }
      }}
    >
      <Handle type="target" position={Position.Left} />
      <div className="d-job-node-head">
        <h3>{job.name}</h3>
        <Badge tone={tone}>{badge}</Badge>
      </div>
      <div className="d-job-node-meta">
        {job.uses ? "Reusable workflow" : (job.runsOn ?? job.id)}
      </div>
      {job.steps.length > 0 && (
        <ul>
          {job.steps.slice(0, 3).map((step, i) => (
            <li key={i}>{step.name}</li>
          ))}
          {job.steps.length > 3 && <li>+{job.steps.length - 3} more steps</li>}
        </ul>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { job: JobNode };

function computeStages(
  jobIds: string[],
  edges: Array<{ source: string; target: string }>,
): Map<string, number> {
  const stage = new Map<string, number>(jobIds.map((id) => [id, 0]));
  for (let pass = 0; pass < jobIds.length; pass += 1) {
    let changed = false;
    for (const edge of edges) {
      const next = (stage.get(edge.source) ?? 0) + 1;
      if (next > (stage.get(edge.target) ?? 0)) {
        stage.set(edge.target, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return stage;
}

function wouldCreateCycle(
  edges: Array<{ source: string; target: string }>,
  source: string,
  target: string,
): boolean {
  if (source === target) return true;
  const visited = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === source) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of edges) {
      if (edge.source === current) stack.push(edge.target);
    }
  }
  return false;
}

export function WorkflowGraph({
  inspection,
  evidence,
  selectedJobId,
  theme,
  onSelect,
  onConnect,
  onDisconnect,
}: {
  inspection: WorkflowInspection;
  evidence?: ReadonlyMap<string, JobEvidence>;
  selectedJobId: string | null;
  theme: "light" | "dark";
  onSelect: (id: string | null) => void;
  onConnect?: (need: string, jobId: string) => void;
  onDisconnect?: (need: string, jobId: string) => void;
}) {
  const { nodes, edges } = useMemo(() => {
    const stages = computeStages(
      inspection.jobs.map((j) => j.id),
      inspection.edges,
    );
    const columnCounts = new Map<number, number>();
    const nodeList: Node<JobNodeData>[] = inspection.jobs.map((job) => {
      const stage = stages.get(job.id) ?? 0;
      const row = columnCounts.get(stage) ?? 0;
      columnCounts.set(stage, row + 1);
      const jobEv = evidence?.get(job.id);
      const tone: JobNodeData["tone"] =
        jobEv?.tone === "success"
          ? "success"
          : jobEv?.tone === "failure"
            ? "failure"
            : jobEv?.tone === "warning"
              ? "warning"
              : jobEv?.tone === "pending"
                ? "info"
                : "neutral";
      return {
        id: job.id,
        type: "job",
        position: { x: stage * 280 + 24, y: row * 155 + 24 },
        data: {
          job,
          selected: selectedJobId === job.id,
          tone,
          badge:
            jobEv?.label ??
            `${job.steps.length} ${job.steps.length === 1 ? "step" : "steps"}`,
          onSelect: (id) => onSelect(id),
        },
      };
    });

    const stroke = theme === "dark" ? "#b5b3a8" : "#5f5e57";
    const edgeList: Edge[] = inspection.edges.map((edge) => ({
      id: `${edge.source}->${edge.target}`,
      source: edge.source,
      target: edge.target,
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      style: { stroke, strokeWidth: 1.5 },
    }));

    return { nodes: nodeList, edges: edgeList };
  }, [inspection, evidence, selectedJobId, theme, onSelect]);

  return (
    <div className="d-graph" aria-label="Workflow execution graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        colorMode={theme}
        fitView
        fitViewOptions={{ padding: 0.25 }}
        onPaneClick={() => onSelect(null)}
        isValidConnection={(conn) =>
          Boolean(
            conn.source &&
            conn.target &&
            !wouldCreateCycle(inspection.edges, conn.source, conn.target),
          )
        }
        onConnect={(conn: Connection) => {
          if (conn.source && conn.target && onConnect) {
            onConnect(conn.source, conn.target);
          }
        }}
        onEdgeDoubleClick={(_, edge) => {
          if (onDisconnect) onDisconnect(edge.source, edge.target);
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
