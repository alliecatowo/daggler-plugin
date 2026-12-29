import {
  detectYamlCompatibilityIssues,
  inspectWorkflow,
  readFieldValues,
  valueAtPath,
} from "@daggler/workflow";

export class LocalRunError extends Error {}

const runners = ["ubuntu-latest", "ubuntu-24.04", "ubuntu-22.04"];
const events = ["workflow_dispatch", "push", "pull_request"];
const checkout =
  /^actions\/checkout@(?:v[1-9]\d*(?:\.\d+){0,2}|[a-f0-9]{40})$/i;

export function localWorkflow(source: string) {
  const compatibility = detectYamlCompatibilityIssues(source);
  if (compatibility) {
    throw new LocalRunError(compatibility);
  }
  const inspection = inspectWorkflow(source);
  if (
    inspection.kind !== "workflow" ||
    inspection.diagnostics.some(({ severity }) => severity === "error")
  )
    throw new LocalRunError(
      "Resolve workflow errors before preparing a local run.",
    );

  const workflow = readFieldValues(source);
  const trigger = workflow.on;
  const names =
    typeof trigger === "string"
      ? [trigger]
      : Array.isArray(trigger)
        ? trigger
        : trigger && typeof trigger === "object"
          ? Object.keys(trigger)
          : [];
  const event = events.find((name) => names.includes(name));
  if (!event)
    throw new LocalRunError(
      "Local runs require a workflow_dispatch, push, or pull_request trigger.",
    );

  const labels = new Set<string>();
  for (const job of inspection.jobs) {
    const path = ["jobs", job.id];
    const runner = valueAtPath(workflow, [...path, "runs-on"]);
    if (typeof runner !== "string" || !runners.includes(runner))
      throw new LocalRunError(
        "Local jobs require a supported literal Ubuntu runner.",
      );
    if (
      ["container", "services", "uses"].some(
        (key) => valueAtPath(workflow, [...path, key]) !== undefined,
      )
    )
      throw new LocalRunError(
        "Local jobs support inline steps and the paired runner image. Remove service containers, job containers, or reusable workflows to run locally.",
      );
    labels.add(runner);
    for (const [index, step] of job.steps.entries()) {
      if (step.kind !== "uses") continue;
      const stepPath = [...path, "steps", index];
      const action = valueAtPath(workflow, [...stepPath, "uses"]);
      const options = valueAtPath(workflow, [...stepPath, "with"]);
      const safeCheckoutOptions =
        options === undefined ||
        (options !== null &&
          typeof options === "object" &&
          !Array.isArray(options) &&
          (Object.keys(options).length === 0 ||
            (Object.keys(options).length === 1 &&
              valueAtPath(options, ["persist-credentials"]) === false)));
      if (
        typeof action !== "string" ||
        !checkout.test(action) ||
        !safeCheckoutOptions
      )
        throw new LocalRunError(
          typeof action === "string" &&
            action.toLowerCase().startsWith("actions/setup-node@")
            ? "The default local Docker image already includes Node.js. Use inline node or npm commands for a local run, or run this workflow on GitHub to keep actions/setup-node."
            : "Local jobs support inline commands and actions/checkout with default settings or persist-credentials: false. Run workflows with other actions on GitHub.",
        );
    }
  }
  return {
    event,
    labels: [...labels],
    jobs: inspection.jobs.map(({ id }) => id),
  };
}
