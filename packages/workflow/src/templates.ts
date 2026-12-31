import type { WorkflowEditStep } from "./edits.ts";

export const checkout = Object.freeze({
  type: "uses",
  uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  with: Object.freeze({ "persist-credentials": false }),
}) satisfies WorkflowEditStep;

export const nodeCheckSteps: readonly WorkflowEditStep[] = Object.freeze([
  checkout,
  Object.freeze({
    type: "uses",
    uses: "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
    with: Object.freeze({
      "node-version": "24",
      "package-manager-cache": false,
    }),
  }),
  Object.freeze({ type: "run", run: "npm ci" }),
  Object.freeze({ type: "run", run: "npm test" }),
]);

export const jobTemplates: readonly {
  readonly id: string;
  readonly label: string;
  readonly steps: readonly WorkflowEditStep[];
}[] = Object.freeze([
  Object.freeze({
    id: "repository-command",
    label: "Repository command",
    steps: Object.freeze([
      checkout,
      Object.freeze({
        type: "run",
        run: "echo 'Replace with repository command'",
      }),
    ]),
  }),
  Object.freeze({
    id: "node-checks",
    label: "Node.js checks",
    steps: nodeCheckSteps,
  }),
]);
