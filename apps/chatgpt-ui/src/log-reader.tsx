import { useId, useState } from "react";
import { preferredLogErrorIndex, type GitHubView } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Search } from "@openai/apps-sdk-ui/components/Icon";
import "./log-reader.css";

type JobLog = Extract<GitHubView, { kind: "github-job-log" }>;

// Separate only GitHub's timestamp and known markers. Keep the source text
// intact for search and copying, including the precision hidden at rest.
const timestamp = /^(\d{4}-\d\d-\d\dT)(\d\d:\d\d:\d\d)(?:\.\d+)?Z(?=\s)/;
const marker = /^\s*##\[(error|warning|notice|group|endgroup|debug|command)\]/;

function LogText({ text, needle }: { text: string; needle: string }) {
  const stamp = timestamp.exec(text);
  const body = text.slice(stamp?.[0].length ?? 0);
  const tag = marker.exec(body);
  const command = /^\s*(?:##\[group\]Run |[$>] )/.test(body);
  const fullTime =
    stamp && needle && text.toLowerCase().indexOf(needle) < stamp[0].length;
  return (
    <code>
      {stamp && (
        <time dateTime={stamp[0]} title={stamp[0]}>
          <span className={fullTime ? undefined : "sr-only"}>{stamp[1]}</span>
          {stamp[2]}
          <span className={fullTime ? undefined : "sr-only"}>
            {stamp[0].slice(stamp[1].length + stamp[2].length)}
          </span>
        </time>
      )}
      <span data-kind={command ? "command" : tag?.[1]}>
        {tag && <span className="log-marker">{tag[0]}</span>}
        {body.slice(tag?.[0].length ?? 0)}
      </span>
    </code>
  );
}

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
          {log.scope === "step" && (
            <span className="log-caption">Step {log.stepNumber}</span>
          )}
          <h2>{title}</h2>
        </div>
        <span className="log-caption" aria-live="polite">
          {log.truncated && "Partial log · "}
          {needle && matches.length + " of "}
          {log.lines.length} {log.lines.length === 1 ? "line" : "lines"}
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
                <LogText text={line.text} needle={needle} />
              </div>
            ))}
            {matches.length === 0 && <p>No lines match “{query}”.</p>}
          </div>
        </>
      ) : (
        <p>GitHub returned no log lines for this selection.</p>
      )}
    </section>
  );
}
