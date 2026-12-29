import { parseDocument } from "yaml";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "./constants.ts";
import { dependencyStages } from "./dependency-stages.ts";
import type { WorkflowInspection } from "./schema.ts";

export type SimulationFixture = {
  event: "push" | "pull_request" | "workflow_dispatch";
  branch: string;
  changedPaths?: string[];
  failedJob?: string;
};
type TriggerDecision = {
  state: "matched" | "excluded" | "unknown";
  reason: string;
};
export type SimulationJob = {
  id: string;
  name: string;
  state: "eligible" | "skipped" | "conditional" | "failure";
  reason: string;
};
type Simulation = { trigger: TriggerDecision; stages: SimulationJob[][] };

function patternMatch(pattern: string, value: string): boolean | undefined {
  // Literal refs and a common trailing wildcard can be decided without interpreting expressions.
  if (/^[\w.\/-]+$/.test(pattern)) return value === pattern;
  const suffix = /^([\w.\/-]*)(\*\*?)$/.exec(pattern);
  if (!suffix) return undefined;
  return (
    value.startsWith(suffix[1]) &&
    (suffix[2] === "**" || !value.slice(suffix[1].length).includes("/"))
  );
}

/** Ordered negative patterns require GitHub's matcher. */
function matchesList(patterns: unknown, value: string): boolean | undefined {
  if (
    !Array.isArray(patterns) ||
    patterns.some(
      (pattern) => typeof pattern !== "string" || pattern.startsWith("!"),
    )
  )
    return undefined;
  const matches = patterns.map((pattern) => patternMatch(pattern, value));
  return matches.includes(true)
    ? true
    : matches.includes(undefined)
      ? undefined
      : false;
}

function triggerDecision(
  on: unknown,
  fixture: SimulationFixture,
): TriggerDecision {
  const { event, branch } = fixture;
  const declared =
    on instanceof Map
      ? on.has(event)
      : Array.isArray(on)
        ? on.includes(event)
        : on === event;
  if (!declared)
    return {
      state: "excluded",
      reason: `This workflow does not subscribe to ${event}.`,
    };
  const options: unknown = on instanceof Map ? on.get(event) : null;
  const matched: TriggerDecision = {
    state: "matched",
    reason: `${event} matches the configured trigger.`,
  };
  if (options === null) return matched;
  if (!(options instanceof Map))
    return {
      state: "unknown",
      reason: "The event configuration requires further inspection.",
    };
  if (event === "workflow_dispatch") {
    const inputs = options.get("inputs");
    if (
      inputs instanceof Map &&
      [...inputs.values()].some((input) => {
        if (!(input instanceof Map)) return true;
        if (input.get("required") !== true) return false;
        const def = input.get("default");
        return (
          def === undefined ||
          def === null ||
          (typeof def === "string" && def === "")
        );
      })
    )
      return {
        state: "unknown",
        reason:
          "The manual trigger requires input values outside this fixture.",
      };
    return [...options.keys()].some((key) => key !== "inputs") ||
      (inputs !== undefined && inputs !== null && !(inputs instanceof Map))
      ? {
          state: "unknown",
          reason: "The manual trigger has options outside this fixture.",
        }
      : matched;
  }
  if (event === "pull_request" && options.has("types")) {
    const rawTypes = options.get("types");
    const types = typeof rawTypes === "string" ? [rawTypes] : rawTypes;
    if (!Array.isArray(types))
      return {
        state: "unknown",
        reason: "The pull request activity filter requires further inspection.",
      };
    if (!types.includes("opened"))
      return {
        state: "excluded",
        reason: "The trigger excludes the opened activity.",
      };
  }
  const allow = options.has("branches");
  const ignore = options.has("branches-ignore");
  if (allow && ignore)
    return {
      state: "unknown",
      reason: "The trigger specifies both included and ignored branches.",
    };
  const allowTags = options.has("tags");
  const ignoreTags = options.has("tags-ignore");
  if (allowTags && ignoreTags)
    return {
      state: "unknown",
      reason: "The trigger specifies both included and ignored tags.",
    };
  if (event === "push" && !allow && !ignore && allowTags)
    return {
      state: "excluded",
      reason: "The trigger accepts tag pushes only.",
    };
  if (allow || ignore) {
    const patterns = options.get(allow ? "branches" : "branches-ignore");
    if (!branch)
      return {
        state: "unknown",
        reason: "Enter a branch to evaluate the trigger.",
      };
    const match = matchesList(patterns, branch);
    if (match === undefined)
      return {
        state: "unknown",
        reason: "The branch pattern requires GitHub’s matcher.",
      };
    if (match !== allow)
      return {
        state: "excluded",
        reason: `Branch ${branch} is excluded by the trigger.`,
      };
  }
  const includePaths = options.has("paths");
  const ignorePaths = options.has("paths-ignore");
  if (includePaths || ignorePaths) {
    if (includePaths && ignorePaths)
      return {
        state: "unknown",
        reason: "The trigger specifies both included and ignored paths.",
      };
    if (!fixture.changedPaths?.length)
      return {
        state: "unknown",
        reason: "Supply changed paths to evaluate the path filter.",
      };
    const patterns = options.get(includePaths ? "paths" : "paths-ignore");
    const matches = fixture.changedPaths.map((path) =>
      matchesList(patterns, path),
    );
    if (!matches.includes(includePaths)) {
      if (matches.includes(undefined))
        return {
          state: "unknown",
          reason: "The path pattern requires GitHub’s matcher.",
        };
      return {
        state: "excluded",
        reason: "The changed paths are excluded by the trigger.",
      };
    }
  }
  const handled =
    event === "push"
      ? [
          "branches",
          "branches-ignore",
          "tags",
          "tags-ignore",
          "paths",
          "paths-ignore",
        ]
      : ["branches", "branches-ignore", "types", "paths", "paths-ignore"];
  if ([...options.keys()].some((key) => !handled.includes(key)))
    return {
      state: "unknown",
      reason: "Additional event filters require data outside this fixture.",
    };
  return matched;
}

function unwrapSingleExpression(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("${{") || !trimmed.endsWith("}}")) return trimmed;
  let quoted = false;
  let end = 3;
  for (; end < trimmed.length; end++) {
    if (trimmed[end] === "'") {
      if (quoted && trimmed[end + 1] === "'") end++;
      else quoted = !quoted;
    } else if (!quoted && trimmed.startsWith("}}", end)) {
      break;
    }
  }
  return end === trimmed.length - 2 ? trimmed.slice(3, end).trim() : trimmed;
}

function hasTopLevelOr(expr: string): boolean {
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'") {
      if (quoted && expr[i + 1] === "'") i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0 && expr.startsWith("||", i)) return true;
    }
  }
  return false;
}

function jobCondition(
  value: unknown,
):
  | "default"
  | "always"
  | "failure"
  | "cancelled"
  | "false"
  | "implicit-success"
  | "and-success"
  | "unknown" {
  if (value === undefined || value === true) return "default";
  if (value === false) return "false";
  if (typeof value !== "string") return "unknown";
  const expr = unwrapSingleExpression(value);
  const lower = expr.toLowerCase();
  if (/^always\s*\(\s*\)$/i.test(expr)) return "always";
  if (/^failure\s*\(\s*\)$/i.test(expr)) return "failure";
  if (/^cancelled\s*\(\s*\)$/i.test(expr)) return "cancelled";
  if (lower === "true" || /^success\s*\(\s*\)$/i.test(expr)) return "default";
  if (lower === "false") return "false";
  // GitHub adds success() unless the expression calls a status function.
  // Ignore single-quoted literals, including escaped pairs of quotes.
  const withoutStrings = expr.replace(/'(?:[^']|'')*'/g, " ");
  if (
    /^success\s*\(\s*\)\s*&&/i.test(withoutStrings) &&
    !hasTopLevelOr(expr) &&
    !/(?:^|[^\w.-])(?:failure|cancelled|always)\s*\(/i.test(withoutStrings)
  ) {
    return "and-success";
  }
  return /(?:^|[^\w.-])(?:success|failure|cancelled|always)\s*\(/i.test(
    withoutStrings,
  )
    ? "unknown"
    : "implicit-success";
}

function isFalseLike(value: unknown): boolean {
  if (value === undefined || value === false) return true;
  if (typeof value !== "string") return false;
  const expr = unwrapSingleExpression(value).toLowerCase();
  return expr === "false";
}

/** A local event and eligibility model. Source and inspection refer to the same revision. */
export function createWorkflowSimulation(
  source: string,
  inspection: WorkflowInspection,
) {
  if (
    source.length > MAX_WORKFLOW_SOURCE_LENGTH ||
    inspection.kind !== "workflow" ||
    inspection.diagnostics.some((d) => d.severity === "error")
  )
    return null;
  const ordered = dependencyStages(inspection.jobs, inspection.edges);
  if (!ordered) return null;
  let root: unknown;
  try {
    const yaml = parseDocument(source, { prettyErrors: false, schema: "core" });
    if (yaml.errors.length) return null;
    root = yaml.toJS({ mapAsMap: true, maxAliasCount: 32 });
  } catch {
    return null;
  }
  if (!(root instanceof Map)) return null;
  const on = root.get("on");
  const definitions = root.get("jobs");
  if (!(definitions instanceof Map)) return null;
  for (const { id } of inspection.jobs) {
    if (!(definitions.get(id) instanceof Map)) return null;
  }
  const dependencies = new Map(
    inspection.jobs.map((job) => [job.id, [] as string[]]),
  );
  for (const edge of inspection.edges) {
    dependencies.get(edge.target)?.push(edge.source);
  }
  const events = ["pull_request", "push", "workflow_dispatch"] as const;
  const defaultEvent =
    events.find((event) =>
      on instanceof Map
        ? on.has(event)
        : Array.isArray(on)
          ? on.includes(event)
          : event === on,
    ) ?? "pull_request";
  return {
    defaultEvent,
    hasPathFilter(event: SimulationFixture["event"]) {
      const options = on instanceof Map && on.get(event);
      return (
        options instanceof Map &&
        (options.has("paths") || options.has("paths-ignore"))
      );
    },
    evaluate(fixture: SimulationFixture): Simulation {
      const trigger = triggerDecision(on, fixture);
      const byId = new Map<string, SimulationJob>();
      const stages = ordered.map((stage) =>
        stage.map(({ id, name }) => {
          const job = definitions.get(id) as Map<string, unknown>;
          const condition = jobCondition(job.get("if"));
          const requiresSuccess =
            condition === "default" ||
            condition === "implicit-success" ||
            condition === "and-success";
          const requiresRuntime =
            condition === "unknown" ||
            condition === "implicit-success" ||
            condition === "and-success";
          const needs = dependencies.get(id) ?? [];
          const blocked = needs.find((need) =>
            ["skipped", "failure"].includes(byId.get(need)?.state ?? ""),
          );
          const failedNeed = needs.find(
            (need) => byId.get(need)?.state === "failure",
          );
          const unresolved = needs.find(
            (need) => byId.get(need)?.state === "conditional",
          );
          let state: SimulationJob["state"] = "eligible";
          let reason = needs.length
            ? `Needs ${needs.join(", ")}.`
            : "No prerequisites.";
          if (trigger.state === "excluded" || condition === "false") {
            state = "skipped";
            reason =
              trigger.state === "excluded"
                ? "Event excluded."
                : "The job condition is false.";
          } else if (condition === "cancelled") {
            state = "skipped";
            reason = "The job only runs if the workflow run is cancelled.";
          } else if (condition === "failure") {
            if (failedNeed) {
              state = "eligible";
              reason = `Prerequisite ${failedNeed} failed (failure()).`;
            } else if (unresolved) {
              state = "conditional";
              reason = `Depends on conditional job ${unresolved} (failure()).`;
            } else {
              state = "skipped";
              reason = "No prerequisite failed (failure()).";
            }
          } else if (requiresSuccess && blocked) {
            state = "skipped";
            reason = `Prerequisite ${blocked} did not succeed.`;
          } else if (
            trigger.state === "unknown" ||
            requiresRuntime ||
            (requiresSuccess && unresolved)
          ) {
            state = "conditional";
            reason =
              trigger.state === "unknown"
                ? "Event match is unresolved."
                : requiresRuntime
                  ? "The job condition needs runtime evaluation."
                  : `Depends on conditional job ${unresolved}.`;
          } else if (id === fixture.failedJob) {
            const strategy = job.get("strategy");
            const hasMatrix = strategy instanceof Map && strategy.has("matrix");
            const softened =
              hasMatrix || !isFalseLike(job.get("continue-on-error"));
            state = softened ? "conditional" : "failure";
            reason = softened
              ? "Strategy or continue-on-error affects the injected failure."
              : "Failure injected by this fixture.";
          } else if (condition === "always") {
            reason = "The job declares always().";
          }
          const row = { id, name, state, reason };
          byId.set(id, row);
          return row;
        }),
      );
      return { trigger, stages };
    },
  };
}
