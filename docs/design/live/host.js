import {
  file,
  runOrigin,
  repositoryWorkflowOrigin,
  repositoryWorkflowSource,
} from "./workflow-fixture.js";
// Presentation fixtures only. The embedded widget is the production build.
const repository = { owner: "sample", name: "sandbox" };
const run = {
  id: 89,
  runNumber: 12,
  workflowId: 34,
  path: ".github/workflows/ci.yml",
  attempt: 2,
  name: "CI",
  branch: "main",
  headSha: "1".repeat(40),
  status: "completed",
  conclusion: "failure",
  startedAt: "2026-12-10T10:00:00Z",
  updatedAt: "2026-12-10T10:02:17Z",
  url: "https://github.com/sample/sandbox/actions/runs/89",
};
const active = {
  ...run,
  id: 90,
  status: "queued",
  conclusion: null,
  url: "https://github.com/sample/sandbox/actions/runs/90",
};
const passed = { ...run, id: 88, attempt: 1, conclusion: "success" };
const steps = ["Checkout", "Install", "Check types"].map((name, i) => ({
  number: i + 1,
  name,
  status: "completed",
  conclusion: i === 2 ? "failure" : "success",
}));
const jobs = ["Build", "Typecheck", "Test"].map((name, i) => ({
  id: 300 + i,
  name,
  status: "completed",
  conclusion: i === 1 ? "failure" : "success",
  steps: i === 1 ? steps : [{ ...steps[0], name }],
  startedAt: null,
  completedAt: null,
  url: null,
}));
const controls = {
  rerun: true,
  dispatch: {
    workflowId: 34,
    ref: "main",
    choices: { suite: ["smoke", "full"] },
  },
};
function details(run) {
  return {
    kind: "github-run",
    evidence: "github-actions",
    repository,
    run,
    jobs:
      run.status !== "completed"
        ? []
        : run.conclusion === "success"
          ? jobs.map((j) => ({
              ...j,
              conclusion: "success",
              steps: j.steps.map((s) => ({ ...s, conclusion: "success" })),
            }))
          : jobs,
    jobsTruncated: false,
    sandboxControls: run.id === 89 && run.attempt === 2 ? controls : undefined,
  };
}
const checks = {
  kind: "github-checks",
  repository,
  headSha: run.headSha,
  total: 3,
  checks: [
    {
      id: 301,
      url: "https://github.com/sample/sandbox/runs/301",
      name: "Typecheck",
      app: "GitHub Actions",
      status: "completed",
      conclusion: "failure",
    },
    {
      id: 302,
      url: "https://github.com/sample/sandbox/runs/302",
      name: "Test",
      app: "GitHub Actions",
      status: "completed",
      conclusion: "success",
    },
    {
      id: 303,
      name: "Preview",
      app: "Preview CI",
      status: "completed",
      conclusion: "success",
    },
  ],
};
const workflows = [
  { id: 34, name: "CI", path: ".github/workflows/ci.yml", state: "active" },
  {
    id: 51,
    name: "Publish package",
    path: ".github/workflows/publish.yml",
    state: "active",
  },
  {
    id: 78,
    name: "Nightly checks",
    path: ".github/workflows/nightly.yml",
    state: "disabled_manually",
  },
];
const fixtures = [
  { run, workflowId: 34, pullRequests: [17] },
  { run: passed, workflowId: 34, pullRequests: [] },
];
const scopedFixtures = Array.from({ length: 21 }, (_, index) => ({
  run: {
    ...run,
    id: run.id - index,
    name: index === 20 ? "CI · release candidate" : "CI",
  },
  workflowId: 34,
  pullRequests: index === 0 || index === 20 ? [17] : [],
}));
function history({
  workflowId,
  pullRequestNumber,
  branch,
  status,
  page = 1,
} = {}) {
  const filtered = (scene === "scoped" ? scopedFixtures : fixtures).filter(
    (row) =>
      (!workflowId || row.workflowId === workflowId) &&
      (!branch || row.run.branch === branch) &&
      (!status || row.run.status === status || row.run.conclusion === status),
  );
  const runs = filtered
    .slice((page - 1) * 20, page * 20)
    .filter(
      (row) =>
        !pullRequestNumber || row.pullRequests.includes(pullRequestNumber),
    )
    .map((row) => row.run);
  return {
    kind: "github-runs",
    evidence: "github-actions",
    repository,
    expectedRepositoryId: 21,
    runs,
    total: pullRequestNumber ? null : filtered.length,
    page,
    hasNextPage: filtered.length > page * 20,
    filters: { workflowId, pullRequestNumber, branch, status },
  };
}
const prompts = {
  failure: "What failed on main?",
  passed: "Did the previous run pass?",
  active: "Track my active CI attempt.",
  checks: "Which checks reported on this commit?",
  history: "Show recent runs.",
  scoped: "Show CI for pull request #17.",
  file: "Open ci.yml",
  studio: "Edit workflow fields",
};
const frame = document.querySelector("iframe"),
  picker = document.querySelector("select"),
  composer = document.querySelector("textarea"),
  feedback = document.querySelector("#feedback");
const query = new URLSearchParams(location.search);
const scene = Object.hasOwn(prompts, query.get("scene"))
  ? query.get("scene")
  : (document.body.dataset.scene ?? "failure");
const monitorFixture = query.get("monitor");
let monitorReads = 0;
picker.value = scene;
picker.onchange = () => {
  query.set("scene", picker.value);
  location.search = query;
};
document.querySelector("#prompt").textContent = prompts[scene];
const fileUri = "host-resource://demo/ci.yml";
let source = file.source,
  revision = 1,
  mode = scene === "file" || scene === "studio" ? "fullscreen" : "inline",
  target;
const approvalId = "380bb270-e7b2-4e4b-9493-4dd91fd3b1c6",
  token = "A".repeat(43);
function result(structuredContent, _meta) {
  return { content: [], structuredContent, _meta };
}
const sessionId =
  sessionStorage.getItem("daggler-preview-session") || crypto.randomUUID();
sessionStorage.setItem("daggler-preview-session", sessionId);
const draftTools = new Set([
  "create_run_workflow_draft",
  "create_repository_workflow_draft",
  "get_workflow_draft",
  "apply_workflow_edit",
  "preview_workflow_diff",
  "review_workflow_draft",
  "validate_workflow",
  "get_workflow_environment",
  "lint_workflow_actionlint",
]);
async function readTool(name, args, meta) {
  if (draftTools.has(name)) {
    const endpoint =
      scene === "file"
        ? "/fixture/draft-tool?transport=stdio"
        : "/fixture/draft-tool";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Daggler-Fixture": sessionId,
      },
      body: JSON.stringify({ name, arguments: args, _meta: meta }),
    });
    if (!response.ok)
      throw new Error("The local fixture could not serve this draft request.");
    return response.json();
  }
  const recorded =
    (scene === "scoped" ? scopedFixtures : fixtures).find(
      (row) => row.run.id === args.runId,
    )?.run ?? run;
  const attemptHistory =
    query.get("attempts") === "3" && recorded.id === run.id;
  const attempt = args.attempt ?? (attemptHistory ? 3 : recorded.attempt);
  const selected = {
    ...recorded,
    attempt,
    ...(attemptHistory &&
      attempt !== recorded.attempt && {
        conclusion: attempt === 3 ? "cancelled" : "success",
      }),
  };
  switch (name) {
    case "list_repositories":
      return result({
        kind: "github-repositories",
        repositories: [
          {
            ...repository,
            id: 21,
            private: true,
            defaultBranch: "main",
            url: "https://github.com/sample/sandbox",
          },
        ],
      });
    case "list_repository_branches":
      return result({
        repository,
        expectedRepositoryId: 21,
        defaultBranch: "main",
        branches: [
          { name: "main", headSha: repositoryWorkflowOrigin.headSha },
          { name: "release/next", headSha: "5".repeat(40) },
        ],
        page: 1,
        hasNextPage: false,
      });
    case "list_repository_tags":
      return result({
        repository,
        expectedRepositoryId: 21,
        tags: [{ name: "v1.1.0", headSha: "5".repeat(40) }],
        page: 1,
        hasNextPage: false,
      });
    case "list_repository_workflows":
      return result({
        kind: "github-workflows",
        repository,
        expectedRepositoryId: 21,
        workflows,
        total: workflows.length,
        page: 1,
        hasNextPage: false,
        filters: args.filters,
      });
    case "list_workflow_runs":
      return result(history(args));
    case "open_repository_workflow":
      if (
        args.owner !== repository.owner ||
        args.repo !== repository.name ||
        args.workflowId !== repositoryWorkflowOrigin.workflowId ||
        args.expectedRepositoryId !==
          repositoryWorkflowOrigin.expectedRepositoryId ||
        (args.ref !== undefined && args.ref !== repositoryWorkflowOrigin.ref)
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "The selected fixture workflow is unavailable.",
            },
          ],
        };
      }
      return result(
        {
          sourceKind: "provided",
          path: repositoryWorkflowOrigin.path,
          fileOrigin: repositoryWorkflowOrigin,
          privateDrafts: true,
          view: "source",
        },
        { source: repositoryWorkflowSource },
      );
    case "get_workflow_run":
      if (args.runId === active.id && args.attempt === active.attempt)
        return result(
          details({
            ...active,
            ...(monitorFixture === "mismatch"
              ? { attempt: active.attempt + 1 }
              : ++monitorReads === 1
                ? { status: "in_progress" }
                : { status: "completed", conclusion: "success" }),
          }),
        );
      return result(details(selected));
    case "get_commit_checks":
      return result(checks);
    case "get_job_log":
    case "get_failed_job_log": {
      const job = details(selected).jobs.find((j) => j.id === args.jobId);
      const failed =
        job.conclusion === "failure" &&
        (!args.stepNumber || args.stepNumber === 3);
      const lines = (
        failed
          ? [
              "$ npm run typecheck",
              "> tsc --noEmit",
              "src/config.ts(18,7): error TS2322",
              "##[error]Type 'string' is not assignable to type 'number'.",
              "Process completed with exit code 2.",
            ]
          : ["Step started", "Process completed with exit code 0."]
      ).map((text, i) => ({ number: i + 41, text }));
      return result({
        kind: "github-job-log",
        evidence: "github-actions",
        repository,
        run: selected,
        job,
        log: {
          scope: args.stepNumber ? "step" : "job",
          stepNumber: args.stepNumber ?? null,
          truncated: failed,
          lines,
        },
      });
    }
    case "open_run_workflow":
      return result({
        ...file,
        githubSnapshot: {
          owner: repository.owner,
          repo: repository.name,
          runId: selected.id,
          attempt: selected.attempt,
          headSha: selected.headSha,
          privateDrafts:
            selected.id === runOrigin.runId &&
            selected.attempt === runOrigin.attempt,
        },
      });
    case "prepare_run_action": {
      const job =
        args.jobId === undefined
          ? undefined
          : details(selected).jobs.find(
              ({ id, conclusion }) =>
                id === args.jobId && conclusion === "failure",
            );
      target = {
        action: args.action,
        owner: repository.owner,
        repo: repository.name,
        repositoryId: 21,
        workflowId: 34,
        ref: "main",
        headSha: run.headSha,
        ...(args.action === "rerun"
          ? {
              runId: args.runId,
              attempt: args.attempt,
              ...(job && { job: { id: job.id, name: job.name } }),
            }
          : { inputs: args.inputs }),
      };
      return result(
        {
          kind: "github-run-action-preview",
          approvalId,
          target,
          expiresAt: new Date(Date.now() + 120000).toISOString(),
        },
        { approvalToken: token },
      );
    }
    case "confirm_run_action": {
      if (!target || args.approvalToken !== token) break;
      const receipt = result({
        kind: "github-run-action-receipt",
        evidence: "github-actions",
        githubStatus: 201,
        approvalId,
        target,
        status: "accepted",
        runId: target.runId ?? null,
        url: run.url,
        observedAt: new Date().toISOString(),
        message: "Fixture receipt. No request was sent to GitHub.",
      });
      target = undefined;
      return receipt;
    }
  }
  return {
    isError: true,
    content: [
      { type: "text", text: "This fixture has no result for that operation." },
    ],
  };
}
const send = (message) =>
  frame.contentWindow.postMessage(
    { jsonrpc: "2.0", ...message },
    location.origin,
  );
// The file QA host can deliver the same update notification as a host editor.
if (scene === "file")
  window.replaceFixtureFile = (next) => {
    source = String(next);
    revision++;
    send({
      method: "notifications/resources/updated",
      params: { uri: fileUri },
    });
  };
function layout() {
  document
    .querySelector("article")
    .classList.toggle("expanded", mode === "fullscreen");
}
window.addEventListener("message", async (e) => {
  if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
  const { id, method, params } = e.data;
  if (method === "ui/initialize")
    return send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "Daggler product demo", version: "1" },
        hostCapabilities: {
          message: { text: {} },
          serverResources: {},
          experimental: { "openai/message": {}, "openai/resource": {} },
        },
        hostContext: {
          theme: query.get("theme") === "dark" ? "dark" : "light",
          displayMode: mode,
          ...(scene === "scoped" && {
            "openai/deepLink": {
              url: "/repositories/sample/sandbox?workflowId=34&pullRequestNumber=17&branch=main",
            },
          }),
          availableDisplayModes:
            scene === "active" && monitorFixture !== "absent"
              ? ["inline", "fullscreen", "pip"]
              : ["inline", "fullscreen"],
        },
      },
    });
  if (method === "ui/notifications/initialized") {
    if (scene === "studio")
      return send({
        method: "ui/notifications/tool-result",
        params: result({ ...file, view: "fields" }),
      });
    if (scene === "file")
      return send({
        method: "ui/notifications/tool-input",
        params: {
          arguments: { file: { name: file.path, resourceUri: fileUri } },
        },
      });
    return send({
      method: "ui/notifications/tool-result",
      params: result(
        scene === "checks"
          ? checks
          : scene === "history"
            ? history()
            : details(
                scene === "active" ? active : scene === "passed" ? passed : run,
              ),
      ),
    });
  }
  if (method === "resources/read")
    return send({
      id,
      result: {
        contents: [
          {
            uri: fileUri,
            text: source,
            _meta: {
              "openai/resource": { etag: String(revision), writable: true },
            },
          },
        ],
      },
    });
  if (method === "openai/resources/write") {
    if (params.ifMatch !== String(revision))
      return send({
        id,
        result: { outcome: "conflict", etag: String(revision) },
      });
    source = params.text;
    revision++;
    return send({ id, result: { outcome: "saved", etag: String(revision) } });
  }
  if (
    method === "ui/notifications/size-changed" &&
    mode === "inline" &&
    Number.isFinite(params.height)
  )
    frame.style.height = Math.max(200, params.height + 6) + "px";
  if (method === "ui/request-display-mode") {
    if (params.mode === "pip" && monitorFixture === "denied")
      return send({ id, result: { mode } });
    mode = params.mode;
    frame.style.height = "";
    layout();
    return send({ id, result: { mode } });
  }
  if (method === "ui/message") {
    composer.value = params.content[0].text;
    return send({ id, result: {} });
  }
  if (method === "ui/open-link") {
    feedback.textContent = "Fixture link: " + params.url;
    return send({ id, result: {} });
  }
  if (method === "tools/call") {
    try {
      return send({
        id,
        result: await readTool(params.name, params.arguments, params._meta),
      });
    } catch {
      return send({
        id,
        error: {
          code: -32603,
          message: "The local demonstration tool is unavailable.",
        },
      });
    }
  }
  if (id !== undefined) send({ id, result: {} });
});
layout();
frame.src = scene === "file" ? "/widget?transport=stdio" : "/widget";
