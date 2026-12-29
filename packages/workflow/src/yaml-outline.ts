import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Node,
} from "yaml";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "./constants.ts";

type YAMLPrimitive = string | number | boolean | null;
type YAMLPath = (string | number)[];

export type YAMLOutlineNode = {
  id: string;
  key: string;
  type:
    | "Mapping"
    | "Sequence"
    | "Alias"
    | "String"
    | "Number"
    | "Boolean"
    | "Null"
    | "Scalar";
  value: string;
  line: number;
  children?: YAMLOutlineNode[];
  scalarEdit?: { path: YAMLPath; value: YAMLPrimitive };
};

const maxOutlineNodes = 1_500;
const maxOutlineDepth = 32;
const maxPreviewLength = 140;

function unadorned(node: Node) {
  return !node.tag && !("anchor" in node && node.anchor);
}

export function outlineWorkflowYAML(source: string): {
  nodes: YAMLOutlineNode[];
  message?: string;
} {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH)
    return { nodes: [], message: "This file exceeds the workflow size limit." };

  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(source, {
      lineCounter,
      keepSourceTokens: true,
      prettyErrors: false,
      schema: "core",
    });
    if (document.errors.length)
      return { nodes: [], message: "Fix the YAML syntax to view its outline." };
    if (!document.contents)
      return { nodes: [], message: "This file has no YAML nodes." };

    let remaining = maxOutlineNodes;
    let truncated = false;

    function excerpt(node: Node | null, empty: string) {
      if (!node?.range) return empty;
      const [start, end] = node.range;
      const raw = source.slice(start, Math.min(start + maxPreviewLength, end));
      const trimmedEnd = source.slice(start, end).trimEnd();
      const firstLine = raw.split(/\r?\n/, 1)[0];
      return (
        (firstLine || empty) +
        (firstLine.length < trimmedEnd.length ? "…" : "")
      );
    }

    function walk(
      node: Node | null,
      key: string,
      offset: number,
      id: string,
      depth: number,
      path: YAMLPath | undefined,
    ): YAMLOutlineNode {
      const row = { id, key, line: lineCounter.linePos(offset).line };
      const editablePath = node && unadorned(node) ? path : undefined;
      if (isMap(node) || isSeq(node)) {
        const children: YAMLOutlineNode[] = [];
        for (const [index, item] of node.items.entries()) {
          if (depth >= maxOutlineDepth || remaining === 0) {
            truncated = true;
            break;
          }
          remaining--;
          if (isMap(node)) {
            const pair = node.items[index];
            const mapKey = isNode(pair.key) ? pair.key : null;
            const plainKey =
              isScalar(mapKey) &&
              typeof mapKey.value === "string" &&
              mapKey.type === "PLAIN" &&
              mapKey.value.length <= 1024 &&
              mapKey.value !== "<<" &&
              unadorned(mapKey)
                ? mapKey.value
                : undefined;
            children.push(
              walk(
                isNode(pair.value) ? pair.value : null,
                excerpt(mapKey, "null"),
                mapKey?.range?.[0] ?? offset,
                `${id}.${index}`,
                depth + 1,
                editablePath && plainKey !== undefined
                  ? [...editablePath, plainKey]
                  : undefined,
              ),
            );
          } else {
            const entry = isNode(item) ? item : null;
            const token = node.srcToken;
            const dash =
              token?.type === "block-seq"
                ? token.items[index]?.start.find(
                    ({ type }) => type === "seq-item-ind",
                  )
                : undefined;
            children.push(
              walk(
                entry,
                `[${index}]`,
                dash?.offset ?? entry?.range?.[0] ?? offset,
                `${id}.${index}`,
                depth + 1,
                editablePath && [...editablePath, index],
              ),
            );
          }
        }
        const count = node.items.length;
        const unit = isMap(node)
          ? count === 1
            ? "key"
            : "keys"
          : count === 1
            ? "item"
            : "items";
        return {
          ...row,
          type: isMap(node) ? "Mapping" : "Sequence",
          value: `${count} ${unit}`,
          children,
        };
      }
      if (isAlias(node))
        return { ...row, type: "Alias", value: excerpt(node, "") };
      const value = isScalar(node) ? node.value : null;
      let type: YAMLOutlineNode["type"] = "Scalar";
      if (value === null) type = "Null";
      else if (typeof value === "string") type = "String";
      else if (typeof value === "number") type = "Number";
      else if (typeof value === "boolean") type = "Boolean";
      const primitive =
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value));
      const singleLine =
        isScalar(node) &&
        node.type !== "BLOCK_LITERAL" &&
        node.type !== "BLOCK_FOLDED" &&
        node.range &&
        !/[\r\n]/.test(source.slice(node.range[0], node.range[1]));
      return {
        ...row,
        type,
        value: excerpt(node, value === null ? "null" : ""),
        scalarEdit:
          editablePath?.length && primitive && singleLine
            ? { path: editablePath, value }
            : undefined,
      };
    }

    const root = walk(
      document.contents,
      "Document",
      document.contents.range?.[0] ?? 0,
      "root",
      0,
      [],
    );
    return {
      nodes:
        root.type === "Mapping" && root.children?.length
          ? root.children
          : [root],
      message: truncated
        ? "Only the first part of this YAML outline is shown."
        : undefined,
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { nodes: [], message: "This YAML is too deeply nested to outline." };
  }
}

/**
 * Returns half-open [start, end) job source ranges using the raw YAML AST
 * value end offset (may point to line N+1, col 1 after a trailing newline).
 */
export function workflowJobSourceRanges(source: string) {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH) return [];
  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(source, {
      lineCounter,
      prettyErrors: false,
      schema: "core",
    });
    if (document.errors.length) return [];
    const jobs = document.get("jobs", true);
    if (!isMap(jobs)) return [];
    return jobs.items.flatMap(({ key, value }) => {
      if (
        !isScalar(key) ||
        typeof key.value !== "string" ||
        !key.range ||
        !isMap(value) ||
        !value.range
      )
        return [];
      return [
        {
          id: key.value,
          start: lineCounter.linePos(key.range[0]),
          end: lineCounter.linePos(value.range[1]),
        },
      ];
    });
  } catch (error) {
    if (error instanceof RangeError) return [];
    throw error;
  }
}

/**
 * Resolve exact trimmed inclusive end YAML token spans without using the job's
 * displayed name.
 */
export function workflowSelectedJobSourceRanges(source: string, jobId: string) {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH) return undefined;
  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(source, {
      lineCounter,
      keepSourceTokens: true,
      prettyErrors: false,
      schema: "core",
    });
    if (document.errors.length) return undefined;
    const jobs = document.get("jobs", true);
    if (!isMap(jobs)) return undefined;
    const pair = jobs.items.find(
      ({ key }) => isScalar(key) && key.value === jobId,
    );
    if (
      !isNode(pair?.key) ||
      !pair.key.range ||
      !isMap(pair.value) ||
      !pair.value.range
    )
      return undefined;
    function span(start: number, end: number) {
      const from = lineCounter.linePos(start);
      const to = lineCounter.linePos(
        start + source.slice(start, end).trimEnd().length,
      );
      return {
        line: from.line,
        column: from.col,
        endLine: to.line,
        endColumn: to.col,
      };
    }
    const steps = pair.value.get("steps", true);
    return {
      job: span(pair.key.range[0], pair.value.range[1]),
      steps: isSeq(steps)
        ? steps.items.map((step, index) => {
            if (!isNode(step) || !step.range) return undefined;
            const token = steps.srcToken;
            const marker =
              token?.type === "block-seq"
                ? token.items[index]?.start.find(
                    ({ type }) => type === "seq-item-ind",
                  )
                : undefined;
            return span(marker?.offset ?? step.range[0], step.range[1]);
          })
        : [],
    };
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}
