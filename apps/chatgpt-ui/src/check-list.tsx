import { hasFailureConclusion, type GitHubView } from "@daggler/ci-contracts";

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
  return (
    <div>
      <ul className="check-list" aria-label="Check runs">
        {checks.slice(0, limit).map((check) => {
          const state = check.conclusion ?? check.status;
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
