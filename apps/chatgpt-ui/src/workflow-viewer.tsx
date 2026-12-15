import { type GitHubView } from "@daggler/ci-contracts";
import {
  BLANK_WORKFLOW,
  createWorkflowDiff,
  readFieldValues,
  readWorkflowStep,
  valueAtPath,
  workflowSelectedJobSourceRanges,
  type WorkflowDiagnostic,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ArrowDownSm,
  ArrowLeftSm,
  ArrowUpSm,
  Branch,
  Code,
  DotsVertical,
  File as FileIcon,
  FolderOpen,
  Trash,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AskChatGPTAction,
  type AskChatGPT,
  contextualPrompt,
  draftChatContext,
  failureRepairTarget,
  localWorkflowRepairPrompt,
  selectedJobPrompt,
  selectedStepPrompt,
  workflowContextLabel,
  workflowDiagnosticContext,
  workflowSelectionText,
  workflowYamlSelectionContext,
} from "./chat-follow-up";
import { GitHubViewer } from "./github-viewer";
import { PublishApproval } from "./publish-approval";
import { InlineCard } from "./inline-card";
import { RunApproval } from "./run-approval";
import { useWorkflowHost } from "./use-workflow-host";
import {
  RepositoryWorkspaceSelectors,
  type RepositoryWorkspaceContext,
} from "./repository-workspace-selectors";
import { useSnapshotRun } from "./use-snapshot-run";
import { LocalWorkspaceSelectors } from "./local-workspace-selectors";
import { RunDestinations } from "./run-destinations";
import { SandboxDispatchControl } from "./sandbox-controls";
import { LocalRun, type LocalRunActions } from "./local-run";
import { NewWorkflow, AddStepBlock } from "./workflow-authoring";
import { LintStatus, WorkflowSimulation } from "./workflow-checks";
import { WorkflowYamlWorkspace } from "./workflow-yaml-workspace";
import { WorkflowFields } from "./workflow-fields";
import { ComposerSpaceHint } from "./composer-layout";
import { AddJob, EditJob, EditStep } from "./workflow-controls";
import { WorkflowDiagnostics, WorkflowDiff } from "./workflow-diagnostics";
import {
  isRepositorySnapshot,
  type DraftDecision,
  type WorkflowDocument,
} from "./workflow-document";
import {
  JOB_DRAG_TYPE,
  WorkflowGraph,
  type JobPlacement,
} from "./workflow-graph";
import { WorkflowSource } from "./workflow-source";
import { useStepOrder } from "./workflow-step-order";
import {
  useWorkflowLint,
  type WorkflowEnvironment,
  type WorkflowTool,
} from "./workflow-lint";
import {
  WorkflowYamlEditor,
  type YamlEditorActions,
} from "./workflow-yaml-editor";
import type { SourceAnchor, YamlTextSelection } from "./workflow-source-anchor";
import {
  FixtureBranchPicker,
  FixtureFilePicker,
  FixtureRepositoryPicker,
} from "./workspace-fixture-selectors";
import { defaultFixture } from "./workspace-fixtures";
import { WorkspaceJobSelectors } from "./workspace-job-selectors";
import { projectJobEvidence } from "./workflow-graph-evidence";

type View =
  "graph" | "fields" | "source" | "diff" | "simulate" | "local" | "cloud";
type StepDirection = "up" | "down";

type ExactRun = Extract<GitHubView, { kind: "github-run" }>;
type DocumentViewProps = {
  execution?: ExactRun;
  onReviewExecution?: () => void;
  onReviewJob?: (jobId: number) => void;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
  environment?: WorkflowEnvironment;
  callWorkflowTool: WorkflowTool;
  document: WorkflowDocument;
  theme: "dark" | "light";
  shareSelection: (text?: string, title?: string, description?: string) => void;
  onEdit: (command: WorkflowEditCommand) => Promise<string | undefined>;
  onEditYaml: (source: string) => void;
  onSave: () => Promise<string>;
  onResolveFile: (choice: "buffer" | "file") => void;
  onCreateFile: () => Promise<string>;
  onDraftStepDirty: (dirty: boolean) => void;
  newerDraftStepRevision?: number;
  onExport?: () => Promise<string>;
  onAsk?: AskChatGPT;
  onReview: (
    decision: DraftDecision,
  ) => Promise<{ message: string; stale?: boolean }>;
  refreshDraft: (
    onCurrent?: (revision: number) => void,
  ) => Promise<string | undefined>;
};

function WorkflowContent({
  document,
  execution,
  onReviewExecution,
  onReviewJob,
  openTool,
  theme,
  shareSelection,
  environment,
  callWorkflowTool,
  onEdit,
  onEditYaml,
  onSave,
  onResolveFile,
  onCreateFile,
  onDraftStepDirty,
  newerDraftStepRevision,
  onExport,
  onAsk,
  onReview,
  refreshDraft,
}: DocumentViewProps) {
  const [view, setView] = useState<View>(document.initialView ?? "graph");
  const [addingJob, setAddingJob] = useState<{
    placeholder?: boolean;
    prerequisite?: string;
    insertBefore?: string;
    position?: JobPlacement["position"];
    revision: number;
  } | null>(null);
  const addOrigin = useRef<HTMLElement | null>(null);
  function beginAdd(options: NonNullable<typeof addingJob>) {
    const origin = window.document.activeElement;
    addOrigin.current =
      origin instanceof HTMLElement && origin !== window.document.body
        ? origin
        : null;
    if (options.placeholder) setSelectedJobId(null);
    setAddingJob(options);
  }
  const [placement, setPlacement] = useState<JobPlacement | null>(null);
  const [movingStep, setMovingStep] = useState(false);
  const stepsList = useRef<HTMLOListElement>(null);
  const moveFocus = useRef<{
    jobId: string;
    index: number;
    direction?: StepDirection;
    trigger: HTMLButtonElement;
  } | null>(null);
  const [editingStep, setEditingStep] = useState<number | null>(null);
  const [stepDraftDirty, setStepDraftDirty] = useState(false);
  const [editingJob, setEditingJob] = useState(false);
  const [removalRevision, setRemovalRevision] = useState<number | null>(null);
  const reviewRemoval = removalRevision === document.revision;
  const [removingJob, setRemovingJob] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const [sourceTarget, setSourceTarget] = useState<{
    revision: number;
    anchor: SourceAnchor;
    diagnostic?: WorkflowDiagnostic;
  }>();
  const currentSourceTarget =
    sourceTarget?.revision === document.revision ? sourceTarget : undefined;
  const anchor = currentSourceTarget?.anchor ?? null;
  const yamlActions = useRef<YamlEditorActions>(null);
  const [yamlSelection, setYamlSelection] = useState<YamlTextSelection | null>(
    null,
  );
  const [reviewing, setReviewing] = useState(false);
  const [staleRevision, setStaleRevision] = useState<number | null>(null);
  const [discardRevision, setDiscardRevision] = useState<number | null>(null);
  const staleReview = staleRevision === document.revision;
  const confirmDiscard = discardRevision === document.revision;
  const discardButton = useRef<HTMLButtonElement>(null);
  const jobHeading = useRef<HTMLHeadingElement>(null);
  const focusJob = useRef<string | null>(null);
  const graphJobPicker = useRef<HTMLSelectElement | null>(null);
  const addJobButton = useRef<HTMLButtonElement>(null);
  const [lintOpen, setLintOpen] = useState(false);
  const localRunner = useRef<LocalRunActions>(null);
  const [simulated, setSimulated] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const { kind, jobs } = document.inspection;
  const blankDraft =
    document.source === BLANK_WORKFLOW &&
    (document.sourceKind === "draft" || document.newFile);
  const lint = useWorkflowLint(
    document,
    environment,
    callWorkflowTool,
    kind !== "unsupported",
  );
  const diagnostics = lint.report?.result
    ? [...document.inspection.diagnostics, ...lint.report.result.diagnostics]
    : document.inspection.diagnostics;
  const localRepairPrompt =
    onAsk && diagnostics.some(({ severity }) => severity === "error")
      ? localWorkflowRepairPrompt(document)
      : undefined;
  const diagnosed = lint.report?.result
    ? { ...document, inspection: { ...document.inspection, diagnostics } }
    : document;
  const selectedJob = jobs.find(({ id }) => id === selectedJobId);
  const selectorEvidence = useMemo(
    () =>
      projectJobEvidence(
        document.source,
        diagnosed.inspection,
        execution,
        Boolean(document.githubSnapshot),
      ),
    [document.source, diagnosed.inspection, execution, document.githubSnapshot],
  );
  const jobPrompt = onAsk
    ? selectedJobPrompt(document, selectedJob?.id ?? null)
    : undefined;
  const selectedSource = useMemo(
    () =>
      view === "graph" && selectedJobId
        ? workflowSelectedJobSourceRanges(document.source, selectedJobId)
        : undefined,
    [document.source, selectedJobId, view],
  );
  function openSourceAt(anchor: SourceAnchor, diagnostic?: WorkflowDiagnostic) {
    setLintOpen(false);
    setSourceTarget({ revision: document.revision, anchor, diagnostic });
    setView("source");
  }
  function openDiagnostic(diagnostic: WorkflowDiagnostic) {
    const { line, column } = diagnostic;
    if (line !== undefined) openSourceAt({ line, column }, diagnostic);
  }
  const showActionSteps =
    view === "graph" && selectedJob?.steps.some(({ kind }) => kind === "uses");
  const actionFields = useMemo(
    () => (showActionSteps ? readFieldValues(document.source) : undefined),
    [document.source, showActionSteps],
  );
  const runnableSteps =
    selectedJob?.steps.filter(({ kind }) => kind !== "unknown").length ?? 0;
  const snapshot =
    isRepositorySnapshot(document) || Boolean(document.localOrigin?.ref);
  const yamlEditable = document.sourceKind !== "draft" && !snapshot;
  const canCopyYaml =
    document.newFile ||
    document.sourceKind === "draft" ||
    (!document.hostFile && Boolean(document.diff));
  const editable =
    blankDraft ||
    (kind === "workflow" &&
      !snapshot &&
      !document.inspection.diagnostics.some(
        ({ severity }) => severity === "error",
      ));
  const stepOrder = useStepOrder(
    {
      documentId: document.documentId,
      revision: document.revision,
      jobId: selectedJobId,
    },
    editable &&
      view === "graph" &&
      !addingJob &&
      !movingStep &&
      editingStep === null &&
      (selectedJob?.steps.length ?? 0) > 1,
    async (jobId, from, to) =>
      updateSteps({ type: "step.move", jobId, from, to }, from, to),
  );
  const localPath =
    document.path && /^[A-Za-z0-9_.-]+\.ya?ml$/.test(document.path)
      ? ".github/workflows/" + document.path
      : document.path;
  const localFile =
    environment?.transport === "stdio" &&
    environment.localRun &&
    document.sourceKind === "provided" &&
    !blankDraft &&
    !snapshot &&
    localPath &&
    localPath.length <= 255 &&
    /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(localPath)
      ? localPath
      : null;
  const dispatch =
    document.sourceKind === "provided"
      ? (document.dispatch ??
        (execution?.sandboxControls?.dispatch?.ref === execution?.run.branch
          ? execution?.sandboxControls?.dispatch
          : undefined))
      : undefined;
  const cloudOrigin = document.githubSnapshot?.origin ?? document.fileOrigin;
  const prerequisites = document.inspection.edges
    .filter((edge) => edge.target === selectedJobId)
    .map((edge) => edge.source);

  const dependents = document.inspection.edges
    .filter((edge) => edge.source === selectedJobId)
    .map((edge) => edge.target);

  const contextJob =
    (view === "graph" || view === "fields") && !addingJob
      ? (selectedJob?.id ?? null)
      : null;
  const diagnosticContext =
    view === "source" || lintOpen
      ? workflowDiagnosticContext(
          diagnosed,
          anchor,
          currentSourceTarget?.diagnostic,
        )
      : undefined;
  const highlighted =
    view === "source" && yamlSelection
      ? workflowYamlSelectionContext(diagnosed, yamlSelection)
      : undefined;
  const dirtyDraftContext = stepDraftDirty
    ? draftChatContext(document)
    : undefined;
  const selection = highlighted ?? diagnosticContext;
  const jobText = workflowSelectionText(document, contextJob);
  const attachment = dirtyDraftContext
    ? dirtyDraftContext +
      " An unfinished step edit is visible. Ask to save or discard it before making changes in chat."
    : (selection?.text ?? jobText ?? draftChatContext(document));
  const focus = dirtyDraftContext
    ? "Unsaved step"
    : (selection?.focus ??
      (jobText && contextJob ? contextJob : `r${document.revision}`));
  const label = workflowContextLabel(document, focus);
  const description =
    !dirtyDraftContext && selection
      ? `${selection.detail} · ${label.description}`
      : label.description;
  useEffect(() => {
    shareSelection(attachment, label.title, description);
  }, [attachment, label.title, description, shareSelection]);
  useEffect(() => () => shareSelection(), [shareSelection]);

  useLayoutEffect(() => {
    if (
      focusJob.current &&
      focusJob.current === selectedJob?.id &&
      jobHeading.current &&
      view === "graph"
    ) {
      focusJob.current = null;
      jobHeading.current.focus();
    }
  }, [selectedJob?.id, addingJob, view]);

  useLayoutEffect(() => {
    const target = moveFocus.current;
    if (movingStep || !target) return;
    moveFocus.current = null;
    if (view !== "graph" || selectedJobId !== target.jobId) return;
    const { activeElement, body } = target.trigger.ownerDocument;
    if (activeElement !== target.trigger && activeElement !== body) return;
    const row = stepsList.current?.children[target.index];
    const button =
      (target.direction &&
        row?.querySelector<HTMLButtonElement>(
          `button[data-step-move="${target.direction}"]:enabled`,
        )) ||
      row?.querySelector<HTMLButtonElement>(
        target.direction
          ? "button[data-step-move]:enabled"
          : "button[data-step-remove]:enabled, button[data-step-edit]:enabled",
      );
    (button || jobHeading.current)?.focus({ preventScroll: true });
  }, [movingStep, document.revision, selectedJobId, view]);

  function select(id: string | null, picker?: HTMLSelectElement) {
    graphJobPicker.current = picker ?? null;
    setSelectedJobId(id);
    setAddingJob(null);
    setEditingJob(false);
    setRemovalRevision(null);
    setEditingStep(null);
  }

  async function commit(command: WorkflowEditCommand) {
    if (
      command.type === "job.add" &&
      addingJob &&
      addingJob.revision !== document.revision
    ) {
      setFeedback(
        "This workflow changed. Reopen Add job to review its current dependencies.",
      );
      return false;
    }
    const failure = await onEdit(command);
    setFeedback(failure);
    if (!failure && command.type === "job.add") {
      focusJob.current = command.jobId;
      if (addingJob?.position)
        setPlacement({ jobId: command.jobId, position: addingJob.position });
      select(command.jobId);
    }
    return !failure;
  }

  async function updateSteps(
    command: Extract<
      WorkflowEditCommand,
      { type: "step.move" | "step.remove" }
    >,
    from: number,
    to: number,
    trigger?: HTMLButtonElement,
    direction?: StepDirection,
  ) {
    if (movingStep || editingStep !== null) return;
    setMovingStep(true);
    try {
      const applied = await commit(command);
      if (trigger) {
        moveFocus.current = {
          jobId: command.jobId,
          index: applied ? to : from,
          direction,
          trigger,
        };
      }
    } finally {
      setMovingStep(false);
    }
  }

  function moveStep(
    jobId: string,
    from: number,
    direction: StepDirection,
    trigger: HTMLButtonElement,
  ) {
    const to = from + (direction === "up" ? -1 : 1);
    return updateSteps(
      { type: "step.move", jobId, from, to },
      from,
      to,
      trigger,
      direction,
    );
  }

  async function removeJob(id: string) {
    if (removingJob) return;
    setRemovingJob(true);
    try {
      if (await commit({ type: "job.remove", jobId: id })) {
        select(null);
        setView("diff");
      }
    } finally {
      setRemovingJob(false);
    }
  }

  async function refreshReview() {
    const failure = await refreshDraft((revision) =>
      setAddingJob((form) => (form ? { ...form, revision } : null)),
    );
    setFeedback(failure);
    if (!failure) setStaleRevision(null);
  }

  async function review(decision: DraftDecision) {
    if (reviewing) return;
    setReviewing(true);
    try {
      const result = await onReview(decision);
      if (result.stale) setStaleRevision(document.revision);
      setFeedback(result.message);
      setDiscardRevision(null);
    } finally {
      setReviewing(false);
    }
  }

  const diagnosticAction = onAsk &&
    diagnosticContext &&
    !highlighted &&
    !localRepairPrompt && (
      <AskChatGPTAction
        key={diagnosticContext.prompt}
        label="Ask about diagnostics"
        prompt={diagnosticContext.prompt}
        onAsk={onAsk}
      />
    );
  const firstActionlintIssue = lint.report?.result?.diagnostics.find(
    ({ line }) => line !== undefined,
  );
  const actionlintCount = lint.report?.result?.diagnostics.length;
  const diagnosticPanel = diagnostics.length > 0 && (
    <WorkflowDiagnostics
      document={diagnosed}
      reveal
      lintPending={lint.pending}
      onSelectDiagnostic={openDiagnostic}
      apply={async (repair) => {
        if (snapshot) return;
        if (document.revision !== repair.revision) {
          setFeedback("The workflow changed. Open the fix again.");
          return;
        }
        if (view === "source" && yamlEditable && yamlActions.current) {
          yamlActions.current.applyRepair(repair);
          setLintOpen(false);
        } else if (await commit(repair.command)) {
          setLintOpen(false);
          setView("diff");
        }
      }}
    />
  );

  return (
    <>
      <div
        className="viewer-toolbar"
        data-blank-layout={blankDraft || undefined}
      >
        {blankDraft && view === "graph" && <ComposerSpaceHint />}
        <div className="workspace-view-controls">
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
            {kind === "workflow" && (
              <Button
                color="secondary"
                variant={view === "fields" ? "soft" : "ghost"}
                size="sm"
                aria-pressed={view === "fields"}
                onClick={() => setView("fields")}
              >
                Fields
              </Button>
            )}
            <Button
              color="secondary"
              variant={view === "source" ? "soft" : "ghost"}
              size="sm"
              aria-pressed={view === "source"}
              onClick={() => {
                setSourceTarget(undefined);
                setView("source");
              }}
            >
              <Code aria-hidden="true" /> YAML
            </Button>
            {(document.diff || view === "diff") && (
              <Button
                color="secondary"
                variant={view === "diff" ? "soft" : "ghost"}
                size="sm"
                aria-pressed={view === "diff"}
                onClick={() => setView("diff")}
              >
                Diff
              </Button>
            )}
          </div>
          <LintStatus
            document={diagnosed}
            actionlintChecked={actionlintCount !== undefined}
            pending={lint.pending}
            open={lintOpen}
            setOpen={setLintOpen}
          >
            {environment && (
              <section className="lint-engine" aria-label="actionlint">
                <div>
                  <strong>
                    actionlint
                    {environment.actionlint.version
                      ? " " + environment.actionlint.version
                      : ""}
                  </strong>
                  <p role="status">
                    {lint.pending
                      ? "Checking this revision…"
                      : (lint.report?.message ??
                        (actionlintCount !== undefined
                          ? "Checked revision " +
                            document.revision +
                            " · " +
                            actionlintCount +
                            (actionlintCount === 1 ? " finding" : " findings")
                          : environment.actionlint.available
                            ? environment.transport === "http"
                              ? "Check this YAML on the connected server."
                              : "Check this YAML locally."
                            : environment.transport === "stdio"
                              ? "Install with mise install actionlint@1.7.12."
                              : "Unavailable on this server."))}
                  </p>
                </div>
                {lint.runRemote && (
                  <Button
                    size="sm"
                    color="secondary"
                    variant="outline"
                    disabled={lint.pending}
                    onClick={lint.runRemote}
                  >
                    Run actionlint
                  </Button>
                )}
                {firstActionlintIssue && (
                  <Button
                    size="sm"
                    color="secondary"
                    variant="outline"
                    onClick={() => openDiagnostic(firstActionlintIssue)}
                  >
                    Go to first actionlint issue
                  </Button>
                )}
              </section>
            )}
            {diagnosticPanel}
            {lintOpen && diagnosticAction}
          </LintStatus>
        </div>
        <div
          className="workflow-commands"
          role="group"
          aria-label="Workflow actions"
        >
          {localRepairPrompt && onAsk && (
            <AskChatGPTAction
              key={localRepairPrompt}
              label="Fix and save with GPT"
              prompt={localRepairPrompt}
              onAsk={onAsk}
              sendImmediately
            />
          )}
          {document.sourceKind === "draft" && view !== "diff" && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={() => void refreshReview()}
            >
              Refresh revision
            </Button>
          )}
          {view === "diff" &&
            document.diff &&
            document.hostFile &&
            !document.externalFile && (
              <Button
                color="primary"
                size="sm"
                onClick={() => void onSave().then(setFeedback)}
              >
                Save file
              </Button>
            )}
          {document.newFile &&
            !blankDraft &&
            environment?.transport === "stdio" &&
            environment.localRun && (
              <Button
                color="primary"
                size="sm"
                onClick={() => void onCreateFile().then(setFeedback)}
              >
                Create file
              </Button>
            )}
          {editable && view === "graph" && (
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              ref={addJobButton}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(JOB_DRAG_TYPE, "job");
                event.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() =>
                beginAdd({ revision: document.revision, placeholder: true })
              }
            >
              Add job
            </Button>
          )}
          {onAsk && highlighted && (
            <AskChatGPTAction
              key={highlighted.prompt}
              label="Ask about selection"
              prompt={highlighted.prompt}
              onAsk={onAsk}
              preserveSelection
            />
          )}
          {!lintOpen && diagnosticAction}
          <WorkspaceJobSelectors
            jobs={jobs}
            evidence={selectorEvidence}
            scope={
              document.githubSnapshot?.origin ??
              document.origin ??
              document.fileOrigin
            }
            run={execution?.run}
            readTool={callWorkflowTool}
            openTool={openTool}
            reviewRun={
              execution?.sandboxControls?.rerun &&
              execution.run.status === "completed"
                ? onReviewExecution
                : undefined
            }
            reviewJob={onReviewJob}
          />
          <RunDestinations
            local={Boolean(localFile)}
            localDraft={Boolean(document.newFile)}
            cloud={Boolean(dispatch && cloudOrigin)}
            select={(destination) => {
              if (destination === "simulate") setSimulated(true);
              if (destination === "local") localRunner.current?.review();
              setView(destination);
            }}
          />
        </div>
      </div>

      {feedback && (
        <p className="edit-feedback" role="alert">
          {feedback}
        </p>
      )}
      {document.externalFile && (view === "diff" || view === "source") && (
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
              onClick={() => {
                onResolveFile("buffer");
                setView("diff");
                setFeedback("Review your changes against the latest file.");
              }}
            >
              Keep my buffer
            </Button>
            <Button
              size="sm"
              color="secondary"
              variant="ghost"
              onClick={() => {
                onResolveFile("file");
                setView("source");
                setFeedback("Loaded the latest file.");
              }}
            >
              Use latest file
            </Button>
          </div>
        </section>
      )}
      {view === "cloud" && dispatch && cloudOrigin && (
        <section className="workflow-check" aria-label="Cloud run">
          <h2>Run on GitHub</h2>
          <p>
            {cloudOrigin.owner}/{cloudOrigin.repo} · {dispatch.ref} ·{" "}
            {cloudOrigin.headSha.slice(0, 8)}
          </p>
          <SandboxDispatchControl
            initialOpen
            dispatch={dispatch}
            prepare={(inputs) =>
              void openTool("prepare_run_action", {
                owner: cloudOrigin.owner,
                repo: cloudOrigin.repo,
                action: "dispatch",
                workflowId: dispatch.workflowId,
                ref: dispatch.ref,
                ...(document.fileOrigin && {
                  sourcePath: document.fileOrigin.path,
                }),
                inputs,
              })
            }
          />
        </section>
      )}
      {localFile && (
        <div hidden={view !== "local"}>
          <LocalRun
            ref={localRunner}
            path={localFile}
            source={document.source}
            draft={Boolean(document.newFile)}
            callTool={callWorkflowTool}
          />
        </div>
      )}
      {simulated && (
        <div hidden={view !== "simulate"}>
          <WorkflowSimulation
            active={view === "simulate"}
            document={document}
            onValidate={() => setLintOpen(true)}
            onJob={(id) => {
              focusJob.current = id;
              select(id);
              setView("graph");
            }}
          />
        </div>
      )}
      {view === "fields" && (
        <WorkflowFields
          document={document}
          jobId={selectedJobId}
          onJob={select}
          onEdit={editable ? onEdit : undefined}
          onSource={() => setView("source")}
        />
      )}
      <WorkflowYamlWorkspace
        visible={view === "source"}
        source={document.source}
        revision={document.revision}
        onEdit={editable ? onEdit : undefined}
        onSourceLine={(line) => openSourceAt({ line })}
        actions={
          onExport || canCopyYaml ? (
            <details className="yaml-file-actions">
              <summary aria-label="YAML file actions" title="YAML file actions">
                <DotsVertical aria-hidden="true" />
              </summary>
              <div className="destination-popover">
                {onExport && (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.closest("details")!.open = false;
                      void onExport().then(setFeedback);
                    }}
                  >
                    Download YAML
                  </button>
                )}
                <button
                  type="button"
                  onClick={(event) => {
                    event.currentTarget.closest("details")!.open = false;
                    void Promise.resolve()
                      .then(() =>
                        navigator.clipboard.writeText(document.source),
                      )
                      .then(
                        () => setFeedback("Copied YAML."),
                        () =>
                          setFeedback(
                            "Clipboard unavailable. Select the YAML to copy it.",
                          ),
                      );
                  }}
                >
                  Copy YAML
                </button>
              </div>
            </details>
          ) : undefined
        }
      >
        {yamlEditable ? (
          <WorkflowYamlEditor
            path={document.path}
            source={document.source}
            diagnostics={diagnostics}
            actions={yamlActions}
            revision={document.revision}
            visible={view === "source"}
            anchor={anchor}
            onEdit={onEditYaml}
            onSelectionChange={setYamlSelection}
          />
        ) : (
          view === "source" && (
            <WorkflowSource
              source={document.source}
              anchor={anchor}
              onSelectionChange={setYamlSelection}
            />
          )
        )}
      </WorkflowYamlWorkspace>
      {view === "diff" && (
        <section
          aria-labelledby="draft-review-heading"
          className="draft-review"
        >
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
                  onClick={() => void refreshReview()}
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
                      onClick={() => void review("accept")}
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
                        setDiscardRevision(
                          confirmDiscard ? null : document.revision,
                        )
                      }
                    >
                      Discard all draft changes
                    </Button>
                  </div>
                  {confirmDiscard && (
                    <>
                      <p>
                        Restore the original YAML and discard all changes since
                        the draft was created?
                      </p>
                      <div className="edit-actions">
                        <Button
                          size="sm"
                          color="secondary"
                          variant="outline"
                          onClick={() => {
                            setDiscardRevision(null);
                            discardButton.current?.focus();
                          }}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          color="danger"
                          disabled={reviewing || staleReview}
                          onClick={() => void review("discard")}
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
            <p className="viewer-message">
              This revision has no source changes.
            </p>
          )}
        </section>
      )}

      <div
        hidden={view !== "graph"}
        className="graph-workspace"
        data-blank-layout={blankDraft || undefined}
      >
        {(jobs.length > 0 || (blankDraft && addingJob)) && (
          <>
            <WorkflowGraph
              inspection={diagnosed.inspection}
              source={document.source}
              origin={document.githubSnapshot?.origin}
              execution={execution}
              onReviewExecution={onReviewExecution}
              onReviewJob={onReviewJob}
              draftId={
                document.sourceKind === "draft"
                  ? document.documentId
                  : undefined
              }
              selectedJobId={selectedJobId}
              pendingJob={addingJob?.placeholder ? addingJob : undefined}
              theme={theme}
              onSelect={select}
              onCreateAt={
                editable
                  ? (position, prerequisite) =>
                      beginAdd({
                        position,
                        prerequisite,
                        revision: document.revision,
                      })
                  : undefined
              }
              placement={placement}
              onPlacementApplied={() => setPlacement(null)}
              onAddDependent={
                editable
                  ? (prerequisite) =>
                      beginAdd({
                        prerequisite,
                        placeholder: true,
                        revision: document.revision,
                      })
                  : undefined
              }
              onInsertBetween={
                editable
                  ? (prerequisite, insertBefore) =>
                      beginAdd({
                        prerequisite,
                        insertBefore,
                        revision: document.revision,
                      })
                  : undefined
              }
              onDisconnect={
                editable
                  ? (need, jobId) =>
                      commit({ type: "job.removeNeed", jobId, need })
                  : undefined
              }
              onConnect={
                editable
                  ? (need, jobId) =>
                      void commit({ type: "job.addNeed", jobId, need })
                  : undefined
              }
            />
            {(addingJob || selectedJob) && (
              <aside
                className="inspector"
                aria-label="Job details"
                aria-live="polite"
              >
                {addingJob ? (
                  <AddJob
                    key={JSON.stringify([
                      addingJob.prerequisite,
                      addingJob.insertBefore,
                    ])}
                    prerequisite={addingJob.prerequisite}
                    blank={addingJob.placeholder}
                    insertBefore={addingJob.insertBefore}
                    document={document}
                    expectedRevision={addingJob.revision}
                    jobs={jobs}
                    commit={commit}
                    close={() => {
                      setAddingJob(null);
                      window.requestAnimationFrame(() => {
                        const trigger = addOrigin.current;
                        (trigger?.isConnected
                          ? trigger
                          : addJobButton.current
                        )?.focus();
                      });
                    }}
                  />
                ) : selectedJob ? (
                  <>
                    <div className="inspector-title">
                      <div className="selected-job-heading">
                        <span className="inspector-label">Selected job</span>
                        <Button
                          type="button"
                          size="xs"
                          color="secondary"
                          variant="ghost"
                          uniform
                          aria-label="Close job details"
                          onClick={() => {
                            const picker = graphJobPicker.current;
                            select(null);
                            window.requestAnimationFrame(() => {
                              if (picker?.getClientRects().length) {
                                picker.focus();
                                return;
                              }
                              window.document
                                .querySelector<HTMLElement>(
                                  `.react-flow__node[data-id="${CSS.escape(selectedJob.id)}"]`,
                                )
                                ?.focus();
                            });
                          }}
                        >
                          <X aria-hidden="true" />
                        </Button>
                      </div>
                      <h2 tabIndex={-1} ref={jobHeading}>
                        {selectedJob.name}
                      </h2>
                      <code>{selectedJob.id}</code>
                      {onAsk && jobPrompt && (
                        <AskChatGPTAction
                          key={jobPrompt}
                          prompt={jobPrompt}
                          onAsk={onAsk}
                          label="Ask about this job"
                        />
                      )}
                      {selectedSource && (
                        <Button
                          size="xs"
                          color="secondary"
                          variant="ghost"
                          onClick={() => openSourceAt(selectedSource.job)}
                        >
                          View job YAML
                        </Button>
                      )}
                      <Button
                        size="xs"
                        color="secondary"
                        variant="outline"
                        onClick={() => setView("fields")}
                      >
                        Workflow fields
                      </Button>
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
                    {editingStep !== null && selectedJob.steps.length > 1 && (
                      <p>Save or cancel the step edit before reordering.</p>
                    )}
                    {selectedJob.steps.length ? (
                      <ol ref={stepsList} {...stepOrder.list}>
                        {selectedJob.steps.map((step, index) => {
                          const kind = step.kind;
                          const sourceSpan = selectedSource?.steps[index];
                          const action =
                            kind === "uses"
                              ? valueAtPath(actionFields, [
                                  "jobs",
                                  selectedJob.id,
                                  "steps",
                                  index,
                                ])
                              : undefined;
                          const actionRef = valueAtPath(action, ["uses"]);
                          const inputs = valueAtPath(action, ["with"]);
                          const advisories =
                            kind === "uses" && sourceSpan
                              ? diagnostics.filter(
                                  ({ code, line, column }) =>
                                    /^ACT[0-9]+$/.test(code) &&
                                    line !== undefined &&
                                    line >= sourceSpan.line &&
                                    line <= sourceSpan.endLine &&
                                    (line !== sourceSpan.line ||
                                      !column ||
                                      column >= sourceSpan.column) &&
                                    (line !== sourceSpan.endLine ||
                                      !column ||
                                      column < sourceSpan.endColumn),
                                )
                              : [];
                          const inputCount =
                            inputs &&
                            typeof inputs === "object" &&
                            !Array.isArray(inputs)
                              ? Object.keys(inputs).length
                              : 0;
                          const value =
                            editingStep === index && kind !== "unknown"
                              ? readWorkflowStep(
                                  document.source,
                                  selectedJob.id,
                                  index,
                                  kind,
                                )
                              : undefined;
                          const stepPrompt = onAsk
                            ? selectedStepPrompt(
                                document,
                                selectedJob.id,
                                index,
                              )
                            : undefined;
                          return (
                            <li
                              key={index}
                              className="inspector-step"
                              {...stepOrder.row(index)}
                            >
                              <div className="inspector-step-row">
                                {editable &&
                                  selectedJob.steps.length > 1 &&
                                  !movingStep &&
                                  editingStep === null && (
                                    <span
                                      className="step-drag-handle"
                                      aria-hidden="true"
                                      title="Drag to reorder"
                                      {...stepOrder.handle(index)}
                                    >
                                      <DotsVertical />
                                    </span>
                                  )}
                                <div className="inspector-step-summary">
                                  <span className="inspector-step-label">
                                    {step.name}
                                  </span>
                                  {typeof actionRef === "string" && (
                                    <div className="inspector-action-summary">
                                      <span className="sr-only">
                                        Configured action reference
                                      </span>
                                      <code>{actionRef}</code>
                                      {inputCount > 0 && (
                                        <span>
                                          {inputCount} configured{" "}
                                          {inputCount === 1
                                            ? "input"
                                            : "inputs"}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <div className="inspector-step-controls">
                                  {onAsk && stepPrompt && (
                                    <AskChatGPTAction
                                      key={stepPrompt}
                                      label={`Ask about step ${index + 1}: ${step.name}`}
                                      prompt={stepPrompt}
                                      onAsk={onAsk}
                                      iconOnly
                                    />
                                  )}
                                  {sourceSpan && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      color="secondary"
                                      variant="ghost"
                                      uniform
                                      aria-label={`View YAML for step ${index + 1}: ${step.name}`}
                                      onClick={() => openSourceAt(sourceSpan)}
                                    >
                                      <Code aria-hidden="true" />
                                    </Button>
                                  )}
                                  {editable && selectedJob.steps.length > 1 && (
                                    <div className="edit-actions">
                                      <Button
                                        color="secondary"
                                        variant="ghost"
                                        size="xs"
                                        uniform
                                        disabled={
                                          movingStep ||
                                          editingStep !== null ||
                                          index === 0
                                        }
                                        data-step-move="up"
                                        aria-label={`Move step ${index + 1} up: ${step.name}`}
                                        onClick={(event) =>
                                          void moveStep(
                                            selectedJob.id,
                                            index,
                                            "up",
                                            event.currentTarget,
                                          )
                                        }
                                      >
                                        <ArrowUpSm aria-hidden="true" />
                                      </Button>
                                      <Button
                                        color="secondary"
                                        variant="ghost"
                                        size="xs"
                                        uniform
                                        disabled={
                                          movingStep ||
                                          editingStep !== null ||
                                          index === selectedJob.steps.length - 1
                                        }
                                        data-step-move="down"
                                        aria-label={`Move step ${index + 1} down: ${step.name}`}
                                        onClick={(event) =>
                                          void moveStep(
                                            selectedJob.id,
                                            index,
                                            "down",
                                            event.currentTarget,
                                          )
                                        }
                                      >
                                        <ArrowDownSm aria-hidden="true" />
                                      </Button>
                                      <Button
                                        color="secondary"
                                        variant="ghost"
                                        size="xs"
                                        uniform
                                        data-step-remove
                                        aria-label={`Remove step ${index + 1}: ${step.name}`}
                                        disabled={
                                          movingStep ||
                                          editingStep !== null ||
                                          runnableSteps <=
                                            Number(kind !== "unknown")
                                        }
                                        onClick={(event) =>
                                          void updateSteps(
                                            {
                                              type: "step.remove",
                                              jobId: selectedJob.id,
                                              index,
                                            },
                                            index,
                                            Math.min(
                                              index,
                                              selectedJob.steps.length - 2,
                                            ),
                                            event.currentTarget,
                                          )
                                        }
                                      >
                                        <Trash aria-hidden="true" />
                                      </Button>
                                    </div>
                                  )}
                                  {editable && kind !== "unknown" ? (
                                    <Button
                                      color="secondary"
                                      variant="ghost"
                                      size="xs"
                                      aria-label={`Edit step ${index + 1}: ${step.name}`}
                                      aria-expanded={editingStep === index}
                                      data-step-edit
                                      disabled={movingStep}
                                      onClick={() =>
                                        setEditingStep(
                                          editingStep === index ? null : index,
                                        )
                                      }
                                    >
                                      Edit
                                    </Button>
                                  ) : (
                                    <code>{kind}</code>
                                  )}
                                </div>
                              </div>
                              {advisories.map(
                                (
                                  { code, severity, message, line, column },
                                  advisoryIndex,
                                ) => (
                                  <button
                                    className="diagnostic-source-link inspector-action-advisory"
                                    type="button"
                                    key={`${code}:${advisoryIndex}`}
                                    onClick={() =>
                                      line && openSourceAt({ line, column })
                                    }
                                  >
                                    <span>{severity}</span> · {message}
                                  </button>
                                ),
                              )}
                              {editable &&
                                editingStep === index &&
                                kind !== "unknown" &&
                                (value === undefined ? (
                                  <p>
                                    This step’s YAML structure does not support
                                    editing here.
                                  </p>
                                ) : (
                                  <EditStep
                                    key={document.revision}
                                    jobId={selectedJob.id}
                                    index={index}
                                    kind={kind}
                                    value={value}
                                    newerRevision={newerDraftStepRevision}
                                    onDirty={(dirty) => {
                                      setStepDraftDirty(dirty);
                                      onDraftStepDirty(dirty);
                                    }}
                                    commit={commit}
                                    close={() => setEditingStep(null)}
                                  />
                                ))}
                            </li>
                          );
                        })}
                      </ol>
                    ) : (
                      <p>No steps listed.</p>
                    )}
                    {editable && (
                      <div className="inspector-actions">
                        {selectedJob.runsOn && (
                          <AddStepBlock
                            key={selectedJob.id}
                            jobId={selectedJob.id}
                            commit={commit}
                          />
                        )}
                        <Button
                          color="secondary"
                          variant="soft"
                          size="sm"
                          aria-expanded={editingJob}
                          onClick={() => setEditingJob(!editingJob)}
                        >
                          Edit job
                        </Button>
                        {jobs.length > 1 && (
                          <Button
                            color="secondary"
                            variant="ghost"
                            size="sm"
                            aria-expanded={reviewRemoval}
                            onClick={() =>
                              setRemovalRevision(
                                reviewRemoval ? null : document.revision,
                              )
                            }
                          >
                            Remove job
                          </Button>
                        )}
                      </div>
                    )}
                    {editable && reviewRemoval && (
                      <section
                        className="edit-form"
                        aria-label="Review job removal"
                      >
                        <h3>Remove {selectedJob.name}?</h3>
                        {dependents.length > 0 ? (
                          <p>
                            The draft will also remove this prerequisite from{" "}
                            {dependents.join(", ")}.
                          </p>
                        ) : (
                          <p>No other job depends on this job.</p>
                        )}
                        <div className="edit-actions">
                          <Button
                            color="primary"
                            size="sm"
                            disabled={removingJob}
                            onClick={() => void removeJob(selectedJob.id)}
                          >
                            Confirm removal
                          </Button>
                          <Button
                            color="secondary"
                            variant="ghost"
                            size="sm"
                            disabled={removingJob}
                            onClick={() => setRemovalRevision(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </section>
                    )}
                    {editable && editingJob && (
                      <EditJob
                        key={selectedJob.id}
                        jobId={selectedJob.id}
                        runner={selectedJob.runsOn}
                        prerequisites={prerequisites}
                        availableJobs={jobs.map(({ id }) => id)}
                        commit={commit}
                      />
                    )}
                  </>
                ) : null}
              </aside>
            )}
          </>
        )}
        {jobs.length === 0 && !addingJob && (
          <div className="viewer-message">
            <h2>
              {blankDraft
                ? "Blank workflow"
                : kind === "unsupported"
                  ? "This file is not a GitHub Actions workflow"
                  : "No workflow graph available"}
            </h2>
            <p>
              {blankDraft
                ? "Add the first job to build this workflow."
                : kind === "unsupported"
                  ? "Open a workflow from .github/workflows to inspect its jobs."
                  : "Review the source and diagnostics for details."}
            </p>
          </div>
        )}
      </div>
    </>
  );
}

export function WorkflowViewer() {
  const {
    state,
    theme,
    environment,
    callWorkflowTool,
    showInlineCard,
    nativeWorkspace,
    canPin,
    pinRun,
    isPinned,
    openWorkspace,
    importError,
    askChatGPT,
    openLocalFile,
    openFixture,
    openWorkspaceHome,
    createWorkflow,
    resumeWorkflow,
    privateDraftsAvailable,
    shareSelection,
    editWorkflow,
    setDraftStepDirty,
    deferredDraftStep,
    editYaml,
    reviewWorkflow,
    refreshDraft,
    resolveFile,
    saveHostFile,
    saveNewFile,
    exportYaml,
    openGitHubTool,
    openGitHubLink,
    goBack,
    canGoBack,
  } = useWorkflowHost();
  const picker = useRef<HTMLInputElement>(null);
  const home = state.kind === "home" ? state : null;
  const browseGitHub = home?.githubAvailable || environment?.githubAvailable;
  const pairedCheckout =
    environment?.transport === "stdio" && environment.localRun;
  const document = state.kind === "ready" ? state.document : null;
  const fixture =
    document?.fixture ??
    (document?.sourceKind === "example" ? defaultFixture : undefined);
  const retry = state.kind === "error" ? state.retry : undefined;
  const origin =
    document?.githubSnapshot?.origin ??
    document?.origin ??
    document?.fileOrigin;
  const runOrigin = document?.githubSnapshot?.origin;
  const execution = useSnapshotRun(runOrigin, callWorkflowTool);
  const draftOrigin = document?.githubSnapshot?.privateDrafts
    ? document.githubSnapshot.origin
    : undefined;
  const github = state.kind === "github" ? state.view : null;
  let pickerContext: RepositoryWorkspaceContext | undefined;
  if (document?.fileOrigin) pickerContext = document.fileOrigin;
  else if (origin && "runId" in origin)
    pickerContext = {
      owner: origin.owner,
      repo: origin.repo,
      runId: origin.runId,
      runNumber: execution?.run.runNumber,
      workflowId: execution?.run.workflowId,
      attempt: origin.attempt,
      path: document?.path ?? undefined,
      ref: execution?.run.branch
        ? "refs/heads/" + execution.run.branch
        : undefined,
    };
  else if (github && github.kind !== "github-repositories") {
    const selected = "run" in github ? github.run : undefined;
    const filters = "filters" in github ? github.filters : undefined;
    const branch = selected?.branch ?? filters?.branch;
    pickerContext = {
      owner: github.repository.owner,
      repo: github.repository.name,
      expectedRepositoryId:
        "expectedRepositoryId" in github
          ? github.expectedRepositoryId
          : undefined,
      workflowId: selected?.workflowId ?? filters?.workflowId,
      path: selected?.path,
      runNumber: selected?.runNumber,
      ref: branch ? "refs/heads/" + branch : undefined,
      runId: selected?.id,
      attempt: selected?.attempt,
      pullRequestNumber: filters?.pullRequestNumber,
    };
  }
  const fixtureContext = !pickerContext ? fixture : undefined;
  const runAction = state.kind === "run-action" ? state.view : null;
  const publish = state.kind === "publish" ? state.view : null;
  const workspacePrompt =
    (document?.sourceKind === "draft" ||
      nativeWorkspace ||
      document?.hostFile?.uri.startsWith("paired:")) &&
    !failureRepairTarget(github)
      ? contextualPrompt(document, github)
      : undefined;

  useLayoutEffect(() => {
    // SDK tooltips render through a portal outside the viewer surface.
    const root = window.document.documentElement;
    root.dataset.theme = theme;
    return () => {
      delete root.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    if (!document) shareSelection();
  }, [document, shareSelection]);

  if (state.kind === "cancelled")
    return (
      <section className="viewer">
        <div className="viewer-message">
          <p>Workflow creation cancelled.</p>
          <NewWorkflow onCreate={createWorkflow} />
        </div>
      </section>
    );
  if (
    showInlineCard &&
    state.kind !== "home" &&
    !document?.builder &&
    document?.initialView !== "source" &&
    state.kind !== "run-action" &&
    state.kind !== "publish"
  ) {
    return (
      <InlineCard
        result={state}
        openTool={openGitHubTool}
        openLink={openGitHubLink}
        onOpen={openWorkspace}
        onAsk={askChatGPT}
      />
    );
  }

  return (
    <main className="viewer" data-fullscreen={nativeWorkspace}>
      <header className="viewer-header">
        <div className="workflow-identity">
          <div className="workflow-icon">
            {canGoBack ? (
              <Button
                className="workflow-back"
                color="secondary"
                variant="ghost"
                size="sm"
                uniform
                aria-label="Back"
                title="Back"
                onClick={goBack}
              >
                <ArrowLeftSm aria-hidden="true" />
              </Button>
            ) : (
              <FileIcon aria-hidden="true" />
            )}
          </div>
          <div>
            {fixtureContext ? (
              <FixtureFilePicker
                name={document?.path?.split("/").pop() ?? "ci.yml"}
                fixture={fixtureContext}
                select={openFixture}
                openLocal={
                  openLocalFile ? () => picker.current?.click() : undefined
                }
              />
            ) : (
              <h1>
                {github?.kind === "github-repositories"
                  ? "GitHub repositories"
                  : github
                    ? `${github.repository.owner}/${github.repository.name}`
                    : runAction
                      ? `${runAction.target.owner}/${runAction.target.repo}`
                      : document?.path?.split("/").pop() ||
                        document?.inspection.name ||
                        (home ? "Daggler" : "Workflow")}
              </h1>
            )}
            <div className="fixture-workflow-meta">
              {fixtureContext && (
                <FixtureBranchPicker
                  fixture={fixtureContext}
                  local={!fixture}
                  select={openFixture}
                />
              )}
              <p>
                {document?.sourceKind === "example" && (
                  <span>
                    Example workflow<span aria-hidden="true"> · </span>
                  </span>
                )}
                {document?.sourceKind === "draft" && (
                  <>Draft revision {document.revision} · </>
                )}
                {!fixtureContext &&
                  document?.sourceKind !== "draft" &&
                  Boolean(document?.diff || document?.newFile) && (
                    <>Local draft · </>
                  )}
                {document?.path?.includes("/")
                  ? document.path.slice(0, document.path.lastIndexOf("/"))
                  : "GitHub Actions"}
                {origin && (
                  <>
                    {" "}
                    · GitHub commit{" "}
                    <code title={origin.headSha}>
                      {origin.headSha.slice(0, 8)}
                    </code>
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
        <div className="header-actions">
          {pickerContext && (
            <RepositoryWorkspaceSelectors
              context={pickerContext}
              readTool={callWorkflowTool}
              openTool={openGitHubTool}
            />
          )}
          {document && !origin && pairedCheckout && (
            <LocalWorkspaceSelectors
              key={document?.documentId ?? "workspace"}
              document={document ?? undefined}
              readTool={callWorkflowTool}
              openTool={openGitHubTool}
            />
          )}
          {privateDraftsAvailable && document?.newFile && (
            <details className="share-draft">
              <summary>Edit with ChatGPT</summary>
              <div>
                <p>
                  Upload this YAML to a private Daggler draft. ChatGPT and the
                  editor can then edit the same revision.
                </p>
                <Button
                  size="sm"
                  color="primary"
                  onClick={() =>
                    void openGitHubTool("create_workflow_draft", {
                      path: document.path,
                      ...(document.source === BLANK_WORKFLOW
                        ? {
                            template: "blank",
                            operationId: document.documentId,
                          }
                        : { source: document.source }),
                    })
                  }
                >
                  Create private draft
                </Button>
              </div>
            </details>
          )}
          {(document || github || home) && (
            <NewWorkflow
              launchKey={document?.builder ? document.documentId : undefined}
              onCreate={createWorkflow}
            />
          )}
          {state.kind === "error" && !retry && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={openWorkspaceHome}
            >
              Back to workflows
            </Button>
          )}
          {(draftOrigin || (document?.fileOrigin && document.fileDrafts)) &&
            document &&
            document.inspection.kind === "workflow" && (
              <Button
                color="primary"
                size="sm"
                onClick={() =>
                  draftOrigin
                    ? void openGitHubTool(
                        "create_run_workflow_draft",
                        draftOrigin,
                      )
                    : void openGitHubTool(
                        "create_repository_workflow_draft",
                        document.fileOrigin!,
                      )
                }
              >
                Create private draft
              </Button>
            )}
          {document?.githubAvailable && (
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              onClick={() =>
                void openGitHubTool("list_repositories", {
                  includeDefault: true,
                })
              }
            >
              Browse GitHub
            </Button>
          )}
          {fixtureContext && !github && !runAction && !publish && (
            <FixtureRepositoryPicker select={openFixture} />
          )}
          {workspacePrompt && askChatGPT && (
            <AskChatGPTAction
              key={workspacePrompt}
              prompt={workspacePrompt}
              onAsk={askChatGPT}
              label={
                document?.sourceKind === "draft" ? "Edit in ChatGPT" : undefined
              }
              iconOnly={document?.sourceKind !== "draft"}
            />
          )}
          {openLocalFile && document && !fixtureContext && (
            <Button
              size="sm"
              color="secondary"
              variant="ghost"
              onClick={() => picker.current?.click()}
            >
              Open local file…
            </Button>
          )}
          {openLocalFile && (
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
          )}
        </div>
      </header>

      {importError && (
        <p role="alert" className="viewer-message">
          {importError}
        </p>
      )}

      {home && (
        <div className="workspace-home">
          {home.pendingWorkflow && (
            <section
              className="workspace-home-card"
              aria-label="Unsaved workflow"
            >
              <header>
                <h2>
                  {home.pendingWorkflow.path?.split("/").pop() ??
                    "New workflow"}
                </h2>
                <p>Unsaved workflow</p>
              </header>
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={resumeWorkflow}
              >
                Continue editing
              </Button>
            </section>
          )}
          {pairedCheckout ? (
            <LocalWorkspaceSelectors
              home
              readTool={callWorkflowTool}
              openTool={openGitHubTool}
            />
          ) : openLocalFile ? (
            <section
              className="workspace-home-card"
              aria-label="Local workflows"
            >
              <header>
                <h2>Open a local workflow</h2>
                <p>
                  No paired checkout. Open a YAML file now, or set{" "}
                  <code>DAGGLER_LOCAL_WORKSPACE</code> on the local plugin to
                  browse and edit a Git checkout.
                </p>
              </header>
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={() => picker.current?.click()}
              >
                <FolderOpen aria-hidden="true" /> Open YAML
              </Button>
            </section>
          ) : (
            !browseGitHub && (
              <section
                className="workspace-home-card"
                aria-label="Local workflows"
              >
                <header>
                  <h2>Open a local workflow</h2>
                  <p>
                    Use a paired Daggler installation in Codex Desktop or open a
                    YAML workflow with Daggler from a supported file viewer.
                  </p>
                </header>
              </section>
            )
          )}
          {browseGitHub && (
            <section
              className="workspace-home-card"
              aria-label="GitHub Actions"
            >
              <header>
                <h2>GitHub Actions</h2>
                <p>Browse your repositories, workflows and run history.</p>
              </header>
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={() =>
                  void openGitHubTool("list_repositories", {
                    ...(home.githubAvailable && { includeDefault: true }),
                  })
                }
              >
                Browse GitHub
              </Button>
            </section>
          )}
        </div>
      )}
      {state.kind === "loading" && (
        <div className="viewer-message" role="status">
          {state.message ?? "Opening workflow…"}
        </div>
      )}
      {state.kind === "error" && (
        <div className="viewer-message">
          <p role="alert">{state.message}</p>
          {retry && (
            <div className="edit-actions">
              <Button
                color="primary"
                size="sm"
                onClick={() =>
                  void openGitHubTool(retry.name, retry.arguments, {
                    retainPrevious: false,
                  })
                }
              >
                Retry GitHub read
              </Button>
              {nativeWorkspace && retry.name !== "list_repositories" && (
                <Button
                  color="secondary"
                  variant="outline"
                  size="sm"
                  onClick={() => void openGitHubTool("list_repositories", {})}
                >
                  Choose repository
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {github && (
        <GitHubViewer
          readTool={callWorkflowTool}
          canPin={canPin}
          onPin={pinRun}
          isPinned={isPinned}
          onUnpin={async () => {
            try {
              await openWorkspace();
              return true;
            } catch {
              return false;
            }
          }}
          canChangeScope={nativeWorkspace}
          view={github}
          onAsk={askChatGPT}
          logReturn={state.kind === "github" ? state.logReturn : undefined}
          openTool={openGitHubTool}
          openLink={openGitHubLink}
        />
      )}
      {runAction && (
        <RunApproval
          view={runAction}
          confirm={(approvalToken) =>
            void openGitHubTool(
              "confirm_run_action",
              { approvalToken },
              { retainPrevious: false },
            )
          }
          openLink={openGitHubLink}
        />
      )}
      {publish && (
        <PublishApproval
          readTool={callWorkflowTool}
          openTool={openGitHubTool}
          view={publish}
          confirm={(approvalToken) =>
            void openGitHubTool(
              "confirm_workflow_publish",
              { approvalToken },
              { retainPrevious: false },
            )
          }
          openLink={openGitHubLink}
        />
      )}
      {document && (
        <WorkflowContent
          key={document.documentId}
          execution={execution}
          onAsk={askChatGPT}
          onReviewJob={
            execution?.sandboxControls?.rerun && runOrigin
              ? (jobId) =>
                  void openGitHubTool("prepare_run_action", {
                    owner: runOrigin.owner,
                    repo: runOrigin.repo,
                    action: "rerun",
                    runId: runOrigin.runId,
                    attempt: runOrigin.attempt,
                    jobId,
                  })
              : undefined
          }
          onReviewExecution={
            execution?.sandboxControls?.rerun && runOrigin
              ? () =>
                  void openGitHubTool("prepare_run_action", {
                    owner: runOrigin.owner,
                    repo: runOrigin.repo,
                    action: "rerun",
                    runId: runOrigin.runId,
                    attempt: runOrigin.attempt,
                  })
              : execution && runOrigin
                ? () =>
                    void openGitHubTool("get_workflow_run", {
                      owner: runOrigin.owner,
                      repo: runOrigin.repo,
                      runId: runOrigin.runId,
                      attempt: runOrigin.attempt,
                    })
                : undefined
          }
          openTool={openGitHubTool}
          environment={environment}
          callWorkflowTool={callWorkflowTool}
          document={document}
          theme={theme}
          shareSelection={shareSelection}
          onEdit={(command) => editWorkflow(document, command)}
          onEditYaml={(source) => editYaml(document.documentId, source)}
          onSave={() => saveHostFile(document)}
          onResolveFile={(choice) => resolveFile(document, choice)}
          onCreateFile={() => saveNewFile(document)}
          onDraftStepDirty={(dirty) => setDraftStepDirty(document, dirty)}
          newerDraftStepRevision={
            deferredDraftStep?.documentId === document.documentId
              ? deferredDraftStep.revision
              : undefined
          }
          onExport={exportYaml ? () => exportYaml(document) : undefined}
          onReview={(decision) => reviewWorkflow(document, decision)}
          refreshDraft={(onCurrent) => refreshDraft(document, onCurrent)}
        />
      )}
    </main>
  );
}
