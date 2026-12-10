import { App } from "@modelcontextprotocol/ext-apps";
import {
  OpenAIExtensions,
  OpenAIFileEntrypointInputSchema,
} from "@openai/mcp-extensions/app";
import { useEffect, useRef, useState } from "react";
import {
  exampleDocument,
  inspectDocument,
  largeFileMessage,
  maxWorkflowBytes,
  parseToolDocument,
  type WorkflowDocument,
} from "./workflow-document";

const embedded = window.parent !== window;
const preferredTheme = window.matchMedia("(prefers-color-scheme: dark)");

type ViewerState =
  | { kind: "loading" }
  | { kind: "ready"; document: WorkflowDocument }
  | { kind: "error"; message: string };

export function useWorkflowHost() {
  const requestId = useRef(0);
  const activeHost = useRef<{ app: App; extensions: OpenAIExtensions } | null>(
    null,
  );
  const previouslySharedSelection = useRef(false);
  const [theme, setTheme] = useState<"light" | "dark">(
    preferredTheme.matches ? "dark" : "light",
  );
  const [state, setState] = useState<ViewerState>(() =>
    embedded
      ? { kind: "loading" }
      : { kind: "ready", document: exampleDocument() },
  );

  useEffect(() => {
    let hasHostTheme = false;
    function onDeviceTheme(event: MediaQueryListEvent) {
      if (!hasHostTheme) setTheme(event.matches ? "dark" : "light");
    }
    preferredTheme.addEventListener("change", onDeviceTheme);
    if (!embedded)
      return () => preferredTheme.removeEventListener("change", onDeviceTheme);

    const app = new App({ name: "Daggler", version: "0.0.0" });
    const extensions = new OpenAIExtensions(app);
    let disposed = false;
    let fileEntrypoint = false;

    const applyTheme = (context?: { theme?: "light" | "dark" }) => {
      if (context?.theme) {
        hasHostTheme = true;
        setTheme(context.theme);
      }
    };

    app.addEventListener("hostcontextchanged", applyTheme);
    app.addEventListener("toolinput", async ({ arguments: args }) => {
      const input = OpenAIFileEntrypointInputSchema.safeParse(args);
      if (!input.success) return;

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
        const result = await resources.read({
          uri: resourceUri,
          representation: "text",
        });
        const file = result.contents.find((entry) => entry.uri === resourceUri);
        if (disposed || id !== requestId.current) return;
        if (!file)
          throw new Error("The host did not return the selected file.");
        let source: string;
        if ("text" in file) {
          source = file.text;
        } else {
          if (file.blob.length > Math.ceil(maxWorkflowBytes / 3) * 4)
            throw new Error(largeFileMessage);
          const bytes = Uint8Array.from(atob(file.blob), (byte) =>
            byte.charCodeAt(0),
          );
          source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        }
        setState({
          kind: "ready",
          document: inspectDocument("provided", name, source),
        });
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
      if (disposed || fileEntrypoint) return;
      try {
        const document = parseToolDocument(result.structuredContent);
        if (document) {
          ++requestId.current;
          setState({ kind: "ready", document });
          return;
        }
      } catch {
        // Leave malformed host results out of the viewer.
      }
      setState({
        kind: "error",
        message: "The host did not return a readable workflow.",
      });
    });

    const connected = app.connect().then(() => {
      if (disposed) return;
      activeHost.current = { app, extensions };
      applyTheme(app.getHostContext());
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
      disposed = true;
      activeHost.current = null;
      preferredTheme.removeEventListener("change", onDeviceTheme);
      void app.close().catch(() => {});
    };
  }, []);

  async function openLocalFile(file: File) {
    const id = ++requestId.current;
    setState({ kind: "loading" });
    try {
      if (file.size > maxWorkflowBytes) throw new Error(largeFileMessage);
      const source = await file.text();
      if (id === requestId.current) {
        setState({
          kind: "ready",
          document: inspectDocument("provided", file.name, source),
        });
      }
    } catch {
      if (id === requestId.current) {
        setState({
          kind: "error",
          message:
            file.size > maxWorkflowBytes
              ? largeFileMessage
              : "The selected file could not be read.",
        });
      }
    }
  }

  function openExample() {
    ++requestId.current;
    setState({ kind: "ready", document: exampleDocument() });
  }

  function shareExampleSelection(
    document: WorkflowDocument | null,
    jobId: string | null,
  ) {
    const host = activeHost.current;
    if (!host) return;
    const job =
      document?.sourceKind === "example"
        ? document.inspection.jobs.find(({ id }) => id === jobId)
        : undefined;
    if (!job && !previouslySharedSelection.current) return;

    previouslySharedSelection.current = Boolean(job);
    const content = job
      ? [
          {
            type: "text" as const,
            text: `Daggler selection in the static example workflow: job "${job.id}" (${job.name}).`,
          },
        ]
      : [];
    const request = host.extensions.modelContext
      ? host.extensions.modelContext.update({ content })
      : host.app.updateModelContext({ content });
    void request.catch(() => {});
  }

  return { state, theme, openLocalFile, openExample, shareExampleSelection };
}
