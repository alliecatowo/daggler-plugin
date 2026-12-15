import {
  inspectActionRef,
  inspectJobExpressions,
  inspectWorkflowPolicy,
  workflowInputNames,
  type Report,
} from "./inspection-rules.ts";
import { dependencyStages } from "./dependency-stages.ts";
import { inspectActionInputs } from "./action-advisories.ts";
import { LineCounter, isNode, parseDocument } from "yaml";

export { WORKFLOW_EXAMPLE } from "./example.ts";
export {
  outlineWorkflowYAML,
  workflowJobSourceRanges,
  workflowSelectedJobSourceRanges,
  type YAMLOutlineNode,
} from "./yaml-outline.ts";

import {
  workflowDependencyRepairSchema,
  type WorkflowDiagnostic,
  type WorkflowStep,
  type WorkflowJob,
  type WorkflowEdge,
  type WorkflowInspection,
} from "./schema.ts";

export {
  actionlintJobKeyRepair,
  workflowInspectionSchema,
  type WorkflowDiagnostic,
  type WorkflowStep,
  type WorkflowJob,
  type WorkflowEdge,
  type WorkflowInspection,
} from "./schema.ts";

export const MAX_WORKFLOW_SOURCE_LENGTH = 256 * 1024;

type Mapping = Map<unknown, unknown>;
const YAML_MESSAGES: Record<string, string> = {
  BAD_INDENT: "Check the indentation at this location.",
  DUPLICATE_KEY: "This YAML mapping contains a duplicate key.",
  MISSING_CHAR: "YAML is missing a required delimiter.",
  MULTIPLE_DOCS: "A workflow must contain a single YAML document.",
  TAG_RESOLVE_FAILED: "This YAML tag is unsupported.",
  UNEXPECTED_TOKEN: "YAML contains an unexpected token.",
};

function isMapping(value: unknown): value is Mapping {
  return value instanceof Map;
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function emptyInspection(
  kind: "invalid" | "unsupported",
  diagnostics: WorkflowDiagnostic[],
): WorkflowInspection {
  return {
    kind,
    evidence: "static",
    name: null,
    jobs: [],
    edges: [],
    diagnostics,
  };
}

function inspectPermissions(
  mapping: Mapping,
  path: (string | number)[],
  report: Report,
) {
  if (mapping.get("permissions") === "write-all")
    report(
      "SEC_WRITE_ALL",
      "This scope requests write access for every available token permission. Grant only the scopes its jobs need.",
      [...path, "permissions"],
      { severity: "warning" },
    );
}

function inspectSteps(
  value: unknown,
  jobId: string,
  report: Report,
): WorkflowStep[] {
  const stepsPath = ["jobs", jobId, "steps"];
  if (!Array.isArray(value) || value.length === 0) {
    report(
      "JOB_STEPS",
      "A runner job requires a non-empty steps list.",
      stepsPath,
    );
    return [];
  }

  return value.map((step: unknown, index) => {
    const path = [...stepsPath, index];
    const fallbackName = `Step ${index + 1}`;
    if (!isMapping(step)) {
      report("STEP_MAPPING", "A step must be a YAML mapping.", path);
      return { name: fallbackName, kind: "unknown" };
    }

    const name =
      nonEmptyText(step.get("name")) ??
      nonEmptyText(step.get("id")) ??
      fallbackName;
    const hasRun = step.has("run");
    const hasUses = step.has("uses");
    const uses = nonEmptyText(step.get("uses"));
    inspectActionRef(step.get("uses"), [...path, "uses"], report);
    if (!hasUses && hasRun && nonEmptyText(step.get("run")))
      return { name, kind: "run" };
    if (!hasRun && uses) {
      inspectActionInputs(uses, step.get("with"), path, report);
      return { name, kind: "uses" };
    }
    if (hasRun || hasUses) {
      report(
        "STEP_ACTION",
        "Supply one non-empty run command or uses reference.",
        path,
      );
    } else {
      report(
        "STEP_UNRECOGNIZED",
        "This step has no run command or uses reference.",
        path,
        { severity: "warning" },
      );
    }
    return { name, kind: "unknown" };
  });
}

function describeRunner(value: unknown): string | null {
  const label = nonEmptyText(value);
  if (label) return label;

  if (Array.isArray(value) && value.length > 0 && value.every(nonEmptyText)) {
    return value.join(", ");
  }

  if (isMapping(value)) {
    const group = nonEmptyText(value.get("group"));
    const labels = value.get("labels");
    if (
      Array.isArray(labels) &&
      labels.length > 0 &&
      labels.every(nonEmptyText)
    ) {
      return [group, ...labels].filter(Boolean).join(", ");
    }
    return [group, nonEmptyText(labels)].filter(Boolean).join(", ") || null;
  }

  return null;
}

function collectEdges(
  definitions: Map<string, Mapping>,
  report: Report,
): WorkflowEdge[] {
  const edges: WorkflowEdge[] = [];

  for (const [target, job] of definitions) {
    if (!job.has("needs")) continue;
    const needs = job.get("needs");
    const prerequisites = Array.isArray(needs) ? needs : [needs];
    const seen = new Set<string>();
    for (const [index, value] of prerequisites.entries()) {
      const path: (string | number)[] = ["jobs", target, "needs"];
      if (Array.isArray(needs)) path.push(index);

      const source = nonEmptyText(value);
      if (!source) {
        report(
          "NEEDS_FORMAT",
          "Each dependency must be a non-empty job ID.",
          path,
        );
      } else if (source === target || !definitions.has(source)) {
        const repair = workflowDependencyRepairSchema.safeParse({
          type: "job.removeNeed",
          jobId: target,
          need: source,
        });
        const self = source === target;
        report(
          self ? "NEEDS_SELF" : "NEEDS_UNKNOWN",
          self
            ? `Job "${target}" cannot depend on itself.`
            : `Job "${target}" references an unknown prerequisite.`,
          path,
          repair.success ? { repair: repair.data } : undefined,
        );
      } else if (!seen.has(source)) {
        seen.add(source);
        edges.push({ source, target });
      }
    }
  }

  return edges;
}

/** Inspect workflow structure without evaluating expressions or running commands. */
export function inspectWorkflow(source: string): WorkflowInspection {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH) {
    return emptyInspection("invalid", [
      {
        code: "SOURCE_LIMIT",
        severity: "error",
        message: `Workflow source is limited to ${MAX_WORKFLOW_SOURCE_LENGTH} characters.`,
      },
    ]);
  }

  const lineCounter = new LineCounter();
  const diagnostics: WorkflowDiagnostic[] = [];
  try {
    const document = parseDocument(source, {
      lineCounter,
      prettyErrors: false,
      schema: "core",
    });
    for (const issue of [...document.errors, ...document.warnings]) {
      const position = lineCounter.linePos(issue.pos[0]);
      diagnostics.push({
        code: `YAML_${issue.code}`,
        message:
          YAML_MESSAGES[issue.code] ??
          "Check the YAML syntax at this location.",
        severity: issue.name === "YAMLParseError" ? "error" : "warning",
        line: position.line,
        column: position.col,
      });
    }
    if (document.errors.length) return emptyInspection("invalid", diagnostics);

    const report: Report = (code, message, path, options) => {
      // Anchor an absent required field to its nearest existing mapping.
      let node = document.getIn(path, true);
      for (let i = path.length - 1; i >= 0 && !isNode(node); i--) {
        node = document.getIn(path.slice(0, i), true);
      }
      const position =
        isNode(node) && node.range
          ? lineCounter.linePos(node.range[0])
          : undefined;
      diagnostics.push({
        code,
        message,
        severity: options?.severity ?? "error",
        ...(options?.repair && { repair: options.repair }),
        ...(position && { line: position.line, column: position.col }),
      });
    };

    const workflow: unknown = document.toJS({
      mapAsMap: true,
      maxAliasCount: 32,
    });
    if (
      !isMapping(workflow) ||
      (!workflow.has("on") && !isMapping(workflow.get("jobs")))
    ) {
      report(
        "WORKFLOW_UNRECOGNIZED",
        "This YAML does not have a GitHub Actions workflow structure.",
        [],
        { severity: "warning" },
      );
      return emptyInspection("unsupported", diagnostics);
    }

    inspectPermissions(workflow, [], report);
    const trigger = workflow.get("on");
    const validTrigger =
      nonEmptyText(trigger) ||
      (isMapping(trigger) && trigger.size > 0) ||
      (Array.isArray(trigger) &&
        trigger.length > 0 &&
        trigger.every(nonEmptyText));
    if (!validTrigger)
      report(
        "WORKFLOW_TRIGGER",
        "Define at least one workflow trigger in on.",
        ["on"],
      );

    const inputs = workflowInputNames(trigger);
    const rawJobs = workflow.get("jobs");
    if (!isMapping(rawJobs) || rawJobs.size === 0) {
      report("WORKFLOW_JOBS", "Define at least one job in a jobs mapping.", [
        "jobs",
      ]);
      return emptyInspection("invalid", diagnostics);
    }

    const definitions = new Map<string, Mapping>();
    const jobs: WorkflowJob[] = [];
    for (const [id, job] of rawJobs) {
      if (typeof id !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(id)) {
        report(
          "JOB_ID",
          "Job IDs must start with a letter or underscore and contain only letters, digits, hyphens or underscores.",
          ["jobs"],
        );
        continue;
      }
      const path = ["jobs", id];
      if (!isMapping(job)) {
        report("JOB_MAPPING", `Job "${id}" must be a YAML mapping.`, path);
        continue;
      }

      inspectPermissions(job, path, report);
      inspectJobExpressions(id, job, inputs, report);
      inspectActionRef(job.get("uses"), [...path, "uses"], report);
      const runsOn = describeRunner(job.get("runs-on"));
      const callsWorkflow = nonEmptyText(job.get("uses"));
      if (callsWorkflow && (job.has("runs-on") || job.has("steps"))) {
        report(
          "JOB_REUSABLE",
          "A reusable workflow call cannot declare runners or steps.",
          path,
        );
      } else if (!callsWorkflow && !runsOn) {
        report(
          "JOB_RUNNER",
          "Specify a runner in runs-on or call a reusable workflow with uses.",
          [...path, "runs-on"],
        );
      }

      definitions.set(id, job);
      jobs.push({
        id,
        name: nonEmptyText(job.get("name")) ?? id,
        runsOn,
        steps: callsWorkflow ? [] : inspectSteps(job.get("steps"), id, report),
      });
    }

    inspectWorkflowPolicy(workflow, definitions, trigger, report);
    const edges = collectEdges(definitions, report);
    if (!dependencyStages(jobs, edges)) {
      report("NEEDS_CYCLE", "The job dependencies contain a cycle.", ["jobs"]);
    }

    return {
      kind: "workflow",
      evidence: "static",
      name: nonEmptyText(workflow.get("name")) ?? null,
      jobs,
      edges,
      diagnostics,
    };
  } catch (error) {
    if (!(error instanceof ReferenceError || error instanceof RangeError))
      throw error;
    return emptyInspection("invalid", [
      {
        code: "YAML_STRUCTURE",
        severity: "error",
        message:
          "The YAML contains unresolved aliases or is too deeply nested to inspect.",
      },
    ]);
  }
}

export {
  applyWorkflowEdit,
  createWorkflowDiff,
  previewWorkflowRepair,
  readWorkflowStep,
  workflowEditCommandSchema,
  workflowEditCommandsSchema,
  workflowStepConversionSchema,
  type WorkflowEditCommand,
  type WorkflowEditResult,
  type WorkflowEditStep,
} from "./edits.ts";

export { BLANK_WORKFLOW } from "./blank.ts";
export { checkout, jobTemplates, nodeCheckSteps } from "./templates.ts";
export { sandboxPublicationTriggers } from "./triggers.ts";
export {
  workflowFields,
  fieldScopes,
  type FieldValue,
  type FieldMap,
  type FieldScalar,
  type FieldSpec,
} from "./field-catalog.ts";
export {
  fieldBinding,
  fieldFragment,
  fieldValueError,
  isRegistrySecretReference,
  readFieldValues,
  resolveFieldPath,
  valueAtPath,
  workflowFieldValue,
  type FieldTarget,
} from "./field-values.ts";

export {
  workflowYaml,
  jobYaml,
  stepYaml,
  type JobDefinition,
} from "./authoring.ts";

export {
  createWorkflowSimulation,
  type SimulationFixture,
  type SimulationJob,
  type TriggerDecision,
} from "./simulation.ts";
