import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatch } from "diff";
import { parseDocument } from "yaml";
import {
  actionlintJobKeyRepair,
  applyWorkflowEdit,
  inspectWorkflow,
  previewWorkflowRepair,
  type WorkflowEditCommand,
} from "../src/index.ts";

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
  assert.equal(scalar.source, base.replace("needs: build #", "#"));
  assert.deepEqual(scalar.inspection.edges, []);

  const flow = base.replace("needs: build", "needs: [missing, build]");
  const first = edit(
    [{ type: "job.removeNeed", jobId: "test", need: "missing" }],
    flow,
  );
  assert.ok(first.ok);
  assert.equal(first.source, flow.replace("[missing, build]", "[build]"));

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
      .replace("needs: # heading", "# heading")
      .replace("- build # documented edge", "# documented edge"),
  );
  assert.deepEqual(removed.inspection.edges, []);

  const singleton = base.replace("needs: build", "needs: [build]");
  const last = edit(
    [{ type: "job.removeNeed", jobId: "test", need: "build" }],
    singleton,
  );
  assert.ok(last.ok);
  assert.equal(last.source, base.replace("needs: build #", "#"));
});

test("removes only the actionlint job key at the reviewed line and column", () => {
  const source = [
    "name: Audit",
    "on: push",
    "jobs:",
    "  first:",
    "    runs-on: ubuntu-latest",
    "    banana: true # keep this note",
    "    steps: [{run: echo first}]",
    "  second:",
    "    runs-on: ubuntu-latest",
    "    banana: false",
    "    steps: [{run: echo second}]",
    "",
  ].join("\r\n");
  const diagnostic = {
    code: "actionlint/syntax-check",
    severity: "error" as const,
    message:
      'unexpected key "banana" for "job" section. expected a supported key',
    line: 6,
    column: 5,
  };
  const repair = actionlintJobKeyRepair(diagnostic);
  assert.ok(repair);
  const result = previewWorkflowRepair(
    { source, revision: 3 },
    { ...diagnostic, repair },
  );
  assert.ok(result);
  assert.equal(result.source, source.replace("banana: true #", "#"));
  assert.equal(edit([repair], source, 2).ok, false);
  assert.equal(edit([{ ...repair, column: 6 }], source).ok, false);
  assert.equal(
    edit([repair], source.replace("true #", "&alias true #")).ok,
    false,
  );
  assert.equal(
    edit([repair], source.replace("true #", "{nested: true} #")).ok,
    false,
  );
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

test("previews an unknown prerequisite and a self-dependency without changing neighboring YAML or clearing other findings", () => {
  const source = base
    .replace(
      "needs: build # documented edge",
      "needs: [build, missing, test] # documented edge",
    )
    .replace(
      "# This belongs to env",
      [
        "  other:",
        "    needs: unknown # unrelated finding",
        "    uses: ./.github/workflows/other.yml",
        "  cycle_one:",
        "    needs: cycle_two",
        "    uses: ./.github/workflows/one.yml",
        "  cycle_two:",
        "    needs: cycle_one",
        "    uses: ./.github/workflows/two.yml",
        "# This belongs to env",
      ].join("\n"),
    );
  const original = { source, revision: 3, path: ".github/workflows/ci.yml" };
  const diagnostics = inspectWorkflow(source).diagnostics;
  const missing = diagnostics.find(({ repair }) => repair?.need === "missing");
  assert.ok(missing);
  assert.deepEqual(missing.repair, {
    type: "job.removeNeed",
    jobId: "test",
    need: "missing",
  });

  const beforeFix = previewWorkflowRepair(original, missing);
  assert.ok(beforeFix);
  assert.equal(beforeFix.revision, 3);
  assert.equal(original.source, source);
  const repaired = applyPatch(source, beforeFix.diff);
  assert.equal(repaired, source.replace(", missing,", ","));
  assert.ok(typeof repaired === "string");

  const remaining = inspectWorkflow(repaired).diagnostics;
  assert.deepEqual(
    remaining.map(({ code }) => code),
    ["NEEDS_SELF", "NEEDS_UNKNOWN", "NEEDS_CYCLE"],
  );
  assert.equal(
    previewWorkflowRepair({ ...original, source: repaired }, missing),
    undefined,
  );
  const self = remaining.find(({ code }) => code === "NEEDS_SELF");
  assert.ok(self);
  const selfFix = previewWorkflowRepair(
    { ...original, source: repaired, revision: 4 },
    self,
  );
  assert.ok(selfFix);
  assert.deepEqual(selfFix.command, {
    type: "job.removeNeed",
    jobId: "test",
    need: "test",
  });
  assert.equal(selfFix.revision, 4);
  const fixed = applyPatch(repaired, selfFix.diff);
  assert.equal(fixed, source.replace(", missing, test", ""));
  assert.ok(typeof fixed === "string");
  assert.deepEqual(
    inspectWorkflow(fixed).diagnostics.map(({ code }) => code),
    ["NEEDS_UNKNOWN", "NEEDS_CYCLE"],
  );
  assert.equal(
    previewWorkflowRepair(original, {
      ...missing,
      repair: { ...beforeFix.command, need: "build" },
    }),
    undefined,
  );
});

test("withholds a preview when the source-preserving engine cannot remove the selected prerequisite", () => {
  const source = base.replace("needs: build", "needs: [missing, missing]");
  const diagnostic = inspectWorkflow(source).diagnostics.find(
    ({ code }) => code === "NEEDS_UNKNOWN",
  );
  assert.ok(diagnostic?.repair);
  assert.equal(
    previewWorkflowRepair({ source, revision: 0 }, diagnostic),
    undefined,
  );
});

const convertTestStepToAction = {
  type: "step.convert",
  jobId: "test",
  index: 0,
  replacement: { type: "uses", uses: "sample/tool/sub-action@release/v2" },
} as const;

const convertTestStepToCommand = {
  type: "step.convert",
  jobId: "test",
  index: 0,
  replacement: { type: "run", run: "echo one\necho two" },
} as const;

test("converts a block command to an action while preserving the surrounding YAML, CRLF, and comments", () => {
  const old = [
    "    steps:",
    "      - name: Verify source",
    "        id: verify",
    "        run: | # keep command guidance",
    "          echo one",
    "          echo two",
    "        if: always()",
    "        x-existing: { enabled: true } # keep custom key",
    "      # keep adjacent note",
    "      - run: echo next",
  ].join("\n");
  const next = old.replace(
    "        run: | # keep command guidance\n          echo one\n          echo two",
    "        uses: sample/tool/sub-action@release/v2 # keep command guidance",
  );
  const fixture = base.replace(
    '    steps: [{run: "pnpm test"}] # preserve this format',
    old,
  );
  const source = fixture.replaceAll("\n", "\r\n");
  const result = edit([convertTestStepToAction], source);
  assert.ok(result.ok);
  assert.equal(result.revision, 4);
  assert.equal(
    result.source,
    fixture.replace(old, next).replaceAll("\n", "\r\n"),
  );
  assert.deepEqual(
    result.inspection.jobs[1]?.steps.map(({ kind }) => kind),
    ["uses", "run"],
  );
  assert.equal(applyPatch(source, result.diff), result.source);
});

test("converts an action to a command in a flow step without reformatting it", () => {
  const old =
    '{"uses": actions/checkout@v4, id: fetch, env: {KEY: value}, x-option: 7}';
  const next =
    '{"run": "echo one\\necho two", id: fetch, env: {KEY: value}, x-option: 7}';
  const source = base.replace('{run: "pnpm test"}', old);
  const result = edit([convertTestStepToCommand], source);

  assert.ok(result.ok);
  assert.equal(result.source, source.replace(old, next));
  assert.equal(
    parseDocument(result.source).getIn(["jobs", "test", "steps", 0, "run"]),
    "echo one\necho two",
  );
  assert.equal(result.inspection.jobs[1]?.steps[0]?.kind, "run");
  assert.equal(applyPatch(source, result.diff), result.source);
});

test("blocks step conversions with incompatible fields, ambiguous syntax, or a stale revision", () => {
  const sourceWithActionInputs = base.replace(
    '{run: "pnpm test"}',
    "{uses: actions/checkout@v4, with: {fetch-depth: 0}}",
  );
  const sourceWithShellOverrides = base.replace(
    '{run: "pnpm test"}',
    '{run: "pnpm test", shell: bash, working-directory: src}',
  );
  const sourceWithBothKinds = base.replace(
    '{run: "pnpm test"}',
    '{run: "pnpm test", uses: actions/checkout@v4}',
  );
  const withInputs = edit([convertTestStepToCommand], sourceWithActionInputs);
  assert.ok(!withInputs.ok);
  assert.equal(withInputs.code, "STEP_CONVERSION_CONFLICT");
  assert.match(withInputs.message, /Remove "with".*before converting/);
  assert.ok(!("source" in withInputs));

  const withOverrides = edit(
    [convertTestStepToAction],
    sourceWithShellOverrides,
  );
  assert.ok(!withOverrides.ok);
  assert.equal(withOverrides.code, "STEP_CONVERSION_CONFLICT");
  assert.match(withOverrides.message, /Remove "shell" and "working-directory"/);
  assert.ok(!("source" in withOverrides));

  const ambiguous = edit([convertTestStepToAction], sourceWithBothKinds);
  assert.ok(!ambiguous.ok && ambiguous.code === "STEP_CONVERSION_CONFLICT");
  const alias = edit(
    [convertTestStepToAction],
    base
      .replace("- run: |", "- run: &command |")
      .replace('{run: "pnpm test"}', "{run: *command}"),
  );
  assert.ok(!alias.ok && alias.code === "UNSUPPORTED_TARGET");
  const stale = edit([convertTestStepToAction], base, 2);
  assert.ok(!stale.ok && stale.code === "REVISION_CONFLICT");
  const badReference = edit([
    {
      ...convertTestStepToAction,
      replacement: { type: "uses", uses: "missing-ref" },
    },
  ]);
  assert.ok(!badReference.ok && badReference.code === "INVALID_COMMAND");
});

test("moves ordered steps with their comments and preserves unrelated YAML", () => {
  const first =
    "      # checkout first\n      - uses: actions/checkout@v4 # keep pinned";
  const second =
    "      # execution\n      - name: Verify\n        run: |\n          echo verify";
  const source = base.replace(
    "      - run: |\n          echo 'build'",
    first + "\n" + second,
  );
  const result = edit(
    [{ type: "step.move", jobId: "build", from: 1, to: 0 }],
    source,
  );
  assert.ok(result.ok);
  assert.equal(result.revision, 4);
  assert.equal(
    result.source,
    source.replace(first + "\n" + second, second + "\n" + first),
  );
  assert.equal(applyPatch(source, result.diff), result.source);
  assert.deepEqual(
    result.inspection.jobs[0]?.steps.map(({ kind }) => kind),
    ["run", "uses"],
  );
});

test("moves inline steps and preserves CRLF and the missing final newline", () => {
  const inline = '[{run: "pnpm build"}, {uses: actions/checkout@v4}]';
  const source = base
    .replace('[{run: "pnpm test"}]', inline)
    .trimEnd()
    .replaceAll("\n", "\r\n");
  const result = edit(
    [{ type: "step.move", jobId: "test", from: 0, to: 1 }],
    source,
  );
  assert.ok(result.ok);
  assert.equal(
    result.source,
    source.replace(
      inline,
      '[{uses: actions/checkout@v4}, {run: "pnpm build"}]',
    ),
  );
  const missing = edit(
    [{ type: "step.move", jobId: "test", from: 5, to: 0 }],
    source,
  );
  assert.ok(!missing.ok && missing.code === "TARGET_NOT_FOUND");
});

test("rejects moving an aliased step when the result would change its binding", () => {
  const source = base.replace(
    "      - run: |\n          echo 'build'",
    "      - &build-step\n        run: echo build\n      - *build-step",
  );
  const result = edit(
    [{ type: "step.move", jobId: "build", from: 1, to: 0 }],
    source,
  );
  assert.ok(!result.ok && result.code === "UNSUPPORTED_TARGET");
});

test("removes the selected block step and its comment while retaining each neighboring comment", () => {
  const first = "      # start\n      - uses: actions/checkout@v4 # checkout";
  const middle = "      # remove me\n      - run: |\n          npm ci";
  const last = "      # preserve me\n      - run: npm test # keep";
  const source = base
    .replace(
      "      - run: |\n          echo 'build'",
      [first, middle, last].join("\n"),
    )
    .replaceAll("\n", "\r\n");
  const removed = edit(
    [{ type: "step.remove", jobId: "build", index: 1 }],
    source,
  );
  assert.ok(removed.ok);
  assert.equal(
    removed.source,
    source.replace(middle.replaceAll("\n", "\r\n") + "\r\n", ""),
  );
  assert.deepEqual(
    removed.inspection.jobs[0]?.steps.map(({ kind }) => kind),
    ["uses", "run"],
  );
});

test("removes either inline step without changing the sibling or final newline", () => {
  const action = "{uses: actions/checkout@v4}";
  const shell = '{run: "pnpm test"}';
  const source = base.replace(`[${shell}]`, `[${action}, ${shell}]`).trimEnd();
  for (const [index, retained] of [
    [0, shell],
    [1, action],
  ] as const) {
    const removed = edit(
      [{ type: "step.remove", jobId: "test", index }],
      source,
    );
    assert.ok(removed.ok);
    assert.equal(
      removed.source,
      source.replace(`[${action}, ${shell}]`, `[${retained}]`),
    );
  }
});

test("preserves an unterminated block list when removing its last step", () => {
  const source = base
    .replace(
      '    steps: [{run: "pnpm test"}] # preserve this format',
      "    steps:\n      - uses: actions/checkout@v4\n      - run: npm test",
    )
    .trimEnd();
  const removed = edit(
    [{ type: "step.remove", jobId: "test", index: 1 }],
    source,
  );
  assert.ok(removed.ok);
  assert.equal(removed.source, source.replace("\n      - run: npm test", ""));
});

test("rejects missing steps and a removal that would leave no shell or action step", () => {
  const missing = edit([{ type: "step.remove", jobId: "build", index: 5 }]);
  assert.ok(!missing.ok && missing.code === "TARGET_NOT_FOUND");
  const source = base.replace(
    '[{run: "pnpm test"}]',
    '[{run: "pnpm test"}, {wait-all: null}]',
  );
  const lastRunnable = edit(
    [{ type: "step.remove", jobId: "test", index: 0 }],
    source,
  );
  assert.ok(!lastRunnable.ok && lastRunnable.code === "INVALID_WORKFLOW");
});

test("removes a job and only its dependent needs edges in one revision", () => {
  const result = edit([{ type: "job.remove", jobId: "build" }]);
  assert.ok(result.ok);
  assert.equal(result.revision, 4);
  assert.equal(
    result.source,
    base
      .replace(/  build:\n[\s\S]*?(?=  test:)/, "")
      .replace("needs: build # documented edge", "# documented edge"),
  );
  assert.deepEqual(
    result.inspection.jobs.map(({ id }) => id),
    ["test"],
  );
  assert.deepEqual(result.inspection.edges, []);
});

test("preserves flow siblings and refuses to remove the final job", () => {
  const source =
    "name: CI\njobs: {build: {runs-on: ubuntu-latest, steps: [{run: build}]}, test: {runs-on: ubuntu-latest, needs: [build], steps: [{run: test}]}}\n";
  const removed = edit([{ type: "job.remove", jobId: "build" }], source);
  assert.ok(removed.ok);
  assert.match(
    removed.source,
    /test: \{runs-on: ubuntu-latest, steps: \[\{run: test\}\]\}/,
  );
  const last = edit([{ type: "job.remove", jobId: "test" }], removed.source);
  assert.ok(!last.ok && last.code === "INVALID_WORKFLOW");
});

test("rejects removing a job that remaining YAML still references", () => {
  const source = base.replace(
    "needs: build # documented edge",
    "needs: build\n    if: needs.build.result == 'success'",
  );
  const result = edit([{ type: "job.remove", jobId: "build" }], source);
  assert.ok(!result.ok && result.code === "INVALID_DEPENDENCY");
});

test("edits an exact YAML scalar path while preserving flow layout, comments, and CRLF", () => {
  const metadata =
    "env: {VERSION: 20, FLAGS: [plain, 'next'], FLAG: true} # release";
  const source = base
    .replace('env: {NODE_VERSION: "24"}', metadata)
    .replaceAll("\n", "\r\n");
  const result = edit(
    [
      { type: "yaml.setScalar", path: ["env", "VERSION"], value: "true" },
      { type: "yaml.setScalar", path: ["env", "FLAGS", 0], value: "a, b" },
      { type: "yaml.setScalar", path: ["env", "FLAG"], value: null },
      { type: "yaml.setScalar", path: ["env", "FLAGS", 1], value: "done" },
    ],
    source,
  );
  assert(result.ok);
  assert.equal(
    result.source,
    source.replace(
      metadata,
      'env: {VERSION: "true", FLAGS: ["a, b", \'done\'], FLAG: null} # release',
    ),
  );
  assert.deepEqual(parseDocument(result.source).toJS().env, {
    VERSION: "true",
    FLAGS: ["a, b", "done"],
    FLAG: null,
  });
  assert.equal(result.revision, 4);
  assert.equal(applyPatch(source, result.diff), result.source);
});

test("can fill implicit null and set escaped multiline strings without changing surrounding whitespace", () => {
  const source = base
    .replace(
      'env: {NODE_VERSION: "24"}',
      "env:\n  UNSET: # keep inline\n  SET:  old  # keep spacing\nx-extra:\n  - # keep sequence comment\n  - keep",
    )
    .replaceAll("\n", "\r\n");
  const result = edit(
    [
      { type: "yaml.setScalar", path: ["env", "UNSET"], value: true },
      { type: "yaml.setScalar", path: ["env", "SET"], value: "one\r\ntwo" },
      { type: "yaml.setScalar", path: ["x-extra", 0], value: 17 },
    ],
    source,
  );
  assert(result.ok);
  assert.equal(
    result.source,
    source
      .replace("UNSET: #", "UNSET: true #")
      .replace("SET:  old  #", 'SET:  "one\\r\\ntwo"  #')
      .replace("- # keep sequence", "- 17 # keep sequence"),
  );
  assert.equal(
    parseDocument(result.source).getIn(["env", "SET"]),
    "one\r\ntwo",
  );
});

test("refuses indirect, non-scalar, nonexistent, and stale scalar targets atomically", () => {
  const source = base.replace(
    'env: {NODE_VERSION: "24"}',
    'env:\n  TAG: !!str tagged\n  ANCHOR: &value anchored\n  ALIAS: *value\n  GROUP: &group {NESTED: value}\n  "QUOTED": direct\n  MULTILINE: | # keep header\n    line\n  SEQ: [first]\n',
  );
  const command = (path: (string | number)[]): WorkflowEditCommand => ({
    type: "yaml.setScalar",
    path,
    value: "new",
  });
  for (const path of [
    ["env", "TAG"],
    ["env", "ANCHOR"],
    ["env", "ALIAS"],
    ["env", "GROUP", "NESTED"],
    ["env", "QUOTED"],
    ["env", "MULTILINE"],
    ["env", "SEQ"],
    ["env", "SEQ", "0"],
    ["env", "<<"],
    ["jobs", "build", "steps", 0, "run"],
  ]) {
    const result = edit([command(path)], source);
    assert(!result.ok, JSON.stringify(path));
    assert.equal(result.code, "UNSUPPORTED_TARGET", JSON.stringify(path));
  }
  const missing = edit(
    [command(["env", "SEQ", 0]), command(["env", "SEQ", 1])],
    source,
  );
  assert(!missing.ok);
  assert.equal(missing.code, "TARGET_NOT_FOUND");
  assert.equal(missing.commandIndex, 1);

  const stale = edit([command(["env", "SEQ", 0])], source, 2);
  assert(!stale.ok);
  assert.equal(stale.code, "REVISION_CONFLICT");

  const noop = edit(
    [{ type: "yaml.setScalar", path: ["env", "SEQ", 0], value: "first" }],
    source,
  );
  assert(noop.ok);
  assert.equal(noop.source, source);
  assert.equal(noop.revision, 3);
});

test("uses existing workflow validation when a scalar would break a known field", () => {
  const result = edit([
    { type: "yaml.setScalar", path: ["jobs", "test", "runs-on"], value: false },
  ]);
  assert(!result.ok);
  assert.equal(result.code, "VALIDATION_FAILED");
});

test("previews and applies a verified exact-release pin without changing neighboring source", () => {
  const ref = "actions/checkout@v4.2.2";
  const commit = "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683";
  const source = base
    .replace(
      "      - run: |\n          echo 'build'",
      `      - uses: '${ref}' # preserve note\n      - run: npm ci`,
    )
    .replace(
      '[{run: "pnpm test"}]',
      '[{uses: actions/checkout@v4}, {run: "pnpm test"}]',
    )
    .replaceAll("\n", "\r\n")
    .trimEnd();
  const records = inspectWorkflow(source).diagnostics.filter(
    ({ code }) => code === "SEC_MUTABLE_REF",
  );
  assert.equal(records.length, 2);
  const snapshot = { source, revision: 3, path: ".github/workflows/ci.yml" };
  const pin = previewWorkflowRepair(snapshot, records[0]);
  assert.ok(pin);
  assert.equal(pin.source, source.replace(ref, commit));
  assert.equal(applyPatch(source, pin.diff), pin.source);
  assert.equal(previewWorkflowRepair(snapshot, records[1]), undefined);
  assert.equal(
    previewWorkflowRepair(
      { ...snapshot, source: source.replace(ref, "actions/checkout@v4") },
      records[0],
    ),
    undefined,
  );
  const wrongTarget = edit(
    [pin.command],
    source.replace(ref, "actions/checkout@v4"),
  );
  assert.ok(!wrongTarget.ok && wrongTarget.code === "TARGET_NOT_FOUND");
  const stale = edit([pin.command], source, 2);
  assert.ok(!stale.ok && stale.code === "REVISION_CONFLICT");
});
