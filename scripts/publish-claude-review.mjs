import { pathToFileURL } from "node:url";

const {
  GITHUB_API_URL,
  GITHUB_REPOSITORY,
  GH_TOKEN,
  PR_NUMBER,
  BASE_SHA,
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

const reviewHeading = "**Claude Code review**";

function isCurrentPull(pull, { headSha, baseSha, repository }) {
  return (
    pull.state === "open" &&
    !pull.draft &&
    pull.head?.sha === headSha &&
    pull.head.repo?.full_name === repository &&
    pull.base?.sha === baseSha &&
    pull.base.ref === "main" &&
    pull.base.repo?.full_name === repository
  );
}

function reviewPayload(rawVerdict, headSha) {
  const { verdict, summary, findings } = JSON.parse(rawVerdict) ?? {};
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
  const comments = findings.map((finding) => {
    const { path, line, side, body } = finding ?? {};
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
    commit_id: headSha,
    event: verdict === "approve" ? "APPROVE" : "REQUEST_CHANGES",
    body: `${reviewHeading}\n\n${summary.trim()}`,
    comments,
  };
}

export async function publishReview(request, target, rawVerdict) {
  const { pullUrl, headSha } = target;
  async function isCurrent() {
    const response = await request(pullUrl);
    if (!response.ok)
      throw new Error(`Could not read pull request (HTTP ${response.status}).`);
    return isCurrentPull(await response.json(), target);
  }

  if (!(await isCurrent()))
    return "The pull request changed or is no longer ready for review.";
  const review = reviewPayload(rawVerdict, headSha);
  const reviewsUrl = `${pullUrl}/reviews`;
  for (let page = 1; ; page++) {
    const response = await request(`${reviewsUrl}?per_page=100&page=${page}`);
    if (!response.ok)
      throw new Error(
        `Could not read existing reviews (HTTP ${response.status}).`,
      );
    const existing = await response.json();
    if (
      existing.some(
        (entry) =>
          entry.commit_id === headSha &&
          entry.user?.login === "github-actions[bot]" &&
          ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(
            entry.state,
          ) &&
          entry.body?.startsWith(reviewHeading),
      )
    ) {
      return "Claude already submitted a decision for this head.";
    }
    if (existing.length < 100) break;
  }
  if (!(await isCurrent()))
    return "The pull request changed before submission.";
  let response = await request(reviewsUrl, review);
  if (response.status === 422 && review.comments.length) {
    // GitHub can reject an anchor on a line it omits from the displayed diff.
    if (!(await isCurrent()))
      return "The pull request changed before submission.";
    const findings = review.comments.map(
      ({ path, line, body }) => `- \`${path}:${line}\` — ${body}`,
    );
    response = await request(reviewsUrl, {
      ...review,
      body: [review.body, ...findings].join("\n\n"),
      comments: [],
    });
  }
  if (!response.ok)
    throw new Error(`GitHub rejected the review (HTTP ${response.status}).`);
  const { html_url: url } = await response.json();
  return `Submitted ${review.event} review: ${url}`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (
      !GITHUB_API_URL ||
      !GITHUB_REPOSITORY ||
      !GH_TOKEN ||
      !/^[1-9][0-9]*$/.test(PR_NUMBER ?? "") ||
      !/^[a-f0-9]{40}$/.test(BASE_SHA ?? "") ||
      !/^[a-f0-9]{40}$/.test(HEAD_SHA ?? "")
    ) {
      throw new Error("Missing or invalid GitHub review target.");
    }
    console.log(
      await publishReview(
        github,
        {
          pullUrl,
          headSha: HEAD_SHA,
          baseSha: BASE_SHA,
          repository: GITHUB_REPOSITORY,
        },
        VERDICT,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? "Invalid GitHub or Claude JSON."
        : error.message,
    );
    process.exitCode = 1;
  }
}
