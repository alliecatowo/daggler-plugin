import {
  previewWorkflowRepair,
  type WorkflowDiagnostic,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useId, useRef, useState } from "react";
import type { WorkflowDocument } from "./workflow-document";

export function WorkflowDiff({
  diff,
  label = "Unified workflow diff",
  compact = false,
}: {
  diff: string;
  label?: string;
  compact?: boolean;
}) {
  const lines = diff.split("\n");
  const firstHunk = compact
    ? lines.findIndex((line) => line.startsWith("@@ "))
    : 0;
  return (
    <pre className="source-view review-diff" tabIndex={0} aria-label={label}>
      {lines.slice(Math.max(0, firstHunk)).map((line, index) => (
        <span
          key={index}
          data-change={
            line[0] === "+" ? "added" : line[0] === "-" ? "removed" : undefined
          }
        >
          {line}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

export function WorkflowSource({
  source,
  anchor,
}: {
  source: string;
  anchor: { line: number } | null;
}) {
  const target = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!anchor) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [anchor, source]);

  const line = anchor ? anchor.line - 1 : -1;
  const lines = anchor ? source.split("\n") : [];
  return (
    <pre className="source-view" tabIndex={0} aria-label="Workflow YAML">
      <code>
        {line < 0 || line >= lines.length ? (
          source
        ) : (
          <>
            {line > 0 ? lines.slice(0, line).join("\n") + "\n" : ""}
            <span ref={target} className="source-anchor" tabIndex={-1}>
              {lines[line]}
            </span>
            {line < lines.length - 1
              ? "\n" + lines.slice(line + 1).join("\n")
              : ""}
          </>
        )}
      </code>
    </pre>
  );
}

type Preview = NonNullable<ReturnType<typeof previewWorkflowRepair>>;
type ApplyRepair = (
  command: WorkflowEditCommand,
  expectedRevision: number,
) => Promise<void>;

function RepairDisclosure({
  document,
  diagnostic,
  apply,
}: {
  document: WorkflowDocument;
  diagnostic: WorkflowDiagnostic;
  apply: ApplyRepair;
}) {
  const targetId = useId();
  const [preview, setPreview] = useState<Preview | "unavailable" | null>(null);
  const [applying, setApplying] = useState(false);

  function toggle() {
    setPreview(
      preview
        ? null
        : (previewWorkflowRepair(
            {
              source: document.source,
              path: document.path ?? undefined,
              revision: document.revision,
            },
            diagnostic,
          ) ?? "unavailable"),
    );
  }

  async function accept(repair: Preview) {
    setApplying(true);
    try {
      await apply(repair.command, repair.revision);
    } finally {
      setApplying(false);
    }
  }

  return (
    <>
      <Button
        color="secondary"
        variant="ghost"
        size="sm"
        aria-expanded={Boolean(preview)}
        aria-controls={targetId}
        disabled={applying}
        onClick={toggle}
      >
        {preview ? "Hide fix" : "Preview fix"}
      </Button>
      <div id={targetId} className="diagnostic-repair" hidden={!preview}>
        {preview === "unavailable" && (
          <p>A source-preserving fix is unavailable for this YAML.</p>
        )}
        {preview && preview !== "unavailable" && (
          <>
            <p>
              Remove <code>{preview.command.need}</code> from the dependencies
              of <code>{preview.command.jobId}</code>.
            </p>
            <WorkflowDiff
              diff={preview.diff}
              label="Proposed YAML change"
              compact
            />
            <Button
              color="primary"
              variant="soft"
              size="sm"
              loading={applying}
              disabled={applying}
              onClick={() => void accept(preview)}
            >
              Apply to draft
            </Button>
          </>
        )}
      </div>
    </>
  );
}

export function WorkflowDiagnostics({
  document,
  apply,
  onSourceLine,
}: {
  document: WorkflowDocument;
  apply: ApplyRepair;
  onSourceLine: (line: number) => void;
}) {
  const { diagnostics } = document.inspection;
  return (
    <footer className="diagnostics">
      <h2>
        Diagnostics <span>{diagnostics.length}</span>
      </h2>
      {diagnostics.length ? (
        <ul>
          {diagnostics.map((diagnostic, index) => {
            const line = diagnostic.line;
            return (
              <li key={`${document.revision}:${index}`}>
                <strong data-severity={diagnostic.severity}>
                  {diagnostic.severity}
                </strong>
                <div className="diagnostic-content">
                  <div className="diagnostic-heading">
                    <div>
                      {diagnostic.message} <code>{diagnostic.code}</code>
                      {line && (
                        <button
                          className="diagnostic-source-link"
                          type="button"
                          onClick={() => onSourceLine(line)}
                        >
                          YAML line {line}
                          {diagnostic.column
                            ? `, column ${diagnostic.column}`
                            : ""}
                        </button>
                      )}
                    </div>
                    {diagnostic.repair && (
                      <RepairDisclosure
                        document={document}
                        diagnostic={diagnostic}
                        apply={apply}
                      />
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No diagnostics from static analysis.</p>
      )}
    </footer>
  );
}
