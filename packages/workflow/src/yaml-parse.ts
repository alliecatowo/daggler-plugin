import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  visit,
  type Document,
} from "yaml";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "./constants.ts";

export function parseWorkflowDocument(
  source: string,
  options: {
    keepSourceTokens?: boolean;
    lineCounter?: LineCounter;
    strict?: boolean;
    version?: "1.2";
  } = {},
): Document | null {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH) return null;
  try {
    return parseDocument(source, {
      prettyErrors: false,
      schema: "core",
      ...options,
    });
  } catch (error) {
    if (error instanceof ReferenceError || error instanceof RangeError)
      return null;
    throw error;
  }
}

/**
 * Detect YAML constructs that diverge between JS YAML 1.2 core parsing and
 * Go yaml.v3 (used by act), including merge keys (<<), aliases, %YAML 1.1
 * directives, and duplicate keys.
 */
export function detectYamlCompatibilityIssues(source: string): string | null {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH)
    return "Workflow source exceeds the maximum allowed size.";
  let doc: Document;
  try {
    doc = parseDocument(source, {
      prettyErrors: false,
      strict: true,
      version: "1.2",
    });
  } catch {
    return "Workflow YAML could not be parsed strictly.";
  }
  if (doc.errors.length > 0)
    return "Workflow YAML contains syntax errors or duplicate keys.";
  if (doc.warnings.length > 0)
    return "Workflow YAML contains unsupported directives or warnings.";
  if (doc.directives?.yaml.version !== "1.2")
    return "Only YAML 1.2 workflows without legacy directives are supported.";

  let issue: string | null = null;
  visit(doc, {
    Alias() {
      issue =
        "YAML anchors and aliases are not supported in this execution mode.";
      return visit.BREAK;
    },
    Pair(_, pair) {
      if (isScalar(pair.key) && pair.key.value === "<<") {
        issue =
          "YAML merge keys (<<) are not supported in this execution mode.";
        return visit.BREAK;
      }
    },
    Node(_, node) {
      if (isAlias(node)) {
        issue = "YAML aliases are not supported in this execution mode.";
        return visit.BREAK;
      }
      if ((isMap(node) || isSeq(node)) && node.anchor) {
        issue = "YAML anchors are not supported in this execution mode.";
        return visit.BREAK;
      }
      if (isMap(node)) {
        const seen = new Set<string>();
        for (const item of node.items) {
          if (isScalar(item.key)) {
            const key = String(item.key.value);
            if (seen.has(key)) {
              issue = "Duplicate YAML mapping keys are not supported.";
              return visit.BREAK;
            }
            seen.add(key);
          }
        }
      }
    },
  });
  return issue;
}

export function hasNewlineRecursive(
  value: unknown,
  seen = new Set<object>(),
): boolean {
  if (typeof value === "string") return /[\r\n]/.test(value);
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value))
    return value.some((item) => hasNewlineRecursive(item, seen));
  return Object.values(value).some((item) => hasNewlineRecursive(item, seen));
}

export function cycleSafeEqual(
  left: unknown,
  right: unknown,
  pairs = new WeakMap<object, WeakSet<object>>(),
): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  )
    return false;
  let seenRight = pairs.get(left);
  if (seenRight?.has(right)) return true;
  if (!seenRight) {
    seenRight = new WeakSet();
    pairs.set(left, seenRight);
  }
  seenRight.add(right);
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((item, idx) => cycleSafeEqual(item, right[idx], pairs));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      cycleSafeEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        pairs,
      ),
  );
}
