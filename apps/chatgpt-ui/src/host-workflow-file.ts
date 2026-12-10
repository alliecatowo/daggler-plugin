import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { OpenAIResources } from "@openai/mcp-extensions/app";
import { createWorkflowDiff, inspectWorkflow } from "@daggler/workflow";
import {
  maxWorkflowBytes,
  largeFileMessage,
  type WorkflowDocument,
} from "./workflow-document";

export type FileVersion = {
  source: string;
  uri: string;
  etag?: string;
  writable: boolean;
};
export async function readFileVersion(
  resources: OpenAIResources,
  uri: string,
): Promise<FileVersion> {
  const result = await resources.read({ uri, representation: "text" });
  const file = result.contents.find((entry) => entry.uri === uri);
  if (!file) throw new Error("The host did not return the selected file.");
  let source: string;
  if ("text" in file) source = file.text;
  else {
    if (file.blob.length > Math.ceil(maxWorkflowBytes / 3) * 4)
      throw new Error(largeFileMessage);
    const bytes = Uint8Array.from(atob(file.blob), (c) => c.charCodeAt(0));
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  if (new TextEncoder().encode(source).length > maxWorkflowBytes)
    throw new Error(largeFileMessage);
  return {
    source,
    uri,
    etag: file.openaiMetadata?.etag,
    writable: file.openaiMetadata?.writable === true,
  };
}
export function pairedFileVersion(
  result: CallToolResult,
  path: string,
): FileVersion | undefined {
  if (
    result.isError ||
    result.structuredContent?.path !== path ||
    !/^\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml$/.test(path)
  )
    return;
  const info = result._meta?.fileVersion;
  const source = result._meta?.source;
  if (
    !info ||
    typeof info !== "object" ||
    !("etag" in info) ||
    typeof info.etag !== "string" ||
    !info.etag ||
    typeof source !== "string" ||
    new TextEncoder().encode(source).byteLength > maxWorkflowBytes
  )
    return;
  return { source, uri: "paired:" + path, etag: info.etag, writable: true };
}

export function writableFile(version: FileVersion) {
  return version.writable && version.etag
    ? { uri: version.uri, etag: version.etag }
    : undefined;
}

export function receiveFileVersion(
  doc: WorkflowDocument,
  version: FileVersion,
  choice?: "buffer" | "file",
): WorkflowDocument {
  const hostFile = writableFile(version);
  if (
    !choice &&
    doc.source !== doc.base &&
    doc.source !== version.source &&
    version.source !== doc.base
  )
    return { ...doc, externalFile: version };
  const useFile =
    choice === "file" || (choice !== "buffer" && doc.source === doc.base);
  const source = useFile ? version.source : doc.source;
  const revision = doc.revision + (source !== doc.source ? 1 : 0);
  return {
    ...doc,
    source,
    base: version.source,
    baseRevision: source === version.source ? revision : doc.baseRevision,
    revision,
    inspection:
      source === doc.source ? doc.inspection : inspectWorkflow(source),
    diff: createWorkflowDiff(version.source, source, doc.path ?? undefined),
    hostFile,
    externalFile: undefined,
    accepted: false,
  };
}
