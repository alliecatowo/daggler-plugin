import {
  applyWorkflowEdit,
  createWorkflowDiff,
  createWorkflowSimulation,
  inspectWorkflow,
  type WorkflowDiagnostic,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  GitHubViewPanel,
  PublishApprovalPanel,
  RunApprovalPanel,
} from "./github-views";
import { LocalCheckoutPicker } from "./local-checkout";
import { LocalRunPanel } from "./local-run";
import { Badge, Button, DagglerIcon } from "./ui/primitives";
import type { ClaudeHostBridge } from "./use-claude-app";
import { useWorkflowLint } from "./use-workflow-lint";
import {
  AddJobPanel,
  JobInspectorEditor,
  NewWorkflowModal,
} from "./workflow-authoring";
import { WorkflowBlocks } from "./workflow-blocks";
import { WorkflowFields } from "./workflow-fields";
import { WorkflowGraph } from "./workflow-graph";
import { projectJobEvidence } from "./workflow-graph-evidence";
import { WorkflowYamlEditor } from "./workflow-yaml-editor";
import { WorkflowYamlOutline } from "./workflow-yaml-outline";
import { renderHighlightedYaml } from "./yaml-highlight";

type Tab =
  "graph" | "blocks" | "yaml" | "fields" | "simulate" | "diff" | "local";

function summarizeDiagnostics(diagnostics: WorkflowDiagnostic[]) {
  let errors = 0;
  let warnings = 0;
  let info = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") errors += 1;
    else if (d.severity === "warning") warnings += 1;
    else info += 1;
  }
  return { errors, warnings, info };
}

export function WorkflowWorkspace({ bridge }: { bridge: ClaudeHostBridge }) {
  const [tab, setTab] = useState<Tab>("graph");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [addingJob, setAddingJob] = useState(false);
  const [newWorkflowOpen, setNewWorkflowOpen] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    tone: "info" | "error";
  } | null>(null);
  const [jumpTo, setJumpTo] = useState<{
    line: number;
    column?: number;
    nonce: number;
  } | null>(null);
  const [simEvent, setSimEvent] = useState<
    "push" | "pull_request" | "workflow_dispatch"
  >("push");
  const [simBranch, setSimBranch] = useState("main");
  const [selectionContext, setSelectionContext] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeDoc =
    bridge.view.kind === "ready" ? bridge.view.document : undefined;
  const isDraft = activeDoc?.sourceKind === "draft";
  const localEditable =
    activeDoc !== undefined &&
    !isDraft &&
    !activeDoc.githubSnapshot &&
    !activeDoc.fileOrigin;
  const editable = localEditable || Boolean(isDraft && !activeDoc?.accepted);

  const lint = useWorkflowLint(
    activeDoc,
    bridge.environment,
    bridge.readTool,
    Boolean(activeDoc && (localEditable || isDraft)),
  );

  const mergedDiagnostics = useMemo(() => {
    if (!activeDoc) return [];
    const seen = new Set(
      activeDoc.inspection.diagnostics.map(
        (d) => `${d.code}:${d.line ?? 0}:${d.column ?? 0}`,
      ),
    );
    const extra = lint.diagnostics.filter(
      (d) => !seen.has(`${d.code}:${d.line ?? 0}:${d.column ?? 0}`),
    );
    return [...activeDoc.inspection.diagnostics, ...extra];
  }, [activeDoc, lint.diagnostics]);

  const evidence = useMemo(() => {
    if (!activeDoc) return undefined;
    return projectJobEvidence(
      activeDoc.source,
      { ...activeDoc.inspection, diagnostics: mergedDiagnostics },
      undefined,
      Boolean(activeDoc.githubSnapshot),
    );
  }, [activeDoc, mergedDiagnostics]);

  const commitSource = useCallback(
    (nextSource: string) => {
      bridge.updateDocument((doc) => ({
        ...doc,
        source: nextSource,
        revision: doc.revision + 1,
        diff: createWorkflowDiff(
          doc.base,
          nextSource,
          doc.path ?? "workflow.yml",
        ),
        inspection: inspectWorkflow(nextSource),
      }));
    },
    [bridge],
  );

  const commitEdit = useCallback(
    async (command: WorkflowEditCommand): Promise<string | undefined> => {
      if (!activeDoc) return "No workflow open.";
      if (activeDoc.sourceKind === "draft") {
        const err = await bridge.editDraft(
          activeDoc.documentId,
          activeDoc.revision,
          [command],
        );
        setFeedback(
          err
            ? { text: err, tone: "error" }
            : { text: "Updated private draft revision.", tone: "info" },
        );
        return err;
      }
      const result = applyWorkflowEdit(
        {
          source: activeDoc.source,
          revision: activeDoc.revision,
          path: activeDoc.path ?? "workflow.yml",
        },
        {
          expectedRevision: activeDoc.revision,
          commands: [command],
        },
      );
      if (!result.ok) {
        setFeedback({ text: result.message, tone: "error" });
        return result.message;
      }
      commitSource(result.source);
      setFeedback({ text: "Updated workflow YAML.", tone: "info" });
      return undefined;
    },
    [activeDoc, bridge, commitSource],
  );

  const handleAskClaude = useCallback(
    async (prompt: string) => {
      const fullPrompt = selectionContext
        ? `${prompt}\n\n${selectionContext}`
        : prompt;
      const sent = await bridge.sendToClaude(fullPrompt);
      setFeedback({
        text: sent
          ? "Sent prompt to Claude."
          : "Copied prompt to clipboard — paste it into your Claude conversation.",
        tone: "info",
      });
    },
    [bridge, selectionContext],
  );

  const handleSelectionContext = useCallback(
    (context: string) => {
      setSelectionContext(context);
      void bridge.updateContext(context);
    },
    [bridge],
  );

  const simulation = useMemo(() => {
    if (!activeDoc || tab !== "simulate") return undefined;
    const sim = createWorkflowSimulation(
      activeDoc.source,
      activeDoc.inspection,
    );
    if (!sim) return undefined;
    return sim.evaluate({
      event: simEvent,
      branch: simBranch,
    });
  }, [activeDoc, tab, simEvent, simBranch]);

  const counts = summarizeDiagnostics(mergedDiagnostics);

  const selectedJob = activeDoc?.inspection.jobs.find(
    (j) => j.id === selectedJobId,
  );

  const diffLines = useMemo(() => {
    if (!activeDoc?.diff) return [];
    return activeDoc.diff.split(/\r?\n/);
  }, [activeDoc?.diff]);

  const fileName =
    activeDoc?.path?.split(/[\\/]/).pop() ||
    activeDoc?.inspection.name ||
    "Daggler";

  const canSaveExisting = Boolean(
    activeDoc && activeDoc.hostFile && activeDoc.path && !activeDoc.newFile,
  );
  const canCreateNew = Boolean(
    activeDoc &&
    activeDoc.newFile &&
    activeDoc.path &&
    bridge.environment?.localRun,
  );

  return (
    <div className="d-shell" data-display-mode={bridge.displayMode}>
      <header className="d-header">
        <div className="d-identity">
          {bridge.canGoBack && (
            <Button
              variant="ghost"
              aria-label="Back"
              onClick={() => bridge.goBack()}
            >
              ← Back
            </Button>
          )}
          <div className="d-logo">
            <DagglerIcon />
          </div>
          <div style={{ minWidth: 0 }}>
            <h1>{fileName}</h1>
            <p>
              {activeDoc
                ? `${activeDoc.path ?? "Workflow"} · ${
                    activeDoc.sourceKind === "draft"
                      ? `Draft rev ${activeDoc.revision}${activeDoc.accepted ? " (accepted)" : ""}`
                      : activeDoc.sourceKind === "example"
                        ? "Example workflow"
                        : activeDoc.newFile
                          ? "Unsaved workflow"
                          : "Live buffer"
                  }`
                : "GitHub Actions workflows for Claude"}
            </p>
          </div>
        </div>
        <div className="d-header-actions">
          <Badge tone={bridge.connected ? "success" : "neutral"}>
            {bridge.connected ? "Claude MCP" : "Standalone preview"}
          </Badge>
          {bridge.connected && bridge.environment?.localRun && (
            <LocalCheckoutPicker
              readTool={bridge.readTool}
              openTool={bridge.openTool}
            />
          )}
          <Button variant="ghost" onClick={() => setNewWorkflowOpen(true)}>
            New workflow
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".yml,.yaml,text/yaml"
            hidden
            onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (!file) return;
              const err = await bridge.openLocalUpload(file);
              if (err) setFeedback({ text: err, tone: "error" });
              else setFeedback({ text: `Opened ${file.name}.`, tone: "info" });
            }}
          />
          <Button variant="ghost" onClick={() => fileInputRef.current?.click()}>
            Open file
          </Button>
          {canSaveExisting && activeDoc?.hostFile && activeDoc.path && (
            <Button
              variant="primary"
              disabled={savingFile || activeDoc.source === activeDoc.base}
              onClick={async () => {
                setSavingFile(true);
                try {
                  const res = await bridge.saveLocalFile(
                    activeDoc.path!,
                    activeDoc.hostFile!.etag,
                    activeDoc.source,
                  );
                  setFeedback(
                    res.ok
                      ? { text: "Saved to paired checkout.", tone: "info" }
                      : { text: res.message, tone: "error" },
                  );
                } finally {
                  setSavingFile(false);
                }
              }}
            >
              Save file
            </Button>
          )}
          {canCreateNew && activeDoc?.path && (
            <Button
              variant="primary"
              disabled={savingFile}
              onClick={async () => {
                setSavingFile(true);
                try {
                  const res = await bridge.createLocalFile(
                    activeDoc.path!,
                    activeDoc.source,
                  );
                  setFeedback(
                    res.ok
                      ? { text: `Created ${activeDoc.path}.`, tone: "info" }
                      : { text: res.message, tone: "error" },
                  );
                } finally {
                  setSavingFile(false);
                }
              }}
            >
              Create file
            </Button>
          )}
          {activeDoc && (
            <Button
              variant="ghost"
              onClick={() =>
                void bridge.downloadYaml(
                  fileName.endsWith(".yml") || fileName.endsWith(".yaml")
                    ? fileName
                    : "workflow.yml",
                  activeDoc.source,
                )
              }
            >
              Export YAML
            </Button>
          )}
          <Button
            variant="soft"
            onClick={() =>
              void handleAskClaude(
                activeDoc
                  ? `Review this GitHub Actions workflow (${activeDoc.path ?? "workflow.yml"}) for security risks, reliability issues, and improvements:\n\n\`\`\`yaml\n${activeDoc.source.slice(0, 6000)}\n\`\`\``
                  : "Help me inspect or create a GitHub Actions workflow.",
              )
            }
          >
            Ask Claude
          </Button>
          {bridge.canToggleFullscreen && (
            <Button
              variant="outline"
              onClick={() => void bridge.toggleDisplayMode()}
            >
              {bridge.displayMode === "fullscreen" ? "Compact" : "Expand"}
            </Button>
          )}
        </div>
      </header>

      <NewWorkflowModal
        open={newWorkflowOpen}
        onClose={() => setNewWorkflowOpen(false)}
        onCreate={(path, source) => {
          bridge.openNewDocument(path, source);
          setSelectedJobId(null);
          setAddingJob(false);
          setTab("graph");
          setFeedback({ text: `Drafted ${path}.`, tone: "info" });
        }}
      />

      {feedback && (
        <p
          className="d-feedback"
          data-tone={feedback.tone}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}

      {activeDoc?.externalFile && (
        <div
          className="d-feedback"
          data-tone="error"
          role="region"
          aria-label="External file change"
        >
          <div className="d-row" style={{ justifyContent: "space-between" }}>
            <span>
              This workflow changed on disk outside Daggler. Choose which
              version to keep.
            </span>
            <div className="d-row">
              <Button
                variant="outline"
                onClick={() =>
                  bridge.updateDocument((doc) => ({
                    ...doc,
                    hostFile: doc.externalFile
                      ? { etag: doc.externalFile.etag }
                      : doc.hostFile,
                    externalFile: undefined,
                  }))
                }
              >
                Keep local edits
              </Button>
              <Button
                variant="primary"
                onClick={() =>
                  bridge.updateDocument((doc) =>
                    doc.externalFile
                      ? {
                          ...doc,
                          source: doc.externalFile.source,
                          base: doc.externalFile.source,
                          diff: "",
                          revision: doc.revision + 1,
                          hostFile: { etag: doc.externalFile.etag },
                          externalFile: undefined,
                          inspection: inspectWorkflow(doc.externalFile.source),
                        }
                      : doc,
                  )
                }
              >
                Load latest file
              </Button>
            </div>
          </div>
        </div>
      )}

      {bridge.view.kind === "loading" && (
        <main className="d-panel">
          <div className="d-card" role="status">
            {bridge.view.message ?? "Connecting to Daggler…"}
          </div>
        </main>
      )}

      {bridge.view.kind === "cancelled" && (
        <main className="d-panel">
          <div className="d-card" role="status">
            <h2 style={{ margin: 0 }}>Workflow builder cancelled</h2>
            <div className="d-row">
              <Button variant="primary" onClick={bridge.openExample}>
                Open example workflow
              </Button>
              <Button
                variant="outline"
                onClick={() => setNewWorkflowOpen(true)}
              >
                New workflow
              </Button>
            </div>
          </div>
        </main>
      )}

      {bridge.view.kind === "error" && (
        <main className="d-panel">
          <div className="d-card" role="alert">
            <h2 style={{ margin: 0 }}>Could not complete request</h2>
            <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
              {bridge.view.message}
            </p>
            <div className="d-row">
              {bridge.retryLastRead && (
                <Button variant="primary" onClick={bridge.retryLastRead}>
                  Retry
                </Button>
              )}
              <Button variant="outline" onClick={bridge.openExample}>
                Open example workflow
              </Button>
            </div>
          </div>
        </main>
      )}

      {bridge.view.kind === "home" && (
        <main className="d-panel">
          <div className="d-card-grid">
            <div className="d-card">
              <h2 style={{ margin: 0 }}>Explore a workflow</h2>
              <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
                Open the built-in example, start from a template, or choose a
                local YAML file to inspect its graph, security rules, and
                simulation.
              </p>
              <div className="d-row">
                <Button variant="primary" onClick={bridge.openExample}>
                  Open example workflow
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setNewWorkflowOpen(true)}
                >
                  New workflow
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Open local YAML
                </Button>
              </div>
            </div>
            {bridge.view.githubAvailable && (
              <div className="d-card">
                <h2 style={{ margin: 0 }}>GitHub Actions</h2>
                <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
                  Browse repositories, runs, attempt logs, and commit checks.
                </p>
                <Button
                  variant="outline"
                  onClick={() => void bridge.openTool("list_repositories", {})}
                >
                  Browse GitHub
                </Button>
              </div>
            )}
          </div>
        </main>
      )}

      {bridge.view.kind === "github" && (
        <main className="d-main">
          <GitHubViewPanel
            view={bridge.view.view}
            onOpenTool={async (name, args) => {
              await bridge.openTool(name, args);
            }}
            onReadTool={bridge.readTool}
            onOpenExternal={(url) => void bridge.openExternal(url)}
            onAskClaude={(prompt) => void handleAskClaude(prompt)}
          />
        </main>
      )}

      {bridge.view.kind === "run-action" && (
        <main className="d-main">
          <RunApprovalPanel
            view={bridge.view.view}
            onConfirm={async (approvalToken) => {
              const res = await bridge.openTool("confirm_run_action", {
                approvalToken,
              });
              if (res.isError) {
                setFeedback({
                  text: "Could not start the GitHub Actions run.",
                  tone: "error",
                });
              }
            }}
            onOpenExternal={(url) => void bridge.openExternal(url)}
            onCancel={() =>
              bridge.canGoBack ? bridge.goBack() : bridge.openExample()
            }
          />
        </main>
      )}

      {bridge.view.kind === "publish" && (
        <main className="d-main">
          <PublishApprovalPanel
            view={bridge.view.view}
            onConfirm={async (approvalToken) => {
              const res = await bridge.openTool("confirm_sandbox_publish", {
                approvalToken,
              });
              if (res.isError) {
                setFeedback({
                  text: "Could not publish the workflow draft.",
                  tone: "error",
                });
              }
            }}
            onOpenExternal={(url) => void bridge.openExternal(url)}
            onCancel={() =>
              bridge.canGoBack ? bridge.goBack() : bridge.openExample()
            }
          />
        </main>
      )}

      {activeDoc && (
        <>
          <div className="d-toolbar">
            <div className="d-tabs" role="group" aria-label="Workflow view">
              {(
                [
                  ["graph", "Graph"],
                  ["blocks", "Blocks"],
                  ["yaml", "YAML"],
                  ["fields", "Fields"],
                  ["simulate", "Simulate"],
                  ["diff", "Diff"],
                  ["local", "Local run"],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  variant="tab"
                  aria-pressed={tab === id}
                  onClick={() => setTab(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div className="d-row" aria-label="Lint summary">
              {editable && tab === "graph" && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSelectedJobId(null);
                    setAddingJob(true);
                  }}
                >
                  + Add job
                </Button>
              )}
              {lint.runRemote && (
                <Button
                  variant="ghost"
                  disabled={lint.pending}
                  onClick={lint.runRemote}
                >
                  {lint.pending ? "Checking…" : "Run actionlint"}
                </Button>
              )}
              {lint.checked && (
                <Badge tone="info">
                  actionlint {lint.version ?? "checked"}
                </Badge>
              )}
              <Badge tone={counts.errors > 0 ? "failure" : "success"}>
                {counts.errors} {counts.errors === 1 ? "error" : "errors"}
              </Badge>
              <Badge tone={counts.warnings > 0 ? "warning" : "neutral"}>
                {counts.warnings}{" "}
                {counts.warnings === 1 ? "warning" : "warnings"}
              </Badge>
              {counts.info > 0 && (
                <Badge tone="info">
                  {counts.info} {counts.info === 1 ? "note" : "notes"}
                </Badge>
              )}
            </div>
          </div>

          <main className="d-main">
            {tab === "graph" && (
              <div
                className={
                  addingJob || selectedJob
                    ? "d-split"
                    : "d-split d-split-single"
                }
              >
                <WorkflowGraph
                  inspection={activeDoc.inspection}
                  evidence={evidence}
                  selectedJobId={selectedJobId}
                  theme={bridge.theme}
                  onSelect={(id) => {
                    setAddingJob(false);
                    setSelectedJobId(id);
                  }}
                  onConnect={
                    editable
                      ? (need, jobId) =>
                          void commitEdit({ type: "job.addNeed", jobId, need })
                      : undefined
                  }
                  onDisconnect={
                    editable
                      ? (need, jobId) =>
                          void commitEdit({
                            type: "job.removeNeed",
                            jobId,
                            need,
                          })
                      : undefined
                  }
                />
                {addingJob ? (
                  <AddJobPanel
                    existingJobs={activeDoc.inspection.jobs}
                    onCommit={commitEdit}
                    onClose={() => setAddingJob(false)}
                  />
                ) : selectedJob ? (
                  <JobInspectorEditor
                    job={selectedJob}
                    otherJobs={activeDoc.inspection.jobs.filter(
                      (j) => j.id !== selectedJob.id,
                    )}
                    editable={editable}
                    onCommit={commitEdit}
                    onClose={() => setSelectedJobId(null)}
                    onAskClaude={() =>
                      void handleAskClaude(
                        `Explain and review job "${selectedJob.name}" (${selectedJob.id}) in ${activeDoc.path ?? "workflow.yml"}.`,
                      )
                    }
                  />
                ) : null}
              </div>
            )}

            {tab === "blocks" && (
              <WorkflowBlocks
                jobs={activeDoc.inspection.jobs}
                selectedJobId={selectedJobId}
                onSelect={(id) => {
                  setSelectedJobId(id);
                  setAddingJob(false);
                  setTab("graph");
                }}
              />
            )}

            {tab === "yaml" && (
              <section className="d-yaml-panel" aria-label="YAML source">
                <div className="d-yaml-bar">
                  <span>
                    {localEditable
                      ? "Editable YAML with live POL001–010, AGENT001–003, and actionlint checks"
                      : isDraft
                        ? "Private draft YAML — use Fields or Graph to submit revisioned edits"
                        : "Read-only YAML snapshot"}
                  </span>
                  <Badge tone="neutral">Revision {activeDoc.revision}</Badge>
                </div>
                <div className="d-yaml-split">
                  <WorkflowYamlOutline
                    source={activeDoc.source}
                    onJump={(line) => setJumpTo({ line, nonce: Date.now() })}
                  />
                  {localEditable ? (
                    <WorkflowYamlEditor
                      source={activeDoc.source}
                      diagnostics={mergedDiagnostics}
                      readOnly={false}
                      chatEditRevision={activeDoc.chatEditRevision}
                      jumpTo={jumpTo}
                      onChange={commitSource}
                      onSelectionContext={handleSelectionContext}
                    />
                  ) : (
                    <pre className="d-source" aria-label="Workflow YAML">
                      <code>{renderHighlightedYaml(activeDoc.source)}</code>
                    </pre>
                  )}
                </div>
              </section>
            )}

            {tab === "fields" && (
              <WorkflowFields
                document={activeDoc}
                editable={editable}
                onEdit={commitEdit}
              />
            )}

            {tab === "simulate" && (
              <section className="d-panel" aria-label="Event simulation">
                <div className="d-card">
                  <h2 style={{ margin: 0 }}>Simulate workflow trigger</h2>
                  <div className="d-row">
                    <label className="d-field" style={{ minWidth: 160 }}>
                      Event
                      <select
                        value={simEvent}
                        onChange={(e) =>
                          setSimEvent(
                            e.currentTarget.value as
                              "push" | "pull_request" | "workflow_dispatch",
                          )
                        }
                      >
                        <option value="push">push</option>
                        <option value="pull_request">pull_request</option>
                        <option value="workflow_dispatch">
                          workflow_dispatch
                        </option>
                      </select>
                    </label>
                    <label className="d-field" style={{ minWidth: 160 }}>
                      Branch
                      <input
                        value={simBranch}
                        onChange={(e) => setSimBranch(e.currentTarget.value)}
                      />
                    </label>
                  </div>
                  {simulation && (
                    <>
                      <div className="d-row">
                        <Badge
                          tone={
                            simulation.trigger.state === "matched"
                              ? "success"
                              : "warning"
                          }
                        >
                          {simulation.trigger.state === "matched"
                            ? "Triggered"
                            : simulation.trigger.state === "excluded"
                              ? "Not triggered"
                              : "Uncertain"}
                        </Badge>
                        <span>{simulation.trigger.reason}</span>
                      </div>
                      <ul className="d-list">
                        {simulation.stages.flat().map((job) => (
                          <li key={job.id}>
                            <div>
                              <strong>{job.name}</strong>{" "}
                              <code className="d-mono" style={{ fontSize: 12 }}>
                                {job.id}
                              </code>
                            </div>
                            <Badge
                              tone={
                                job.state === "eligible"
                                  ? "success"
                                  : job.state === "skipped"
                                    ? "neutral"
                                    : "warning"
                              }
                            >
                              {job.state}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              </section>
            )}

            {tab === "diff" && (
              <section className="d-panel" aria-label="Workflow diff">
                {activeDoc.sourceKind === "draft" && (
                  <div className="d-row">
                    {!activeDoc.accepted && (
                      <>
                        <Button
                          variant="primary"
                          onClick={() =>
                            void bridge.openTool("review_workflow_draft", {
                              draftId: activeDoc.documentId,
                              expectedRevision: activeDoc.revision,
                              decision: "accept",
                            })
                          }
                        >
                          Accept draft
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() =>
                            void bridge.openTool("review_workflow_draft", {
                              draftId: activeDoc.documentId,
                              expectedRevision: activeDoc.revision,
                              decision: "discard",
                            })
                          }
                        >
                          Discard draft
                        </Button>
                      </>
                    )}
                    {activeDoc.accepted && activeDoc.revision > 0 && (
                      <Button
                        variant="outline"
                        onClick={() =>
                          void bridge.openTool("prepare_sandbox_publish", {
                            draftId: activeDoc.documentId,
                            expectedRevision: activeDoc.revision,
                          })
                        }
                      >
                        Prepare publish
                      </Button>
                    )}
                  </div>
                )}
                {diffLines.length > 0 ? (
                  <pre className="d-source" aria-label="Unified workflow diff">
                    {diffLines.map((line, i) => (
                      <span
                        key={i}
                        className="d-diff-line"
                        data-change={
                          line.startsWith("+") && !line.startsWith("+++")
                            ? "added"
                            : line.startsWith("-") && !line.startsWith("---")
                              ? "removed"
                              : undefined
                        }
                      >
                        {line}
                      </span>
                    ))}
                  </pre>
                ) : (
                  <p className="d-empty">No source changes yet.</p>
                )}
              </section>
            )}

            {tab === "local" && (
              <LocalRunPanel
                document={activeDoc}
                enabled={Boolean(bridge.environment?.localRun)}
                readTool={bridge.readTool}
              />
            )}
          </main>

          <details
            className="d-diagnostics"
            aria-label="Diagnostics"
            open={mergedDiagnostics.length > 0 && tab === "yaml"}
          >
            <summary>
              Diagnostics ({mergedDiagnostics.length})
              <span
                style={{
                  marginInlineStart: "auto",
                  fontWeight: 400,
                  color: "var(--d-text-muted)",
                }}
              >
                Static analysis · POL001–010 · AGENT001–003
                {lint.message ? ` · ${lint.message}` : ""}
              </span>
            </summary>
            {mergedDiagnostics.length === 0 ? (
              <p style={{ padding: "0 16px 12px", margin: 0 }}>
                No static issues detected.
              </p>
            ) : (
              <ul className="d-diagnostics-list">
                {mergedDiagnostics.map((d, i) => (
                  <li
                    key={`${d.code}-${d.line ?? 0}-${i}`}
                    className="d-diag-row"
                  >
                    <div>
                      <Badge
                        tone={
                          d.severity === "error"
                            ? "failure"
                            : d.severity === "warning"
                              ? "warning"
                              : "info"
                        }
                      >
                        {d.code}
                      </Badge>{" "}
                      <span>{d.message}</span>
                      {d.line && (
                        <span
                          style={{
                            marginInlineStart: 6,
                            fontSize: 11.5,
                            color: "var(--d-text-soft)",
                          }}
                        >
                          line {d.line}
                          {d.column ? `:${d.column}` : ""}
                        </span>
                      )}
                    </div>
                    <div className="d-row">
                      {d.line && (
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setTab("yaml");
                            setJumpTo({
                              line: d.line!,
                              column: d.column,
                              nonce: Date.now(),
                            });
                          }}
                        >
                          Go to line
                        </Button>
                      )}
                      {editable && d.repair && (
                        <Button
                          variant="outline"
                          onClick={() => void commitEdit(d.repair!)}
                        >
                          Apply fix
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </>
      )}
    </div>
  );
}
