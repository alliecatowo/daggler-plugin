import { parseDocument } from "yaml";
import { dependencyStages } from "./dependency-stages.ts";
import type { WorkflowInspection } from "./schema.ts";

export type SimulationFixture = {
  event: "push" | "pull_request" | "workflow_dispatch";
  branch: string;
  changedPaths?: string[];
  failedJob?: string;
};
export type TriggerDecision = {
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
      [...inputs.values()].some(
        (input) =>
          !(input instanceof Map) ||
          (input.get("required") === true && !input.has("default")),
      )
    )
      return {
        state: "unknown",
        reason:
          "The manual trigger requires input values outside this fixture.",
      };
    return [...options.keys()].some((key) => key !== "inputs") ||
      (inputs !== undefined && !(inputs instanceof Map))
      ? {
          state: "unknown",
          reason: "The manual trigger has options outside this fixture.",
        }
      : matched;
  }
  if (event === "pull_request" && options.has("types")) {
    const types = options.get("types");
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
  if (
    event === "push" &&
    !allow &&
    !ignore &&
    (options.has("tags") || options.has("tags-ignore"))
  )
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

function jobCondition(
  value: unknown,
): "default" | "always" | "false" | "implicit-success" | "unknown" {
  if (value === undefined || value === true) return "default";
  if (value === false) return "false";
  if (typeof value !== "string") return "unknown";
  const expr = value
    .trim()
    .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1")
    .trim();
  if (/^always\s*\(\s*\)$/i.test(expr)) return "always";
  if (expr === "true" || /^success\s*\(\s*\)$/i.test(expr)) return "default";
  if (expr === "false") return "false";
  // GitHub adds success() unless the expression calls a status function.
  // Ignore single-quoted literals, including escaped pairs of quotes.
  const withoutStrings = expr.replace(/'(?:[^']|'')*'/g, " ");
  return /(?:^|[^\w.-])(?:success|failure|cancelled|always)\s*\(/i.test(
    withoutStrings,
  )
    ? "unknown"
    : "implicit-success";
}

/** A local event and eligibility model. Source and inspection refer to the same revision. */
export function createWorkflowSimulation(
  source: string,
  inspection: WorkflowInspection,
) {
  if (
    inspection.kind !== "workflow" ||
    inspection.diagnostics.some((d) => d.severity === "error")
  )
    return null;
  const ordered = dependencyStages(inspection.jobs, inspection.edges);
  if (!ordered) return null;
  const yaml = parseDocument(source, { schema: "core" });
  const root: Map<unknown, unknown> = yaml.toJS({
    mapAsMap: true,
    maxAliasCount: 32,
  });
  const on = root.get("on");
  const definitions: Map<string, Map<string, unknown>> = root.get(
    "jobs",
  ) as Map<string, Map<string, unknown>>;
  const dependencies = new Map(
    inspection.jobs.map((job) => [job.id, [] as string[]]),
  );
  for (const edge of inspection.edges)
    dependencies.get(edge.target)!.push(edge.source);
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
          const job = definitions.get(id)!;
          const condition = jobCondition(job.get("if"));
          const requiresSuccess =
            condition === "default" || condition === "implicit-success";
          const requiresRuntime =
            condition === "unknown" || condition === "implicit-success";
          const needs = dependencies.get(id)!;
          const blocked = needs.find((need) =>
            ["skipped", "failure"].includes(byId.get(need)!.state),
          );
          const unresolved = needs.find(
            (need) => byId.get(need)!.state === "conditional",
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
            const allowFailure = job.get("continue-on-error");
            const softened =
              job.has("strategy") ||
              (allowFailure !== undefined && allowFailure !== false);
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
