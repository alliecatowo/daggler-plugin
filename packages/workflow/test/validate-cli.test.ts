import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "../src/index.ts";

const script = fileURLToPath(
  new URL("../../../scripts/validate-workflow.mjs", import.meta.url),
);
const workflow = `on: push
jobs:
  build:
    runs-on: ubuntu-latest
    needs: missing
    steps:
      - run: echo local-only-marker
`;

function run(args: string[], input?: string | Buffer) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    input,
    timeout: 5000,
  });
}

test("prints a path and line diagnostic without changing the file or printing its source", () => {
  const temp = mkdtempSync(join(tmpdir(), "daggler-validate-"));
  try {
    const path = join(temp, "workflow with spaces.yml");
    writeFileSync(path, workflow);
    const result = run([path]);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stdout.startsWith(`${path}:5:12: error NEEDS_UNKNOWN `));
    assert.doesNotMatch(result.stdout, /local-only-marker/);
    assert.equal(readFileSync(path, "utf8"), workflow);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("accepts piped UTF-8 YAML and reports warnings and advisories without failing", () => {
  const source = workflow
    .replace("    needs: missing\n", "")
    .replace(
      "run: echo local-only-marker",
      "name: Résumé\n      - uses: actions/setup-node@v4\n      - run: npm ci",
    );
  const result = run(["-"], source);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^stdin:7:\d+: info ACT001 /m);
  assert.match(result.stdout, /^stdin:6:\d+: warning STEP_UNRECOGNIZED /m);
  assert.match(
    result.stdout,
    /Static inspection: workflow, 0 error\(s\), 2 warning\(s\), 1 advisory item\(s\)\./,
  );
});

test("distinguishes unsupported YAML from unreadable input", () => {
  const unsupported = run([], "apiVersion: v1\nkind: ConfigMap\n");
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stdout, /Static inspection: unsupported/);
  const tooLong = run(["-"], "x".repeat(MAX_WORKFLOW_SOURCE_LENGTH + 1));
  assert.equal(tooLong.status, 2);
  assert.match(tooLong.stderr, /YAML exceeds the \d+-character limit/);
  const notUtf8 = run(["-"], Buffer.from([0xff]));
  assert.equal(notUtf8.status, 2);
  assert.match(notUtf8.stderr, /utf-8/i);
});
