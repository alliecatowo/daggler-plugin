import assert from "node:assert/strict";
import test from "node:test";
import {
  checkedLogUrl,
  MAX_LOG_BYTES,
  readLog,
  redactLogLine,
} from "../src/github/logs.ts";
import { localWorkflow } from "../src/local/workflow.ts";
import { runCommand } from "../src/local/process.ts";
import { EventStore } from "../src/events/store.ts";
import { randomBytes } from "node:crypto";

test("localWorkflow rejects YAML 1.1 merge keys, aliases, and duplicate keys", () => {
  const mergeYaml = [
    "on: workflow_dispatch",
    "x-base: &base",
    "  runs-on: ubuntu-latest",
    "jobs:",
    "  check:",
    "    <<: *base",
    "    steps:",
    "      - run: echo ok",
  ].join("\n");
  assert.throws(() => localWorkflow(mergeYaml), /anchor|unsupported YAML/i);

  const dupYaml = [
    "on: workflow_dispatch",
    "jobs:",
    "  check:",
    "    runs-on: ubuntu-latest",
    "    runs-on: ubuntu-24.04",
    "    steps:",
    "      - run: echo ok",
  ].join("\n");
  assert.throws(() => localWorkflow(dupYaml), /duplicate|unsupported YAML/i);
});

test("runCommand handles spawn errors and pre-aborted signals cleanly", async () => {
  const controller = new AbortController();
  controller.abort();
  const aborted = await runCommand("node", ["-e", "process.exit(0)"], {
    cwd: process.cwd(),
    env: process.env,
    timeoutMs: 1000,
    signal: controller.signal,
  });
  assert.equal(aborted.code, null);

  await assert.rejects(
    runCommand("definitely-not-a-real-binary-daggler-test", [], {
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 1000,
    }),
  );
});

test("log redaction strips VT codes, redacts extended tokens, and avoids ReDoS", () => {
  const start = Date.now();
  const hostile = "a".repeat(2000) + "!";
  redactLogLine(hostile);
  assert.ok(Date.now() - start < 250);

  assert.equal(
    redactLogLine("\u001b[31mnpm_1234567890abcdefghijklmno\u001b[0m"),
    "[REDACTED]",
  );
  assert.equal(
    redactLogLine("url=postgres://alice:hunter2@db.example/app"),
    "url=postgres://[REDACTED]@db.example/app",
  );
  assert.equal(
    redactLogLine("AccountKey=secretvalue123;Endpoint=https://example"),
    "AccountKey=[REDACTED];Endpoint=https://example",
  );
  assert.equal(
    checkedLogUrl("https://evil.com.blob.core.windows.net/x")?.hostname,
    "evil.com.blob.core.windows.net",
  );
  assert.equal(checkedLogUrl("https://blob.core.windows.net/x"), undefined);
});

test("readLog does not flag exact MAX_LOG_BYTES as truncated", async () => {
  const exact = new Uint8Array(MAX_LOG_BYTES).fill(0x61);
  const result = await readLog(new Response(exact));
  assert.equal(result.sourceTruncated, false);
  assert.equal(result.text.length, MAX_LOG_BYTES);

  const singleLineOver = new Uint8Array(MAX_LOG_BYTES + 10).fill(0x62);
  const overResult = await readLog(new Response(singleLineOver));
  assert.equal(overResult.sourceTruncated, true);
  assert.equal(overResult.text.length, MAX_LOG_BYTES);
});

test("EventStore enforces 30s claim lease, reschedule backoff, and grant deletion", () => {
  const store = new EventStore(":memory:", randomBytes(32));
  const now = 1_000_000;
  const sub = {
    id: "sub_1",
    userId: 42,
    grantId: "grant_abc",
    event: "ci.run.completed" as const,
    repositoryId: 7,
    args: { owner: "acme", repo: "app" },
    url: "https://chatgpt.com/hook",
    secret: "whsec_" + Buffer.alloc(32, 1).toString("base64"),
    expires: now + 60_000,
  };
  assert.equal(store.setSubscription(sub, now), true);
  assert.equal(
    store.record(
      {
        deliveryId: "11111111-1111-1111-1111-111111111111",
        installationId: 1,
        receivedAt: new Date(now).toISOString(),
        event: {
          eventId: "evt_gh_7_1_1_completed",
          name: "ci.run.completed",
          timestamp: new Date(now).toISOString(),
          data: {
            repository: { owner: "acme", name: "app" },
            repositoryId: 7,
            workflowId: 1,
            runId: 1,
            attempt: 1,
            jobId: null,
            status: "completed",
            conclusion: "success",
            headSha: "a".repeat(40),
          },
          cursor: null,
        },
      },
      now,
    ),
    true,
  );

  const first = store.claim(now);
  assert.ok(first);
  assert.equal(first.attempt, 1);
  // Still leased at now + 10s
  assert.equal(store.claim(now + 10_000), undefined);
  // Backoff rescheduled cleanly
  store.reschedule(first.event.eventId, first.subscriptionId, 1, now);
  assert.equal(store.claim(now + 1_000), undefined);
  assert.ok(store.claim(now + 2_500));

  store.deleteSubscriptionsForGrant("grant_abc");
  assert.equal(store.subscription("sub_1"), undefined);
  store.close();
});
