/* Each entry is a field specimen. Numeric path segments represent sequence indices. */
export type FieldScalar = string | number | boolean | null;
export type FieldMap = Record<string, FieldScalar>;
export type FieldValue = FieldScalar | FieldScalar[] | FieldMap | FieldMap[];
type FieldControl =
  | "tokens"
  | "multi"
  | "typedList"
  | "choice"
  | "suggest"
  | "toggle"
  | "map"
  | "permissions"
  | "credentials"
  | "objects"
  | "expression"
  | "script"
  | "reference"
  | "integer"
  | "scalar"
  | "text"
  | "marker";
export type FieldSpec = {
  id: string;
  scope: string;
  path: string;
  label: string;
  type: FieldControl;
  value: FieldValue;
  hint: string;
  options: string[];
};
type Definition = [
  path: string,
  label: string,
  type: FieldControl,
  value: FieldValue,
  hint: string,
  options?: string[],
];
export const workflowFields: FieldSpec[] = [];
function add(
  scope: string,
  ...[path, label, type, value, hint, options = []]: Definition
) {
  workflowFields.push({
    id: path + "#" + type,
    scope,
    path,
    label,
    type,
    value,
    hint,
    options,
  });
}
function family(scope: string, prefix: string) {
  return (...[path, ...rest]: Definition) => add(scope, prefix + path, ...rest);
}
const expr = (body: string) => "$" + "{{ " + body + " }}";
export const fieldScopes = [
  "Workflow",
  "Events",
  "Dispatch inputs",
  "Reusable interface",
  "Job",
  "Runner",
  "Matrix",
  "Step",
  "Container",
  "Services",
  "Workflow call",
];
const permissions = { contents: "read", checks: "none" };
function common(scope: string, prefix: string) {
  const f = family(scope, prefix);
  f(
    "env",
    "Environment variables",
    "map",
    { CI: "true", LOG_LEVEL: "info" },
    "Name and value pairs apply within this scope.",
  );
  f(
    "permissions",
    "Token permissions",
    "permissions",
    permissions,
    "Scopes omitted from an explicit permissions map receive no access.",
  );
  f(
    "defaults.run.shell",
    "Default shell",
    "suggest",
    "bash",
    "A shell name or shell command template.",
    ["bash", "pwsh", "sh", "python", "cmd", "powershell"],
  );
  f(
    "defaults.run.working-directory",
    "Default directory",
    "text",
    "./frontend",
    "Relative directory for shell steps.",
  );
  f(
    "concurrency.group",
    "Concurrency group",
    "expression",
    expr("github.workflow") + "-" + expr("github.ref"),
    "Runs sharing a group compete for the same slot.",
  );
  f(
    "concurrency.cancel-in-progress",
    "Cancel in progress",
    "toggle",
    true,
    "Cancel an older run in the same concurrency group.",
  );
  f(
    "cache-mode",
    "Cache access",
    "choice",
    "read",
    "Cache access for this scope.",
    ["read", "write", "write-only", "none"],
  );
}
add(
  "Workflow",
  "name",
  "Workflow name",
  "text",
  "Frontend checks",
  "Display name in GitHub Actions.",
);
add(
  "Workflow",
  "run-name",
  "Run title",
  "expression",
  "Checks for " + expr("github.ref_name"),
  "Run title can include github and inputs context.",
);
common("Workflow", "");
const events = [
  "push",
  "pull_request",
  "workflow_dispatch",
  "schedule",
  "workflow_call",
  "merge_group",
  "workflow_run",
  "release",
  "issues",
  "issue_comment",
  "repository_dispatch",
];
add(
  "Events",
  "on",
  "Trigger events",
  "tokens",
  ["pull_request", "workflow_dispatch"],
  "Add event names. Put per-event filters under the event key.",
  events,
);
for (const [key, value, where] of [
  ["branches", "main", "pull_request"],
  ["branches-ignore", "archive/**", "pull_request"],
  ["paths", "src/**", "pull_request"],
  ["paths-ignore", "docs/**", "pull_request"],
  ["branches", "main", "push"],
  ["branches-ignore", "archive/**", "push"],
  ["paths", "src/**", "push"],
  ["paths-ignore", "docs/**", "push"],
  ["tags", "v*", "push"],
  ["tags-ignore", "preview-*", "push"],
]) {
  add(
    "Events",
    "on." + where + "." + key,
    key,
    "tokens",
    [value],
    "Ordered glob patterns. Include and ignore lists for the same filter are alternative forms.",
  );
}
add(
  "Events",
  "on.pull_request.types",
  "Pull request activity",
  "multi",
  ["opened", "synchronize"],
  "Select activity types for the pull_request event.",
  [
    "opened",
    "synchronize",
    "reopened",
    "closed",
    "labeled",
    "unlabeled",
    "ready_for_review",
  ],
);
add(
  "Events",
  "on.workflow_run.workflows",
  "Upstream workflows",
  "tokens",
  ["Build"],
  "Workflow names that trigger this downstream workflow.",
);
add(
  "Events",
  "on.schedule.0.cron",
  "Schedule",
  "text",
  "15 6 * * 1-5",
  "Five cron fields. This specimen uses UTC.",
);
function inputFields(scope: string, base: string, types: string[]) {
  add(
    scope,
    base + ".type",
    "Input type",
    "choice",
    "string",
    "Select the type accepted by this trigger.",
    types,
  );
  add(
    scope,
    base + ".description",
    "Input description",
    "text",
    "Version to test",
    "Shown to the person or workflow supplying the input.",
  );
  add(
    scope,
    base + ".required",
    "Required input",
    "toggle",
    true,
    "Require a value when invoking this workflow.",
  );
  add(
    scope,
    base + ".default",
    "Default value",
    "scalar",
    "stable",
    "Match the selected input type.",
  );
}
inputFields("Dispatch inputs", "on.workflow_dispatch.inputs.channel", [
  "string",
  "choice",
  "number",
  "boolean",
  "environment",
]);
add(
  "Dispatch inputs",
  "on.workflow_dispatch.inputs.channel.options",
  "Choice options",
  "tokens",
  ["stable", "beta"],
  "Use with input type choice.",
);
inputFields("Reusable interface", "on.workflow_call.inputs.channel", [
  "string",
  "boolean",
  "number",
]);
add(
  "Reusable interface",
  "on.workflow_call.secrets.registry_token.required",
  "Require named secret",
  "toggle",
  false,
  "Declare a secret name at the called workflow boundary.",
);
add(
  "Reusable interface",
  "on.workflow_call.secrets.registry_token.description",
  "Secret description",
  "text",
  "Registry credential reference",
  "Describe the secret without its value.",
);
add(
  "Reusable interface",
  "on.workflow_call.outputs.bundle.value",
  "Published output",
  "expression",
  expr("jobs.build.outputs.bundle"),
  "Map a job output into the reusable interface.",
);
add(
  "Reusable interface",
  "on.workflow_call.outputs.bundle.description",
  "Output description",
  "text",
  "Name of the generated bundle",
  "Output contract for callers.",
);
const j = "jobs.test.";
const job = family("Job", j);
job("name", "Job name", "text", "Test", "Label shown on the dependency map.");
job(
  "needs",
  "Prerequisites",
  "multi",
  ["build"],
  "Choose upstream jobs. Each selected job adds a dependency edge.",
  ["build", "lint", "package"],
);
job(
  "if",
  "Job condition",
  "expression",
  "success() && github.event_name == 'pull_request'",
  "A condition can skip the entire job.",
);
job(
  "outputs",
  "Job outputs",
  "map",
  { bundle: expr("steps.package.outputs.bundle") },
  "Map a named output to its producer.",
);
job(
  "environment.name",
  "Deployment environment",
  "suggest",
  "staging",
  "An environment name or expression.",
  ["staging", "production"],
);
job(
  "environment.url",
  "Deployment URL",
  "expression",
  expr("steps.publish.outputs.url"),
  "Link a deployment to its published URL.",
);
job("timeout-minutes", "Job timeout", "integer", 30, "Positive whole minutes.");
job(
  "continue-on-error",
  "Allow job failure",
  "toggle",
  false,
  "An allowed job failure can leave the workflow run successful.",
);
common("Job", j);
const runner = family("Runner", j);
runner(
  "runs-on",
  "Runner label",
  "suggest",
  "ubuntu-latest",
  "Choose a hosted image, enter a custom label or use a matrix expression.",
  ["ubuntu-latest", "macos-latest", "windows-latest", expr("matrix.os")],
);
runner(
  "runs-on",
  "Runner labels",
  "tokens",
  ["self-hosted", "linux", "x64"],
  "All labels must match the same runner.",
);
runner(
  "runs-on.group",
  "Runner group",
  "text",
  "integration",
  "Restrict eligible runners to a named group.",
);
runner(
  "runs-on.labels",
  "Group label",
  "text",
  "linux-x64",
  "Choose an eligible runner inside the group.",
);
runner(
  "runs-on.labels",
  "Group labels",
  "tokens",
  ["self-hosted", "linux-x64"],
  "All labels must match a runner inside the group.",
);
runner(
  "snapshot",
  "Image snapshot",
  "text",
  "frontend-image",
  "Custom runner image name for a compatible runner.",
);
const matrix = family("Matrix", j + "strategy.");
matrix(
  "matrix.node",
  "Node versions",
  "typedList",
  [22, 24],
  "Each axis value produces another job combination.",
);
matrix(
  "matrix.os",
  "Operating systems",
  "tokens",
  ["ubuntu-latest", "macos-latest"],
  "Other dimensions multiply the number of combinations.",
);
matrix(
  "matrix.include",
  "Include combinations",
  "objects",
  [{ node: 24, os: "windows-latest" }],
  "Add or extend combinations with explicit dimension values.",
);
matrix(
  "matrix.exclude",
  "Exclude combinations",
  "objects",
  [{ node: 22, os: "macos-latest" }],
  "Drop matching combinations from the expanded matrix.",
);
matrix(
  "matrix",
  "Matrix expression",
  "expression",
  expr("fromJSON(needs.plan.outputs.matrix)"),
  "Resolve the matrix from an upstream output at runtime.",
);
matrix(
  "fail-fast",
  "Fail fast",
  "toggle",
  true,
  "Cancel remaining matrix work after a qualifying failure.",
);
matrix(
  "max-parallel",
  "Parallel limit",
  "integer",
  2,
  "Cap concurrent jobs across matrix children.",
);
const s = "jobs.test.steps.0.";
const step = family("Step", s);
step(
  "id",
  "Step identifier",
  "text",
  "package",
  "Use a stable ID to reference step outputs.",
);
step(
  "name",
  "Step name",
  "text",
  "Test frontend",
  "A human-readable log label.",
);
step(
  "run",
  "Shell command",
  "script",
  "npm ci\nnpm test",
  "Shell step body. Each line remains part of the same script.",
);
step(
  "shell",
  "Shell",
  "suggest",
  "bash",
  "A shell name or shell command template.",
  ["bash", "pwsh", "sh", "python", "cmd"],
);
step(
  "working-directory",
  "Working directory",
  "text",
  "./frontend",
  "Working directory for this shell step.",
);
step(
  "uses",
  "Action reference",
  "reference",
  "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683",
  "Choose a local path, remote action with ref, or Docker reference.",
);
step(
  "with",
  "Action inputs",
  "map",
  { "node-version": "24", "package-manager-cache": false },
  "Input names and accepted values come from the chosen action.",
);
step(
  "with.args",
  "Docker action arguments",
  "text",
  "--version",
  "Arguments passed to a container action.",
);
step(
  "with.entrypoint",
  "Docker action entrypoint",
  "text",
  "/bin/sh",
  "Override the container action entrypoint.",
);
step(
  "env",
  "Step variables",
  "map",
  { NODE_ENV: "test" },
  "Values apply during this step.",
);
step(
  "if",
  "Step condition",
  "expression",
  "always()",
  "A condition evaluated before the step.",
);
step(
  "continue-on-error",
  "Allow step failure",
  "toggle",
  false,
  "Allow later steps to proceed after this step fails.",
);
step(
  "timeout-minutes",
  "Step timeout",
  "integer",
  10,
  "Positive whole minutes.",
);
step(
  "background",
  "Background step",
  "toggle",
  true,
  "Start a shell or action step asynchronously.",
);
step(
  "wait",
  "Wait for steps",
  "tokens",
  ["build_frontend"],
  "Reference background step IDs to join.",
);
step(
  "wait-all",
  "Wait for all",
  "marker",
  null,
  "A standalone synchronization step with no value.",
);
step(
  "cancel",
  "Stop background step",
  "text",
  "monitor",
  "Reference the ID of one running background step.",
);
step(
  "parallel",
  "Parallel step group",
  "objects",
  [{ run: "npm run lint" }, { run: "npm run types" }],
  "Nested shell or action steps start together.",
);
for (const scope of ["Container", "Services"]) {
  const root = scope === "Container" ? j + "container." : j + "services.db.";
  const f = family(scope, root);
  f(
    "image",
    "Image reference",
    "reference",
    scope === "Container" ? "node:24" : "postgres:17",
    "Containerized jobs and services require a Linux runner.",
  );
  f(
    "credentials",
    "Registry credentials",
    "credentials",
    { username: "", password: "" },
    "Set the registry username and a GitHub secret reference together.",
  );
  f(
    "credentials.username",
    "Registry username",
    "expression",
    expr("github.actor"),
    "Username for an authenticated registry.",
  );
  f(
    "credentials.password",
    "Credential reference",
    "expression",
    expr("secrets.REGISTRY_TOKEN"),
    "Use a secret reference in the workflow.",
  );
  f(
    "env",
    "Container variables",
    "map",
    { TZ: "UTC" },
    "Environment mapping for this container.",
  );
  f(
    "ports",
    "Ports",
    "tokens",
    ["5432:5432"],
    "Container port or host-to-container mapping.",
  );
  f(
    "volumes",
    "Volume mounts",
    "tokens",
    ["data:/var/lib/postgresql/data"],
    "Map named volumes or host directories to container paths.",
  );
  f(
    "options",
    "Runtime options",
    "text",
    "--cpus 2",
    "Docker creation options supported by Actions.",
  );
  if (scope === "Services") {
    f(
      "command",
      "Service command",
      "text",
      "postgres",
      "Override the image command.",
    );
    f(
      "entrypoint",
      "Service entrypoint",
      "text",
      "docker-entrypoint.sh",
      "Override the service executable.",
    );
  }
}
add(
  "Workflow call",
  "jobs.release.uses",
  "Reusable workflow",
  "reference",
  "./.github/workflows/release.yml",
  "A reusable-call job has a workflow reference in place of a runner and steps.",
);
add(
  "Workflow call",
  "jobs.release.with",
  "Workflow inputs",
  "map",
  { channel: "stable" },
  "Match names and types declared by the called workflow.",
);
add(
  "Workflow call",
  "jobs.release.secrets",
  "Named secret bindings",
  "map",
  { registry_token: expr("secrets.REGISTRY_TOKEN") },
  "Bind a caller secret to the named callee input.",
);
add(
  "Workflow call",
  "jobs.release.secrets",
  "Inherit secrets",
  "choice",
  "inherit",
  "Forward accessible caller secrets to an eligible workflow.",
  ["inherit"],
);
Object.freeze(workflowFields);
