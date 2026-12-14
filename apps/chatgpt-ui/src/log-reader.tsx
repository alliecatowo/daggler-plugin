import { useId, useState } from "react";
import { preferredLogErrorIndex, type GitHubView } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Search } from "@openai/apps-sdk-ui/components/Icon";

type JobLog = Extract<GitHubView, { kind: "github-job-log" }>;

export function LogReader({ view }: { view: JobLog }) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const { log, job } = view;
  const matches = log.lines.filter((line) =>
    line.text.toLowerCase().includes(needle),
  );
  const errorLine =
    log.lines[preferredLogErrorIndex(log.lines.map(({ text }) => text))];
  const title =
    log.scope === "step"
      ? (job.steps.find((step) => step.number === log.stepNumber)?.name ??
        "Step log")
      : "Job log";
  return (
    <section className="log-reader" aria-label="Redacted log reader">
      <header>
        <div>
          <span className="log-caption">
            {log.scope === "step" ? "Step " + log.stepNumber : job.name} ·
            GitHub Actions
          </span>
          <h2>{title}</h2>
        </div>
        <span className="log-caption">
          {log.truncated ? "Bounded excerpt" : "Redacted log"}
        </span>
      </header>
      {log.lines.length > 0 ? (
        <>
          <div className="log-controls">
            <label>
              <Search aria-hidden="true" />
              <input
                id={searchId}
                type="search"
                aria-label="Find in redacted log"
                placeholder="Find in log…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {errorLine && (
              <Button
                size="sm"
                color="secondary"
                variant="ghost"
                onClick={() => {
                  setQuery("");
                  requestAnimationFrame(() =>
                    document
                      .getElementById(searchId + "-" + errorLine.number)
                      ?.focus(),
                  );
                }}
              >
                Jump to error
              </Button>
            )}
          </div>
          <div
            className="log-scroll"
            aria-label="GitHub log lines"
            tabIndex={0}
            role="region"
          >
            {matches.map((line) => (
              <div
                key={line.number}
                id={searchId + "-" + line.number}
                tabIndex={-1}
                className="log-record"
                data-error={line.text.includes("##[error]")}
              >
                <small>{line.number}</small>
                <code>{line.text}</code>
              </div>
            ))}
            {matches.length === 0 && <p>No lines match “{query}”.</p>}
          </div>
          <footer aria-live="polite">
            {needle
              ? matches.length + " matching lines"
              : log.lines.length + " redacted lines"}{" "}
            · Attempt {view.run.attempt}
          </footer>
        </>
      ) : (
        <p>GitHub returned no log lines for this selection.</p>
      )}
    </section>
  );
}
