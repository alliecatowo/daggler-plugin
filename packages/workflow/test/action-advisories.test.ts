import assert from "node:assert/strict";
import test from "node:test";
import { inspectWorkflow, workflowInspectionSchema } from "../src/index.ts";

function actionFindings(source: string) {
  const inspection = workflowInspectionSchema.parse(inspectWorkflow(source));
  return inspection.diagnostics.filter(({ code }) => /^ACT\d{3}$/.test(code));
}

test("reports curated action advisories at the affected source locations", () => {
  const source = `on: push
jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      artifact: \${{ steps['upload'].outputs['artifact-name'] }}
    steps:
      - uses: actions/setup-node@v4
        with:
          node-verison: 24
      - uses: actions/upload-artifact@v3
      - uses: actions/upload-artifact@v4
        id: upload
`;
  const findings = actionFindings(source);
  assert.deepEqual(
    findings.map(({ code, severity, line }) => [code, severity, line]),
    [
      ["ACT005", "warning", 6],
      ["ACT001", "info", 8],
      ["ACT004", "info", 10],
      ["ACT002", "warning", 11],
      ["ACT003", "warning", 12],
    ],
  );
  assert.match(findings.at(-1)?.message ?? "", /with\.path/);
});

test("respects explicit cache choices, runtime expressions and unknown action refs", () => {
  const source = `on: push
jobs:
  build:
    runs-on: ubuntu-latest
    outputs:
      artifact: \${{ steps.upload.outputs.artifact-url }}
    steps:
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with: {package-manager-cache: false}
      - uses: actions/setup-node@v99
        with: {future-input: true}
      - uses: actions/setup-node@v7
        with: {cache: pnpm}
      - uses: actions/setup-python@v6
        with: {cache: pip, pip-version: 25}
      - uses: actions/cache@v5
        with: {PATH: build, KEY: test}
      - uses: actions/upload-artifact@v4
        id: upload
        with:
          path: \${{ vars.BUILD_DIR }}
      - uses: ./actions/setup-node
`;
  assert.deepEqual(actionFindings(source), []);
});

test("explains automatic caching for a reviewed modern pin without assuming a lockfile", () => {
  const source = `on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
      - uses: actions/cache@v5
        with:
          path: ''
          key: build
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with:
          package-manager-cache: false
          allow-alpha: true
`;
  const findings = actionFindings(source);
  assert.match(findings[0]?.message ?? "", /automatic caching/);
  assert.deepEqual(
    findings.map(({ code, severity, line }) => [code, severity, line]),
    [
      ["ACT001", "info", 6],
      ["ACT003", "warning", 9],
      ["ACT004", "warning", 14],
    ],
  );
});
