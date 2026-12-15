import { hasFailureConclusion, type GitHubView } from "@daggler/ci-contracts";
import { RunTime } from "./atlas/run-row";

type Check = Extract<GitHubView, { kind: "github-checks" }>["checks"][number];

function checkLabel(check: Check) {
  return JSON.stringify([
    check.name,
    check.app,
    check.conclusion ?? check.status,
  ]);
}

export function CheckList({
  view,
  openLink,
  limit = 50,
}: {
  view: Extract<GitHubView, { kind: "github-checks" }>;
  openLink: (url: string) => void;
  limit?: number;
}) {
  const checks = [...view.checks].sort(
    (a, b) =>
      Number(hasFailureConclusion(b.conclusion)) -
      Number(hasFailureConclusion(a.conclusion)),
  );
  if (!checks.length) return <p>No checks reported for this commit.</p>;
  const labelCounts = new Map<string, number>();
  for (const check of checks) {
    const label = checkLabel(check);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return (
    <div>
      <ul className="check-list" aria-label="Check runs">
        {checks.slice(0, limit).map((check) => {
          const state = check.conclusion ?? check.status;
          const repeated = (labelCounts.get(checkLabel(check)) ?? 0) > 1;
          const content = (
            <>
              <span
                className="check-glyph"
                data-status={
                  hasFailureConclusion(check.conclusion) ? "failure" : state
                }
                aria-hidden="true"
              >
                {hasFailureConclusion(check.conclusion)
                  ? "×"
                  : state === "success"
                    ? "✓"
                    : "·"}
              </span>
              <span>
                <strong>{check.name}</strong>
                <small>{check.app}</small>
                {repeated && (
                  <small className="check-reference">
                    <RunTime label="Started" value={check.startedAt ?? null} />
                    <span>Check #{check.id}</span>
                  </small>
                )}
              </span>
              <span className="check-result">
                {state.replaceAll("_", " ")}
                {check.url ? " ↗" : ""}
              </span>
            </>
          );
          const url = check.url;
          return (
            <li key={check.id}>
              {url ? (
                <button
                  className="check-row"
                  type="button"
                  onClick={() => openLink(url)}
                >
                  {content}
                </button>
              ) : (
                <div className="check-row">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
      {view.total > Math.min(limit, checks.length) && (
        <small>
          Showing {Math.min(limit, checks.length)} of {view.total}
        </small>
      )}
    </div>
  );
}
