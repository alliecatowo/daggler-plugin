import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_WORKFLOW_SOURCE_LENGTH,
  outlineWorkflowYAML,
} from "../src/index.ts";

test("outlines nested YAML, locating source keys and typing editable primitives", () => {
  const source = [
    "# Owner note",
    "on:",
    "  pull_request:",
    "    branches: [main, stable]",
    "jobs:",
    "  build:",
    "    strategy:",
    "      matrix:",
    "        include:",
    "          -",
    "            os: macos-latest",
    "            node: 24",
    "env:",
    '  STRING_BOOL: "true"',
    "  ENABLED: true",
    "  UNSET:",
    "",
  ].join("\r\n");
  const { nodes, message } = outlineWorkflowYAML(source);
  assert.equal(message, undefined);
  assert.deepEqual(
    nodes.map(({ key, type, value, line }) => ({ key, type, value, line })),
    [
      { key: "on", type: "Mapping", value: "1 key", line: 2 },
      { key: "jobs", type: "Mapping", value: "1 key", line: 5 },
      { key: "env", type: "Mapping", value: "3 keys", line: 13 },
    ],
  );
  const branch = nodes[0].children?.[0].children?.[0].children?.[1];
  assert.equal(branch?.line, 4);
  assert.deepEqual(branch?.scalarEdit, {
    path: ["on", "pull_request", "branches", 1],
    value: "stable",
  });
  const item =
    nodes[1].children?.[0].children?.[0].children?.[0].children?.[0]
      .children?.[0];
  assert.equal(item?.line, 10);
  assert.deepEqual(item?.children?.[1].scalarEdit, {
    path: ["jobs", "build", "strategy", "matrix", "include", 0, "node"],
    value: 24,
  });
  assert.deepEqual(
    nodes[2].children?.map(({ type, line, scalarEdit }) => [
      type,
      line,
      scalarEdit?.value,
    ]),
    [
      ["String", 14, "true"],
      ["Boolean", 15, true],
      ["Null", 16, null],
    ],
  );
});

test("shows aliases as leaves and keeps anchored and complex paths read-only", () => {
  const { nodes } = outlineWorkflowYAML(
    [
      "config: &shared",
      "  nested: *shared",
      "  amount: 3",
      "copy: *shared",
      "'quoted': edit",
      "special: !!str true",
      "block: |",
      "  multi",
      "  line",
      "folded: first",
      "  second",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    nodes[0].children?.map(({ type, value, children, scalarEdit }) => ({
      type,
      value,
      children,
      scalarEdit,
    })),
    [
      {
        type: "Alias",
        value: "*shared",
        children: undefined,
        scalarEdit: undefined,
      },
      {
        type: "Number",
        value: "3",
        children: undefined,
        scalarEdit: undefined,
      },
    ],
  );
  assert.equal(nodes[1].type, "Alias");
  assert.equal(nodes[2].scalarEdit, undefined);
  assert.equal(nodes[3].scalarEdit, undefined);
  assert.equal(nodes[4].scalarEdit, undefined);
  assert.equal(nodes[5].scalarEdit, undefined);
});

test("limits outline depth and width and leaves invalid source available to the caller", () => {
  assert.equal(
    outlineWorkflowYAML(" ".repeat(MAX_WORKFLOW_SOURCE_LENGTH + 1)).nodes
      .length,
    0,
  );
  assert.match(outlineWorkflowYAML("jobs: [broken").message ?? "", /syntax/);
  const wide = outlineWorkflowYAML("rows:\n" + "  - one\n".repeat(1_600));
  assert.equal(wide.nodes[0].children?.length, 1_499);
  assert.match(wide.message ?? "", /first part/);
  const deep = outlineWorkflowYAML(
    Array.from({ length: 35 }, (_, depth) => "  ".repeat(depth) + "next:").join(
      "\n",
    ),
  );
  assert.match(deep.message ?? "", /first part/);
});
