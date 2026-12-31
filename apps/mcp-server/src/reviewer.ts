import { WorkflowDraftStore } from "./drafts/store.ts";

const MAX_REVIEWER_SESSIONS = 64;

// Each verified OAuth connection gets its own SQLite database, discarded on expiry, revocation, or restart.
export class ReviewerSessions {
  private sessions = new Map<
    string,
    { store: WorkflowDraftStore; timer: NodeJS.Timeout }
  >();
  private closed = false;

  get(id: string) {
    if (this.closed) {
      throw new Error("Reviewer sessions are closed.");
    }
    const current = this.sessions.get(id);
    if (current) {
      // Refresh LRU ordering.
      this.sessions.delete(id);
      this.sessions.set(id, current);
      return current.store;
    }
    if (this.sessions.size >= MAX_REVIEWER_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest) this.delete(oldest);
    }
    const store = new WorkflowDraftStore(":memory:");
    const timer = setTimeout(() => {
      this.delete(id);
    }, 3600000).unref();
    this.sessions.set(id, { store, timer });
    return store;
  }

  delete(id: string) {
    const current = this.sessions.get(id);
    if (!current) return;
    clearTimeout(current.timer);
    current.store.close();
    this.sessions.delete(id);
  }

  close() {
    this.closed = true;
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
  const rawUrl = input instanceof Request ? input.url : String(input);
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (url.href === logUrl && method === "GET")
    return new Response("##[error]Check fixture exited with status 1.");
  if (url.origin !== "https://api.github.com" || method !== "GET")
    return new Response(null, { status: 403 });
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response(null, { status: 400 });
  }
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
