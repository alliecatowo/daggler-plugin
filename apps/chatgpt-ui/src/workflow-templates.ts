import type { WorkflowEditStep } from "@daggler/workflow";

export const checkout = {
  type: "uses",
  uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  with: { "persist-credentials": false },
} satisfies WorkflowEditStep;

export const nodeCheckSteps: WorkflowEditStep[] = [
  checkout,
  {
    type: "uses",
    uses: "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
    with: { "node-version": "24", "package-manager-cache": false },
  },
  { type: "run", run: "npm ci" },
  { type: "run", run: "npm test" },
];

export const jobTemplates: {
  id: string;
  label: string;
  steps: WorkflowEditStep[];
}[] = [
  {
    id: "repository-command",
    label: "Repository command",
    steps: [checkout, { type: "run", run: "" }],
  },
  {
    id: "node-checks",
    label: "Node.js checks",
    steps: nodeCheckSteps,
  },
];
