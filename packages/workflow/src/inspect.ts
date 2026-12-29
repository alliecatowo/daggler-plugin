import {
  LineCounter,
  isMap as isYamlMap,
  isNode,
  isScalar,
  parseDocument,
} from "yaml";
import { inspectActionInputs } from "./action-advisories.ts";
import {
  isSafeIdentifier,
  MAX_WORKFLOW_SOURCE_LENGTH,
  type Report,
} from "./constants.ts";
import { dependencyStages } from "./dependency-stages.ts";
import {
  inspectActionRef,
  inspectJobExpressions,
  inspectWorkflowPolicy,
  workflowInputNames,
} from "./inspection-rules.ts";
import {
  workflowDependencyRepairSchema,
  type WorkflowDiagnostic,
  type WorkflowEdge,
  type WorkflowInspection,
  type WorkflowJob,
  type WorkflowStep,
} from "./schema.ts";

type Mapping = Map<unknown, unknown>;
const YAML_MESSAGES: Record<string, string> = {
  BAD_INDENT: "Check the indentation at this location.",
  DUPLICATE_KEY: "This YAML mapping contains a duplicate key.",
  MISSING_CHAR: "YAML is missing a required delimiter.",
  MULTIPLE_DOCS: "A workflow must contain a single YAML document.",
  TAG_RESOLVE_FAILED: "This YAML tag is unsupported.",
  UNEXPECTED_TOKEN: "YAML contains an unexpected token.",
};

const CALLER_JOB_ALLOWED_KEYS = new Set([
  "name",
  "if",
  "needs",
  "permissions",
  "concurrency",
  "strategy",
  "uses",
  "with",
  "secrets",
]);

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
  if (!mapping.has("permissions")) return;
  const value = mapping.get("permissions");
  if (value === "write-all") {
    report(
      "SEC_WRITE_ALL",
      "This scope requests write access for every available token permission. Grant only the scopes its jobs need.",
      [...path, "permissions"],
      { severity: "warning" },
    );
  } else if (value !== "read-all" && !isMapping(value)) {
    report(
      "PERMISSIONS_FORMAT",
      "Declare permissions as read-all, write-all, or a scope mapping.",
      [...path, "permissions"],
    );
  }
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
    const hasDirective = ["wait", "wait-all", "cancel", "parallel"].some(
      (key) => step.has(key),
    );
    const uses = nonEmptyText(step.get("uses"));
    if (!hasRun && hasUses) {
      inspectActionRef(step.get("uses"), [...path, "uses"], report);
    }
    if (!hasUses && hasRun && !hasDirective && nonEmptyText(step.get("run")))
      return { name, kind: "run" };
    if (!hasRun && uses && !hasDirective) {
      inspectActionInputs(uses, step.get("with"), path, report);
      return { name, kind: "uses" };
    }
    if (hasDirective && !hasRun && !hasUses) {
      const parallel = step.get("parallel");
      if (Array.isArray(parallel)) {
        parallel.forEach((nested, nestedIndex) => {
          if (!isMapping(nested)) return;
          const nestedPath = [...path, "parallel", nestedIndex];
          const nestedUses = nonEmptyText(nested.get("uses"));
          if (!nested.has("run") && nestedUses) {
            inspectActionRef(
              nested.get("uses"),
              [...nestedPath, "uses"],
              report,
            );
            inspectActionInputs(
              nestedUses,
              nested.get("with"),
              nestedPath,
              report,
            );
          }
        });
      }
      return { name, kind: "unknown" };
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
    const hasLabels = value.has("labels");
    const labels = value.get("labels");
    if (hasLabels) {
      if (
        Array.isArray(labels) &&
        labels.length > 0 &&
        labels.every(nonEmptyText)
      ) {
        return [group, ...labels].filter(Boolean).join(", ");
      }
      const singleLabel = nonEmptyText(labels);
      if (singleLabel) {
        return [group, singleLabel].filter(Boolean).join(", ");
      }
      return null;
    }
    return group ?? null;
  }

  return null;
}

function collectEdges(
  definitions: Map<string, Mapping>,
  report: Report,
): WorkflowEdge[] {
  const edges: WorkflowEdge[] = [];
  const lowerToCanonical = new Map<string, string>();
  for (const id of definitions.keys()) {
    lowerToCanonical.set(id.toLowerCase(), id);
  }

  for (const [target, job] of definitions) {
    if (!job.has("needs")) continue;
    const needs = job.get("needs");
    const prerequisites = Array.isArray(needs) ? needs : [needs];
    const seen = new Set<string>();
    for (const [index, value] of prerequisites.entries()) {
      const path: (string | number)[] = ["jobs", target, "needs"];
      if (Array.isArray(needs)) path.push(index);

      const source = nonEmptyText(value);
      const canonical = source
        ? lowerToCanonical.get(source.toLowerCase())
        : undefined;
      if (!source) {
        report(
          "NEEDS_FORMAT",
          "Each dependency must be a non-empty job ID.",
          path,
        );
      } else if (
        canonical === target ||
        !canonical ||
        (canonical !== source && definitions.has(source))
      ) {
        const repair = workflowDependencyRepairSchema.safeParse({
          type: "job.removeNeed",
          jobId: target,
          need: source,
        });
        const self = canonical === target;
        report(
          self ? "NEEDS_SELF" : "NEEDS_UNKNOWN",
          self
            ? `Job "${target}" cannot depend on itself.`
            : `Job "${target}" references an unknown prerequisite.`,
          path,
          repair.success ? { repair: repair.data } : undefined,
        );
      } else if (seen.has(canonical)) {
        report(
          "NEEDS_DUPLICATE",
          `Job "${target}" lists prerequisite "${canonical}" more than once.`,
          path,
          { severity: "warning" },
        );
      } else {
        seen.add(canonical);
        edges.push({ source: canonical, target });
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
      const detail =
        YAML_MESSAGES[issue.code] ??
        (issue.message
          ? issue.message.split(/\r?\n/, 1)[0].slice(0, 200)
          : "Check the YAML syntax at this location.");
      diagnostics.push({
        code: `YAML_${issue.code}`,
        message: detail,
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
      (isMapping(trigger) &&
        trigger.size > 0 &&
        [...trigger.keys()].every((key) => Boolean(nonEmptyText(key)))) ||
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
    const seenLowerIds = new Set<string>();
    const jobs: WorkflowJob[] = [];
    for (const [id, job] of rawJobs) {
      if (
        typeof id !== "string" ||
        id.length > 100 ||
        !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(id) ||
        !isSafeIdentifier(id)
      ) {
        const keyNode = document.get("jobs", true);
        const badPair = isYamlMap(keyNode)
          ? keyNode.items.find(
              (item) => isScalar(item.key) && item.key.value === id,
            )
          : undefined;
        const pos =
          badPair && isNode(badPair.key) && badPair.key.range
            ? lineCounter.linePos(badPair.key.range[0])
            : undefined;
        if (pos) {
          diagnostics.push({
            code: "JOB_ID",
            severity: "error",
            message:
              "Job IDs must start with a letter or underscore, be 100 characters or fewer, avoid reserved names, and contain only letters, digits, hyphens or underscores.",
            line: pos.line,
            column: pos.col,
          });
        } else {
          report(
            "JOB_ID",
            "Job IDs must start with a letter or underscore, be 100 characters or fewer, avoid reserved names, and contain only letters, digits, hyphens or underscores.",
            ["jobs"],
          );
        }
        continue;
      }
      const lowerId = id.toLowerCase();
      if (seenLowerIds.has(lowerId)) {
        report(
          "JOB_DUPLICATE_ID",
          `Job ID "${id}" conflicts with another job differing only in letter case.`,
          ["jobs", id],
        );
        continue;
      }
      seenLowerIds.add(lowerId);

      const path = ["jobs", id];
      if (!isMapping(job)) {
        report("JOB_MAPPING", `Job "${id}" must be a YAML mapping.`, path);
        continue;
      }

      inspectPermissions(job, path, report);
      inspectJobExpressions(id, job, inputs, report);
      const callsWorkflow = nonEmptyText(job.get("uses"));
      if (job.has("uses")) {
        inspectActionRef(job.get("uses"), [...path, "uses"], report, true);
      }
      const runsOn = describeRunner(job.get("runs-on"));
      if (callsWorkflow) {
        if (job.has("runs-on") || job.has("steps")) {
          report(
            "JOB_REUSABLE",
            "A reusable workflow call cannot declare runners or steps.",
            path,
          );
        } else {
          for (const key of job.keys()) {
            if (typeof key === "string" && !CALLER_JOB_ALLOWED_KEYS.has(key)) {
              report(
                "JOB_REUSABLE",
                `A reusable workflow call cannot declare runner-only key "${key}".`,
                [...path, key],
              );
            }
          }
        }
      } else if (!runsOn) {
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
        ...(callsWorkflow ? { uses: callsWorkflow } : {}),
        steps: callsWorkflow ? [] : inspectSteps(job.get("steps"), id, report),
      });
    }

    inspectWorkflowPolicy(workflow, definitions, trigger, report);
    const edges = collectEdges(definitions, report);
    if (!dependencyStages(jobs, edges)) {
      const involved = edges
        .filter(
          ({ source, target }) =>
            source === target || edges.some((e) => e.source === target),
        )
        .map(({ target }) => target);
      const unique = [...new Set(involved)];
      const suffix = unique.length ? ` (${unique.slice(0, 6).join(", ")})` : "";
      report("NEEDS_CYCLE", `The job dependencies contain a cycle${suffix}.`, [
        "jobs",
      ]);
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
