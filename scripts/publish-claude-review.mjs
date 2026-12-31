import { pathToFileURL } from "node:url";

const reviewHeading = "**Claude Code review**";
const maxFindings = 50;
const maxReviewBodyLength = 65_000;
const maxReviewPages = 50;

function isValidApiUrl(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function isSafeFindingPath(value) {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    return false;
  }
  if (value.startsWith("/") || /[\x00-\x1f\x7f`\\]/.test(value)) return false;
  return !value.split("/").some((segment) => segment === "..");
}

function isCurrentPull(pull, { headSha, baseSha, repository }) {
  return (
    pull?.state === "open" &&
    !pull.draft &&
    pull.head?.sha === headSha &&
    pull.head?.repo?.full_name === repository &&
    pull.base?.sha === baseSha &&
    pull.base?.ref === "main" &&
    pull.base?.repo?.full_name === repository
  );
}

function reviewPayload(rawVerdict, headSha) {
  let parsed;
  try {
    parsed = JSON.parse(rawVerdict);
  } catch {
    throw new Error("Claude returned invalid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Claude returned an invalid verdict.");
  }
  const { verdict, summary, findings } = parsed;
  if (verdict === "incomplete")
    throw new Error("Claude could not complete the review.");
  if (
    typeof summary !== "string" ||
    !summary.trim() ||
    !Array.isArray(findings) ||
    findings.length > maxFindings ||
    !(
      (verdict === "approve" && findings.length === 0) ||
      (verdict === "request_changes" && findings.length > 0)
    )
  ) {
    throw new Error("Claude returned an invalid verdict.");
  }
  const comments = findings.map((finding) => {
    if (!finding || typeof finding !== "object" || Array.isArray(finding)) {
      throw new Error("Claude returned an invalid finding.");
    }
    const { path, line, side, body } = finding;
    if (
      !isSafeFindingPath(path) ||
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
    body: `${reviewHeading}\n\n${summary.trim()}`.slice(0, maxReviewBodyLength),
    comments,
  };
}

function formatFallbackBody(review) {
  const findings = review.comments.map(
    ({ path, line, side, body }) => `- \`${path}:${line}\` (${side}) — ${body}`,
  );
  const combined = [review.body, ...findings].join("\n\n");
  if (combined.length <= maxReviewBodyLength) return combined;
  return (
    combined.slice(0, maxReviewBodyLength - 40) +
    "\n\n… (additional review text truncated)"
  );
}

export async function publishReview(request, target, rawVerdict) {
  const { pullUrl, headSha } = target;
  async function isCurrent() {
    const response = await request(pullUrl);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Could not read pull request (HTTP ${response.status}).`);
    }
    return isCurrentPull(await response.json(), target);
  }

  if (!(await isCurrent()))
    return "The pull request changed or is no longer ready for review.";
  const review = reviewPayload(rawVerdict, headSha);
  const reviewsUrl = `${pullUrl}/reviews`;
  for (let page = 1; page <= maxReviewPages; page++) {
    const response = await request(`${reviewsUrl}?per_page=100&page=${page}`);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        `Could not read existing reviews (HTTP ${response.status}).`,
      );
    }
    const existing = await response.json();
    if (!Array.isArray(existing)) {
      throw new Error("GitHub returned an invalid reviews list.");
    }
    if (
      existing.some(
        (entry) =>
          entry?.commit_id === headSha &&
          entry.user?.login === "github-actions[bot]" &&
          ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(
            entry.state,
          ) &&
          typeof entry.body === "string" &&
          entry.body.startsWith(reviewHeading),
      )
    ) {
      return "Claude already submitted a decision for this head.";
    }
    if (existing.length < 100) break;
    if (page === maxReviewPages) {
      throw new Error("Exceeded maximum review pagination limit.");
    }
  }
  if (!(await isCurrent()))
    return "The pull request changed before submission.";
  let response = await request(reviewsUrl, review);
  if (response.status === 422 && review.comments.length) {
    // GitHub can reject an anchor on a line it omits from the displayed diff.
    await response.body?.cancel();
    if (!(await isCurrent()))
      return "The pull request changed before submission.";
    response = await request(reviewsUrl, {
      ...review,
      body: formatFallbackBody(review),
      comments: [],
    });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`GitHub rejected the review (HTTP ${response.status}).`);
  }
  const data = await response.json();
  const url =
    typeof data?.html_url === "string" ? data.html_url : "(no URL returned)";
  return `Submitted ${review.event} review: ${url}`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    GITHUB_API_URL,
    GITHUB_REPOSITORY,
    GH_TOKEN,
    PR_NUMBER,
    BASE_SHA,
    HEAD_SHA,
    VERDICT,
  } = process.env;
  try {
    if (
      !isValidApiUrl(GITHUB_API_URL) ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(GITHUB_REPOSITORY ?? "") ||
      !GH_TOKEN ||
      !/^[1-9][0-9]*$/.test(PR_NUMBER ?? "") ||
      !/^[a-f0-9]{40}$/.test(BASE_SHA ?? "") ||
      !/^[a-f0-9]{40}$/.test(HEAD_SHA ?? "")
    ) {
      throw new Error("Missing or invalid GitHub review target.");
    }
    const apiBase = GITHUB_API_URL.replace(/\/+$/, "");
    const pullUrl = `${apiBase}/repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`;
    const github = (url, payload) =>
      fetch(url, {
        method: payload ? "POST" : "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${GH_TOKEN}`,
          "User-Agent": "Daggler",
          ...(payload ? { "Content-Type": "application/json" } : {}),
          "X-GitHub-Api-Version": "2026-03-10",
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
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
        ? "Invalid GitHub JSON response."
        : error instanceof Error
          ? error.message
          : String(error),
    );
    process.exitCode = 1;
  }
}
