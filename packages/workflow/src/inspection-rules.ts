import type { WorkflowDiagnostic } from "./schema.ts";

type Path = (string | number)[];
type Mapping = Map<unknown, unknown>;
export type Report = (
  code: string,
  message: string,
  path: Path,
  options?: Partial<Pick<WorkflowDiagnostic, "severity" | "repair">>,
) => void;

export function inspectActionRef(value: unknown, path: Path, report: Report) {
  if (typeof value !== "string" || !value.trim()) return;
  if (value.includes("${{")) {
    report(
      "ACTION_DYNAMIC_REF",
      "Use a literal action or reusable workflow reference in uses.",
      path,
    );
    return;
  }
  if (value.startsWith("$/") && value.includes("@")) {
    report(
      "ACTION_SELF_REF",
      "A $/ reference already resolves to the running commit. Remove the ref suffix.",
      path,
    );
    return;
  }
  if (
    value.startsWith("./") ||
    value.startsWith("$/") ||
    value.startsWith("docker://")
  )
    return;
  // Only classify unambiguous repository references. Registry digests and local paths have their own syntax.
  const match = /^[\w.-]+\/[\w.-]+(?:\/[^@\s]+)?(?:@([^\s]*))?$/.exec(value);
  if (!match) return;
  if (!match[1]) {
    report(
      "ACTION_REF_REQUIRED",
      "Add a ref after the remote repository path in uses.",
      path,
    );
  } else if (!/^[a-f0-9]{40}$/i.test(match[1])) {
    report(
      "SEC_MUTABLE_REF",
      "This action or reusable workflow uses a mutable ref. Pin a reviewed commit SHA.",
      path,
      { severity: "warning" },
    );
  }
}

// Delimiters inside an expression string are data. GitHub escapes a single quote by doubling it.
function* expressionBodies(text: string, condition: boolean) {
  let start = text.indexOf("${{");
  if (start < 0 && condition) yield text;
  while (start >= 0) {
    let quoted = false;
    let end = start + 3;
    for (; end < text.length; end++) {
      if (text[end] === "'") {
        if (quoted && text[end + 1] === "'") end++;
        else quoted = !quoted;
      } else if (!quoted && text.startsWith("}}", end)) break;
    }
    if (end === text.length) return;
    yield text.slice(start + 3, end);
    start = text.indexOf("${{", end + 2);
  }
}

function names(values: unknown[]) {
  return new Set(
    values
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.toLowerCase()),
  );
}

export function workflowInputNames(trigger: unknown) {
  const ids: unknown[] = [];
  if (trigger instanceof Map)
    for (const event of ["workflow_call", "workflow_dispatch"]) {
      const config = trigger.get(event);
      const inputs = config instanceof Map && config.get("inputs");
      if (inputs instanceof Map) ids.push(...inputs.keys());
    }
  return names(ids);
}

const untrustedText =
  /^github\s*\.\s*(?:head_ref|event\s*\.\s*(?:(?:pull_request|issue)\s*\.\s*(?:title|body)|(?:comment|review)\s*\.\s*body|pull_request\s*\.\s*head\s*\.\s*ref))$/i;

export function inspectJobExpressions(
  jobId: string,
  job: Mapping,
  inputs: Set<string>,
  report: Report,
) {
  const root = ["jobs", jobId];
  const needs = job.get("needs");
  const dependencies = names(Array.isArray(needs) ? needs : [needs]);
  const strategy = job.get("strategy");
  const hasMatrix = strategy instanceof Map && strategy.has("matrix");
  const steps = job.get("steps");
  const ids = names(
    Array.isArray(steps)
      ? steps.map((step) => step instanceof Map && step.get("id"))
      : [],
  );

  function inspect(
    value: unknown,
    path: Path,
    context: "jobIf" | "stepIf" | "run" | "field",
  ) {
    if (typeof value !== "string") return;
    const seen = new Set<string>();
    function warn(code: string, message: string) {
      if (seen.has(code)) return;
      seen.add(code);
      report(code, message, path, { severity: "warning" });
    }
    for (const body of expressionBodies(
      value,
      context === "jobIf" || context === "stepIf",
    )) {
      if (context === "run" && untrustedText.test(body.trim())) {
        warn(
          "SEC_RUN_EVENT_TEXT",
          "This command inserts event text directly into the shell script. Put the text in a step environment variable and quote it in the command.",
        );
      }
      const tokens = body.match(/'(?:''|[^'])*'|[A-Za-z_][\w-]*|[^\s]/g) ?? [];
      for (let i = 0; i < tokens.length - 1; i++) {
        if (tokens[i - 1] === ".") continue;
        const root = tokens[i].toLowerCase();
        const access = tokens[i + 1];
        const next = tokens[i + 2];
        if (!next || (access !== "." && access !== "[")) continue;
        if (root === "matrix") {
          if (context === "jobIf")
            warn(
              "EXPR_JOB_IF_MATRIX",
              "GitHub evaluates the job condition before expanding the matrix. Move the condition to a step or filter the matrix.",
            );
          else if (!hasMatrix)
            warn(
              "EXPR_NO_MATRIX",
              "This job reads the matrix context without defining a matrix strategy.",
            );
        }
        // Dynamic indexes and wildcards can select valid properties only known at runtime.
        const id =
          access === "."
            ? next
            : tokens[i + 3] === "]" && next.startsWith("'")
              ? next.slice(1, -1)
              : "";
        if (!/^[a-z_][\w-]*$/i.test(id)) continue;
        const key = id.toLowerCase();
        if (root === "needs" && !dependencies.has(key))
          warn(
            "EXPR_UNKNOWN_NEED",
            "This expression reads a job outside the declared direct prerequisites. Check the job ID and needs list.",
          );
        if (root === "steps" && !ids.has(key))
          warn(
            "EXPR_UNKNOWN_STEP",
            "This expression reads a step ID that this job does not declare. Check the step id and its reference.",
          );
        if (root === "inputs" && !inputs.has(key))
          warn(
            "EXPR_UNKNOWN_INPUT",
            "This expression reads an input absent from both workflow_dispatch and workflow_call. Declare the input or correct the reference.",
          );
      }
    }
  }

  function fields(mapping: Mapping, path: Path, grouped: string[]) {
    for (const field of grouped) {
      const values = mapping.get(field);
      if (values instanceof Map)
        for (const [key, value] of values) {
          if (typeof key === "string")
            inspect(value, [...path, field, key], "field");
        }
    }
  }
  inspect(job.get("if"), [...root, "if"], "jobIf");
  for (const key of ["name", "runs-on", "continue-on-error"])
    inspect(job.get(key), [...root, key], "field");
  fields(job, root, ["outputs", "env", "with"]);
  if (!Array.isArray(steps)) return;
  steps.forEach((step, index) => {
    if (!(step instanceof Map)) return;
    const path = [...root, "steps", index];
    inspect(step.get("if"), [...path, "if"], "stepIf");
    inspect(step.get("run"), [...path, "run"], "run");
    for (const key of ["name", "working-directory", "continue-on-error"])
      inspect(step.get(key), [...path, key], "field");
    fields(step, path, ["env", "with"]);
  });
}
