import { Button } from "@openai/apps-sdk-ui/components/Button";
import type { RefObject } from "react";
import { WorkflowDiff } from "../workflow-diagnostics";
import type { DraftDecision, WorkflowDocument } from "../workflow-document";

export function DraftReviewPanel({
  document,
  reviewing,
  staleReview,
  confirmDiscard,
  discardButton,
  onRefresh,
  onReview,
  onToggleDiscard,
}: {
  document: WorkflowDocument;
  reviewing: boolean;
  staleReview: boolean;
  confirmDiscard: boolean;
  discardButton: RefObject<HTMLButtonElement | null>;
  onRefresh: () => void;
  onReview: (decision: DraftDecision) => void;
  onToggleDiscard: (next: number | null) => void;
}) {
  return (
    <section aria-labelledby="draft-review-heading" className="draft-review">
      <div className="draft-review-header">
        <div>
          <h2 id="draft-review-heading">Review draft</h2>
          <p>
            Base revision {document.baseRevision} · Draft revision{" "}
            {document.revision}
          </p>
        </div>
        <div className="edit-actions">
          {document.accepted && <strong>Accepted</strong>}
          {document.sourceKind === "draft" && (
            <Button
              size="sm"
              color="secondary"
              variant="ghost"
              disabled={reviewing}
              onClick={onRefresh}
            >
              Refresh diff
            </Button>
          )}
        </div>
      </div>
      {document.diff ? (
        <>
          <WorkflowDiff diff={document.diff} />
          {!document.accepted && (
            <div className="draft-review-actions">
              <div className="edit-actions">
                <Button
                  size="sm"
                  color="primary"
                  disabled={reviewing || staleReview || confirmDiscard}
                  onClick={() => onReview("accept")}
                >
                  Accept draft
                </Button>
                <Button
                  ref={discardButton}
                  size="sm"
                  color="secondary"
                  variant="outline"
                  aria-expanded={confirmDiscard}
                  disabled={reviewing || staleReview}
                  onClick={() =>
                    onToggleDiscard(confirmDiscard ? null : document.revision)
                  }
                >
                  Discard all draft changes
                </Button>
              </div>
              {confirmDiscard && (
                <>
                  <p>
                    Restore the original YAML and discard all changes since the
                    draft was created?
                  </p>
                  <div className="edit-actions">
                    <Button
                      size="sm"
                      color="secondary"
                      variant="outline"
                      onClick={() => {
                        onToggleDiscard(null);
                        discardButton.current?.focus();
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      color="danger"
                      disabled={reviewing || staleReview}
                      onClick={() => onReview("discard")}
                    >
                      Restore original YAML
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="viewer-message">This revision has no source changes.</p>
      )}
    </section>
  );
}
