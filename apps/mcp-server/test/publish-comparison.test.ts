import assert from "node:assert/strict";
import test from "node:test";
import {
  publicationComparisonInput,
  publicationComparisonSchema,
} from "@daggler/ci-contracts";
import { GitHubActions } from "../src/github/client.ts";

const target = {
  owner: "Acme",
  repo: "sandbox",
  repositoryId: 91,
  path: ".github/workflows/ci.yml",
  baseSha: "a".repeat(40),
  commitSha: "b".repeat(40),
};
const workflowId = 43;
const baseline = { runId: 100, attempt: 2 };
const changed = { runId: 200, attempt: 1 };

function provider() {
  const requests: string[] = [];
  const state = {
    changedSha: target.commitSha,
    changedAttempt: changed.attempt,
    changedWorkflow: workflowId,
    sourceRepositoryId: target.repositoryId,
    runRepositoryId: target.repositoryId,
    publishedAvailable: true,
    workflowPath: target.path,
    checksDenied: false,
  };
  function run(isChanged: boolean) {
    return {
      id: isChanged ? changed.runId : baseline.runId,
      name: "CI",
      status: "completed",
      conclusion: isChanged ? "success" : "failure",
      head_branch: isChanged ? "daggler/publish" : "main",
      head_sha: isChanged ? state.changedSha : target.baseSha,
      run_attempt: isChanged ? state.changedAttempt : baseline.attempt,
      workflow_id: isChanged ? state.changedWorkflow : workflowId,
      path: target.path + "@refs/heads/main",
      updated_at: "2026-12-10T10:00:00Z",
      repository: {
        id: isChanged ? state.runRepositoryId : target.repositoryId,
      },
      head_repository: {
        id: isChanged ? state.sourceRepositoryId : target.repositoryId,
      },
    };
  }

  const fetch = (async (input, init) => {
    const url = new URL(String(input));
    const { pathname } = url;
    function json(data: unknown, init?: ResponseInit) {
      const response = Response.json(data, init);
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    }
    assert.equal(init?.method ?? "GET", "GET");
    requests.push(pathname);
    if (pathname === "/user/installations")
      return json({
        installations: [
          {
            id: 1,
            account: { login: target.owner },
            permissions: { actions: "read" },
          },
        ],
      });
    if (pathname === "/user/installations/1/repositories")
      return json({
        total_count: 1,
        repositories: [
          {
            id: target.repositoryId,
            name: target.repo,
            owner: { login: target.owner },
          },
        ],
      });
    const route = pathname.replace("/repos/Acme/sandbox", "");
    switch (route) {
      case "/actions/workflows/ci.yml":
        return json({ id: workflowId, path: state.workflowPath });
      case "/actions/workflows/43/runs": {
        const sha = url.searchParams.get("head_sha");
        assert.ok(sha === target.baseSha || sha === target.commitSha);
        // Include an old-commit run even in the published query to exercise defensive filtering.
        return json({
          workflow_runs: [
            run(false),
            ...(state.publishedAvailable ? [run(true)] : []),
          ],
        });
      }
      case "/actions/runs/100/attempts/2":
        return json(run(false));
      case "/actions/runs/200/attempts/1":
        return json(run(true));
      case "/actions/runs/100/attempts/2/jobs":
      case "/actions/runs/200/attempts/1/jobs":
        return json({
          total_count: 1,
          jobs: [
            {
              id: 8,
              run_id: route.includes("/runs/100/")
                ? baseline.runId
                : changed.runId,
              head_sha: route.includes("/runs/100/")
                ? target.baseSha
                : target.commitSha,
              name: "Test",
              status: "completed",
              conclusion: "success",
              started_at: null,
              completed_at: null,
            },
          ],
        });
      case `/commits/${target.baseSha}/check-runs`:
      case `/commits/${target.commitSha}/check-runs`:
        return state.checksDenied
          ? json({}, { status: 403 })
          : json({
              total_count: 1,
              check_runs: [
                {
                  id: 9,
                  name: "Checks",
                  status: "completed",
                  conclusion: "success",
                },
              ],
            });
      default:
        assert.fail("Unexpected GitHub request " + pathname);
    }
  }) satisfies typeof globalThis.fetch;
  return {
    client: new GitHubActions("test-token", { fetch }),
    requests,
    state,
  };
}

test("publication comparison finds only the exact baseline and published commits", async () => {
  const { client, state, requests } = provider();
  state.publishedAvailable = false;
  const pending = await client.comparePublicationRuns(target);
  assert.equal(pending.kind, "github-publication-run-candidates");
  assert.deepEqual(pending.changed, []);

  state.publishedAvailable = true;
  const candidates = await client.comparePublicationRuns(target);
  assert.equal(candidates.kind, "github-publication-run-candidates");
  assert.deepEqual(
    candidates.baseline.map(({ id }) => id),
    [baseline.runId],
  );
  assert.deepEqual(
    candidates.changed.map(({ id }) => id),
    [changed.runId],
  );
  assert.ok(!requests.some((path) => path.endsWith("/jobs")));
  assert.ok(
    !publicationComparisonInput.safeParse({ ...target, baseline }).success,
  );
});

test("publication comparison reads jobs at the chosen attempts and checks at each commit", async () => {
  const { client, state } = provider();
  const selection = { ...target, baseline, changed };
  const result = await client.comparePublicationRuns(selection);
  assert.ok(publicationComparisonSchema.safeParse(result).success);
  assert.equal(result.kind, "github-publication-run-comparison");
  assert.equal(result.baseline.run.attempt, 2);
  assert.equal(result.baseline.run.conclusion, "failure");
  assert.equal(result.changed.run.conclusion, "success");
  assert.equal(result.changed.run.headSha, target.commitSha);
  assert.equal(result.changed.jobs[0].name, "Test");
  assert.equal(result.changed.checks?.headSha, target.commitSha);

  state.checksDenied = true;
  const limited = await client.comparePublicationRuns(selection);
  assert.equal(limited.kind, "github-publication-run-comparison");
  assert.equal(limited.baseline.checks, null);
  assert.equal(limited.changed.jobs.length, 1);
});

test("publication comparison rejects stale reruns, mismatched attempts, workflows, and repositories before collecting evidence", async () => {
  for (const change of [
    { changedSha: target.baseSha },
    { changedAttempt: 2 },
    { changedWorkflow: 85 },
    { sourceRepositoryId: 51 },
    { runRepositoryId: 52 },
    { workflowPath: ".github/workflows/wrong.yml" },
  ]) {
    const { client, state, requests } = provider();
    Object.assign(state, change);
    await assert.rejects(
      () => client.comparePublicationRuns({ ...target, baseline, changed }),
      /did not verify|different workflow path/,
    );
    assert.ok(
      !requests.some(
        (path) => path.endsWith("/jobs") || path.endsWith("/check-runs"),
      ),
    );
  }
});
