import { workflowActionPinSchema, type WorkflowDiagnostic } from "./schema.ts";
import { declaredActionOutputs } from "./action-advisories.ts";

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
    const [root, jobId, list, index, field] = path;
    const repair =
      root === "jobs" && list === "steps" && field === "uses"
        ? workflowActionPinSchema.safeParse({
            type: "step.pinAction",
            jobId,
            index,
            ref: value,
          })
        : undefined;
    report(
      "SEC_MUTABLE_REF",
      "This action or reusable workflow uses a mutable ref. Pin a reviewed commit SHA.",
      path,
      { severity: "warning", ...(repair?.success && { repair: repair.data }) },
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

const untrustedText = new Set([
  "github.head_ref",
  "github.event.issue.title",
  "github.event.issue.body",
  "github.event.pull_request.title",
  "github.event.pull_request.body",
  "github.event.pull_request.head.ref",
  "github.event.pull_request.head.label",
  "github.event.pull_request.head.repo.default_branch",
  "github.event.comment.body",
  "github.event.review.body",
  "github.event.review_comment.body",
  "github.event.discussion.title",
  "github.event.discussion.body",
  "github.event.head_commit.message",
  "github.event.head_commit.author.email",
  "github.event.head_commit.author.name",
  "github.event.workflow_run.head_branch",
  "github.event.workflow_run.display_title",
  "github.event.workflow_run.head_commit.message",
  "github.event.workflow_run.head_commit.author.email",
  "github.event.workflow_run.head_commit.author.name",
]);

function expressionTokens(body: string) {
  return body.match(/'(?:''|[^'])*'|[A-Za-z_][\w-]*|[^\s]/g) ?? [];
}

function staticPath(tokens: string[], start: number) {
  const parts = [tokens[start].toLowerCase()];
  let next = start + 1;
  while (next < tokens.length) {
    const accessor = tokens[next];
    const property = tokens[next + 1];
    if (accessor === "." && /^[a-z_][\w-]*$/i.test(property ?? "")) {
      parts.push(property.toLowerCase());
      next += 2;
    } else if (
      accessor === "[" &&
      tokens[next + 2] === "]" &&
      /^'[a-z_][\w-]*'$/i.test(property ?? "")
    ) {
      parts.push(property.slice(1, -1).toLowerCase());
      next += 3;
    } else break;
  }
  return { parts, end: next };
}

const privilegedEvents = new Set([
  "pull_request_target",
  "workflow_run",
  "issue_comment",
  "issues",
  "discussion",
  "discussion_comment",
]);
const cloudAuthActions = new Set([
  "aws-actions/configure-aws-credentials",
  "azure/login",
  "google-github-actions/auth",
]);
const otherOidcConsumers = new Set([
  "actions/attest",
  "actions/attest-build-provenance",
  "actions/attest-sbom",
  "docker/login-action",
  "pypa/gh-action-pypi-publish",
  "rubygems/release-gem",
]);

function tokenWrites(value: unknown) {
  const scopes = new Set<string>();
  if (value === "write-all") scopes.add("*");
  if (value instanceof Map)
    for (const [scope, access] of value) {
      if (access === "write" && typeof scope === "string") scopes.add(scope);
    }
  return scopes;
}

function environmentDeclared(value: unknown) {
  const name = value instanceof Map ? value.get("name") : value;
  return typeof name === "string" && !!name.trim();
}

function hasNamedSecret(value: unknown, condition: boolean) {
  if (typeof value !== "string") return false;
  for (const body of expressionBodies(value, condition)) {
    const tokens = expressionTokens(body);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].toLowerCase() !== "secrets" || tokens[i - 1] === ".")
        continue;
      const [, name] = staticPath(tokens, i).parts;
      if (name && name !== "github_token") return true;
    }
  }
  return false;
}

export function inspectWorkflowPolicy(
  workflow: Mapping,
  jobs: ReadonlyMap<string, Mapping>,
  trigger: unknown,
  report: Report,
) {
  const events = names(
    trigger instanceof Map
      ? [...trigger.keys()]
      : Array.isArray(trigger)
        ? trigger
        : [trigger],
  );
  const privileged = [...events].some((event) => privilegedEvents.has(event));
  const prOnly =
    events.has("pull_request") &&
    !privileged &&
    !events.has("push") &&
    !events.has("release");
  const warning = { severity: "warning" } as const;
  let reportedInherited = false;

  function checkSecret(value: unknown, path: Path) {
    if (
      hasNamedSecret(value, path.at(-1) === "if") ||
      (path.at(-1) === "secrets" && value === "inherit")
    )
      report(
        "SEC_SECRET_UNTRUSTED_EVENT",
        "This field uses a named secret on a workflow with an externally initiated trigger. Review who can reach this job and how it uses the secret.",
        path,
        warning,
      );
  }

  function checkSecretMap(map: unknown, path: Path) {
    if (!(map instanceof Map)) return;
    for (const [key, value] of map) {
      if (typeof key === "string") checkSecret(value, [...path, key]);
    }
  }

  if (privileged) checkSecretMap(workflow.get("env"), ["env"]);
  const workflowGrants = tokenWrites(workflow.get("permissions"));
  for (const [id, job] of jobs) {
    const path = ["jobs", id];
    const overriding = job.has("permissions");
    const grants = overriding
      ? tokenWrites(job.get("permissions"))
      : workflowGrants;
    const all = grants.has("*");
    const permissionPath = overriding
      ? [...path, "permissions"]
      : ["permissions"];
    if (!reportedInherited || overriding) {
      if (privileged && grants.size)
        report(
          "SEC_WRITE_UNTRUSTED_EVENT",
          "A job can inherit or request write permissions on an externally initiated trigger. Review the trigger, job condition, and required scopes.",
          permissionPath,
          warning,
        );
      else if (prOnly && (all || grants.has("contents")))
        report(
          "SEC_PR_CONTENTS_WRITE",
          "A pull request workflow requests contents write access. Review whether the write belongs in a separate trusted workflow.",
          permissionPath,
          warning,
        );
      else if (privileged && !overriding && !workflow.has("permissions"))
        report(
          "SEC_PERMISSION_DEFAULT",
          "A job on an externally initiated trigger inherits token defaults. Declare the permissions the job needs.",
          ["on"],
          warning,
        );
      if (!overriding) reportedInherited = true;
    }
    const steps = job.get("steps");
    if (privileged) {
      checkSecretMap(job.get("env"), [...path, "env"]);
      checkSecretMap(job.get("secrets"), [...path, "secrets"]);
      checkSecret(job.get("secrets"), [...path, "secrets"]);
    }

    const hasOidc = all || grants.has("id-token");
    if (!Array.isArray(steps)) continue;
    const actionNames = new Set<string>();
    steps.forEach((step, index) => {
      if (!(step instanceof Map)) return;
      const stepPath = [...path, "steps", index];
      if (privileged) {
        checkSecret(step.get("if"), [...stepPath, "if"]);
        checkSecret(step.get("run"), [...stepPath, "run"]);
        checkSecretMap(step.get("env"), [...stepPath, "env"]);
        checkSecretMap(step.get("with"), [...stepPath, "with"]);
      }
      const uses = step.get("uses");
      if (typeof uses === "string" && /^[\w.-]+\/[\w.-]+@/.test(uses)) {
        actionNames.add(uses.split("@", 1)[0].toLowerCase());
      }
    });
    const cloudAuth = [...actionNames].some((action) =>
      cloudAuthActions.has(action),
    );
    if (hasOidc && cloudAuth && !environmentDeclared(job.get("environment")))
      report(
        "SEC_CLOUD_ENVIRONMENT",
        "This job requests OIDC and uses a recognized cloud login action without naming an environment. Review whether it needs deployment controls.",
        job.has("environment") ? [...path, "environment"] : path,
        warning,
      );
    if (
      !all &&
      hasOidc &&
      !cloudAuth &&
      ![...actionNames].some((action) => otherOidcConsumers.has(action))
    )
      report(
        "SEC_OIDC_UNRECOGNIZED",
        "This job requests OIDC and has no recognized token consumer among its direct actions. Keep the permission if the job uses it through a script or custom action.",
        path,
        warning,
      );
  }
}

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
  const byId = new Map<string, Mapping>();
  if (Array.isArray(steps)) {
    for (const step of steps) {
      if (!(step instanceof Map)) continue;
      const id = step.get("id");
      if (typeof id === "string") byId.set(id.toLowerCase(), step);
    }
  }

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
      const tokens = expressionTokens(body);
      const accessPath = tokens.length ? staticPath(tokens, 0) : null;
      if (
        context === "run" &&
        accessPath?.end === tokens.length &&
        untrustedText.has(accessPath.parts.join("."))
      ) {
        warn(
          "SEC_RUN_EVENT_TEXT",
          "This command inserts event text directly into the shell script. Put the text in a step environment variable and quote it in the command.",
        );
      }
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
        if (root === "steps") {
          const step = byId.get(key);
          if (!step) {
            warn(
              "EXPR_UNKNOWN_STEP",
              "This expression reads a step ID that this job does not declare. Check the step id and its reference.",
            );
          } else if (path[2] === "outputs") {
            const [, , property, output] = staticPath(tokens, i).parts;
            const declared = declaredActionOutputs(step.get("uses"));
            if (
              property === "outputs" &&
              output &&
              declared &&
              !declared.names.includes(output)
            )
              warn(
                "ACT005",
                `Check the output name '${output}'. ${declared.action} declares ${declared.names.join(", ")}.`,
              );
          }
        }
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
