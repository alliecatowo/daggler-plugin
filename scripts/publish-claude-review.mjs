const {
  GITHUB_API_URL,
  GITHUB_REPOSITORY,
  GH_TOKEN,
  PR_NUMBER,
  HEAD_SHA,
  VERDICT,
} = process.env;
const pullUrl = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`;

async function github(url, payload) {
  return fetch(url, {
    method: payload ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${GH_TOKEN}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
}

async function isCurrent() {
  const response = await github(pullUrl);
  if (!response.ok)
    throw new Error(`Could not read pull request (HTTP ${response.status}).`);
  const pull = await response.json();
  return pull.state === "open" && !pull.draft && pull.head.sha === HEAD_SHA;
}

function reviewPayload() {
  const { verdict, summary, findings } = JSON.parse(VERDICT);
  if (verdict === "incomplete")
    throw new Error("Claude could not complete the review.");
  if (
    typeof summary !== "string" ||
    !summary.trim() ||
    !Array.isArray(findings) ||
    !(
      (verdict === "approve" && findings.length === 0) ||
      (verdict === "request_changes" && findings.length > 0)
    )
  ) {
    throw new Error("Claude returned an invalid verdict.");
  }
  const comments = findings.map(({ path, line, side, body }) => {
    if (
      typeof path !== "string" ||
      !path ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !["LEFT", "RIGHT"].includes(side) ||
      typeof body !== "string" ||
      !body.trim()
    ) {
      throw new Error("Claude returned an invalid finding.");
    }
    return { path, line, side, body: body.trim() };
  });
  return {
    commit_id: HEAD_SHA,
    event: verdict === "approve" ? "APPROVE" : "REQUEST_CHANGES",
    body: `**Claude Code review**\n\n${summary.trim()}`,
    comments,
  };
}

async function publish() {
  if (!(await isCurrent())) {
    console.log("The pull request changed or is no longer ready for review.");
    return;
  }
  const review = reviewPayload();
  let response = await github(`${pullUrl}/reviews`, review);
  if (response.status === 422 && review.comments.length) {
    // GitHub can reject an anchor on a line it omits from the displayed diff.
    if (!(await isCurrent())) return;
    const findings = review.comments.map(
      ({ path, line, body }) => `- \`${path}:${line}\` — ${body}`,
    );
    response = await github(`${pullUrl}/reviews`, {
      ...review,
      body: [review.body, ...findings].join("\n\n"),
      comments: [],
    });
  }
  if (!response.ok)
    throw new Error(`GitHub rejected the review (HTTP ${response.status}).`);
  const { html_url: url } = await response.json();
  console.log(`Submitted ${review.event} review: ${url}`);
}

await publish().catch((error) => {
  console.error(
    error instanceof SyntaxError
      ? "Claude returned invalid JSON."
      : error.message,
  );
  process.exitCode = 1;
});
