import { isRepositorySnapshot } from "./workflow-document";
import { DiagnosticRow } from "./atlas/diagnostic-row";
import {
  previewWorkflowRepair,
  type WorkflowDiagnostic,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useId, useRef, useState } from "react";
import type { SourceAnchor } from "./workflow-source-anchor";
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

type Preview = NonNullable<ReturnType<typeof previewWorkflowRepair>>;
type ApplyRepair = (repair: Preview) => Promise<void>;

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
      await apply(repair);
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
            {preview.command.type === "step.pinAction" ? (
              <p>
                Pin <code>{preview.command.ref}</code> to the reviewed commit.
              </p>
            ) : preview.command.type === "yaml.removeJobKey" ? (
              <p>
                Remove the unrecognized job key{" "}
                <code>{preview.command.key}</code>.
              </p>
            ) : (
              <p>
                Remove <code>{preview.command.need}</code> from the dependencies
                of <code>{preview.command.jobId}</code>.
              </p>
            )}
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
  reveal,
  engineStatus,
  runRemote,
  lintPending,
}: {
  document: WorkflowDocument;
  apply: ApplyRepair;
  onSourceLine: (anchor: SourceAnchor) => void;
  reveal: boolean;
  engineStatus?: string;
  runRemote?: () => void;
  lintPending: boolean;
}) {
  const { diagnostics } = document.inspection;
  const counts = { error: 0, warning: 0, info: 0 };
  for (const { severity } of diagnostics) counts[severity]++;
  const tray = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (reveal && tray.current) tray.current.open = true;
  }, [reveal]);
  return (
    <details className="diagnostics" aria-label="Diagnostics" ref={tray}>
      <summary className="diagnostic-tray-summary">
        <strong>Diagnostics</strong>
        <span data-severity="error">
          {counts.error} {counts.error === 1 ? "error" : "errors"}
        </span>
        <span data-severity="warning">
          {counts.warning} {counts.warning === 1 ? "warning" : "warnings"}
        </span>
        <span data-severity="info">{counts.info} info</span>
        {engineStatus && (
          <small className="lint-engine-status" role="status">
            {engineStatus}
          </small>
        )}
      </summary>
      <div className="diagnostic-tray-body">
        {runRemote && (
          <Button
            size="sm"
            color="secondary"
            variant="outline"
            disabled={lintPending}
            onClick={runRemote}
          >
            Check with server actionlint
          </Button>
        )}
        {diagnostics.length ? (
          <ul>
            {diagnostics.map((diagnostic, index) => (
              <DiagnosticRow
                key={document.revision + ":" + index}
                diagnostic={diagnostic}
                onSourceLine={onSourceLine}
              >
                {diagnostic.repair &&
                  !isRepositorySnapshot(document) &&
                  !document.localOrigin?.ref && (
                    <RepairDisclosure
                      document={document}
                      diagnostic={diagnostic}
                      apply={apply}
                    />
                  )}
              </DiagnosticRow>
            ))}
          </ul>
        ) : (
          <p>Lint clean.</p>
        )}
      </div>
    </details>
  );
}
