import { WORKFLOW_EXAMPLE, type WorkflowEditCommand } from "@daggler/workflow";
import {
  applyDocumentTheme,
  type App,
  type McpUiDisplayMode,
} from "@modelcontextprotocol/ext-apps";
import {
  useApp,
  useDocumentTheme,
  useHostStyles,
} from "@modelcontextprotocol/ext-apps/react";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  environmentSchema,
  inspectDocument,
  largeFileMessage,
  maxWorkflowBytes,
  parseDraftDocument,
  parseSafeHttpsUrl,
  parseToolResult,
  type ClaudeAppView,
  type WorkflowDocument,
  type WorkflowEnvironment,
} from "./workflow-document";

export type ClaudeHostBridge = {
  embedded: boolean;
  connected: boolean;
  theme: "light" | "dark";
  displayMode: McpUiDisplayMode;
  view: ClaudeAppView;
  environment: WorkflowEnvironment | undefined;
  canToggleFullscreen: boolean;
  canGoBack: boolean;
  goBack: () => void;
  readTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
  openTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
  editDraft: (
    draftId: string,
    expectedRevision: number,
    commands: WorkflowEditCommand[],
  ) => Promise<string | undefined>;
  saveLocalFile: (
    path: string,
    ifMatch: string,
    source: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  createLocalFile: (
    path: string,
    source: string,
  ) => Promise<
    { ok: true; filePath?: string } | { ok: false; message: string }
  >;
  sendToClaude: (text: string) => Promise<boolean>;
  updateContext: (text: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  toggleDisplayMode: () => Promise<void>;
  downloadYaml: (filename: string, content: string) => Promise<void>;
  setView: (view: ClaudeAppView) => void;
  updateDocument: (
    updater: (doc: WorkflowDocument) => WorkflowDocument,
  ) => void;
  openExample: () => void;
  openNewDocument: (path: string, source: string) => void;
  openLocalUpload: (file: File) => Promise<string | undefined>;
  retryLastRead: (() => void) | undefined;
};

const SESSION_RECOVERY_KEY = "daggler-claude:pendingRead";
const MAX_HISTORY = 50;

function readInitialEnvironment(): WorkflowEnvironment | undefined {
  const tag = document.querySelector<HTMLMetaElement>(
    'meta[name="daggler-environment"]',
  );
  if (!tag?.content) return undefined;
  try {
    const parsed = environmentSchema.safeParse(JSON.parse(tag.content));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function isEmbeddedFrame(): boolean {
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

function savePendingRead(name: string, args: Record<string, unknown>) {
  try {
    window.sessionStorage.setItem(
      SESSION_RECOVERY_KEY,
      JSON.stringify({ name, args }),
    );
  } catch {
    /* Ignore sandboxed storage failures. */
  }
}

function readPendingRead():
  { name: string; args: Record<string, unknown> } | undefined {
  try {
    const raw = window.sessionStorage.getItem(SESSION_RECOVERY_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      "name" in parsed &&
      typeof parsed.name === "string" &&
      "args" in parsed &&
      parsed.args &&
      typeof parsed.args === "object"
    ) {
      return {
        name: parsed.name,
        args: parsed.args as Record<string, unknown>,
      };
    }
  } catch {
    /* Ignore malformed storage entries. */
  }
  return undefined;
}

function clearPendingRead() {
  try {
    window.sessionStorage.removeItem(SESSION_RECOVERY_KEY);
  } catch {
    /* Ignore sandboxed storage failures. */
  }
}

function triggerBrowserDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/yaml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function extractEtag(meta: Record<string, unknown> | undefined) {
  const version = meta?.fileVersion;
  if (typeof version === "string" && version.length > 0) return version;
  if (version && typeof version === "object") {
    const etag = (version as { etag?: unknown }).etag;
    if (typeof etag === "string" && etag.length > 0) return etag;
  }
  return undefined;
}

function extractErrorText(result: CallToolResult, fallback: string) {
  const text = result.content.find((c) => c.type === "text");
  return text && "text" in text && text.text ? text.text : fallback;
}

function useSharedViewState(initialView: ClaudeAppView) {
  const [view, setView] = useState<ClaudeAppView>(initialView);
  const [history, setHistory] = useState<ClaudeAppView[]>([]);
  const [environment, setEnvironment] = useState<
    WorkflowEnvironment | undefined
  >(() => readInitialEnvironment());
  const [displayMode, setDisplayMode] = useState<McpUiDisplayMode>("inline");
  const lastReadRef = useRef<
    { name: string; args: Record<string, unknown> } | undefined
  >(readPendingRead());

  const pushView = useCallback((next: ClaudeAppView) => {
    setView((current) => {
      if (current.kind !== "loading") {
        setHistory((stack) => [...stack.slice(-(MAX_HISTORY - 1)), current]);
      }
      return next;
    });
  }, []);

  const goBack = useCallback(() => {
    setHistory((stack) => {
      if (!stack.length) return stack;
      const previous = stack[stack.length - 1]!;
      setView(previous);
      return stack.slice(0, -1);
    });
  }, []);

  const updateDocument = useCallback(
    (updater: (doc: WorkflowDocument) => WorkflowDocument) => {
      setView((current) =>
        current.kind === "ready"
          ? { kind: "ready", document: updater(current.document) }
          : current,
      );
    },
    [],
  );

  const openExample = useCallback(() => {
    pushView({
      kind: "ready",
      document: inspectDocument(
        "example",
        ".github/workflows/ci.yml",
        WORKFLOW_EXAMPLE,
      ),
    });
  }, [pushView]);

  const openNewDocument = useCallback(
    (path: string, source: string) => {
      const doc = inspectDocument("provided", path, source);
      doc.newFile = true;
      pushView({ kind: "ready", document: doc });
    },
    [pushView],
  );

  const openLocalUpload = useCallback(
    async (file: File) => {
      if (file.size > maxWorkflowBytes) {
        return largeFileMessage;
      }
      const text = await file.text();
      try {
        const doc = inspectDocument("provided", file.name, text);
        pushView({ kind: "ready", document: doc });
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : largeFileMessage;
      }
    },
    [pushView],
  );

  return {
    view,
    setView,
    pushView,
    canGoBack: history.length > 0,
    goBack,
    environment,
    setEnvironment,
    displayMode,
    setDisplayMode,
    lastReadRef,
    updateDocument,
    openExample,
    openNewDocument,
    openLocalUpload,
  };
}

export function useStandaloneClaudeBridge(): ClaudeHostBridge {
  const theme = useDocumentTheme();
  const shared = useSharedViewState({
    kind: "ready",
    document: inspectDocument(
      "example",
      ".github/workflows/ci.yml",
      WORKFLOW_EXAMPLE,
    ),
  });

  const unavailable = useCallback(async (): Promise<CallToolResult> => {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "Connect Daggler in Claude Desktop or Claude Code to run MCP server tools.",
        },
      ],
    };
  }, []);

  const sendToClaude = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* Clipboard may be blocked outside user gesture. */
    }
    return false;
  }, []);

  const updateContext = useCallback(async () => {}, []);

  const openExternal = useCallback(async (raw: string) => {
    const url = parseSafeHttpsUrl(raw);
    if (url) window.open(url.href, "_blank", "noopener,noreferrer");
  }, []);

  const toggleDisplayMode = useCallback(async () => {
    shared.setDisplayMode((mode) =>
      mode === "fullscreen" ? "inline" : "fullscreen",
    );
  }, [shared]);

  const downloadYaml = useCallback(
    async (filename: string, content: string) => {
      triggerBrowserDownload(filename, content);
    },
    [],
  );

  return {
    embedded: false,
    connected: false,
    theme,
    displayMode: shared.displayMode,
    view: shared.view,
    environment: shared.environment,
    canToggleFullscreen: true,
    canGoBack: shared.canGoBack,
    goBack: shared.goBack,
    readTool: unavailable,
    openTool: unavailable,
    editDraft: async () => "Connect Daggler in Claude to edit private drafts.",
    saveLocalFile: async () => ({
      ok: false,
      message: "Connect Daggler with a paired workspace to save files.",
    }),
    createLocalFile: async () => ({
      ok: false,
      message: "Connect Daggler with a paired workspace to create files.",
    }),
    sendToClaude,
    updateContext,
    openExternal,
    toggleDisplayMode,
    downloadYaml,
    setView: shared.setView,
    updateDocument: shared.updateDocument,
    openExample: shared.openExample,
    openNewDocument: shared.openNewDocument,
    openLocalUpload: shared.openLocalUpload,
    retryLastRead: undefined,
  };
}

export function useEmbeddedClaudeBridge(): ClaudeHostBridge {
  const shared = useSharedViewState({ kind: "loading" });
  const appRef = useRef<App | null>(null);
  const theme = useDocumentTheme();

  const { app, isConnected } = useApp({
    appInfo: { name: "daggler-claude", version: "0.1.0" },
    capabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    onAppCreated: (created) => {
      appRef.current = created;

      created.ontoolresult = (result) => {
        const next = parseToolResult(result);
        if (next.kind !== "error") clearPendingRead();
        shared.setView((current) => {
          if (
            next.kind === "ready" &&
            next.document.sourceKind === "draft" &&
            current.kind === "ready" &&
            current.document.sourceKind === "draft" &&
            current.document.documentId === next.document.documentId &&
            (next.document.revision < current.document.revision ||
              (next.document.revision === current.document.revision &&
                (current.document.accepted || !next.document.accepted)))
          ) {
            return current;
          }
          return next;
        });
      };

      created.ontoolcancelled = () => {
        shared.setView((current) =>
          current.kind === "loading"
            ? { kind: "error", message: "The tool call was cancelled." }
            : current,
        );
      };

      created.onhostcontextchanged = (ctx) => {
        if (ctx.theme) {
          applyDocumentTheme(ctx.theme);
          document.documentElement.dataset.theme = ctx.theme;
        }
        if (ctx.displayMode) shared.setDisplayMode(ctx.displayMode);
      };

      created.onteardown = async () => ({});
    },
  });

  useHostStyles(app, app?.getHostContext());

  useEffect(() => {
    if (!app || !isConnected) return;
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.displayMode) shared.setDisplayMode(ctx.displayMode);
    if (!shared.environment) {
      void app
        .callServerTool({ name: "get_workflow_environment", arguments: {} })
        .then((res) => {
          const parsed = environmentSchema.safeParse(res.structuredContent);
          if (parsed.success) shared.setEnvironment(parsed.data);
        })
        .catch(() => {});
    }
  }, [
    app,
    isConnected,
    shared.environment,
    shared.setDisplayMode,
    shared.setEnvironment,
  ]);

  const readTool = useCallback(
    async (name: string, args: Record<string, unknown> = {}) => {
      const currentApp = appRef.current;
      if (!currentApp) {
        return {
          isError: true,
          content: [
            { type: "text" as const, text: "Claude host is still connecting." },
          ],
        };
      }
      return currentApp.callServerTool({ name, arguments: args });
    },
    [],
  );

  const openTool = useCallback(
    async (name: string, args: Record<string, unknown> = {}) => {
      if (
        name.startsWith("list_") ||
        name.startsWith("get_") ||
        name.startsWith("open_")
      ) {
        savePendingRead(name, args);
        shared.lastReadRef.current = { name, args };
      }
      const result = await readTool(name, args);
      const next = parseToolResult(result);
      if (next.kind !== "error") clearPendingRead();
      shared.pushView(next);
      return result;
    },
    [readTool, shared],
  );

  const editDraft = useCallback(
    async (
      draftId: string,
      expectedRevision: number,
      commands: WorkflowEditCommand[],
    ) => {
      const result = await readTool("apply_workflow_edit", {
        draftId,
        expectedRevision,
        operationId: crypto.randomUUID(),
        commands,
      });
      if (result.isError) {
        return extractErrorText(result, "Could not update the private draft.");
      }
      const next = parseDraftDocument(
        result.structuredContent as Record<string, unknown> | undefined,
        result._meta as Record<string, unknown> | undefined,
      );
      if (!next) return "The server returned an unreadable draft revision.";
      shared.setView({ kind: "ready", document: next });
      return undefined;
    },
    [readTool, shared],
  );

  const saveLocalFile = useCallback(
    async (path: string, ifMatch: string, source: string) => {
      const result = await readTool("save_local_workflow", {
        path,
        ifMatch,
        source,
      });
      const meta = result._meta as Record<string, unknown> | undefined;
      const etag = extractEtag(meta);
      const diskSource =
        typeof meta?.source === "string" ? meta.source : undefined;
      const outcome = (
        result.structuredContent as { outcome?: unknown } | undefined
      )?.outcome;
      if (result.isError) {
        return {
          ok: false as const,
          message: extractErrorText(
            result,
            "Could not save the paired workflow file.",
          ),
        };
      }
      if (outcome === "conflict" && etag && diskSource !== undefined) {
        shared.updateDocument((doc) => ({
          ...doc,
          externalFile: { etag, source: diskSource },
        }));
        return {
          ok: false as const,
          message:
            "This file changed on disk outside Daggler. Review the latest version before overwriting.",
        };
      }
      if (etag) {
        shared.updateDocument((doc) => ({
          ...doc,
          base: source,
          diff: "",
          hostFile: { etag },
          externalFile: undefined,
        }));
      }
      return { ok: true as const };
    },
    [readTool, shared],
  );

  const createLocalFile = useCallback(
    async (path: string, source: string) => {
      const result = await readTool("create_local_workflow_file", {
        path,
        source,
      });
      if (result.isError) {
        return {
          ok: false as const,
          message: extractErrorText(
            result,
            "Could not create the workflow file.",
          ),
        };
      }
      const data = result.structuredContent as
        { path?: string; filePath?: string } | undefined;
      shared.updateDocument((doc) => ({
        ...doc,
        path: data?.path ?? path,
        base: source,
        diff: "",
        newFile: false,
        pairedFilePath: data?.filePath ?? doc.pairedFilePath,
        localOrigin: { ref: null, branch: null, revision: "" },
      }));
      return { ok: true as const, filePath: data?.filePath };
    },
    [readTool, shared],
  );

  // Sync live open workflow buffer edits from Claude chat tools (PR #110 parity).
  const activeDocId =
    shared.view.kind === "ready" ? shared.view.document.documentId : undefined;
  const activeSourceKind =
    shared.view.kind === "ready" ? shared.view.document.sourceKind : undefined;
  const activePath =
    shared.view.kind === "ready" ? shared.view.document.path : undefined;
  const activeSource =
    shared.view.kind === "ready" ? shared.view.document.source : undefined;
  const activeRevision =
    shared.view.kind === "ready" ? shared.view.document.revision : undefined;
  const activeHostEtag =
    shared.view.kind === "ready"
      ? shared.view.document.hostFile?.etag
      : undefined;

  useEffect(() => {
    if (!app || !isConnected || activeSourceKind !== "provided" || !activeDocId)
      return;
    if (shared.environment?.transport !== "stdio") return;
    let cancelled = false;
    let timer: number | undefined;
    let delay = 1500;

    async function sync() {
      if (cancelled || document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void sync(), delay);
        return;
      }
      try {
        const res = await app!.callServerTool({
          name: "sync_open_workflow",
          arguments: {
            editorId: activeDocId,
            source: activeSource ?? "",
            revision: activeRevision ?? 0,
          },
        });
        const replacement = (res._meta as { replacement?: unknown } | undefined)
          ?.replacement;
        if (
          !cancelled &&
          !res.isError &&
          typeof replacement === "string" &&
          replacement !== activeSource
        ) {
          shared.updateDocument((doc) =>
            doc.documentId === activeDocId
              ? {
                  ...doc,
                  source: replacement,
                  revision: doc.revision + 1,
                  chatEditRevision: (doc.chatEditRevision ?? 0) + 1,
                  inspection: inspectDocument(
                    doc.sourceKind,
                    doc.path,
                    replacement,
                  ).inspection,
                }
              : doc,
          );
        }
        delay = 1500;
      } catch {
        delay = Math.min(10_000, delay * 2);
      }
      if (!cancelled) timer = window.setTimeout(() => void sync(), delay);
    }

    timer = window.setTimeout(() => void sync(), delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    app,
    isConnected,
    activeDocId,
    activeSourceKind,
    activeSource,
    activeRevision,
    shared.environment?.transport,
    shared.updateDocument,
  ]);

  // Poll active paired local file for external changes.
  useEffect(() => {
    if (
      !app ||
      !isConnected ||
      activeSourceKind !== "provided" ||
      !activePath ||
      !activeHostEtag
    )
      return;
    let cancelled = false;
    let delay = 4000;
    let timer: number | undefined;

    async function pollFile() {
      if (cancelled || document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void pollFile(), delay);
        return;
      }
      try {
        const res = await app!.callServerTool({
          name: "read_local_workflow",
          arguments: { path: activePath },
        });
        const meta = res._meta as Record<string, unknown> | undefined;
        const etag = extractEtag(meta);
        const diskSource =
          typeof meta?.source === "string" ? meta.source : undefined;
        if (
          !cancelled &&
          !res.isError &&
          etag &&
          diskSource !== undefined &&
          etag !== activeHostEtag
        ) {
          shared.updateDocument((doc) =>
            doc.documentId === activeDocId
              ? { ...doc, externalFile: { etag, source: diskSource } }
              : doc,
          );
        }
        delay = 4000;
      } catch {
        delay = Math.min(20_000, delay * 2);
      }
      if (!cancelled) timer = window.setTimeout(() => void pollFile(), delay);
    }

    timer = window.setTimeout(() => void pollFile(), delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    app,
    isConnected,
    activeDocId,
    activeSourceKind,
    activePath,
    activeHostEtag,
    shared.updateDocument,
  ]);

  // Poll active private draft revisions while visible using get_workflow_draft.
  useEffect(() => {
    if (!app || !isConnected || activeSourceKind !== "draft" || !activeDocId)
      return;
    let cancelled = false;
    let delay = 2500;
    let timer: number | undefined;

    async function poll() {
      if (cancelled || document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void poll(), delay);
        return;
      }
      try {
        const res = await app!.callServerTool({
          name: "get_workflow_draft",
          arguments: { draftId: activeDocId },
        });
        const next = parseDraftDocument(
          res.structuredContent as Record<string, unknown> | undefined,
          res._meta as Record<string, unknown> | undefined,
        );
        if (
          !cancelled &&
          next &&
          next.documentId === activeDocId &&
          (next.revision > (activeRevision ?? 0) ||
            (next.revision === (activeRevision ?? 0) && next.accepted))
        ) {
          shared.setView({ kind: "ready", document: next });
        }
        delay = 2500;
      } catch {
        delay = Math.min(15_000, delay * 2);
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), delay);
    }

    timer = window.setTimeout(() => void poll(), delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [app, isConnected, activeSourceKind, activeDocId, activeRevision, shared]);

  const sendToClaude = useCallback(async (text: string) => {
    const currentApp = appRef.current;
    if (!currentApp) return false;
    try {
      const res = await currentApp.sendMessage({
        role: "user",
        content: [{ type: "text", text }],
      });
      return !res.isError;
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        /* Ignore clipboard failure. */
      }
      return false;
    }
  }, []);

  const updateContext = useCallback(async (text: string) => {
    const currentApp = appRef.current;
    if (!currentApp) return;
    try {
      await currentApp.updateModelContext({
        content: [{ type: "text", text }],
      });
    } catch {
      /* Host may not advertise context updates. */
    }
  }, []);

  const openExternal = useCallback(async (raw: string) => {
    const url = parseSafeHttpsUrl(raw);
    if (!url) return;
    const currentApp = appRef.current;
    if (currentApp) {
      try {
        await currentApp.openLink({ url: url.href });
        return;
      } catch {
        /* Fallback below if host denies openLink. */
      }
    }
    window.open(url.href, "_blank", "noopener,noreferrer");
  }, []);

  const toggleDisplayMode = useCallback(async () => {
    const currentApp = appRef.current;
    const next: McpUiDisplayMode =
      shared.displayMode === "fullscreen" ? "inline" : "fullscreen";
    if (!currentApp) {
      shared.setDisplayMode(next);
      return;
    }
    try {
      const res = await currentApp.requestDisplayMode({ mode: next });
      shared.setDisplayMode(res.mode);
    } catch {
      shared.setDisplayMode(next);
    }
  }, [shared]);

  const downloadYaml = useCallback(
    async (filename: string, content: string) => {
      const currentApp = appRef.current;
      if (currentApp) {
        try {
          const res = await currentApp.downloadFile({
            contents: [
              {
                type: "resource",
                resource: {
                  uri: `file:///${encodeURIComponent(filename)}`,
                  mimeType: "text/yaml",
                  text: content,
                },
              },
            ],
          });
          if (!res.isError) return;
        } catch {
          /* Fall back to browser download. */
        }
      }
      triggerBrowserDownload(filename, content);
    },
    [],
  );

  const retryLastRead = shared.lastReadRef.current
    ? () => {
        const last = shared.lastReadRef.current;
        if (!last) return;
        shared.setView({ kind: "loading" });
        void readTool(last.name, last.args).then((res) =>
          shared.setView(parseToolResult(res)),
        );
      }
    : undefined;

  return {
    embedded: true,
    connected: isConnected,
    theme,
    displayMode: shared.displayMode,
    view: shared.view,
    environment: shared.environment,
    canToggleFullscreen: true,
    canGoBack: shared.canGoBack,
    goBack: shared.goBack,
    readTool,
    openTool,
    editDraft,
    saveLocalFile,
    createLocalFile,
    sendToClaude,
    updateContext,
    openExternal,
    toggleDisplayMode,
    downloadYaml,
    setView: shared.setView,
    updateDocument: shared.updateDocument,
    openExample: shared.openExample,
    openNewDocument: shared.openNewDocument,
    openLocalUpload: shared.openLocalUpload,
    retryLastRead,
  };
}

export function isClaudeEmbeddedHost(): boolean {
  return isEmbeddedFrame();
}
