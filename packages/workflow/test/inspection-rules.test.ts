import assert from "node:assert/strict";
import test from "node:test";
import { inspectWorkflow } from "../src/index.ts";

function findings(source: string) {
  return inspectWorkflow(source).diagnostics.map(({ code, line, severity }) => [
    code,
    line,
    severity,
  ]);
}

test("links literal missing context names to their owning scalar, including bare conditions and bracket access", () => {
  const source = [
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    if: needs['setup'].result == 'success'",
    "    outputs:",
    "      artifact: ${{ steps.upload.outputs.file }}",
    "    steps:",
    "      - run: echo ready",
    "        env:",
    "          PLATFORM: ${{ matrix.os }}",
    "          CHANNEL: ${{ inputs.release }}",
  ].join("\n");
  assert.deepEqual(findings(source), [
    ["EXPR_UNKNOWN_NEED", 5, "warning"],
    ["EXPR_UNKNOWN_STEP", 7, "warning"],
    ["EXPR_NO_MATRIX", 11, "warning"],
    ["EXPR_UNKNOWN_INPUT", 12, "warning"],
  ]);
});

test("keeps literal strings, nested event properties, dynamic indexes, declared call/dispatch inputs and known IDs quiet", () => {
  const source = [
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      target: {type: string}",
    "  workflow_dispatch:",
    "    inputs:",
    "      channel: {type: string}",
    "jobs:",
    "  setup:",
    "    uses: $/.github/workflows/setup.yml",
    "  build:",
    "    needs: [setup]",
    "    strategy:",
    "      matrix:",
    "        include: [{os: ubuntu-latest}]",
    "    runs-on: ${{ matrix.os }}",
    "    if: needs.SETUP.result == 'success'",
    "    steps:",
    "      - id: make",
    "        run: echo ready",
    "      - run: echo done",
    "        env:",
    "          ONE: ${{ steps['make'].outcome }}",
    "          TWO: ${{ inputs.target || inputs.channel }}",
    "          THREE: ${{ github.event.inputs.unknown }}",
    "          FOUR: ${{ needs[inputs.target].result }}",
    "          FIVE: ${{ contains('}} it''s steps.fake', 'matrix.os') }}",
  ].join("\n");
  assert.deepEqual(findings(source), []);
});

test("job condition runs before matrix expansion, while step conditions see the configured matrix", () => {
  const source = [
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    strategy: {matrix: {os: [ubuntu]}}",
    "    if: matrix.os == 'ubuntu'",
    "    steps:",
    "      - if: matrix.os == 'ubuntu'",
    "        run: echo ready",
  ].join("\n");
  assert.deepEqual(findings(source), [["EXPR_JOB_IF_MATRIX", 6, "warning"]]);
});

test("warns on direct event text in run only, leaves its environment binding and boolean checks alone", () => {
  const source = [
    "on: pull_request",
    "jobs:",
    "  review:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo ${{ github.event.pull_request.title }}",
    "      - run: echo ready",
    "        env:",
    "          TITLE: ${{ github.event.pull_request.title }}",
    "      - run: echo ${{ github.event.pull_request.title == 'Ready' }}",
  ].join("\n");
  assert.deepEqual(findings(source), [["SEC_RUN_EVENT_TEXT", 6, "warning"]]);
  assert.doesNotMatch(
    JSON.stringify(inspectWorkflow(source)),
    /echo|pull_request\.title/,
  );
});

test("distinguishes literal remote refs from workspace, self, docker and reviewed SHA forms", () => {
  const source = [
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: owner/action",
    "      - uses: owner/action@${{ github.ref }}",
    "      - uses: $/actions/example@v1",
    "      - uses: ./actions/example",
    "      - uses: $/actions/example",
    "      - uses: docker://alpine:3",
    "      - uses: owner/repo/actions/example@0123456789012345678901234567890123456789",
    "  call:",
    "    uses: owner/repo/.github/workflows/build.yml",
  ].join("\n");
  assert.deepEqual(findings(source), [
    ["ACTION_REF_REQUIRED", 6, "error"],
    ["ACTION_DYNAMIC_REF", 7, "error"],
    ["ACTION_SELF_REF", 8, "error"],
    ["SEC_MUTABLE_REF", 11, "warning"],
    ["ACTION_REF_REQUIRED", 14, "error"],
  ]);
});
