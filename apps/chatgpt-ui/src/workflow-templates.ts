import type { WorkflowEditStep } from "@daggler/workflow";

export const checkout = {
  type: "uses",
  uses: "actions/checkout@v7",
  with: { "persist-credentials": false },
} satisfies WorkflowEditStep;

export const nodeCheckSteps: WorkflowEditStep[] = [
  checkout,
  {
    type: "uses",
    uses: "actions/setup-node@v7",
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
