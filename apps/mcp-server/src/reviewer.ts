import { WorkflowDraftStore } from "./drafts/store.ts";

// Each verified OAuth connection gets its own SQLite database, discarded on expiry or restart.
export class ReviewerSessions {
  private sessions = new Map<
    string,
    { store: WorkflowDraftStore; timer: NodeJS.Timeout }
  >();
  get(id: string) {
    const current = this.sessions.get(id);
    if (current) return current.store;
    const store = new WorkflowDraftStore(":memory:");
    const timer = setTimeout(() => {
      store.close();
      this.sessions.delete(id);
    }, 3600000).unref();
    this.sessions.set(id, { store, timer });
    return store;
  }
  close() {
    for (const { store, timer } of this.sessions.values()) {
      clearTimeout(timer);
      store.close();
    }
    this.sessions.clear();
  }
}

const owner = "daggler-review-fixture";
const repo = "sample-pipeline";
const prefix = `/repos/${owner}/${repo}`;
const logUrl = "https://fixture.blob.core.windows.net/demo/job-999";
const path = ".github/workflows/ci.yml";
const sha = "0123456789abcdef0123456789abcdef01234567";
const source =
  "name: Sample CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Check fixture\n        run: exit 1\n";
const workflow = { id: 34, name: "Sample CI", path, state: "active" };
const run = {
  id: 147,
  repository: { id: 77 },
  workflow_id: 34,
  name: workflow.name,
  status: "completed",
  conclusion: "failure",
  run_attempt: 1,
  head_branch: "main",
  head_sha: sha,
  path,
  event: "push",
  run_started_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:01:00Z",
};
const job = {
  id: 999,
  run_id: 147,
  run_attempt: 1,
  head_sha: sha,
  name: "test",
  status: "completed",
  conclusion: "failure",
  started_at: run.run_started_at,
  completed_at: run.updated_at,
  steps: [
    {
      number: 1,
      name: "Check fixture",
      status: "completed",
      conclusion: "failure",
    },
  ],
};

// This is a closed response table. No request is delegated to the network.
export const reviewerFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.href === logUrl && (init?.method ?? "GET") === "GET")
    return new Response("##[error]Check fixture exited with status 1.");
  if (
    url.origin !== "https://api.github.com" ||
    (init?.method ?? "GET") !== "GET"
  )
    return new Response(null, { status: 403 });
  const pathname = decodeURIComponent(url.pathname);
  let data: unknown;
  switch (pathname) {
    case "/user":
      data = { id: 1, login: "daggler-reviewer" };
      break;
    case "/user/installations":
      data = {
        total_count: 1,
        installations: [
          {
            id: 11,
            suspended_at: null,
            permissions: { actions: "read", contents: "read" },
            account: { login: owner },
          },
        ],
      };
      break;
    case "/user/installations/11/repositories":
      data = {
        total_count: 1,
        repositories: [
          {
            id: 77,
            name: repo,
            owner: { login: owner },
            private: true,
            default_branch: "main",
          },
        ],
      };
      break;
    case prefix + "/actions/jobs/999/logs":
    case prefix + "/actions/jobs/999/steps/1/logs":
      return new Response(null, { status: 302, headers: { location: logUrl } });
    case prefix + "/branches":
      data = [{ name: "main", commit: { sha } }];
      break;
    case prefix + "/tags":
    case prefix + "/pulls":
      data = [];
      break;
    case prefix + "/actions/workflows":
      data = { total_count: 1, workflows: [workflow] };
      break;
    case prefix + "/actions/workflows/34":
      data = workflow;
      break;
    case prefix + "/actions/runs":
    case prefix + "/actions/workflows/34/runs":
      data = { total_count: 1, workflow_runs: [run] };
      break;
    case prefix + "/actions/runs/147":
    case prefix + "/actions/runs/147/attempts/1":
      data = run;
      break;
    case prefix + "/actions/runs/147/attempts/1/jobs":
      data = { total_count: 1, jobs: [job] };
      break;
    case prefix + "/contents/" + path:
      if (url.searchParams.get("ref") !== sha)
        return new Response(null, { status: 404 });
      data = {
        type: "file",
        path,
        encoding: "base64",
        content: Buffer.from(source).toString("base64"),
        size: Buffer.byteLength(source),
      };
      break;
    default:
      return Response.json(
        { message: "Outside the reviewer fixture." },
        { status: 404 },
      );
  }
  const response = Response.json(data);
  Object.defineProperty(response, "url", { value: url.href });
  return response;
};
