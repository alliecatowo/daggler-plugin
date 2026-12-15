import {
  draftReviewTraceKey,
  githubViewSchema,
  previewSchema,
  publishPreviewSchema,
  publishReceiptSchema,
  receiptSchema,
  parseGitHubAppPath,
  type GitHubView,
} from "@daggler/ci-contracts";
import {
  applyWorkflowEdit,
  createWorkflowDiff,
  inspectWorkflow,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import {
  App,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  OpenAIExtensions,
  OpenAIFileEntrypointInputSchema,
} from "@openai/mcp-extensions/app";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  githubReadRequestSchema,
  readPendingGitHubRead,
  savePendingGitHubRead,
  type GitHubReadRequest,
} from "./github-read-recovery";
import {
  environmentSchema,
  type WorkflowEnvironment,
  type WorkflowTool,
} from "./workflow-lint";
import type { PublishView } from "./publish-approval";
import type { RunActionView } from "./run-approval";
import { validWorkflowPath, type AskChatGPT } from "./chat-follow-up";
import { positionDialogClearOfComposer } from "./composer-layout";
import {
  inspectDocument,
  isRepositorySnapshot,
  largeFileMessage,
  maxWorkflowBytes,
  parseDraftDocument,
  parseToolDocument,
  type DraftDecision,
  type WorkflowDocument,
} from "./workflow-document";
import {
  defaultFixture,
  fixtureSource,
  type WorkspaceFixture,
} from "./workspace-fixtures";

import {
  type FileVersion,
  pairedFileVersion,
  readFileVersion,
  receiveFileVersion,
  writableFile,
} from "./host-workflow-file";

const embedded = window.parent !== window;
const themePreferenceKey = "daggler:theme";
const hostColorAliases = {
  "--color-surface": "--color-background-primary",
  "--color-surface-secondary": "--color-background-secondary",
  "--color-surface-tertiary": "--color-background-tertiary",
  "--color-text": "--color-text-primary",
  "--color-border": "--color-border-primary",
  "--color-border-subtle": "--color-border-secondary",
} as const;
type Theme = "light" | "dark";
export type JobLogSelection = { jobId: number; stepNumber?: number };

type GitHubRunList = Extract<GitHubView, { kind: "github-runs" }>;

export type GitHubToolOptions = {
  retainPrevious?: boolean;
  restoreRuns?: boolean;
  runHistory?: GitHubRunList;
};

function initialTheme(): Theme {
  try {
    if (!embedded && localStorage.getItem(themePreferenceKey) === "light")
      return "light";
  } catch {
    // The widget can still render when storage is unavailable.
  }
  return "dark";
}

type ViewerState =
  | { kind: "cancelled" }
  | { kind: "loading"; message?: string }
  | {
      kind: "home";
      githubAvailable: boolean;
      pendingWorkflow?: WorkflowDocument;
    }
  | { kind: "ready"; document: WorkflowDocument }
  | {
      kind: "github";
      view: GitHubView;
      logReturn?: JobLogSelection;
      runHistory?: GitHubRunList;
    }
  | { kind: "run-action"; view: RunActionView }
  | { kind: "publish"; view: PublishView }
  | {
      kind: "error";
      message: string;
      retry?: GitHubReadRequest;
      runHistory?: GitHubRunList;
    };

function updateVisibleDraft(
  current: ViewerState,
  document: WorkflowDocument,
): ViewerState {
  if (
    document.sourceKind !== "draft" ||
    current.kind !== "ready" ||
    current.document.sourceKind !== "draft" ||
    current.document.documentId !== document.documentId ||
    current.document.path !== document.path ||
    current.document.revision > document.revision ||
    (current.document.revision === document.revision &&
      (current.document.accepted || !document.accepted))
  )
    return current;
  return { kind: "ready", document };
}

function deepLinkTool(path: string): GitHubReadRequest | undefined {
  const target = parseGitHubAppPath(path);
  if (target)
    return "runId" in target
      ? { name: "get_workflow_run", arguments: target }
      : { name: "list_workflow_runs", arguments: target };
}

function interruptedReadView(retry: GitHubReadRequest): ViewerState {
  return {
    kind: "error",
    message: "Retry your previous GitHub read to check the current connection.",
    retry,
  };
}

function toolView(
  result: CallToolResult,
  retry?: GitHubReadRequest,
): ViewerState {
  if (result.isError) {
    const message = result.content.find((entry) => entry.type === "text");
    return {
      kind: "error",
      message: message?.text ?? "GitHub could not complete the request.",
      retry,
    };
  }
  if (result.structuredContent?.kind === "workspace-home")
    return {
      kind: "home",
      githubAvailable: result._meta?.githubAvailable === true,
    };
  if (result.structuredContent?.kind === "workflow-builder-cancelled")
    return { kind: "cancelled" };
  const github = githubViewSchema.safeParse(result.structuredContent);
  if (github.success) return { kind: "github", view: github.data };
  const receipt = receiptSchema.safeParse(result.structuredContent);
  if (receipt.success) return { kind: "run-action", view: receipt.data };
  const preview = previewSchema.safeParse(result.structuredContent);
  const approvalToken = result._meta?.approvalToken;
  const publishReceipt = publishReceiptSchema.safeParse(
    result.structuredContent,
  );
  if (publishReceipt.success)
    return { kind: "publish", view: publishReceipt.data };
  const publishPreview = publishPreviewSchema.safeParse(
    result.structuredContent,
  );
  const diff = result._meta?.diff;
  if (
    publishPreview.success &&
    typeof approvalToken === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(approvalToken) &&
    typeof diff === "string"
  ) {
    return {
      kind: "publish",
      view: { ...publishPreview.data, approvalToken, diff },
    };
  }
  if (
    preview.success &&
    typeof approvalToken === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(approvalToken)
  ) {
    return { kind: "run-action", view: { ...preview.data, approvalToken } };
  }
  const draft = parseDraftDocument(result.structuredContent, result._meta);
  if (draft) return { kind: "ready", document: draft };

  const metadata = result._meta?.workflowDocument;
  const document = parseToolDocument(
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)
      : {
          ...result.structuredContent,
          ...(typeof result._meta?.source === "string" && {
            source: result._meta.source,
          }),
          dispatch: result._meta?.dispatch,
        },
  );
  if (
    document?.localOrigin &&
    document.localOrigin.ref === null &&
    document.path
  ) {
    const version = pairedFileVersion(result, document.path);
    if (version) {
      document.hostFile = writableFile(version);
      const filePath = result._meta?.filePath;
      if (typeof filePath === "string" && !/[\r\n\0]/.test(filePath)) {
        const normalized = filePath.replaceAll("\\", "/");
        if (
          (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) &&
          normalized.endsWith("/" + document.path)
        ) {
          document.pairedFilePath = filePath;
        }
      }
    }
  }
  return document
    ? {
        kind: "ready",
        document: {
          ...document,
          githubAvailable: result._meta?.githubAvailable === true,
        },
      }
    : {
        kind: "error",
        message: "The host did not return a readable workflow.",
      };
}

export function useWorkflowHost() {
  const [environment, setEnvironment] = useState<
    WorkflowEnvironment | undefined
  >(() => {
    const content = window.document.querySelector<HTMLMetaElement>(
      'meta[name="daggler-environment"]',
    )?.content;
    if (!content) return;
    try {
      return environmentSchema.safeParse(JSON.parse(content)).data;
    } catch {
      return undefined;
    }
  });
  const resourceEnvironment = useRef(environment);
  const [privateDraftsAvailable, setPrivateDraftsAvailable] = useState(false);
  const requestId = useRef(0);
  const importAttempt = useRef(0);
  const activeHost = useRef<{ app: App; extensions: OpenAIExtensions } | null>(
    null,
  );
  const previouslySharedSelection = useRef<string | undefined>(undefined);
  const contextMayBeAttached = useRef(false);
  const pendingSelection = useRef(Promise.resolve());
  const history = useRef<ViewerState[]>([]);
  const editInFlight = useRef(false);
  const fileWrites = useRef(0);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [displayMode, setDisplayMode] =
    useState<McpUiHostContext["displayMode"]>();
  const [canExport, setCanExport] = useState(!embedded);
  const [canPin, setCanPin] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [canAsk, setCanAsk] = useState(false);
  const [inlineDetails, setInlineDetails] = useState(false);
  const [importError, setImportError] = useState<string>();
  const [state, setState] = useState<ViewerState>(() => {
    if (embedded) return { kind: "loading" };
    if (
      import.meta.env.DEV ||
      new URLSearchParams(window.location.search).has("example")
    )
      return {
        kind: "ready",
        document: inspectDocument(
          "example",
          defaultFixture.path,
          fixtureSource(defaultFixture),
        ),
      };
    return { kind: "home", githubAvailable: false };
  });
  const dirtyDraftStep = useRef<
    | {
        documentId: string;
        revision: number;
        latest?: WorkflowDocument;
      }
    | undefined
  >(undefined);
  const [deferredDraftStep, setDeferredDraftStep] = useState<{
    documentId: string;
    revision: number;
  }>();

  const setDraftStepDirty = useCallback(
    (document: WorkflowDocument, dirty: boolean) => {
      if (document.sourceKind !== "draft") return;
      const held = dirtyDraftStep.current;
      if (dirty) {
        if (held?.documentId !== document.documentId) {
          dirtyDraftStep.current = {
            documentId: document.documentId,
            revision: document.revision,
          };
        }
        return;
      }
      if (held?.documentId !== document.documentId) return;
      dirtyDraftStep.current = undefined;
      setDeferredDraftStep(undefined);
      const latest = held.latest;
      if (latest) setState((current) => updateVisibleDraft(current, latest));
    },
    [],
  );

  const deferDraftStepUpdate = useCallback((next: WorkflowDocument) => {
    const held = dirtyDraftStep.current;
    if (
      next.sourceKind !== "draft" ||
      held?.documentId !== next.documentId ||
      next.revision <= held.revision
    )
      return false;
    if (
      !held.latest ||
      next.revision > held.latest.revision ||
      (next.revision === held.latest.revision &&
        next.accepted &&
        !held.latest.accepted)
    ) {
      held.latest = next;
      setDeferredDraftStep({
        documentId: next.documentId,
        revision: next.revision,
      });
    }
    return true;
  }, []);

  useEffect(() => {
    if (!embedded) return;

    const app = new App(
      { name: "Daggler", version: "0.0.0" },
      { availableDisplayModes: ["inline", "fullscreen", "pip"] },
    );
    const extensions = new OpenAIExtensions(app);
    let disposed = false;
    let fileEntrypoint = false;
    let stopWatching: (() => void) | undefined;
    let activeLink: string | undefined;
    const receivedCreations = new Set<string>();
    let interruptedRead = readPendingGitHubRead();
    let requestedEnvironment = Boolean(resourceEnvironment.current);

    function refreshHomeEnvironment() {
      if (requestedEnvironment) return;
      requestedEnvironment = true;
      void connected
        .then(() => {
          if (!disposed)
            return app.callServerTool({
              name: "get_workflow_environment",
              arguments: {},
            });
        })
        .then((result) => {
          if (disposed || !result || result.isError) return;
          const reported = environmentSchema.safeParse(
            result.structuredContent,
          );
          if (reported.success) setEnvironment(reported.data);
        })
        .catch(() => {});
    }

    function takeInterruptedRead(entrypoint: string) {
      const pending = interruptedRead;
      interruptedRead = undefined;
      if (pending?.entrypoint === entrypoint) return pending.request;
      if (pending) savePendingGitHubRead(undefined);
    }

    let composerRectangles: unknown;
    const positionDialog = () =>
      positionDialogClearOfComposer(composerRectangles);
    window.addEventListener("resize", positionDialog);

    const applyHostContext = (context?: McpUiHostContext) => {
      if (context?.displayMode && context.displayMode !== "fullscreen") {
        composerRectangles = undefined;
        positionDialog();
      } else if (context && "openai/occludingRects" in context) {
        composerRectangles = context["openai/occludingRects"];
        positionDialog();
      }
      const variables = context?.styles?.variables;
      if (variables) {
        applyHostStyleVariables(variables);
        const { style } = document.documentElement;
        for (const [sdkColor, hostColor] of Object.entries(hostColorAliases)) {
          const value = variables[hostColor];
          if (value !== undefined)
            style.setProperty(sdkColor, value ? `var(${hostColor})` : "");
        }
      }
      if (context?.theme) {
        setTheme(context.theme);
      }
      if (context?.displayMode) {
        setDisplayMode(context.displayMode);
        if (context.displayMode !== "inline") setInlineDetails(false);
      }
      if (context?.availableDisplayModes) {
        setCanPin(context.availableDisplayModes.includes("pip"));
        setCanFullscreen(context.availableDisplayModes.includes("fullscreen"));
      }
    };

    async function followDeepLink() {
      const link = extensions.deepLink.getCurrent()?.url;
      if (disposed || fileEntrypoint || !link || link === activeLink) return;
      const home = link === "/";
      if (home) refreshHomeEnvironment();
      if (home && !activeLink) {
        // Native root links can open the app before delivering a tool result.
        setState((current) =>
          current.kind === "loading"
            ? { kind: "home", githubAvailable: false }
            : current,
        );
        return;
      }
      activeLink = home ? undefined : link;
      const id = ++requestId.current;
      history.current = [];
      const linkedRead = home ? undefined : deepLinkTool(link);
      const tool = home
        ? { name: "open_daggler_workspace", arguments: {} }
        : linkedRead;
      if (!tool) {
        setState({ kind: "error", message: "This Daggler link is invalid." });
        return;
      }
      const retry = takeInterruptedRead(link);
      if (retry) {
        setState(interruptedReadView(retry));
        return;
      }
      savePendingGitHubRead(
        linkedRead ? { entrypoint: link, request: linkedRead } : undefined,
      );
      setState({ kind: "loading" });
      try {
        const result = await app.callServerTool(tool);
        if (disposed || id !== requestId.current) return;
        if (result._meta?.privateDraftsAvailable === true)
          setPrivateDraftsAvailable(true);
        const next = toolView(result, linkedRead);
        if (linkedRead && next.kind !== "error")
          savePendingGitHubRead(undefined);
        setState(next);
      } catch {
        if (!disposed && id === requestId.current) {
          setState({
            kind: "error",
            message: home
              ? "Daggler could not open."
              : "The linked GitHub view could not be loaded.",
            retry: linkedRead,
          });
        }
      }
    }

    app.addEventListener("hostcontextchanged", (context) => {
      applyHostContext(context);
      if (activeHost.current) void followDeepLink();
    });
    app.addEventListener("toolinput", async ({ arguments: args }) => {
      const input = OpenAIFileEntrypointInputSchema.safeParse(args);
      if (!input.success) return;

      stopWatching?.();
      fileEntrypoint = true;
      const id = ++requestId.current;
      setState({ kind: "loading" });
      try {
        await connected;
        if (disposed || id !== requestId.current) return;
        const resources = extensions.resources;
        if (!resources)
          throw new Error(
            "This host did not grant access to the selected file.",
          );

        const { name, resourceUri } = input.data.file;
        const version = await readFileVersion(resources, resourceUri);
        if (disposed || id !== requestId.current) return;
        const doc = inspectDocument("provided", name, version.source);
        doc.initialView = "source";
        doc.hostFile = writableFile(version);
        const label = (name.split(/[\\/]/).at(-1) ?? "").slice(0, 255);
        doc.hostWorkflow = { label };
        setState({ kind: "ready", document: doc });
        if (resourceEnvironment.current?.transport !== "http") {
          void app
            .callServerTool({ name: "get_open_workflow_path", arguments: {} })
            .then((result) => {
              const path = result.structuredContent?.path;
              if (
                disposed ||
                id !== requestId.current ||
                result.isError ||
                !validWorkflowPath(path) ||
                path.split("/").at(-1) !== label
              )
                return;
              setState((current) =>
                current.kind === "ready" &&
                current.document.documentId === doc.documentId
                  ? {
                      kind: "ready",
                      document: {
                        ...current.document,
                        hostWorkflow: { label, workspacePath: path },
                      },
                    }
                  : current,
              );
            })
            .catch(() => {});
        }
        let active = true;
        let sequence = 0;
        const remove = resources.addUpdateHandler(async (notification) => {
          if (!active || notification.params.uri !== resourceUri) return;
          const started = ++sequence;
          try {
            const latest = await readFileVersion(resources, resourceUri);
            if (!active || disposed || started !== sequence) return;
            setState((current) =>
              current.kind === "ready" &&
              current.document.documentId === doc.documentId
                ? {
                    kind: "ready",
                    document: receiveFileVersion(current.document, latest),
                  }
                : current,
            );
          } catch {
            /* The version-checked Save still detects a conflicting update. */
          }
        });
        void resources.subscribe({ uri: resourceUri }).catch(() => {});
        stopWatching = () => {
          active = false;
          remove();
          void resources.unsubscribe({ uri: resourceUri }).catch(() => {});
        };
      } catch (error) {
        if (!disposed && id === requestId.current) {
          setState({
            kind: "error",
            message:
              error instanceof Error && error.message === largeFileMessage
                ? largeFileMessage
                : "Daggler could not read the selected YAML file through the host.",
          });
        }
      }
    });

    app.addEventListener("toolresult", (result) => {
      const link = extensions.deepLink.getCurrent()?.url;
      if (disposed || fileEntrypoint || activeLink || (link && link !== "/"))
        return;
      try {
        const next = toolView(result);
        const data = result.structuredContent;
        if (next.kind === "ready" && next.document.sourceKind === "draft") {
          if (deferDraftStepUpdate(next.document)) return;
          if (typeof data?.resultingRevision === "number") {
            // Chat edits may arrive in an existing view or a newly rendered card.
            const initialDelivery = requestId.current === 0;
            if (initialDelivery) ++requestId.current;
            setState((current) =>
              initialDelivery && current.kind === "loading"
                ? next
                : updateVisibleDraft(current, next.document),
            );
            setPrivateDraftsAvailable(true);
            return;
          }
          const creation = data?.creationOperationId;
          if (typeof creation === "string") {
            if (receivedCreations.has(creation)) {
              setState((current) => updateVisibleDraft(current, next.document));
              return;
            }
            receivedCreations.add(creation);
          }
        }
        ++requestId.current;
        history.current = [];
        setInlineDetails(false);
        if (
          result._meta?.privateDraftsAvailable === true ||
          result.structuredContent?.sourceKind === "draft"
        )
          setPrivateDraftsAvailable(true);
        if (next.kind === "home") refreshHomeEnvironment();
        const retry = takeInterruptedRead("/");
        if (
          retry &&
          (next.kind === "error" ||
            next.kind === "github" ||
            next.kind === "home" ||
            (next.kind === "ready" && next.document.sourceKind === "example"))
        ) {
          setState(interruptedReadView(retry));
        } else {
          setState((current) =>
            next.kind === "ready" &&
            next.document.sourceKind === "draft" &&
            current.kind === "ready" &&
            next.document.documentId === current.document.documentId
              ? updateVisibleDraft(current, next.document)
              : next,
          );
        }
      } catch {
        setState({
          kind: "error",
          message: "The host did not return a readable workflow.",
        });
      }
    });

    const connected = app.connect().then(() => {
      if (disposed) return;
      activeHost.current = { app, extensions };
      setCanExport(Boolean(app.getHostCapabilities()?.downloadFile));
      applyHostContext(app.getHostContext());
      setCanAsk(true);
      if (!fileEntrypoint) void followDeepLink();
    });
    void connected.catch(() => {
      if (!disposed && requestId.current === 0) {
        setState({
          kind: "error",
          message: "Daggler could not connect to the host.",
        });
      }
    });

    return () => {
      window.removeEventListener("resize", positionDialog);
      positionDialogClearOfComposer(undefined);
      disposed = true;
      stopWatching?.();
      activeHost.current = null;
      void app.close().catch(() => {});
    };
  }, []);

  async function openWorkspace() {
    const host = activeHost.current;
    if (host && canFullscreen) {
      try {
        const result = await host.app.requestDisplayMode({
          mode: "fullscreen",
        });
        if (result.mode === "fullscreen") {
          setDisplayMode(result.mode);
          return;
        }
      } catch {
        // Hosts can decline individual requests after advertising fullscreen.
      }
    }
    setInlineDetails(true);
  }

  async function pinRun() {
    const host = activeHost.current;
    if (!canPin || !host) return false;
    try {
      const result = await host.app.requestDisplayMode({ mode: "pip" });
      setDisplayMode(result.mode);
      return result.mode === "pip";
    } catch {
      return false;
    }
  }

  const askChatGPT: AskChatGPT = async (
    text,
    send = false,
    target = "active",
  ) => {
    const host = activeHost.current;
    const draft = host?.extensions.message;
    const rejected = {
      kind: "rejected" as const,
      canOpenNewChat: Boolean(draft) && !send && target === "active",
    };
    if (!host || !canAsk || (target === "new" && (send || !draft)))
      return rejected;
    if (!draft && (!send || !host.app.getHostCapabilities()?.message?.text))
      return rejected;

    const message = {
      role: "user" as const,
      content: [{ type: "text" as const, text }],
    };
    try {
      const result = draft
        ? await draft.send({
            ...message,
            _meta: { "openai/message": { target, send } },
          })
        : await host.app.sendMessage(message);
      if (result.isError) return rejected;
      const receipt = send
        ? "Follow-up sent to chat."
        : target === "new"
          ? "Editable prompt opened in a new chat."
          : "Follow-up added to your composer.";
      return { kind: "accepted", text: receipt };
    } catch {
      return rejected;
    }
  };

  async function openLocalFile(file: File) {
    const id = requestId.current;
    const attempt = ++importAttempt.current;
    setImportError(undefined);
    try {
      if (file.size > maxWorkflowBytes) throw new Error(largeFileMessage);
      const source = await file.text();
      if (id === requestId.current && attempt === importAttempt.current) {
        const document = inspectDocument("provided", file.name, source);
        ++requestId.current;
        setInlineDetails(true);
        setState({
          kind: "ready",
          document: { ...document, initialView: "source" },
        });
      }
    } catch (error) {
      if (id === requestId.current && attempt === importAttempt.current) {
        setImportError(
          error instanceof Error && error.message === largeFileMessage
            ? largeFileMessage
            : "The selected file could not be read.",
        );
      }
    }
  }

  function createWorkflow(path: string, source: string) {
    setInlineDetails(true);
    const document = inspectDocument("provided", path, source);
    ++requestId.current;
    history.current.push(state);
    setState({ kind: "ready", document: { ...document, newFile: true } });
  }

  function openFixture(fixture: WorkspaceFixture) {
    if (
      state.kind === "ready" &&
      state.document.fixture &&
      state.document.fixture.path === fixture.path &&
      state.document.fixture.ref.kind === fixture.ref.kind &&
      state.document.fixture.ref.name === fixture.ref.name &&
      state.document.fixture.repository === fixture.repository
    )
      return;
    ++requestId.current;
    history.current.push(state);
    setInlineDetails(true);
    setState({
      kind: "ready",
      document: {
        ...inspectDocument("provided", fixture.path, fixtureSource(fixture)),
        fixture,
      },
    });
  }

  function openWorkspaceHome() {
    if (activeHost.current) {
      void openGitHubTool(
        "open_daggler_workspace",
        {},
        { retainPrevious: false },
      );
      return;
    }
    ++requestId.current;
    setState({ kind: "home", githubAvailable: false });
  }

  async function openGitHubTool(
    name: string,
    args: Record<string, unknown>,
    {
      retainPrevious = true,
      restoreRuns = false,
      runHistory,
    }: GitHubToolOptions = {},
  ) {
    const host = activeHost.current;
    if (!host) return;
    const tool = { name, arguments: args };
    const parsed = githubReadRequestSchema.safeParse(tool);
    const retry = parsed.success ? parsed.data : undefined;
    const id = ++requestId.current;
    if (
      restoreRuns &&
      name === "list_workflow_runs" &&
      state.kind === "github" &&
      state.runHistory
    ) {
      const runs = state.runHistory;
      const index = history.current
        .map((prior) => (prior.kind === "github" ? prior.view : undefined))
        .lastIndexOf(runs);
      if (index >= 0) history.current.splice(index);
      else if (retainPrevious) history.current.push(state);
      setState({ kind: "github", view: runs });
      return;
    }
    let originRuns = runHistory;
    if (name === "get_workflow_run" && !originRuns) {
      if (state.kind === "github") {
        if (state.view.kind === "github-runs") originRuns = state.view;
        if (
          state.view.kind === "github-run" &&
          state.view.run.id === args.runId
        )
          originRuns = state.runHistory;
      } else if (
        state.kind === "error" &&
        state.retry?.name === "get_workflow_run"
      ) {
        originRuns = state.runHistory;
      }
    }
    if (retainPrevious) {
      if (state.kind === "github" && state.view.kind === "github-run") {
        const { run, repository } = state.view;
        const log =
          retry?.name === "get_job_log" || retry?.name === "get_failed_job_log"
            ? retry.arguments
            : undefined;
        const logReturn =
          log &&
          log.runId === run.id &&
          log.attempt === run.attempt &&
          log.owner === repository.owner &&
          log.repo === repository.name
            ? { jobId: log.jobId, stepNumber: log.stepNumber }
            : undefined;
        history.current.push({ ...state, logReturn });
      } else {
        history.current.push(state);
      }
    }
    savePendingGitHubRead(
      retry
        ? {
            entrypoint: host.extensions.deepLink.getCurrent()?.url ?? "/",
            request: retry,
          }
        : undefined,
    );
    setState({
      kind: "loading",
      message:
        name === "list_repositories" ? "Loading repositories…" : undefined,
    });
    try {
      const result = await host.app.callServerTool(tool);
      if (id !== requestId.current) return;
      if (result._meta?.privateDraftsAvailable === true)
        setPrivateDraftsAvailable(true);
      let next = toolView(result, retry);
      if (
        originRuns &&
        next.kind === "github" &&
        next.view.kind === "github-run"
      ) {
        const { repository, run } = next.view;
        if (
          originRuns.repository.owner.toLowerCase() ===
            repository.owner.toLowerCase() &&
          originRuns.repository.name.toLowerCase() ===
            repository.name.toLowerCase() &&
          originRuns.runs.some(({ id }) => id === run.id)
        ) {
          next = { ...next, runHistory: originRuns };
        }
      } else if (originRuns && next.kind === "error") {
        next = { ...next, runHistory: originRuns };
      }
      if (
        tool.name === "list_repositories" &&
        tool.arguments.includeDefault === true &&
        next.kind === "github" &&
        next.view.kind === "github-repositories" &&
        next.view.defaultRepository
      ) {
        const { owner, repo, repositoryId } = next.view.defaultRepository;
        const runsResult = await host.app
          .callServerTool({
            name: "list_workflow_runs",
            arguments: { owner, repo, expectedRepositoryId: repositoryId },
          })
          .catch(() => undefined);
        if (id !== requestId.current) return;
        const runs = runsResult && toolView(runsResult);
        next =
          runs?.kind === "github" && runs.view.kind === "github-runs"
            ? runs
            : {
                ...next,
                view: { ...next.view, defaultRepositoryUnavailable: true },
              };
      }
      if (retry && next.kind !== "error") savePendingGitHubRead(undefined);
      setState(next);
    } catch {
      if (id === requestId.current) {
        setState({
          kind: "error",
          message: "The GitHub request could not be completed.",
          retry,
          runHistory: originRuns,
        });
      }
    }
  }

  function goBack() {
    const prior = history.current.pop();
    if (prior) {
      ++requestId.current;
      setState(
        prior.kind === "home" &&
          state.kind === "ready" &&
          state.document.newFile
          ? { ...prior, pendingWorkflow: state.document }
          : prior,
      );
    }
  }

  function resumeWorkflow() {
    if (state.kind !== "home" || !state.pendingWorkflow) return;
    const { pendingWorkflow, ...home } = state;
    ++requestId.current;
    history.current.push(home);
    setState({ kind: "ready", document: pendingWorkflow });
  }

  function openGitHubLink(url: string) {
    void activeHost.current?.app.openLink({ url }).catch(() => {});
  }

  function editYaml(documentId: string, source: string) {
    setState((current) => {
      if (current.kind !== "ready") return current;
      const { document } = current;
      if (
        document.documentId !== documentId ||
        document.sourceKind === "draft" ||
        isRepositorySnapshot(document) ||
        document.localOrigin?.ref ||
        document.source === source
      )
        return current;
      return {
        kind: "ready",
        document: {
          ...document,
          sourceKind: "provided",
          source,
          accepted: false,
          revision: document.revision + 1,
          inspection: inspectWorkflow(source),
          diff: createWorkflowDiff(
            document.base,
            source,
            document.path ?? undefined,
          ),
        },
      };
    });
  }

  async function editWorkflow(
    document: WorkflowDocument,
    command: WorkflowEditCommand,
  ) {
    if (editInFlight.current) return "An edit is already in progress.";
    if (
      dirtyDraftStep.current?.documentId === document.documentId &&
      dirtyDraftStep.current.latest
    )
      return "Copy your unfinished step edit before opening the newer draft revision.";
    if (isRepositorySnapshot(document))
      return "Create a private draft to edit this GitHub revision.";
    if (document.localOrigin?.ref)
      return "Open the working tree to edit this local workflow.";
    if (document.sourceKind !== "draft") {
      const edit = applyWorkflowEdit(
        {
          source: document.source,
          path: document.path ?? undefined,
          revision: document.revision,
        },
        { expectedRevision: document.revision, commands: [command] },
      );
      if (!edit.ok) return edit.message;
      if (edit.changed)
        setState({
          kind: "ready",
          document: {
            ...document,
            source: edit.source,
            accepted: false,
            revision: edit.revision,
            inspection: edit.inspection,
            diff: createWorkflowDiff(
              document.base,
              edit.source,
              document.path ?? undefined,
            ),
          },
        });
      return;
    }
    const host = activeHost.current;
    if (!host)
      return "Open this private draft in the connected host to edit it.";
    const args = {
      draftId: document.documentId,
      expectedRevision: document.revision,
      operationId: crypto.randomUUID(),
      commands: [command],
    };
    const id = requestId.current;
    editInFlight.current = true;
    try {
      const response = await host.app.callServerTool({
        name: "apply_workflow_edit",
        arguments: args,
      });
      const next = toolView(response);
      if (next.kind === "error") return next.message;
      if (
        next.kind !== "ready" ||
        next.document.sourceKind !== "draft" ||
        next.document.documentId !== document.documentId ||
        next.document.path !== document.path ||
        next.document.revision < document.revision
      )
        return "The host did not confirm the edit in this draft.";
      if (id === requestId.current)
        setState((current) => updateVisibleDraft(current, next.document));
    } catch {
      return "The edit could not be confirmed. Refresh the draft before trying again.";
    } finally {
      editInFlight.current = false;
    }
  }

  async function reviewWorkflow(
    document: WorkflowDocument,
    decision: DraftDecision,
  ) {
    if (editInFlight.current)
      return { message: "A draft operation is already in progress." };
    if (document.sourceKind !== "draft") {
      const discard = decision === "discard";
      const source = discard ? document.base : document.source;
      const revision = discard ? document.revision + 1 : document.revision;
      setState({
        kind: "ready",
        document: {
          ...document,
          source,
          revision,
          accepted: !discard,
          diff: discard ? "" : document.diff,
          inspection: inspectWorkflow(source),
        },
      });
      return {
        message: discard
          ? `Restored the base YAML in draft revision ${revision}.`
          : `Accepted draft revision ${revision}.`,
      };
    }
    const host = activeHost.current;
    if (!host)
      return { message: "Open this private draft in the connected host." };
    const id = requestId.current;
    const traceId = crypto.randomUUID();
    editInFlight.current = true;
    try {
      const response = await host.app.callServerTool({
        name: "review_workflow_draft",
        _meta: { [draftReviewTraceKey]: traceId },
        arguments: {
          draftId: document.documentId,
          expectedRevision: document.revision,
          decision,
        },
      });
      const next = toolView(response);
      if (next.kind === "error")
        return {
          message: next.message,
          stale: response._meta?.code === "REVISION_CONFLICT",
        };
      if (
        next.kind !== "ready" ||
        next.document.sourceKind !== "draft" ||
        next.document.documentId !== document.documentId ||
        next.document.path !== document.path ||
        (decision === "accept"
          ? !next.document.accepted ||
            next.document.revision !== document.revision ||
            next.document.source !== document.source ||
            next.document.diff !== document.diff
          : next.document.revision !== document.revision + 1 ||
            next.document.accepted ||
            Boolean(next.document.diff))
      ) {
        return {
          message: "The host did not confirm this review. Refresh the diff.",
          stale: true,
        };
      }
      if (id === requestId.current)
        setState((current) => updateVisibleDraft(current, next.document));
      const { revision } = next.document;
      return {
        message:
          decision === "accept"
            ? `Accepted draft revision ${revision}.`
            : `Restored the original YAML in draft revision ${revision}.`,
      };
    } catch (error) {
      const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "number" &&
        Number.isSafeInteger(error.code)
          ? error.code
          : undefined;
      console.warn(
        `Daggler draft review bridge rejected. Review reference ${traceId}. RPC code ${code ?? "unavailable"}.`,
      );
      const message =
        code === -32601
          ? "The host could not find the draft review action. Refresh the Daggler connection and reopen this draft."
          : "The host did not confirm the review. Refresh the diff to see the current draft.";
      return { message: `${message} Review reference ${traceId}.` };
    } finally {
      editInFlight.current = false;
    }
  }

  async function refreshDraft(
    document: WorkflowDocument,
    onCurrent?: (revision: number) => void,
  ) {
    const host = activeHost.current;
    if (!host) return "Open this private draft in the connected host.";
    if (editInFlight.current)
      return "A draft operation is already in progress.";
    const id = requestId.current;
    editInFlight.current = true;
    try {
      const response = await host.app.callServerTool({
        name: "get_workflow_draft",
        arguments: { draftId: document.documentId },
      });
      const next = toolView(response);
      if (next.kind === "error") return next.message;
      if (
        next.kind !== "ready" ||
        next.document.sourceKind !== "draft" ||
        next.document.documentId !== document.documentId ||
        next.document.path !== document.path ||
        next.document.revision < document.revision
      ) {
        return "The host did not return this draft.";
      }
      if (id === requestId.current) {
        if (deferDraftStepUpdate(next.document))
          return "A newer revision is available. Copy or discard your unfinished step edit before opening it.";
        setState((current) => updateVisibleDraft(current, next.document));
        onCurrent?.(next.document.revision);
      }
    } catch {
      return "The draft could not be refreshed.";
    } finally {
      editInFlight.current = false;
    }
  }

  async function saveNewFile(doc: WorkflowDocument) {
    const host = activeHost.current;
    if (!doc.newFile || !doc.path || !host || editInFlight.current)
      return "Open the new workflow in the paired workspace.";
    const id = requestId.current;
    editInFlight.current = true;
    try {
      const result = await host.app.callServerTool({
        name: "create_local_workflow_file",
        arguments: { path: doc.path, source: doc.source },
      });
      if (result.isError)
        return (
          result.content.find((c) => c.type === "text")?.text ??
          "The file could not be created."
        );
      if (result.structuredContent?.path !== doc.path)
        return "The workspace did not confirm this file.";
      if (id === requestId.current)
        setState((current) => {
          if (
            current.kind !== "ready" ||
            current.document.documentId !== doc.documentId
          )
            return current;
          return {
            kind: "ready",
            document: {
              ...current.document,
              newFile: false,
              base: doc.source,
              baseRevision: doc.revision,
              diff: createWorkflowDiff(
                doc.source,
                current.document.source,
                doc.path ?? undefined,
              ),
            },
          };
        });
      const reopened = await host.app
        .callServerTool({
          name: "read_local_workflow",
          arguments: { path: doc.path },
        })
        .catch(() => undefined);
      const version = reopened && pairedFileVersion(reopened, doc.path);
      if (version && id === requestId.current)
        setState((current) =>
          current.kind === "ready" &&
          current.document.documentId === doc.documentId
            ? {
                kind: "ready",
                document: receiveFileVersion(current.document, version),
              }
            : current,
        );
      return "Created " + doc.path + ".";
    } catch {
      return "The workspace did not confirm creation. Check the file before retrying.";
    } finally {
      editInFlight.current = false;
    }
  }

  async function saveHostFile(document: WorkflowDocument) {
    const host = activeHost.current;
    const file = document.hostFile;
    if (!host || !file || !document.diff)
      return "There are no file changes to save.";
    if (document.externalFile)
      return "Review the external change before saving.";
    const paired = file.uri.startsWith("paired:");
    const resources = host.extensions.resources;
    if (!paired && !resources) return "This host cannot write the file.";
    if (editInFlight.current) return "An edit is already in progress.";
    const id = requestId.current;
    editInFlight.current = true;
    ++fileWrites.current;
    try {
      let latest: FileVersion | undefined;
      let savedEtag: string | undefined;
      if (paired && document.path) {
        const result = await host.app.callServerTool({
          name: "save_local_workflow",
          arguments: {
            path: document.path,
            ifMatch: file.etag,
            source: document.source,
          },
        });
        const version = pairedFileVersion(result, document.path);
        if (result.structuredContent?.outcome === "conflict") latest = version;
        if (
          result.structuredContent?.outcome === "saved" &&
          version?.source === document.source
        )
          savedEtag = version.etag;
        if (!savedEtag && !latest)
          return (
            result.content.find((entry) => entry.type === "text")?.text ??
            "Daggler could not confirm the save."
          );
      } else if (resources) {
        const result = await resources.write(file.uri, {
          ifMatch: file.etag,
          text: document.source,
        });
        if (result.outcome === "conflict")
          latest = await readFileVersion(resources, file.uri).catch(
            () => undefined,
          );
        else if (result.outcome === "too-large")
          return "The file exceeds the host’s save limit.";
        else savedEtag = result.etag;
      }
      if (id === requestId.current && (latest || savedEtag)) {
        setState((current) => {
          if (
            current.kind !== "ready" ||
            current.document.documentId !== document.documentId
          )
            return current;
          if (latest)
            return {
              kind: "ready",
              document: receiveFileVersion(current.document, latest),
            };
          return {
            kind: "ready",
            document: {
              ...current.document,
              base: document.source,
              baseRevision: document.revision,
              accepted: false,
              diff: createWorkflowDiff(
                document.source,
                current.document.source,
                document.path ?? undefined,
              ),
              hostFile: { uri: file.uri, etag: savedEtag! },
            },
          };
        });
      }
      return savedEtag
        ? paired
          ? "Saved to the local checkout."
          : "Saved through the host."
        : "This file changed outside Daggler. Review the latest file before saving.";
    } catch {
      return "The save could not be confirmed. Reopen the file to verify its contents.";
    } finally {
      editInFlight.current = false;
    }
  }

  async function exportYaml(doc: WorkflowDocument) {
    const name = doc.path?.split("/").at(-1) || "workflow.yml";
    const host = activeHost.current;
    try {
      if (host) {
        const result = await host.app.downloadFile({
          contents: [
            {
              type: "resource",
              resource: {
                uri: "file:///" + encodeURIComponent(name),
                mimeType: "application/yaml",
                text: doc.source,
              },
            },
          ],
        });
        return result.isError
          ? "The host declined the download."
          : "Exported " + name + ".";
      }
      const url = URL.createObjectURL(
        new Blob([doc.source], { type: "application/yaml" }),
      );
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return "Exported " + name + ".";
    } catch {
      return "Could not download the YAML. Use Copy YAML.";
    }
  }

  function resolveFile(doc: WorkflowDocument, choice: "buffer" | "file") {
    const version = doc.externalFile;
    if (!version) return;
    setState((current) =>
      current.kind === "ready" &&
      current.document.documentId === doc.documentId &&
      current.document.externalFile === version
        ? {
            kind: "ready",
            document: receiveFileVersion(current.document, version, choice),
          }
        : current,
    );
  }

  const shareSelection = useCallback(
    function (text?: string, title = "Workflow", description?: string) {
      const host = activeHost.current;
      if (
        !host ||
        (!host.extensions.modelContext &&
          !host.app.getHostCapabilities()?.updateModelContext?.text)
      )
        return;
      const selection = text ? JSON.stringify([text, title, description]) : "";
      if (
        !text &&
        previouslySharedSelection.current === undefined &&
        !contextMayBeAttached.current
      )
        return;
      if (previouslySharedSelection.current === selection) return;
      previouslySharedSelection.current = selection;
      const content = text
        ? [
            {
              type: "text" as const,
              text,
              _meta: {
                "openai/group": { title },
                "openai/title": title,
                "openai/description": description,
              },
            },
          ]
        : [];
      pendingSelection.current = pendingSelection.current.then(async () => {
        if (
          activeHost.current !== host ||
          previouslySharedSelection.current !== selection
        )
          return;
        const update = (blocks: typeof content) =>
          host.app.updateModelContext({ content: blocks });
        if (text) contextMayBeAttached.current = true;
        try {
          await update(content);
          contextMayBeAttached.current = Boolean(text);
        } catch {
          if (previouslySharedSelection.current !== selection) return;
          previouslySharedSelection.current = undefined;
          if (text) {
            // A rejected replacement may leave the previous selection attached.
            // Try to remove it so a chat turn cannot inherit old selection data.
            try {
              await update([]);
              contextMayBeAttached.current = false;
            } catch {
              // The explicit editable handoff does not depend on model context.
            }
          }
        }
      });
    },
    [canAsk],
  );

  const callWorkflowTool: WorkflowTool = useCallback(async (name, args) => {
    const host = activeHost.current;
    if (!host) throw new Error("Open this workflow in the connected host.");
    return host.app.callServerTool({ name, arguments: args });
  }, []);
  const currentFile = state.kind === "ready" ? state.document : undefined;
  const draftId =
    currentFile?.sourceKind === "draft" ? currentFile.documentId : undefined;
  useEffect(() => {
    if (!draftId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (
        !editInFlight.current &&
        window.document.visibilityState !== "hidden"
      ) {
        const id = requestId.current;
        try {
          const result = await callWorkflowTool("get_workflow_draft", {
            draftId,
          });
          if (active && !editInFlight.current && id === requestId.current) {
            const next = toolView(result);
            if (
              next.kind === "ready" &&
              next.document.documentId === draftId &&
              !deferDraftStepUpdate(next.document)
            )
              setState((current) => updateVisibleDraft(current, next.document));
          }
        } catch {
          // Refresh diff remains available if the host cannot read in the background.
        }
      }
      if (active) timer = setTimeout(refresh, 4000);
    }
    timer = setTimeout(refresh, 4000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [draftId, callWorkflowTool, deferDraftStepUpdate]);
  const pairedPath = currentFile?.hostFile?.uri.startsWith("paired:")
    ? currentFile.path
    : null;
  const pairedId = pairedPath ? currentFile?.documentId : undefined;
  useEffect(() => {
    if (!pairedPath || !pairedId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (
        !editInFlight.current &&
        window.document.visibilityState !== "hidden"
      ) {
        try {
          const previousWrite = fileWrites.current;
          const result = await callWorkflowTool("read_local_workflow", {
            path: pairedPath!,
          });
          if (!active) return;
          const version = pairedFileVersion(result, pairedPath!);
          if (
            version &&
            !editInFlight.current &&
            previousWrite === fileWrites.current
          )
            setState((current) => {
              if (
                current.kind !== "ready" ||
                current.document.documentId !== pairedId ||
                current.document.hostFile?.etag === version.etag ||
                current.document.externalFile?.etag === version.etag
              )
                return current;
              return {
                kind: "ready",
                document: receiveFileVersion(current.document, version),
              };
            });
        } catch {
          /* Preserve the editor buffer when the checkout cannot be read. */
        }
      }
      if (active) timer = setTimeout(refresh, 1500);
    }
    timer = setTimeout(refresh, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pairedPath, pairedId, callWorkflowTool]);
  return {
    state,
    environment,
    callWorkflowTool,
    canPin,
    pinRun,
    isPinned: displayMode === "pip",
    theme,
    openFixture,
    showInlineCard: displayMode === "inline" && !inlineDetails,
    nativeWorkspace: displayMode === "fullscreen",
    openWorkspace,
    importError,
    askChatGPT: canAsk ? askChatGPT : undefined,
    openLocalFile:
      !embedded || environment?.transport === "stdio"
        ? openLocalFile
        : undefined,
    createWorkflow,
    resumeWorkflow,
    privateDraftsAvailable,
    openWorkspaceHome,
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
    exportYaml: canExport ? exportYaml : undefined,
    openGitHubTool,
    openGitHubLink,
    goBack,
    canGoBack: history.current.length > 0,
  };
}
