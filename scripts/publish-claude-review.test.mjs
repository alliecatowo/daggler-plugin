import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { publishReview } from "./publish-claude-review.mjs";

const repository = "fixture/daggler-plugin";
const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);
const pullUrl = "https://api.invalid/repos/fixture/daggler-plugin/pulls/42";
const target = { repository, headSha, baseSha, pullUrl };
const current = {
  state: "open",
  draft: false,
  head: { sha: headSha, repo: { full_name: repository } },
  base: { sha: baseSha, ref: "main", repo: { full_name: repository } },
};

const approve = JSON.stringify({
  verdict: "approve",
  summary: "Reviewed the fixture.",
  findings: [],
});
const requestChanges = JSON.stringify({
  verdict: "request_changes",
  summary: "The fixture drops a selected step.",
  findings: [
    {
      path: "fixture.txt",
      line: 12,
      side: "RIGHT",
      body: "Preserve the step.",
    },
  ],
});

function simulate(t, responses) {
  const calls = [];
  t.after(() => assert.equal(responses.length, 0));
  const request = async (url, payload) => {
    calls.push({ url, payload });
    assert.ok(responses.length, "Unexpected GitHub request");
    const [data, status = 200] = responses.shift();
    return Response.json(data, { status });
  };
  return {
    calls,
    publish: (verdict = approve) => publishReview(request, target, verdict),
  };
}

test("a completed clean review approves the exact head", async (t) => {
  const fixture = simulate(t, [
    [current],
    [[]],
    [current],
    [{ html_url: "https://example.invalid/review/42" }],
  ]);
  assert.match(await fixture.publish(), /^Submitted APPROVE/);
  assert.deepEqual(fixture.calls.at(-1), {
    url: pullUrl + "/reviews",
    payload: {
      commit_id: headSha,
      event: "APPROVE",
      body: "**Claude Code review**\n\nReviewed the fixture.",
      comments: [],
    },
  });
});

test("an actionable finding requests changes and keeps its diff anchor", async (t) => {
  const fixture = simulate(t, [[current], [[]], [current], [{}]]);
  assert.match(
    await fixture.publish(requestChanges),
    /^Submitted REQUEST_CHANGES/,
  );
  const [{ path, line, side }] = fixture.calls.at(-1).payload.comments;
  assert.deepEqual(
    { path, line, side },
    { path: "fixture.txt", line: 12, side: "RIGHT" },
  );
});

test("a rejected diff anchor never falls back to approval", async (t) => {
  const fixture = simulate(t, [
    [current],
    [[]],
    [current],
    [{}, 422],
    [current],
    [{}],
  ]);
  await fixture.publish(requestChanges);
  const { event, body, comments } = fixture.calls.at(-1).payload;
  assert.equal(event, "REQUEST_CHANGES");
  assert.match(body, /fixture\.txt:12/);
  assert.deepEqual(comments, []);
});

test("drafts, forks, closed PRs, and stale event heads are skipped", async (t) => {
  for (const pull of [
    { ...current, draft: true },
    { ...current, state: "closed" },
    { ...current, head: { ...current.head, sha: baseSha } },
    {
      ...current,
      head: { ...current.head, repo: { full_name: "fork/daggler" } },
    },
    { ...current, base: { ...current.base, ref: "other" } },
    { ...current, base: { ...current.base, sha: headSha } },
  ]) {
    const fixture = simulate(t, [[pull]]);
    assert.match(await fixture.publish(), /no longer ready/);
  }
});

test("a head change immediately before publication or retry skips submission", async (t) => {
  const stale = { ...current, head: { ...current.head, sha: baseSha } };
  const first = simulate(t, [[current], [[]], [stale]]);
  assert.match(await first.publish(), /changed before submission/);
  const retry = simulate(t, [[current], [[]], [current], [{}, 422], [stale]]);
  assert.match(
    await retry.publish(requestChanges),
    /changed before submission/,
  );
  assert.equal(retry.calls.filter(({ payload }) => payload).length, 1);
});

test("same-head reruns leave the existing decision in place", async (t) => {
  for (const state of ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]) {
    const review = {
      commit_id: headSha,
      state,
      body: "**Claude Code review**\n\nAn existing decision.",
      user: { login: "github-actions[bot]" },
    };
    const fixture = simulate(t, [[current], [[review]]]);
    assert.match(await fixture.publish(), /already submitted/);
  }
});

test("a review for an older head never suppresses the new head", async (t) => {
  const previous = {
    commit_id: baseSha,
    state: "APPROVED",
    body: "**Claude Code review**",
    user: { login: "github-actions[bot]" },
  };
  const fixture = simulate(t, [[current], [[previous]], [current], [{}]]);
  assert.match(await fixture.publish(), /^Submitted APPROVE/);
});

test("incomplete, contradictory or invalid output never publishes a review", async (t) => {
  for (const verdict of [
    JSON.stringify({ verdict: "incomplete", summary: "", findings: [] }),
    JSON.stringify({
      verdict: "request_changes",
      summary: "No findings",
      findings: [],
    }),
    JSON.stringify({
      verdict: "approve",
      summary: "Has findings",
      findings: [null],
    }),
    "{}",
    "{",
  ]) {
    const fixture = simulate(t, [[current]]);
    await assert.rejects(fixture.publish(verdict));
  }
});

test("GitHub read or submission failures leave review required", async (t) => {
  const read = simulate(t, [[current], [{}, 503]]);
  await assert.rejects(read.publish(), /HTTP 503/);
  const submit = simulate(t, [[current], [[]], [current], [{}, 403]]);
  await assert.rejects(submit.publish(), /HTTP 403/);
});

test("the privileged workflow uses a trusted checkout and a write-isolated publisher", async () => {
  const source = await readFile(
    new URL("../.github/workflows/claude-review.yml", import.meta.url),
    "utf8",
  );
  const [review, publish] = source.split("\n  publish:\n");
  assert.match(review, /head\.repo\.full_name == github\.repository/);
  assert.match(review, /allow_fork_prs: "false"/);
  assert.match(review, /pull-requests: read/);
  assert.match(review, /--no-ext-diff --no-textconv --no-renames --quiet/);
  assert.match(review, /-- \.github mise\.toml mise\.lock/);
  assert.match(review, /-gt 120000/);
  assert.match(review, /cancel-in-progress: true/);
  assert.match(publish, /pull-requests: write/);
  assert.doesNotMatch(publish, /secrets\./);
  for (const job of [review, publish]) {
    assert.ok(job.includes("ref: ${{ github.event.pull_request.base.sha }}"));
    assert.match(job, /persist-credentials: false/);
  }
});
