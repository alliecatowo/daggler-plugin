import assert from "node:assert/strict";
import test from "node:test";
import { inspectWorkflow } from "@daggler/workflow";
import { file, runOrigin } from "../../../docs/design/live/workflow-fixture.js";
import {
  matchingGraphExecution,
  projectJobEvidence,
  type GraphExecution,
} from "../src/workflow-graph-evidence.ts";

const exact: GraphExecution = {
  kind: "github-run",
  repository: {
    owner: runOrigin.owner,
    name: runOrigin.repo,
    url: `https://github.com/${runOrigin.owner}/${runOrigin.repo}`,
  },
  run: {
    id: runOrigin.runId,
    attempt: runOrigin.attempt,
    headSha: runOrigin.headSha,
    status: "completed",
    conclusion: "success",
    name: "CI",
    displayTitle: "CI",
    workflowPath: ".github/workflows/ci.yml",
    event: "push",
    headBranch: "main",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:01:00Z",
    url: `https://github.com/${runOrigin.owner}/${runOrigin.repo}/actions/runs/${runOrigin.runId}`,
  },
  sandboxControls: { rerun: true },
  jobs: [
    {
      id: 302,
      name: "Test",
      status: "completed",
      conclusion: "success",
      startedAt: "2026-12-01T00:00:05Z",
      completedAt: "2026-12-01T00:00:55Z",
      url: `https://github.com/${runOrigin.owner}/${runOrigin.repo}/actions/runs/${runOrigin.runId}/job/302`,
      steps: [],
    },
  ],
  jobsTruncated: false,
};

test("matchingGraphExecution checks owner, repo, runId, attempt, and headSha", () => {
  assert.equal(matchingGraphExecution(runOrigin, exact), exact);
  assert.equal(
    matchingGraphExecution(
      {
        ...runOrigin,
        owner: runOrigin.owner.toUpperCase(),
        repo: runOrigin.repo.toUpperCase(),
        headSha: runOrigin.headSha.toUpperCase(),
      },
      exact,
    ),
    exact,
  );
  assert.equal(matchingGraphExecution(undefined, exact), undefined);
  assert.equal(matchingGraphExecution(runOrigin, undefined), undefined);
  assert.equal(
    matchingGraphExecution(runOrigin, {
      ...exact,
      run: { ...exact.run, attempt: exact.run.attempt + 1 },
    }),
    undefined,
  );
  assert.equal(
    matchingGraphExecution(runOrigin, {
      ...exact,
      run: { ...exact.run, headSha: "2".repeat(40) },
    }),
    undefined,
  );
});

test("projectJobEvidence maps exact results, failures, truncation, duplicates, and missing runs", () => {
  const inspection = inspectWorkflow(file.source);
  const pickTest = (execution?: GraphExecution, hasRunOrigin = false) =>
    projectJobEvidence(file.source, inspection, execution, hasRunOrigin).get(
      "test",
    );

  assert.equal(pickTest(exact)?.label, "Passed");
  assert.equal(pickTest(exact)?.rerunJobId, undefined);

  const failure: GraphExecution = {
    ...exact,
    jobs: [{ ...exact.jobs[0], conclusion: "failure" }],
  };
  assert.equal(pickTest(failure)?.rerunJobId, 302);
  assert.equal(
    pickTest({ ...failure, jobsTruncated: true })?.rerunJobId,
    undefined,
  );
  assert.equal(
    pickTest({ ...failure, sandboxControls: { rerun: false } })?.rerunJobId,
    undefined,
  );
  assert.equal(
    pickTest({ ...failure, jobs: [...failure.jobs, ...failure.jobs] })
      ?.rerunJobId,
    undefined,
  );

  assert.equal(pickTest({ ...exact, jobsTruncated: true })?.label, "Unmapped");
  assert.equal(
    pickTest({ ...exact, jobs: [...exact.jobs, ...exact.jobs] })?.label,
    "Unmapped",
  );
  assert.equal(
    pickTest({ ...exact, jobs: [{ ...exact.jobs[0], name: "Test (24)" }] })
      ?.label,
    "Unmapped",
  );
  assert.equal(pickTest(undefined, true)?.label, "No result");
});
