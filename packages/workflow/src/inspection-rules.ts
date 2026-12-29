import { type Report } from "./constants.ts";
import { workflowActionPinSchema } from "./schema.ts";
import { declaredActionOutputs } from "./action-advisories.ts";

type Path = (string | number)[];
type Mapping = Map<unknown, unknown>;
export type { Report };

export function inspectActionRef(
  value: unknown,
  path: Path,
  report: Report,
  reusableWorkflow = false,
) {
  if (typeof value !== "string" || !value.trim()) return;
  const trimmed = value.trim();
  if (value !== trimmed) {
    report(
      "ACTION_WHITESPACE",
      "Remove leading or trailing whitespace from uses.",
      path,
    );
  }
  if (trimmed.includes("${{")) {
    report(
      "ACTION_DYNAMIC_REF",
      "Use a literal action or reusable workflow reference in uses.",
      path,
    );
    return;
  }
  if (trimmed.startsWith("$/") && trimmed.includes("@")) {
    report(
      "ACTION_SELF_REF",
      "A $/ reference already resolves to the running commit. Remove the ref suffix.",
      path,
    );
    return;
  }
  if (trimmed.startsWith("./")) {
    if (trimmed.split("/").some((segment) => segment === "..")) {
      report(
        "ACTION_PATH_TRAVERSAL",
        "Local uses paths must stay within the repository without '..' segments.",
        path,
      );
      return;
    }
    if (
      reusableWorkflow &&
      !/^\.\/\.github\/workflows\/[^/\s]+\.ya?ml$/i.test(trimmed)
    ) {
      report(
        "JOB_REUSABLE_REF",
        "A local reusable workflow must point to a .yml or .yaml file under ./.github/workflows/.",
        path,
      );
    }
    return;
  }
  if (trimmed.startsWith("$/")) {
    if (
      reusableWorkflow &&
      !/^\$\/\.github\/workflows\/[^/\s]+\.ya?ml$/i.test(trimmed)
    ) {
      report(
        "JOB_REUSABLE_REF",
        "A self-repository reusable workflow must point to a .yml or .yaml file under .github/workflows/.",
        path,
      );
    }
    return;
  }
  if (trimmed.startsWith("docker://")) {
    if (reusableWorkflow) {
      report(
        "JOB_REUSABLE_REF",
        "Reusable workflows cannot use docker:// references.",
        path,
      );
      return;
    }
    if (!/@sha256:[a-f0-9]{64}$/i.test(trimmed)) {
      report(
        "SEC_MUTABLE_REF",
        "This container action lacks an immutable sha256 digest. Pin a reviewed digest.",
        path,
        { severity: "warning" },
      );
    }
    return;
  }
  const match = /^([\w.-]+\/[\w.-]+(?:\/[^@\s]+)?)(?:@([^\s]*))?$/.exec(
    trimmed,
  );
  if (!match) {
    report(
      "ACTION_REF_FORMAT",
      "Use owner/repo@ref, a local ./ path, or a docker:// image reference in uses.",
      path,
    );
    return;
  }
  const [, repoPath, ref] = match;
  if (
    reusableWorkflow &&
    !/^[\w.-]+\/[\w.-]+\/\.github\/workflows\/[^/@\s]+\.ya?ml$/i.test(repoPath)
  ) {
    report(
      "JOB_REUSABLE_REF",
      "A remote reusable workflow must target owner/repo/.github/workflows/<file>.yml@ref.",
      path,
    );
    return;
  }
  if (!ref) {
    report(
      "ACTION_REF_REQUIRED",
      "Add a ref after the remote repository path in uses.",
      path,
    );
  } else if (!/^[a-f0-9]{40}$/i.test(ref)) {
    const [root, jobId, list, index, field] = path;
    const repair =
      root === "jobs" && list === "steps" && field === "uses"
        ? workflowActionPinSchema.safeParse({
            type: "step.pinAction",
            jobId,
            index,
            ref: trimmed,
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
function* expressionBodies(
  text: string,
  condition: boolean,
  onUnclosed?: () => void,
) {
  if (condition && !text.trimStart().startsWith("${{")) {
    yield text;
    return;
  }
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
    if (end === text.length) {
      onUnclosed?.();
      return;
    }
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
  "github.ref",
  "github.ref_name",
  "github.event",
  "github.event.issue.title",
  "github.event.issue.body",
  "github.event.pull_request.title",
  "github.event.pull_request.body",
  "github.event.pull_request.head.ref",
  "github.event.pull_request.head.label",
  "github.event.pull_request.head.repo.default_branch",
  "github.event.pull_request.head.repo.full_name",
  "github.event.pull_request.head.repo.name",
  "github.event.comment.body",
  "github.event.comment.path",
  "github.event.review.body",
  "github.event.review_comment.body",
  "github.event.review_comment.diff_hunk",
  "github.event.discussion.title",
  "github.event.discussion.body",
  "github.event.discussion.answer.body",
  "github.event.head_commit.message",
  "github.event.head_commit.author.email",
  "github.event.head_commit.author.name",
  "github.event.commits.*.message",
  "github.event.commits.*.author.email",
  "github.event.commits.*.author.name",
  "github.event.pages.*.page_name",
  "github.event.pages.*.title",
  "github.event.release.name",
  "github.event.release.body",
  "github.event.release.tag_name",
  "github.event.check_run.output.title",
  "github.event.check_run.output.summary",
  "github.event.check_run.output.text",
  "github.event.check_suite.head_branch",
  "github.event.check_suite.head_commit.message",
  "github.event.label.name",
  "github.event.milestone.title",
  "github.event.milestone.description",
  "github.event.workflow_run.head_branch",
  "github.event.workflow_run.display_title",
  "github.event.workflow_run.head_commit.message",
  "github.event.workflow_run.head_commit.author.email",
  "github.event.workflow_run.head_commit.author.name",
]);

function isUntrustedPath(parts: string[]): boolean {
  const joined = parts.join(".");
  if (untrustedText.has(joined)) return true;
  if (joined.startsWith("github.event.client_payload")) return true;
  if (joined.startsWith("github.event.commits.")) return true;
  if (joined.startsWith("github.event.pages.")) return true;
  return false;
}

function expressionTokens(body: string) {
  return body.match(/'(?:''|[^'])*'|[A-Za-z_][\w-]*|\d+|[^\s]/g) ?? [];
}

function staticPath(tokens: string[], start: number) {
  const parts = [tokens[start].toLowerCase()];
  let next = start + 1;
  while (next < tokens.length) {
    const accessor = tokens[next];
    const property = tokens[next + 1];
    if (accessor === "." && /^(?:[a-z_][\w-]*|\*)$/i.test(property ?? "")) {
      parts.push(property.toLowerCase());
      next += 2;
    } else if (accessor === "[" && tokens[next + 2] === "]") {
      if (/^'[a-z_][\w-]*'$/i.test(property ?? "")) {
        parts.push(property.slice(1, -1).toLowerCase());
        next += 3;
      } else if (/^\d+$/.test(property ?? "")) {
        parts.push("*");
        next += 3;
      } else {
        break;
      }
    } else break;
  }
  return { parts, end: next };
}

function actionBaseName(uses: unknown): string | undefined {
  if (typeof uses !== "string") return undefined;
  const match = /^([\w.-]+\/[\w.-]+)(?:\/[^@\s]+)?@/.exec(uses.trim());
  return match?.[1].toLowerCase();
}

const privilegedEvents = new Set([
  "pull_request_target",
  "workflow_run",
  "issue_comment",
  "issues",
  "discussion",
  "discussion_comment",
  "pull_request_review",
  "pull_request_review_comment",
  "gollum",
]);
const untrustedEvents = new Set([...privilegedEvents, "pull_request"]);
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
const knownAgentActions = new Set([
  "anthropics/claude-code-action",
  "anthropics/claude-code-base-action",
  "openai/codex-action",
  "github/copilot-coding-agent",
  "google-github-actions/run-gemini-cli",
]);
const agentPromptInputs = new Set([
  "prompt",
  "direct_prompt",
  "instructions",
  "args",
  "message",
]);
const workflowWritePattern =
  /(?:>>?|\btee\b|\bcp\b|\bmv\b|\brm\b|\bsed\s+-i|\binstall\b|\btouch\b|\bmkdir\b)[^\n#]*\.github\/workflows\b|\bgit\s+(?:checkout|apply|restore)\b[^\n#]*\.github\/workflows\b/i;

function tokenWrites(value: unknown) {
  const scopes = new Set<string>();
  if (value === "write-all") scopes.add("*");
  if (value instanceof Map)
    for (const [scope, access] of value) {
      if (access === "write" && typeof scope === "string") scopes.add(scope);
    }
  return scopes;
}

function hasExplicitPermissions(mapping: Mapping): boolean {
  if (!mapping.has("permissions")) return false;
  const value = mapping.get("permissions");
  return value === "read-all" || value === "write-all" || value instanceof Map;
}

function environmentDeclared(value: unknown) {
  const name = value instanceof Map ? value.get("name") : value;
  return typeof name === "string" && !!name.trim();
}

function isSelfHostedRunner(value: unknown): boolean {
  if (typeof value === "string")
    return value.trim().toLowerCase() === "self-hosted";
  if (Array.isArray(value))
    return value.some(
      (item) =>
        typeof item === "string" && item.trim().toLowerCase() === "self-hosted",
    );
  if (value instanceof Map) {
    const labels = value.get("labels");
    if (labels !== undefined) return isSelfHostedRunner(labels);
  }
  return false;
}

function hasNamedSecret(value: unknown, condition: boolean) {
  if (typeof value !== "string") return false;
  for (const body of expressionBodies(value, condition)) {
    const tokens = expressionTokens(body);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].toLowerCase() !== "secrets" || tokens[i - 1] === ".")
        continue;
      const resolved = staticPath(tokens, i);
      // Bare `secrets` (e.g., toJSON(secrets)) or dynamic `secrets[expr]` exposes secrets.
      if (resolved.parts.length === 1) return true;
      const [, name] = resolved.parts;
      if (!name || name !== "github_token") return true;
    }
  }
  return false;
}

function hasUntrustedEventText(value: unknown, condition: boolean): boolean {
  if (typeof value !== "string") return false;
  for (const body of expressionBodies(value, condition)) {
    const tokens = expressionTokens(body);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i - 1] === ".") continue;
      const resolved = staticPath(tokens, i);
      if (isUntrustedPath(resolved.parts)) return true;
    }
  }
  return false;
}

function isPullRequestHeadRef(value: unknown): boolean {
  if (typeof value !== "string") return false;
  for (const body of expressionBodies(value, false)) {
    const tokens = expressionTokens(body);
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i - 1] === ".") continue;
      const joined = staticPath(tokens, i).parts.join(".");
      if (
        joined === "github.head_ref" ||
        joined === "github.event.pull_request.head.sha" ||
        joined === "github.event.pull_request.head.ref"
      )
        return true;
    }
  }
  return false;
}

function flattenStepEntries(
  steps: unknown,
  basePath: Path,
): Array<{ step: Mapping; path: Path }> {
  if (!Array.isArray(steps)) return [];
  const entries: Array<{ step: Mapping; path: Path }> = [];
  steps.forEach((step, index) => {
    if (!(step instanceof Map)) return;
    const stepPath = [...basePath, index];
    entries.push({ step, path: stepPath });
    const parallel = step.get("parallel");
    if (Array.isArray(parallel)) {
      entries.push(
        ...flattenStepEntries(parallel, [...stepPath, "parallel"]),
      );
    }
  });
  return entries;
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
  const untrusted = [...events].some((event) => untrustedEvents.has(event));
  const hasPrTargetOrWorkflowRun =
    events.has("pull_request_target") || events.has("workflow_run");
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

  function checkSecretDeep(value: unknown, path: Path, depth = 0) {
    if (depth > 16) return;
    if (typeof value === "string") {
      checkSecret(value, path);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) =>
        checkSecretDeep(item, [...path, index], depth + 1),
      );
    } else if (value instanceof Map) {
      for (const [key, entry] of value) {
        const nextPath =
          typeof key === "string" || typeof key === "number"
            ? [...path, key]
            : path;
        checkSecretDeep(entry, nextPath, depth + 1);
      }
    }
  }

  if (privileged) checkSecretDeep(workflow.get("env"), ["env"]);
  const workflowGrants = tokenWrites(workflow.get("permissions"));
  const workflowHasExplicit = hasExplicitPermissions(workflow);
  for (const [id, job] of jobs) {
    const path = ["jobs", id];
    const overriding = hasExplicitPermissions(job);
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
      else if (privileged && !overriding && !workflowHasExplicit)
        report(
          "SEC_PERMISSION_DEFAULT",
          "A job on an externally initiated trigger inherits token defaults. Declare the permissions the job needs.",
          ["on"],
          warning,
        );
      if (!overriding) reportedInherited = true;
    }

    if (untrusted && isSelfHostedRunner(job.get("runs-on"))) {
      report(
        "SEC_SELF_HOSTED_UNTRUSTED",
        "This job runs on a self-hosted runner for an externally initiated trigger. Untrusted code can persist on self-hosted runners.",
        [...path, "runs-on"],
        warning,
      );
    }

    if (privileged) {
      for (const field of [
        "name",
        "if",
        "env",
        "secrets",
        "with",
        "outputs",
        "container",
        "services",
        "strategy",
      ]) {
        checkSecretDeep(job.get(field), [...path, field]);
      }
    }

    const hasOidc = all || grants.has("id-token");
    const isReusableCaller =
      typeof job.get("uses") === "string" && !Array.isArray(job.get("steps"));
    const stepEntries = flattenStepEntries(job.get("steps"), [
      ...path,
      "steps",
    ]);
    const actionNames = new Set<string>();
    const agentStepIds = new Set<string>();
    let usesAgentAction = false;

    for (const { step, path: stepPath } of stepEntries) {
      if (privileged) {
        for (const field of [
          "name",
          "if",
          "run",
          "working-directory",
          "env",
          "with",
        ]) {
          checkSecretDeep(step.get(field), [...stepPath, field]);
        }
      }

      const run = step.get("run");
      if (typeof run === "string" && workflowWritePattern.test(run)) {
        report(
          "SEC_WORKFLOW_MODIFICATION",
          "This shell command appears to modify files under .github/workflows. Verify whether workflow self-modification is intended.",
          [...stepPath, "run"],
          warning,
        );
      }

      const base = actionBaseName(step.get("uses"));
      if (base) actionNames.add(base);

      if (
        hasPrTargetOrWorkflowRun &&
        base === "actions/checkout" &&
        step.get("with") instanceof Map
      ) {
        const ref = (step.get("with") as Map<unknown, unknown>).get("ref");
        if (isPullRequestHeadRef(ref)) {
          report(
            "SEC_PR_TARGET_CHECKOUT",
            "Checking out a pull request head ref on a privileged trigger can execute untrusted code with repository secrets and write permissions.",
            [...stepPath, "with", "ref"],
            warning,
          );
        }
      }

      if (base && knownAgentActions.has(base)) {
        usesAgentAction = true;
        const stepId = step.get("id");
        if (typeof stepId === "string" && stepId.trim()) {
          agentStepIds.add(stepId.toLowerCase());
        }
        const withMap = step.get("with");
        if (withMap instanceof Map) {
          for (const [key, value] of withMap) {
            if (
              typeof key === "string" &&
              agentPromptInputs.has(key.toLowerCase()) &&
              hasUntrustedEventText(value, false)
            ) {
              report(
                "SEC_AGENT_UNTRUSTED_INPUT",
                "Untrusted event text flows directly into an AI agent action prompt input. Sanitize or pass through review before executing.",
                [...stepPath, "with", key],
                warning,
              );
            }
          }
        }
      }

      // AGENT003: Agent step output directly interpolated into shell command
      if (typeof run === "string" && agentStepIds.size > 0) {
        for (const body of expressionBodies(run, false)) {
          const tokens = expressionTokens(body);
          for (let i = 0; i < tokens.length; i++) {
            if (tokens[i - 1] === ".") continue;
            const parts = staticPath(tokens, i).parts;
            if (
              parts[0] === "steps" &&
              parts[1] &&
              agentStepIds.has(parts[1]) &&
              parts[2] === "outputs"
            ) {
              report(
                "SEC_AGENT_OUTPUT_EXEC",
                "An AI agent action output is interpolated directly into a shell command. Pass it via a step environment variable and treat it as untrusted.",
                [...stepPath, "run"],
                warning,
              );
              break;
            }
          }
        }
      }
    }

    if (usesAgentAction && untrusted && grants.size > 0) {
      report(
        "SEC_AGENT_EXCESSIVE_PERMISSIONS",
        "An AI agent action runs with write token permissions on an externally initiated trigger. Restrict token scopes to the minimum required.",
        permissionPath,
        warning,
      );
    }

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
      !isReusableCaller &&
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
  const stepEntries = flattenStepEntries(job.get("steps"), [...root, "steps"]);
  const allStepIds = new Map<string, Mapping>();
  const declaredLowerIds = new Set<string>();
  for (const { step, path } of stepEntries) {
    const id = step.get("id");
    if (typeof id === "string" && id.trim()) {
      const lower = id.toLowerCase();
      if (declaredLowerIds.has(lower)) {
        report(
          "STEP_DUPLICATE_ID",
          `Duplicate step ID "${id}" in job "${jobId}".`,
          [...path, "id"],
          { severity: "warning" },
        );
      }
      declaredLowerIds.add(lower);
      allStepIds.set(lower, step);
    }
  }

  function inspect(
    value: unknown,
    path: Path,
    context: "jobIf" | "stepIf" | "run" | "field",
    visibleSteps: ReadonlyMap<string, Mapping>,
  ) {
    if (typeof value !== "string") return;
    const seen = new Set<string>();
    function warn(code: string, message: string, key = code) {
      if (seen.has(key)) return;
      seen.add(key);
      report(code, message, path, { severity: "warning" });
    }
    const condition = context === "jobIf" || context === "stepIf";
    for (const body of expressionBodies(value, condition, () =>
      warn(
        "EXPR_UNCLOSED",
        "This expression is missing its closing '}}'.",
      ),
    )) {
      const tokens = expressionTokens(body);
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i - 1] === ".") continue;
        if (context === "run") {
          const candidate = staticPath(tokens, i);
          if (isUntrustedPath(candidate.parts)) {
            const prev = tokens[i - 1];
            const nextTok = tokens[candidate.end];
            const nextNext = tokens[candidate.end + 1];
            const isEqualityOp = (a?: string, b?: string) =>
              (a === "=" || a === "!") && b === "=";
            const compared =
              isEqualityOp(nextTok, nextNext) ||
              isEqualityOp(tokens[i - 2], prev);
            if (!compared) {
              warn(
                "SEC_RUN_EVENT_TEXT",
                "This command inserts event text directly into the shell script. Put the text in a step environment variable and quote it in the command.",
              );
            }
          }
        }
        if (i >= tokens.length - 1) continue;
        const rootName = tokens[i].toLowerCase();
        const access = tokens[i + 1];
        const next = tokens[i + 2];
        if (!next || (access !== "." && access !== "[")) continue;
        if (rootName === "matrix") {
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
        if (rootName === "needs" && !dependencies.has(key))
          warn(
            "EXPR_UNKNOWN_NEED",
            "This expression reads a job outside the declared direct prerequisites. Check the job ID and needs list.",
          );
        if (rootName === "steps") {
          if (context === "jobIf") {
            warn(
              "EXPR_JOB_IF_STEPS",
              "The steps context is not available in a job-level if condition.",
            );
          } else {
            const step = visibleSteps.get(key);
            if (!step) {
              warn(
                "EXPR_UNKNOWN_STEP",
                allStepIds.has(key)
                  ? "This expression references a step ID declared later in the job."
                  : "This expression reads a step ID that this job does not declare. Check the step id and its reference.",
              );
            } else {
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
                  `ACT005:${key}:${output}`,
                );
            }
          }
        }
        if (rootName === "inputs" && !inputs.has(key))
          warn(
            "EXPR_UNKNOWN_INPUT",
            "This expression reads an input absent from both workflow_dispatch and workflow_call. Declare the input or correct the reference.",
          );
      }
    }
  }

  function inspectDeep(
    value: unknown,
    path: Path,
    context: "jobIf" | "stepIf" | "run" | "field",
    visibleSteps: ReadonlyMap<string, Mapping>,
    depth = 0,
  ) {
    if (depth > 16) return;
    if (typeof value === "string") {
      inspect(value, path, context, visibleSteps);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) =>
        inspectDeep(item, [...path, index], context, visibleSteps, depth + 1),
      );
    } else if (value instanceof Map) {
      for (const [key, entry] of value) {
        const nextPath =
          typeof key === "string" || typeof key === "number"
            ? [...path, key]
            : path;
        inspectDeep(entry, nextPath, context, visibleSteps, depth + 1);
      }
    }
  }

  inspect(job.get("if"), [...root, "if"], "jobIf", new Map());
  for (const key of [
    "name",
    "runs-on",
    "continue-on-error",
    "concurrency",
    "environment",
    "container",
    "services",
    "strategy",
    "secrets",
    "timeout-minutes",
    "defaults",
    "env",
    "with",
  ]) {
    inspectDeep(job.get(key), [...root, key], "field", new Map());
  }
  inspectDeep(job.get("outputs"), [...root, "outputs"], "field", allStepIds);

  const priorSteps = new Map<string, Mapping>();
  for (const { step, path } of stepEntries) {
    inspect(step.get("if"), [...path, "if"], "stepIf", priorSteps);
    inspect(step.get("run"), [...path, "run"], "run", priorSteps);
    for (const key of [
      "name",
      "working-directory",
      "continue-on-error",
      "shell",
      "timeout-minutes",
      "env",
    ]) {
      inspectDeep(step.get(key), [...path, key], "field", priorSteps);
    }
    const base = actionBaseName(step.get("uses"));
    const withMap = step.get("with");
    if (withMap instanceof Map) {
      for (const [key, entry] of withMap) {
        const nextPath =
          typeof key === "string" || typeof key === "number"
            ? [...path, "with", key]
            : [...path, "with"];
        const isGithubScript =
          base === "actions/github-script" &&
          typeof key === "string" &&
          key.toLowerCase() === "script";
        inspectDeep(
          entry,
          nextPath,
          isGithubScript ? "run" : "field",
          priorSteps,
        );
      }
    }
    const id = step.get("id");
    if (typeof id === "string" && id.trim()) {
      priorSteps.set(id.toLowerCase(), step);
    }
  }
}
