import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Branch,
  Code,
  FileCode,
  FolderOpen,
  ShieldCheck,
} from "@openai/apps-sdk-ui/components/Icon";
import { useEffect, useRef, useState } from "react";
import { GitHubViewer } from "./github-viewer";
import { useWorkflowHost } from "./use-workflow-host";
import type { WorkflowDocument } from "./workflow-document";
import { WorkflowGraph } from "./workflow-graph";

type View = "graph" | "source";

type DocumentViewProps = {
  document: WorkflowDocument;
  theme: "dark" | "light";
  onSelect: (jobId: string | null) => void;
};

function WorkflowContent({ document, theme, onSelect }: DocumentViewProps) {
  const [view, setView] = useState<View>("graph");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const { kind, jobs, diagnostics } = document.inspection;
  const selectedJob = jobs.find(({ id }) => id === selectedJobId);
  const prerequisites = document.inspection.edges
    .filter((edge) => edge.target === selectedJobId)
    .map((edge) => edge.source);

  function select(id: string | null) {
    setSelectedJobId(id);
    onSelect(id);
  }

  return (
    <>
      <div className="viewer-toolbar">
        <div className="view-switch" role="group" aria-label="Workflow view">
          <Button
            color="secondary"
            variant={view === "graph" ? "soft" : "ghost"}
            size="sm"
            aria-pressed={view === "graph"}
            onClick={() => setView("graph")}
          >
            <Branch aria-hidden="true" /> Graph
          </Button>
          <Button
            color="secondary"
            variant={view === "source" ? "soft" : "ghost"}
            size="sm"
            aria-pressed={view === "source"}
            onClick={() => setView("source")}
          >
            <Code aria-hidden="true" /> YAML
          </Button>
        </div>
        <span className="evidence">
          <ShieldCheck aria-hidden="true" /> Static analysis
        </span>
      </div>

      {view === "source" && (
        <pre className="source-view" tabIndex={0} aria-label="Workflow YAML">
          <code>{document.source}</code>
        </pre>
      )}

      <div hidden={view !== "graph"} className="graph-workspace">
        {jobs.length > 0 && (
          <>
            <WorkflowGraph
              inspection={document.inspection}
              selectedJobId={selectedJobId}
              theme={theme}
              onSelect={select}
            />
            <aside
              className="inspector"
              aria-label="Job details"
              aria-live="polite"
            >
              {selectedJob ? (
                <>
                  <div className="inspector-title">
                    <span className="inspector-label">Selected job</span>
                    <h2>{selectedJob.name}</h2>
                    <code>{selectedJob.id}</code>
                  </div>
                  <dl>
                    <div>
                      <dt>Runner</dt>
                      <dd>{selectedJob.runsOn ?? "Unspecified"}</dd>
                    </div>
                    <div>
                      <dt>Needs</dt>
                      <dd>{prerequisites.join(", ") || "None"}</dd>
                    </div>
                  </dl>
                  <h3>Steps</h3>
                  {selectedJob.steps.length ? (
                    <ol>
                      {selectedJob.steps.map((step, index) => (
                        <li key={index}>
                          <span>{step.name}</span>
                          <code>{step.kind}</code>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>No steps listed.</p>
                  )}
                </>
              ) : (
                <div className="inspector-title">
                  <h2>Job details</h2>
                  <p>
                    Select a job to see its runner, dependencies, and steps.
                  </p>
                </div>
              )}
            </aside>
          </>
        )}
        {jobs.length === 0 && (
          <div className="viewer-message">
            <h2>
              {kind === "unsupported"
                ? "This file is not a GitHub Actions workflow"
                : "No workflow graph available"}
            </h2>
            <p>
              {kind === "unsupported"
                ? "Open a workflow from .github/workflows to inspect its jobs."
                : "Review the source and diagnostics for details."}
            </p>
          </div>
        )}
      </div>

      <footer className="diagnostics">
        <h2>
          Diagnostics <span>{diagnostics.length}</span>
        </h2>
        {diagnostics.length ? (
          <ul>
            {diagnostics.map((diagnostic, index) => (
              <li key={index}>
                <strong data-severity={diagnostic.severity}>
                  {diagnostic.severity}
                </strong>
                <div>
                  {diagnostic.message} <code>{diagnostic.code}</code>
                  {diagnostic.line && (
                    <small>
                      Line {diagnostic.line}
                      {diagnostic.column ? `, column ${diagnostic.column}` : ""}
                    </small>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>No diagnostics from static analysis.</p>
        )}
      </footer>
    </>
  );
}

export function WorkflowViewer() {
  const {
    state,
    theme,
    openLocalFile,
    openExample,
    shareExampleSelection,
    openGitHubTool,
    openGitHubLink,
    goBack,
    canGoBack,
  } = useWorkflowHost();
  const picker = useRef<HTMLInputElement>(null);
  const document = state.kind === "ready" ? state.document : null;
  const github = state.kind === "github" ? state.view : null;

  useEffect(() => {
    if (!document || document.sourceKind !== "example")
      shareExampleSelection(null, null);
  }, [document, shareExampleSelection]);

  return (
    <main className="viewer" data-theme={theme}>
      <header className="viewer-header">
        <div className="workflow-identity">
          <div className="workflow-icon">
            <FileCode aria-hidden="true" />
          </div>
          <div>
            <h1>
              {github
                ? `${github.repository.owner}/${github.repository.name}`
                : document?.inspection.name || "Workflow viewer"}
            </h1>
            <p>
              {document?.sourceKind === "example" && (
                <span>
                  Example workflow<span aria-hidden="true"> · </span>
                </span>
              )}
              {document?.path ?? "GitHub Actions"}
            </p>
          </div>
        </div>
        <div className="header-actions">
          {canGoBack && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={goBack}
            >
              Back
            </Button>
          )}
          {document?.sourceKind === "provided" || state.kind === "error" ? (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={openExample}
            >
              View example
            </Button>
          ) : null}
          {!github && (
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              onClick={() => picker.current?.click()}
            >
              <FolderOpen aria-hidden="true" /> Open YAML
            </Button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            accept=".yaml,.yml"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void openLocalFile(file);
            }}
          />
        </div>
      </header>

      {state.kind === "loading" && (
        <div className="viewer-message" role="status">
          Opening workflow…
        </div>
      )}
      {state.kind === "error" && (
        <div className="viewer-message" role="alert">
          {state.message}
        </div>
      )}
      {github && (
        <GitHubViewer
          view={github}
          openTool={openGitHubTool}
          openLink={openGitHubLink}
        />
      )}
      {document && (
        <WorkflowContent
          key={JSON.stringify([
            document.sourceKind,
            document.path,
            document.source,
          ])}
          document={document}
          theme={theme}
          onSelect={(jobId) => shareExampleSelection(document, jobId)}
        />
      )}
    </main>
  );
}
