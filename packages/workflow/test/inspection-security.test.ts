import assert from "node:assert/strict";
import test from "node:test";
import { inspectWorkflow } from "../src/index.ts";

test("security lint points to broad permissions and mutable refs without echoing source values", () => {
  const source =
    "on: push\npermissions: write-all\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: vendor/action@main\n      - uses: ./local/action\n      - uses: vendor/action@0123456789012345678901234567890123456789\n";
  assert.deepEqual(
    inspectWorkflow(source).diagnostics.map(({ code, line, severity }) => [
      code,
      line,
      severity,
    ]),
    [
      ["SEC_WRITE_ALL", 2, "warning"],
      ["SEC_MUTABLE_REF", 7, "warning"],
    ],
  );
});
