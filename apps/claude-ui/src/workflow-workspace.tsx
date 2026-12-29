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
import { LocalRunPanel } from "./local-run";
import { Badge, Button, DagglerIcon } from "./ui/primitives";
import type { ClaudeHostBridge } from "./use-claude-app";
import { WorkflowBlocks } from "./workflow-blocks";
import { WorkflowFields } from "./workflow-fields";
import { WorkflowGraph } from "./workflow-graph";
import { WorkflowYamlEditor } from "./workflow-yaml-editor";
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
  const editable =
    activeDoc !== undefined &&
    activeDoc.sourceKind !== "draft" &&
    !activeDoc.githubSnapshot &&
    !activeDoc.fileOrigin;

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
    (command: WorkflowEditCommand): string | undefined => {
      if (!activeDoc) return "No workflow open.";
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
    [activeDoc, commitSource],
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

  const counts = activeDoc
    ? summarizeDiagnostics(activeDoc.inspection.diagnostics)
    : { errors: 0, warnings: 0, info: 0 };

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

  return (
    <div className="d-shell" data-display-mode={bridge.displayMode}>
      <header className="d-header">
        <div className="d-identity">
          <div className="d-logo">
            <DagglerIcon />
          </div>
          <div style={{ minWidth: 0 }}>
            <h1>{fileName}</h1>
            <p>
              {activeDoc
                ? `${activeDoc.path ?? "Workflow"} · ${
                    activeDoc.sourceKind === "draft"
                      ? `Draft rev ${activeDoc.revision}`
                      : activeDoc.sourceKind === "example"
                        ? "Example workflow"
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

      {feedback && (
        <p
          className="d-feedback"
          data-tone={feedback.tone}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}

      {bridge.view.kind === "loading" && (
        <main className="d-panel">
          <div className="d-card" role="status">
            {bridge.view.message ?? "Connecting to Daggler…"}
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
                Open the built-in example or choose a local YAML file to inspect
                its graph, security rules, and simulation.
              </p>
              <div className="d-row">
                <Button variant="primary" onClick={bridge.openExample}>
                  Open example workflow
                </Button>
                <Button
                  variant="outline"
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
                  onClick={() =>
                    void bridge
                      .callTool("list_repositories", {})
                      .then((res) => {
                        if (res.isError)
                          setFeedback({
                            text: "Could not list repositories.",
                            tone: "error",
                          });
                      })
                  }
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
            onCallTool={async (name, args) => {
              await bridge.callTool(name, args);
            }}
            onOpenExternal={(url) => void bridge.openExternal(url)}
            onAskClaude={(prompt) => void handleAskClaude(prompt)}
          />
        </main>
      )}

      {bridge.view.kind === "run-action" && (
        <main className="d-main">
          <RunApprovalPanel
            preview={bridge.view.preview}
            onConfirm={async () => {
              if (bridge.view.kind !== "run-action") return;
              const res = await bridge.callTool("confirm_run_action", {
                approvalId: bridge.view.preview.approvalId,
              });
              if (res.isError) {
                setFeedback({
                  text: "Could not start the GitHub Actions run.",
                  tone: "error",
                });
              }
            }}
            onCancel={bridge.openExample}
          />
        </main>
      )}

      {bridge.view.kind === "publish" && (
        <main className="d-main">
          <PublishApprovalPanel
            preview={bridge.view.preview}
            onConfirm={async () => {
              if (bridge.view.kind !== "publish") return;
              const res = await bridge.callTool("confirm_sandbox_publish", {
                approvalId: bridge.view.preview.approvalId,
              });
              if (res.isError) {
                setFeedback({
                  text: "Could not publish the workflow draft.",
                  tone: "error",
                });
              }
            }}
            onCancel={bridge.openExample}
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
                className={selectedJob ? "d-split" : "d-split d-split-single"}
              >
                <WorkflowGraph
                  inspection={activeDoc.inspection}
                  selectedJobId={selectedJobId}
                  theme={bridge.theme}
                  onSelect={setSelectedJobId}
                  onConnect={
                    editable
                      ? (need, jobId) =>
                          commitEdit({ type: "job.addNeed", jobId, need })
                      : undefined
                  }
                  onDisconnect={
                    editable
                      ? (need, jobId) =>
                          commitEdit({ type: "job.removeNeed", jobId, need })
                      : undefined
                  }
                />
                {selectedJob && (
                  <aside className="d-inspector" aria-label="Job details">
                    <div
                      className="d-row"
                      style={{ justifyContent: "space-between" }}
                    >
                      <h2>{selectedJob.name}</h2>
                      <Button
                        variant="ghost"
                        aria-label="Close job details"
                        onClick={() => setSelectedJobId(null)}
                      >
                        Close
                      </Button>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
                      ID: <code className="d-mono">{selectedJob.id}</code>
                      {" · "}
                      {selectedJob.uses
                        ? `Uses ${selectedJob.uses}`
                        : (selectedJob.runsOn ?? "Runner unspecified")}
                    </div>
                    <div>
                      <strong style={{ fontSize: 12 }}>Steps</strong>
                      <ol style={{ margin: "6px 0 0", paddingInlineStart: 20 }}>
                        {selectedJob.steps.map((step, i) => (
                          <li key={i} style={{ paddingBlock: 2 }}>
                            {step.name}{" "}
                            <code
                              className="d-mono"
                              style={{
                                fontSize: 11,
                                color: "var(--d-text-soft)",
                              }}
                            >
                              {step.kind}
                            </code>
                          </li>
                        ))}
                      </ol>
                    </div>
                    <Button
                      variant="soft"
                      onClick={() =>
                        void handleAskClaude(
                          `Explain and review job "${selectedJob.name}" (${selectedJob.id}) in ${activeDoc.path ?? "workflow.yml"}.`,
                        )
                      }
                    >
                      Ask Claude about job
                    </Button>
                  </aside>
                )}
              </div>
            )}

            {tab === "blocks" && (
              <WorkflowBlocks
                jobs={activeDoc.inspection.jobs}
                selectedJobId={selectedJobId}
                onSelect={(id) => {
                  setSelectedJobId(id);
                  setTab("graph");
                }}
              />
            )}

            {tab === "yaml" && (
              <section className="d-yaml-panel" aria-label="YAML source">
                <div className="d-yaml-bar">
                  <span>
                    {editable
                      ? "Editable YAML with live POL001–010 and AGENT001–003 checks"
                      : "Read-only YAML snapshot"}
                  </span>
                  <Badge tone="neutral">Revision {activeDoc.revision}</Badge>
                </div>
                {editable ? (
                  <WorkflowYamlEditor
                    source={activeDoc.source}
                    diagnostics={activeDoc.inspection.diagnostics}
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
                              | "push"
                              | "pull_request"
                              | "workflow_dispatch",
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
                {activeDoc.sourceKind === "draft" && !activeDoc.accepted && (
                  <div className="d-row">
                    <Button
                      variant="primary"
                      onClick={() =>
                        void bridge.callTool("review_workflow_draft", {
                          draftId: activeDoc.documentId,
                          revision: activeDoc.revision,
                          decision: "accept",
                        })
                      }
                    >
                      Accept draft
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() =>
                        void bridge.callTool("review_workflow_draft", {
                          draftId: activeDoc.documentId,
                          revision: activeDoc.revision,
                          decision: "discard",
                        })
                      }
                    >
                      Discard draft
                    </Button>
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
                callTool={bridge.callTool}
              />
            )}
          </main>

          <details
            className="d-diagnostics"
            aria-label="Diagnostics"
            open={activeDoc.inspection.diagnostics.length > 0 && tab === "yaml"}
          >
            <summary>
              Diagnostics ({activeDoc.inspection.diagnostics.length})
              <span
                style={{
                  marginInlineStart: "auto",
                  fontWeight: 400,
                  color: "var(--d-text-muted)",
                }}
              >
                Static analysis · POL001–010 · AGENT001–003
              </span>
            </summary>
            {activeDoc.inspection.diagnostics.length === 0 ? (
              <p style={{ padding: "0 16px 12px", margin: 0 }}>
                No static issues detected.
              </p>
            ) : (
              <ul className="d-diagnostics-list">
                {activeDoc.inspection.diagnostics.map((d, i) => (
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
                          onClick={() => commitEdit(d.repair!)}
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
