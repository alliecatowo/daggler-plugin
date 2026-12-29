import {
  useEffect,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { pairedFileVersion, receiveFileVersion } from "../host-workflow-file";
import {
  isRepositorySnapshot,
  maxWorkflowBytes,
  type WorkflowDocument,
} from "../workflow-document";
import type { WorkflowEnvironment, WorkflowTool } from "../workflow-lint";
import {
  toolView,
  updateVisibleDraft,
  type ViewerState,
} from "./tool-view-parser";

export function useDocumentPolling({
  currentFile,
  environment,
  hostReady,
  requestId,
  editInFlight,
  fileWrites,
  callWorkflowTool,
  deferDraftStepUpdate,
  editYaml,
  setState,
}: {
  currentFile: WorkflowDocument | undefined;
  environment: WorkflowEnvironment | undefined;
  hostReady: boolean;
  requestId: RefObject<number>;
  editInFlight: RefObject<boolean>;
  fileWrites: RefObject<number>;
  callWorkflowTool: WorkflowTool;
  deferDraftStepUpdate: (next: WorkflowDocument) => boolean;
  editYaml: (
    documentId: string,
    source: string,
    fromChat?: { revision: number; source: string },
  ) => void;
  setState: Dispatch<SetStateAction<ViewerState>>;
}) {
  const draftId =
    currentFile?.sourceKind === "draft" ? currentFile.documentId : undefined;

  useEffect(() => {
    if (!draftId || !hostReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
            ) {
              setState((current) => updateVisibleDraft(current, next.document));
            }
          }
        } catch {
          // Refresh diff remains available if the host cannot read in the background.
        }
      }
      if (active) timer = setTimeout(refresh, 4000);
    }
    const onVisibility = () => {
      if (window.document.visibilityState === "visible") {
        clearTimeout(timer);
        void refresh();
      }
    };
    window.document.addEventListener("visibilitychange", onVisibility);
    timer = setTimeout(refresh, 4000);
    return () => {
      active = false;
      clearTimeout(timer);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    draftId,
    hostReady,
    callWorkflowTool,
    deferDraftStepUpdate,
    editInFlight,
    requestId,
    setState,
  ]);

  const pairedPath = currentFile?.hostFile?.uri.startsWith("paired:")
    ? currentFile.path
    : null;
  const pairedId = pairedPath ? currentFile?.documentId : undefined;

  useEffect(() => {
    if (!pairedPath || !pairedId || !hostReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
          ) {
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
          }
        } catch {
          /* Preserve the editor buffer when the checkout cannot be read. */
        }
      }
      if (active) timer = setTimeout(refresh, 1500);
    }
    const onVisibility = () => {
      if (window.document.visibilityState === "visible") {
        clearTimeout(timer);
        void refresh();
      }
    };
    window.document.addEventListener("visibilitychange", onVisibility);
    timer = setTimeout(refresh, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    pairedPath,
    pairedId,
    hostReady,
    callWorkflowTool,
    editInFlight,
    fileWrites,
    setState,
  ]);

  // PR #110: live chat edits to the open stdio YAML editor buffer.
  const editor =
    environment?.transport === "stdio" &&
    currentFile?.sourceKind === "provided" &&
    !currentFile.localOrigin?.ref &&
    !isRepositorySnapshot(currentFile)
      ? currentFile
      : undefined;
  const editorId = editor?.documentId;
  const editorRevision = editor?.revision;
  const editorSource = editor?.source;

  useEffect(() => {
    if (
      !hostReady ||
      !editorId ||
      editorRevision === undefined ||
      editorSource === undefined
    )
      return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function sync() {
      if (window.document.visibilityState !== "hidden") {
        try {
          const result = await callWorkflowTool("sync_open_workflow", {
            editorId,
            revision: editorRevision,
            source: editorSource,
          });
          const replacement = result._meta?.replacement;
          if (
            active &&
            !editInFlight.current &&
            typeof replacement === "string" &&
            new TextEncoder().encode(replacement).byteLength <= maxWorkflowBytes
          ) {
            editYaml(editorId!, replacement, {
              revision: editorRevision!,
              source: editorSource!,
            });
          }
        } catch {
          // An older server may not offer chat edits to this editor.
        }
      }
      if (active) timer = setTimeout(sync, 1250);
    }
    const onVisibility = () => {
      if (window.document.visibilityState === "visible") {
        clearTimeout(timer);
        void sync();
      }
    };
    window.document.addEventListener("visibilitychange", onVisibility);
    void sync();
    return () => {
      active = false;
      clearTimeout(timer);
      window.document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    hostReady,
    callWorkflowTool,
    editInFlight,
    editYaml,
    editorId,
    editorRevision,
    editorSource,
  ]);
}
