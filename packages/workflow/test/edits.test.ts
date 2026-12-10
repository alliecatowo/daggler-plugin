import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatch } from "diff";
import { parseDocument } from "yaml";
import { applyWorkflowEdit, type WorkflowEditCommand } from "../src/index.ts";

const base = `# Keep release notes
name: "Build and test"
on: [push, pull_request]
jobs:
  build:
    runs-on: 'ubuntu-latest' # hosted
    x-metadata: {owner: "Platform"}
    steps:
      - run: |
          echo 'build'
  test: # important
    needs: build # documented edge
    runs-on: ubuntu-latest
    steps: [{run: "pnpm test"}] # preserve this format
# This belongs to env
env: {NODE_VERSION: "24"}
`;

function edit(
  commands: WorkflowEditCommand[],
  source = base,
  expectedRevision = 3,
) {
  return applyWorkflowEdit(
    { source, revision: 3, path: ".github/workflows/ci.yml" },
    { expectedRevision, commands },
  );
}

test("adds a job atomically and preserves unrelated source byte for byte", () => {
  const result = edit([
    {
      type: "job.add",
      jobId: "verify",
      name: "Verify",
      runsOn: "ubuntu-latest",
      needs: ["test"],
      steps: [
        { type: "run", name: "Smoke", run: "echo smoke\necho second\n\n" },
      ],
    },
  ]);
  assert.ok(result.ok);
  assert.equal(result.revision, 4);
  assert.ok(result.changed);
  assert.deepEqual(result.inspection.edges, [
    { source: "build", target: "test" },
    { source: "test", target: "verify" },
  ]);
  assert.equal(
    result.source.slice(0, result.source.indexOf("  verify:")),
    base.slice(0, base.indexOf("# This belongs")),
  );
  assert.ok(
    result.source.endsWith(
      '# This belongs to env\nenv: {NODE_VERSION: "24"}\n',
    ),
  );
  assert.equal(
    parseDocument(result.source).getIn(["jobs", "verify", "steps", 0, "run"]),
    "echo smoke\necho second\n\n",
  );
  assert.match(
    result.diff,
    /^--- a\/\.github\/workflows\/ci\.yml\n\+\+\+ b\/\.github\/workflows\/ci\.yml/m,
  );
  assert.equal(applyPatch(base, result.diff), result.source);
});

test("updates dependency shapes without deleting inline or standalone comments", () => {
  const additional = base
    .replace(
      "needs: build # documented edge",
      "needs: [\n      build, # keep build\n    ] # documented edge",
    )
    .replace(
      "  test: # important",
      "  lint:\n    uses: ./.github/workflows/lint.yml\n  test: # important",
    );
  const result = edit(
    [
      { type: "job.addNeed", jobId: "test", need: "lint" },
      { type: "job.removeNeed", jobId: "test", need: "build" },
    ],
    additional,
  );
  assert.ok(result.ok);
  assert.deepEqual(result.inspection.edges, [
    { source: "lint", target: "test" },
  ]);
  assert.match(result.source, /# keep build/);
  assert.match(result.source, /\] # documented edge/);

  const scalar = edit([
    { type: "job.removeNeed", jobId: "test", need: "build" },
  ]);
  assert.ok(scalar.ok);
  assert.equal(scalar.source, base.replace("needs: build", "needs: []"));
  assert.deepEqual(scalar.inspection.edges, []);

  const block = base.replace(
    "needs: build # documented edge",
    "needs: # heading\n      # before\n      - build # documented edge",
  );
  const removed = edit(
    [{ type: "job.removeNeed", jobId: "test", need: "build" }],
    block,
  );
  assert.ok(removed.ok);
  assert.equal(
    removed.source,
    block
      .replace("needs: # heading", "needs: [] # heading")
      .replace("- build # documented edge", "# documented edge"),
  );
  assert.deepEqual(removed.inspection.edges, []);
});

test("updates runners and appends steps in flow style without reformatting peers", () => {
  const result = edit([
    { type: "job.setRunner", jobId: "build", runsOn: "macos-latest" },
    {
      type: "step.add",
      jobId: "test",
      step: {
        type: "uses",
        uses: "actions/upload-artifact@v4",
        with: { path: "dist" },
      },
    },
  ]);
  assert.ok(result.ok);
  assert.equal(
    result.source,
    base
      .replace("'ubuntu-latest' # hosted", "macos-latest # hosted")
      .replace(
        '[{run: "pnpm test"}]',
        '[{run: "pnpm test"}, { uses: actions/upload-artifact@v4, with: { path: dist } }]',
      ),
  );
  assert.equal(result.inspection.jobs[0]?.runsOn, "macos-latest");
  assert.equal(result.inspection.jobs[1]?.steps.at(-1)?.kind, "uses");
});

test("keeps CRLF, existing indentation, and EOF style when editing block collections", () => {
  const source = [
    "on: push",
    "jobs:",
    "    test:",
    "        runs-on: ubuntu-latest",
    "        steps:",
    "            - run: npm test",
  ].join("\r\n");
  const result = edit(
    [
      {
        type: "step.add",
        jobId: "test",
        step: { type: "run", run: "echo done" },
      },
    ],
    source,
  );
  assert.ok(result.ok);
  assert.equal(result.source, source + "\r\n            - run: echo done");
  assert.equal(applyPatch(source, result.diff), result.source);
});

test("rejects stale, malformed, unsupported, and cyclic edits without a partial snapshot", () => {
  const add: WorkflowEditCommand = {
    type: "job.addNeed",
    jobId: "build",
    need: "test",
  };
  assert.deepEqual(edit([add], base, 2), {
    ok: false,
    code: "REVISION_CONFLICT",
    message: "The workflow changed before this edit. Refresh it and try again.",
  });
  const invalid = edit([{ ...add, unrelated: true } as WorkflowEditCommand]);
  assert.ok(!invalid.ok && invalid.code === "INVALID_COMMAND");
  const cycle = edit([
    { type: "job.setRunner", jobId: "build", runsOn: "macos-latest" },
    add,
  ]);
  assert.ok(!cycle.ok && cycle.code === "VALIDATION_FAILED");
  assert.equal("source" in cycle, false);
  const anchor = edit(
    [{ type: "job.setRunner", jobId: "build", runsOn: "macos-latest" }],
    base.replace("build:", "build: &shared"),
  );
  assert.ok(!anchor.ok && anchor.code === "UNSUPPORTED_TARGET");
  const duplicate = edit([
    {
      type: "job.add",
      jobId: "build",
      runsOn: "ubuntu-latest",
      steps: [{ type: "run", run: "echo yes" }],
    },
  ]);
  assert.ok(!duplicate.ok && duplicate.code === "DUPLICATE_JOB");
  const missing = edit([{ ...add, need: "unknown" }]);
  assert.ok(!missing.ok && missing.code === "INVALID_DEPENDENCY");
});

test("does not increment the revision or return a diff for a no-op", () => {
  const result = edit([{ type: "job.addNeed", jobId: "test", need: "build" }]);
  assert.ok(result.ok);
  assert.equal(result.changed, false);
  assert.equal(result.revision, 3);
  assert.equal(result.diff, "");
  assert.equal(result.source, base);
});

test("updates a command or action in place without touching neighboring YAML", () => {
  const source = base
    .replace("run: |", "run: | # shell note")
    .replace(
      '{run: "pnpm test"}',
      "{uses: actions/setup-node@v4, with: {node-version: 24}}",
    );
  const result = edit(
    [
      {
        type: "step.setRun",
        jobId: "build",
        index: 0,
        run: "echo hello\necho world",
      },
      {
        type: "step.setUses",
        jobId: "test",
        index: 0,
        uses: "actions/setup-node@v5",
      },
    ],
    source,
  );
  assert.ok(result.ok);
  assert.ok(
    result.source.includes(
      'run: "echo hello\\necho world" # shell note\n  test:',
    ),
  );
  assert.ok(
    result.source.includes(
      "uses: actions/setup-node@v5, with: {node-version: 24}",
    ),
  );
  assert.equal(
    parseDocument(result.source).getIn(["jobs", "build", "steps", 0, "run"]),
    "echo hello\necho world",
  );
  assert.equal(applyPatch(source, result.diff), result.source);
});
