import { createWorkflowDiff } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { WorkflowDiff } from "../workflow-diagnostics";
import type { WorkflowDocument } from "../workflow-document";

export function ExternalFileConflict({
  document,
  onKeepBuffer,
  onUseLatest,
}: {
  document: WorkflowDocument;
  onKeepBuffer: () => void;
  onUseLatest: () => void;
}) {
  if (!document.externalFile) return null;
  return (
    <section className="file-conflict" aria-label="External file change">
      <h2>File changed outside Daggler</h2>
      <p>Compare the latest file with your unsaved buffer.</p>
      <WorkflowDiff
        label="Latest file to current buffer"
        compact
        diff={createWorkflowDiff(
          document.externalFile.source,
          document.source,
          document.path ?? undefined,
        )}
      />
      <div className="edit-actions">
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          onClick={onKeepBuffer}
        >
          Keep my buffer
        </Button>
        <Button
          size="sm"
          color="secondary"
          variant="ghost"
          onClick={onUseLatest}
        >
          Use latest file
        </Button>
      </div>
    </section>
  );
}
