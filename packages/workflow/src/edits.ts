import { createTwoFilesPatch } from "diff";
import { jobValue, stepValue, workflowYaml } from "./authoring.ts";
import { BLANK_WORKFLOW } from "./blank.ts";
import {
  fieldValueError,
  lookupField,
  readFieldValues,
  resolveFieldPath,
  workflowFieldCommandSchema,
  valueAtPath,
} from "./field-values.ts";
import type { FieldSpec, FieldValue } from "./field-catalog.ts";
import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  stringify,
  type Node,
  type Scalar,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { z } from "zod";
import {
  isSafeIdentifier,
  KNOWN_VALID_JOB_KEYS,
  MAX_STEP_INDEX,
  MAX_WORKFLOW_SOURCE_LENGTH,
} from "./constants.ts";
import { inspectWorkflow } from "./inspect.ts";
import { cycleSafeEqual, hasNewlineRecursive } from "./yaml-parse.ts";
import type { WorkflowDiagnostic, WorkflowInspection } from "./schema.ts";

import {
  actionlintJobKeyRepair,
  reviewedActionReleaseCommits,
  workflowActionPinSchema,
  workflowDependencyRepairSchema,
  workflowJobKeyRepairSchema,
  workflowJobIdSchema as jobId,
} from "./schema.ts";
const nonEmpty = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);

const runnerLabel = nonEmpty(256).refine((value) => !/[\r\n]/.test(value));
const actionReference = nonEmpty(512).refine((value) => !/\s/.test(value));
const runCommand = nonEmpty(16_384);
const stepIndex = z.number().int().nonnegative().max(MAX_STEP_INDEX);
const stepName = nonEmpty(256).optional();
const actionInput = z.union([z.string().max(4096), z.number(), z.boolean()]);
const stepSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("run"),
    name: stepName,
    run: runCommand,
  }),
  z.strictObject({
    type: z.literal("uses"),
    name: stepName,
    uses: actionReference,
    with: z
      .record(
        z
          .string()
          .min(1)
          .max(100)
          .refine(isSafeIdentifier, "Reserved input key rejected."),
        actionInput,
      )
      .refine((record) => Object.keys(record).length <= 128)
      .optional(),
  }),
]);

const yamlScalarEdit = z.strictObject({
  type: z.literal("yaml.setScalar"),
  path: z
    .array(z.union([z.string().min(1).max(1024), stepIndex]))
    .min(1)
    .max(32),
  value: z.union([z.string().max(16_384), z.number(), z.boolean(), z.null()]),
});

export const workflowStepConversionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("run"), run: runCommand }),
  z.strictObject({
    type: z.literal("uses"),
    uses: actionReference.refine((value) =>
      /^(?:\.\/[^\s]+|\$\/[^\s@]+|docker:\/\/[^\s]+|[\w.-]+\/[\w.-]+(?:\/[^@\s]+)?@[^@\s]+)$/.test(
        value,
      ),
    ),
  }),
]);

const workflowEditCommandSchema = z.discriminatedUnion("type", [
  yamlScalarEdit,
  workflowFieldCommandSchema,
  z.strictObject({
    type: z.literal("job.add"),
    jobId,
    name: nonEmpty(256).optional(),
    runsOn: runnerLabel,
    needs: z.array(jobId).max(50).optional(),
    insertOn: z.strictObject({ source: jobId, target: jobId }).optional(),
    steps: z.array(stepSchema).min(1).max(50),
  }),
  z.strictObject({ type: z.literal("job.addNeed"), jobId, need: jobId }),
  workflowDependencyRepairSchema,
  workflowActionPinSchema,
  workflowJobKeyRepairSchema,
  z.strictObject({ type: z.literal("job.remove"), jobId }),
  z.strictObject({
    type: z.literal("job.setRunner"),
    jobId,
    runsOn: runnerLabel,
  }),
  z.strictObject({ type: z.literal("step.add"), jobId, step: stepSchema }),
  z.strictObject({
    type: z.literal("step.move"),
    jobId,
    from: stepIndex.describe("Current zero-based step index"),
    to: stepIndex.describe("New zero-based step index"),
  }),
  z.strictObject({ type: z.literal("step.remove"), jobId, index: stepIndex }),
  z.strictObject({
    type: z.literal("step.setRun"),
    jobId,
    index: stepIndex,
    run: runCommand,
  }),
  z.strictObject({
    type: z.literal("step.setUses"),
    jobId,
    index: stepIndex,
    uses: actionReference,
  }),
  z.strictObject({
    type: z.literal("step.convert"),
    jobId,
    index: stepIndex,
    replacement: workflowStepConversionSchema,
  }),
]);

export const workflowEditCommandsSchema = z
  .array(workflowEditCommandSchema)
  .min(1)
  .max(20);
export type WorkflowEditCommand = z.infer<typeof workflowEditCommandSchema>;
export type WorkflowEditStep = z.infer<typeof stepSchema>;

type EditCode =
  | "REVISION_CONFLICT"
  | "INVALID_COMMAND"
  | "INVALID_WORKFLOW"
  | "TARGET_NOT_FOUND"
  | "DUPLICATE_JOB"
  | "UNSUPPORTED_TARGET"
  | "INVALID_DEPENDENCY"
  | "STEP_CONVERSION_CONFLICT"
  | "VALIDATION_FAILED";

type WorkflowEditResult =
  | {
      ok: true;
      source: string;
      revision: number;
      diff: string;
      inspection: WorkflowInspection;
      changed: boolean;
    }
  | { ok: false; code: EditCode; message: string; commandIndex?: number };

interface WorkflowSnapshot {
  source: string;
  revision: number;
  path?: string;
}

interface WorkflowEditRequest {
  expectedRevision: number;
  commands: readonly WorkflowEditCommand[];
}

class EditRejected extends Error {
  readonly code: EditCode;

  constructor(code: EditCode, message: string) {
    super(message);
    this.code = code;
  }
}

function unsupported(): never {
  throw new EditRejected(
    "UNSUPPORTED_TARGET",
    "This edit targets YAML syntax that cannot be changed safely. Edit the YAML source directly.",
  );
}

function replace(
  source: string,
  start: number,
  end: number,
  replacement: string,
) {
  return source.slice(0, start) + replacement + source.slice(end);
}

function range(node: unknown): [number, number, number] {
  if (!isNode(node) || !node.range) return unsupported();
  return node.range;
}

function requireDirect(node: Node) {
  if (("anchor" in node && node.anchor) || node.tag) unsupported();
}

function padEmptyScalar(
  source: string,
  start: number,
  end: number,
  replacement: string,
) {
  const before =
    start === end && /[:-]/.test(source[start - 1] ?? "") ? " " : "";
  const after = start === end && source[end] === "#" ? " " : "";
  return before + replacement + after;
}

function removeFlowCollectionItem(
  source: string,
  collection: YAMLMap | YAMLSeq,
  index: number,
  start: number,
  end: number,
  nextStart?: number,
): string {
  const token = collection.srcToken;
  if (token?.type !== "flow-collection") return unsupported();
  const comma = [token.items[index], token.items[index + 1]]
    .flatMap((entry) => entry?.start ?? [])
    .find((part) => part.type === "comma");
  if (!comma) return unsupported();
  if (comma.offset < start) {
    if (/^[ \t]*$/.test(source.slice(comma.offset + 1, start))) {
      return replace(source, comma.offset, end, "");
    }
    return replace(
      replace(source, start, end, ""),
      comma.offset,
      comma.offset + 1,
      "",
    );
  }
  if (nextStart !== undefined) {
    if (/^[ \t]*,[ \t]*$/.test(source.slice(end, nextStart))) {
      return replace(source, start, nextStart, "");
    }
    if (
      /^[ \t]*$/.test(source.slice(end, comma.offset)) &&
      /^[ \t]*$/.test(source.slice(comma.offset + 1, nextStart))
    ) {
      return replace(source, start, nextStart, "");
    }
  }
  return replace(
    replace(source, comma.offset, comma.offset + 1, ""),
    start,
    end,
    "",
  );
}

function safeToJS(doc: ReturnType<typeof parseDocument>): unknown {
  try {
    return doc.toJS({ maxAliasCount: 32 });
  } catch (error) {
    if (
      error instanceof ReferenceError ||
      error instanceof RangeError ||
      error instanceof TypeError
    ) {
      return unsupported();
    }
    throw error;
  }
}

function encode(value: unknown, flow = false) {
  return stringify(value, {
    collectionStyle: flow ? "flow" : "any",
    lineWidth: 0,
    blockQuote: false,
    ...((
      flow
        ? hasNewlineRecursive(value)
        : typeof value === "string" && /[\r\n]/.test(value)
    )
      ? { defaultStringType: "QUOTE_DOUBLE" as const }
      : {}),
  }).replace(/\n$/, "");
}

function indentation(source: string, offset: number) {
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  const prefix = source.slice(start, offset);
  if (!/^ *$/.test(prefix)) return unsupported();
  return prefix;
}

function appendBlock(
  source: string,
  node: YAMLMap | YAMLSeq,
  content: string,
  firstChildOffset: number,
) {
  const [, end] = range(node);
  const newline = source.match(/\r?\n/)?.[0] ?? "\n";
  const lineStart = source.lastIndexOf("\n", firstChildOffset - 1) + 1;
  const prefix = source.slice(lineStart, firstChildOffset);
  const indent =
    isMap(node) && /^ *- +$/.test(prefix)
      ? " ".repeat(prefix.length)
      : indentation(source, firstChildOffset);
  const block = content
    .split("\n")
    .map((line) => (line ? indent + line : line))
    .join(newline);
  const before = source[end - 1] === "\n" ? "" : newline;
  const after = end === source.length && !source.endsWith("\n") ? "" : newline;
  return replace(source, end, end, before + block + after);
}

function appendFlow(
  source: string,
  collection: YAMLMap | YAMLSeq,
  item: string,
  tail: unknown,
) {
  const [start, end] = range(collection);
  const token = collection.srcToken;
  if (token?.type !== "flow-collection") return unsupported();
  const close = end - 1;
  const last = collection.items.length === 0 ? null : range(tail);
  const gapStart = last?.[1] ?? start + 1;
  const gap = source.slice(gapStart, close);
  if (!gap.includes("\n")) {
    return replace(source, gapStart, gapStart, (last ? ", " : "") + item);
  }

  const newline = gap.match(/\r?\n/)?.[0] ?? "\n";
  const closeIndent = indentation(source, close);
  const first = isMap(collection)
    ? collection.items[0]?.key
    : collection.items[0];
  const firstOffset = first ? range(first)[0] : undefined;
  const firstLine =
    firstOffset === undefined
      ? ""
      : source.slice(
          source.lastIndexOf("\n", firstOffset - 1) + 1,
          firstOffset,
        );
  const extraIndent =
    /^ *$/.test(firstLine) && firstLine.length > closeIndent.length
      ? firstLine.slice(closeIndent.length)
      : "  ";
  const trailingComma = token.items
    .at(-1)
    ?.start.some((part) => part.type === "comma" && part.offset >= gapStart);
  const insertion =
    extraIndent + item + (trailingComma ? "," : "") + newline + closeIndent;
  const extended = replace(source, close, close, insertion);
  return last && !trailingComma
    ? replace(extended, gapStart, gapStart, ",")
    : extended;
}

function appendPair(source: string, map: YAMLMap, key: string, value: unknown) {
  requireDirect(map);
  if (map.flow) {
    const pair = map.items.at(-1);
    return appendFlow(
      source,
      map,
      `${encode(key, true)}: ${encode(value, true)}`,
      pair?.value,
    );
  }
  const first = map.items[0];
  if (!first) return unsupported();
  return appendBlock(
    source,
    map,
    encode({ [key]: value }),
    range(first.key)[0],
  );
}

function appendItem(source: string, sequence: YAMLSeq, value: unknown) {
  requireDirect(sequence);
  if (sequence.flow) {
    return appendFlow(
      source,
      sequence,
      encode(value, true),
      sequence.items.at(-1),
    );
  }
  return appendBlock(source, sequence, encode([value]), range(sequence)[0]);
}

function dependencyPair(job: YAMLMap) {
  return job.items.find(
    (item) => isScalar(item.key) && item.key.value === "needs",
  );
}

function removeMappingPair(
  source: string,
  job: YAMLMap,
  pair: NonNullable<ReturnType<typeof dependencyPair>>,
  valueEnd: number,
) {
  const key = pair.key;
  if (!isScalar(key)) return unsupported();
  requireDirect(key);
  const [start] = range(key);
  const token = job.srcToken;
  if (token?.type === "flow-collection") {
    const index = job.items.indexOf(pair);
    const next = job.items[index + 1];
    const nextStart =
      next && isScalar(next.key) ? range(next.key)[0] : undefined;
    return removeFlowCollectionItem(
      source,
      job,
      index,
      start,
      valueEnd,
      nextStart,
    );
  }
  if (token?.type !== "block-map") return unsupported();
  const newline = source.indexOf("\n", valueEnd);
  const lineEnd = newline === -1 ? source.length : newline + 1;
  const tail = source.slice(valueEnd, lineEnd);
  if (/^[ \t]*#/.test(tail))
    return replace(source, start, valueEnd + tail.indexOf("#"), "");
  if (!/^[ \t]*\r?\n?$/.test(tail)) return unsupported();
  return replace(
    source,
    start - indentation(source, start).length,
    lineEnd,
    "",
  );
}

function removeJobKey(
  source: string,
  root: unknown,
  lineCounter: LineCounter,
  { key, line, column }: z.infer<typeof workflowJobKeyRepairSchema>,
) {
  if (!isMap(root)) return unsupported();
  requireDirect(root);
  const jobs = root.get("jobs", true);
  if (!isMap(jobs)) return unsupported();
  requireDirect(jobs);
  for (const { value: job } of jobs.items) {
    if (!isMap(job) || job.flow) continue;
    const pair = job.items.find(({ key: name }) => {
      if (!isScalar(name) || name.value !== key) return false;
      const { line: actualLine, col } = lineCounter.linePos(range(name)[0]);
      return actualLine === line && col === column;
    });
    if (!pair) continue;
    requireDirect(job);
    const value = pair.value;
    if (!isScalar(value)) return unsupported();
    requireDirect(value);
    const [start, end] = range(value);
    if (/[\r\n]/.test(source.slice(range(pair.key)[0], end)) || start === end)
      return unsupported();
    return removeMappingPair(source, job, pair, end);
  }
  throw new EditRejected(
    "TARGET_NOT_FOUND",
    "The YAML key moved or changed. Run actionlint again before applying the fix.",
  );
}

function replaceDependency(
  source: string,
  job: YAMLMap,
  need: string,
  add: boolean,
) {
  const pair = dependencyPair(job);
  if (!pair) return add ? appendPair(source, job, "needs", [need]) : source;
  const node = pair.value;

  if (isScalar(node) && typeof node.value === "string") {
    requireDirect(node);
    const [start, end] = range(node);
    if (/[\r\n]/.test(source.slice(start, end))) return unsupported();
    if (node.value === need)
      return add ? source : removeMappingPair(source, job, pair, end);
    if (!add) return source;
    return replace(
      source,
      start,
      end,
      `[${source.slice(start, end)}, ${encode(need, true)}]`,
    );
  }

  if (
    !isSeq(node) ||
    node.items.some(
      (entry) => !isScalar(entry) || typeof entry.value !== "string",
    )
  )
    return unsupported();
  requireDirect(node);

  const indexes = node.items.flatMap((item, index) =>
    isScalar(item) && item.value === need ? [index] : [],
  );
  if (add) return indexes.length ? source : appendItem(source, node, need);
  if (!indexes.length) return source;
  if (indexes.length > 1) return unsupported();

  const index = indexes[0];
  const item = node.items[index];
  if (!isScalar(item)) return unsupported();
  requireDirect(item);
  const [start, end] = range(item);
  if (/[\r\n]/.test(source.slice(start, end))) return unsupported();

  const token = node.srcToken;
  if (token?.type === "flow-collection") {
    if (node.items.length === 1) {
      const [sequenceStart, sequenceEnd] = range(node);
      if (/[\r\n]/.test(source.slice(sequenceStart, sequenceEnd)))
        return unsupported();
      return removeMappingPair(source, job, pair, sequenceEnd);
    }
    const next = node.items[index + 1];
    const nextStart = isScalar(next) ? range(next)[0] : undefined;
    // Handle multiline flow sequence trailing comma before the removed item cleanly.
    const trailingAfter = token.items
      .at(-1)
      ?.start.find((part) => part.type === "comma" && part.offset >= end);
    if (index === node.items.length - 1 && trailingAfter) {
      const stripped = replace(
        source,
        trailingAfter.offset,
        trailingAfter.offset + 1,
        "",
      );
      return removeFlowCollectionItem(stripped, node, index, start, end);
    }
    return removeFlowCollectionItem(source, node, index, start, end, nextStart);
  }

  if (token?.type !== "block-seq") return unsupported();
  const dash = token.items[index]?.start.find(
    (part) => part.type === "seq-item-ind",
  );
  if (!dash || !/^ +$/.test(source.slice(dash.offset + 1, start)))
    return unsupported();
  const lineStart = source.lastIndexOf("\n", dash.offset - 1) + 1;
  const nextNewline = source.indexOf("\n", end);
  const lineEnd = nextNewline === -1 ? source.length : nextNewline + 1;
  const tail = source.slice(end, lineEnd);
  const changed = tail.trimStart().startsWith("#")
    ? replace(source, dash.offset, end + tail.indexOf("#"), "")
    : replace(source, lineStart, lineEnd, "");
  if (node.items.length > 1) return changed;
  const separator = pair.srcToken?.sep?.find(
    (part) => part.type === "map-value-ind",
  );
  if (!separator) return unsupported();
  return removeMappingPair(changed, job, pair, separator.offset + 1);
}

function replaceYamlScalar(
  source: string,
  root: unknown,
  { path, value }: z.infer<typeof yamlScalarEdit>,
) {
  let current = root;
  for (const segment of path) {
    if (!isNode(current)) return unsupported();
    requireDirect(current);
    if (typeof segment === "number" && isSeq(current)) {
      current = current.items[segment];
    } else if (
      typeof segment === "string" &&
      isMap(current) &&
      segment !== "<<"
    ) {
      const pair = current.items.find(
        ({ key }) => isScalar(key) && key.value === segment,
      );
      if (pair && isScalar(pair.key)) {
        requireDirect(pair.key);
        if (pair.key.type !== "PLAIN") return unsupported();
      }
      current = pair?.value;
    } else {
      return unsupported();
    }
    if (current === undefined) {
      throw new EditRejected(
        "TARGET_NOT_FOUND",
        "The selected YAML field does not exist.",
      );
    }
  }
  if (!isScalar(current)) return unsupported();
  requireDirect(current);
  const [start, end] = range(current);
  if (
    current.srcToken?.type === "block-scalar" ||
    /[\r\n]/.test(source.slice(start, end))
  )
    return unsupported();
  if (Object.is(current.value, value)) return source;

  // A one-item flow sequence encodes scalar text safely for either collection style.
  const replacement =
    typeof value === "string" && /[\r\n]/.test(value)
      ? encode(value, true)
      : stringify([value], {
          collectionStyle: "flow",
          flowCollectionPadding: false,
          lineWidth: 0,
          blockQuote: false,
          defaultStringType: current.type,
        }).slice(1, -2);
  return replace(
    source,
    start,
    end,
    padEmptyScalar(source, start, end, replacement),
  );
}

function fieldProblem(message: string): never {
  throw new EditRejected("UNSUPPORTED_TARGET", message);
}

function directFieldReplacement(
  source: string,
  node: unknown,
  value: unknown,
): string {
  if (!isNode(node) || (!isScalar(node) && !isSeq(node) && !isMap(node)))
    return unsupported();
  const [start, end] = range(node);
  const queue: unknown[] = [node];
  while (queue.length) {
    const child = queue.pop();
    if (!isNode(child) || (!isScalar(child) && !isSeq(child) && !isMap(child)))
      return unsupported();
    requireDirect(child);
    if (child !== node && (child.comment || child.commentBefore))
      return unsupported();
    if (isMap(child))
      for (const pair of child.items) queue.push(pair.key, pair.value);
    if (isSeq(child)) queue.push(...child.items);
  }
  if (isScalar(node) && node.srcToken?.type === "block-scalar") {
    if (typeof value !== "string") return unsupported();
    return replaceStepValue(source, node, value);
  }
  const previous = source.slice(start, end);
  const newline = previous.endsWith("\r\n")
    ? "\r\n"
    : previous.endsWith("\n")
      ? "\n"
      : "";
  return replace(
    source,
    start,
    end,
    padEmptyScalar(source, start, end, encode(value, true) + newline),
  );
}

function nestField(path: (number | string)[], value: unknown): unknown {
  let nested = value;
  for (const key of [...path].reverse()) {
    if (typeof key === "number" && key !== 0) return unsupported();
    nested = typeof key === "number" ? [nested] : { [key]: nested };
  }
  return nested;
}

function fieldContext(
  spec: FieldSpec,
  model: unknown,
  path: (number | string)[],
  value: FieldValue,
) {
  if (path[0] === "jobs") {
    const jobPath = path.slice(0, 2);
    const job = valueAtPath(model, jobPath);
    if (!job || typeof job !== "object" || Array.isArray(job))
      return fieldProblem("Choose an existing job.");
    const caller = Object.hasOwn(job, "uses");
    if (spec.scope === "Workflow call" && !caller)
      return fieldProblem("Select a job that calls a reusable workflow.");
    if (
      caller &&
      spec.scope !== "Workflow call" &&
      ![
        "name",
        "if",
        "needs",
        "permissions",
        "concurrency",
        "strategy",
      ].includes(String(path[2]))
    )
      return fieldProblem("This property requires a runner job.");
    if (
      spec.scope === "Matrix" &&
      spec.type === "typedList" &&
      ["include", "exclude"].includes(String(path[4]))
    )
      return fieldProblem("Choose a matrix key other than include or exclude.");
    if (spec.path.endsWith(".matrix.exclude")) {
      const matrix = valueAtPath(model, path.slice(0, 4));
      if (typeof matrix === "string")
        return fieldProblem("Define exclusions in the generated matrix.");
      if (
        !matrix ||
        typeof matrix !== "object" ||
        !Object.entries(matrix).some(
          ([key, axis]) =>
            key !== "include" &&
            key !== "exclude" &&
            (Array.isArray(axis)
              ? axis.length > 0
              : typeof axis === "string" && /^\s*\$\{\{/.test(axis)),
        )
      )
        return fieldProblem(
          "Add matrix values for this job before excluding combinations.",
        );
    }
    if (spec.scope === "Step") {
      const step = valueAtPath(model, path.slice(0, 4));
      if (!step || typeof step !== "object" || Array.isArray(step))
        return fieldProblem("Select an existing step.");
      const directiveKeys = [
        "run",
        "uses",
        "wait",
        "wait-all",
        "cancel",
        "parallel",
      ];
      const targetKey = String(path[4]);
      const existingDirective = directiveKeys.find((key) =>
        Object.hasOwn(step, key),
      );
      if (
        directiveKeys.includes(targetKey) &&
        existingDirective &&
        existingDirective !== targetKey
      ) {
        return fieldProblem(
          "Choose a compatible step, or convert this step first.",
        );
      }
      if (
        (Object.hasOwn(step, "run") && targetKey === "with") ||
        (Object.hasOwn(step, "uses") &&
          ["shell", "working-directory"].includes(targetKey)) ||
        (["wait", "wait-all", "cancel", "parallel"].includes(
          existingDirective ?? "",
        ) &&
          ["with", "shell", "working-directory"].includes(targetKey))
      )
        return fieldProblem(
          "Choose a compatible step, or convert this step first.",
        );
      if (
        ["wait", "wait-all", "cancel", "parallel"].includes(targetKey) &&
        existingDirective !== targetKey
      )
        return fieldProblem("This directive requires its own step in YAML.");
    }
    if (
      spec.scope === "Services" &&
      path[4] !== "image" &&
      !valueAtPath(model, [...path.slice(0, 4), "image"])
    )
      return fieldProblem("Add an image for this service first.");
    if (
      spec.scope === "Container" &&
      path[3] !== "image" &&
      typeof valueAtPath(model, [...jobPath, "container"]) === "string"
    )
      return fieldProblem(
        "Expand the container image in YAML to a mapping with an image key first.",
      );
    if (
      spec.scope === "Container" &&
      path[3] !== "image" &&
      !valueAtPath(model, [...jobPath, "container", "image"])
    )
      return fieldProblem("Add the job container image first.");
    if (
      path[2] === "environment" &&
      path[3] === "url" &&
      typeof valueAtPath(model, [...jobPath, "environment"]) === "string"
    )
      return fieldProblem(
        "Expand the environment name in YAML to a mapping with a name key first.",
      );
  }
  const leaf = String(path.at(-1));
  if (path.at(-2) === "concurrency" && leaf === "cancel-in-progress") {
    const concurrencyPath = path.slice(0, -1);
    const group = valueAtPath(model, [...concurrencyPath, "group"]);
    if (typeof group !== "string" || !group.trim())
      return fieldProblem(
        typeof valueAtPath(model, concurrencyPath) === "string"
          ? "Expand the concurrency group in YAML to a mapping with a group key first."
          : "Set Concurrency group first.",
      );
  }
  if (path[0] === "on" && path.length >= 3) {
    if (
      path[1] === "workflow_call" &&
      path[2] === "outputs" &&
      leaf === "description"
    ) {
      const outputValue = valueAtPath(model, [...path.slice(0, -1), "value"]);
      if (typeof outputValue !== "string" || !outputValue.trim())
        return fieldProblem("Set Published output first for this output name.");
    }
    if (/^(branches|paths|tags)(-ignore)?$/.test(leaf)) {
      const other = leaf.endsWith("-ignore")
        ? leaf.slice(0, -7)
        : leaf + "-ignore";
      if (valueAtPath(model, [...path.slice(0, -1), other]) !== undefined)
        return fieldProblem(
          "Remove the conflicting " + other + " filter in YAML first.",
        );
    }
    if (path[2] === "inputs" && leaf !== "type") {
      const rawType = valueAtPath(model, [...path.slice(0, 4), "type"]);
      const type = rawType === undefined ? "string" : rawType;
      if (leaf === "options" && type !== "choice")
        return fieldProblem("Set the input type to choice first.");
      if (leaf === "default") {
        if (type === "choice") {
          const options = valueAtPath(model, [...path.slice(0, 4), "options"]);
          if (typeof value !== "string")
            return fieldProblem(
              "Use a string default matching a choice option.",
            );
          if (
            Array.isArray(options) &&
            options.length > 0 &&
            !options.includes(value)
          )
            return fieldProblem("Choose a default listed in options.");
        } else if (type === "environment") {
          if (typeof value !== "string")
            return fieldProblem(
              "Use a string default for an environment input.",
            );
        } else if (typeof value !== type) {
          return fieldProblem("Use a default matching this input’s type.");
        }
      }
    }
  }
}

function applyField(
  source: string,
  doc: ReturnType<typeof parseDocument>,
  cmd: z.infer<typeof workflowFieldCommandSchema>,
) {
  const spec = lookupField(cmd.field);
  if (!spec) return unsupported();
  const problem = fieldValueError(spec, cmd.value);
  if (problem) return fieldProblem(problem);
  if (spec.path.startsWith("jobs.") && !cmd.jobId)
    return fieldProblem("Select a job.");
  const path = resolveFieldPath(spec, cmd);
  const model = safeToJS(doc);
  fieldContext(spec, model, path, cmd.value);
  const previous = valueAtPath(model, path);
  if (cycleSafeEqual(previous, cmd.value)) return source;
  let parent: unknown = doc.contents;
  for (const [index, key] of path.entries()) {
    if (!isMap(parent) && !isSeq(parent)) return unsupported();
    requireDirect(parent);
    if (isMap(parent) && parent.has("<<")) return unsupported();
    const child: unknown = parent.get(key, true);
    const remaining = path.slice(index + 1);
    if (!parent.has(key)) {
      if (isMap(parent) && typeof key === "string")
        return appendPair(source, parent, key, nestField(remaining, cmd.value));
      return unsupported();
    }
    if (remaining.length === 0) {
      if (spec.path === "on" && isMap(child))
        return fieldProblem(
          "Edit the named event filters to preserve existing event configuration.",
        );
      if (spec.path.endsWith("strategy.matrix") && isMap(child))
        return fieldProblem(
          "Replace the defined matrix with an expression in YAML after reviewing its axes.",
        );
      if (
        typeof cmd.value !== "object" &&
        isScalar(child) &&
        child.srcToken?.type !== "block-scalar"
      )
        return replaceYamlScalar(source, doc.contents, {
          type: "yaml.setScalar",
          path,
          value: cmd.value,
        });
      return directFieldReplacement(source, child, cmd.value);
    }
    // Common event shorthand can be expanded without discarding existing triggers.
    if (index === 0 && key === "on" && (isScalar(child) || isSeq(child))) {
      const old = valueAtPath(model, ["on"]);
      const events = Array.isArray(old) ? old : [old];
      if (!events.every((name) => typeof name === "string"))
        return unsupported();
      const expanded: Record<string, unknown> = Object.create(null);
      for (const name of events) expanded[name] = null;
      const addition = nestField(remaining, cmd.value);
      if (
        addition &&
        typeof addition === "object" &&
        !Array.isArray(addition)
      ) {
        for (const [k, v] of Object.entries(addition)) {
          if (isSafeIdentifier(k)) expanded[k] = v;
        }
      }
      return directFieldReplacement(source, child, expanded);
    }
    if (isScalar(child) && child.value === null && typeof key === "string")
      return directFieldReplacement(
        source,
        child,
        nestField(remaining, cmd.value),
      );
    parent = child;
  }
  return unsupported();
}

function applyCommand(source: string, command: WorkflowEditCommand): string {
  const lineCounter =
    command.type === "yaml.removeJobKey" ? new LineCounter() : undefined;
  const document = parseDocument(source, {
    keepSourceTokens: true,
    prettyErrors: false,
    schema: "core",
    lineCounter,
  });
  const root = document.contents;
  if (command.type === "yaml.setScalar")
    return replaceYamlScalar(source, root, command);
  if (command.type === "yaml.removeJobKey")
    return removeJobKey(source, root, lineCounter!, command);
  if (command.type === "field.set")
    return applyField(source, document, command);
  const jobs = document.get("jobs", true);
  if (!isMap(root) || !isMap(jobs)) return unsupported();
  requireDirect(root);
  requireDirect(jobs);

  const { jobId } = command;
  const job = jobs.get(jobId, true);
  if (command.type === "job.add") {
    if (jobs.has(jobId))
      throw new EditRejected("DUPLICATE_JOB", `Job "${jobId}" already exists.`);
    const needs = [...new Set(command.needs)];
    for (const need of needs) validateDependency(jobs, jobId, need);
    if (
      !command.insertOn &&
      source.replace(/\r\n/g, "\n") === BLANK_WORKFLOW.replace(/\r\n/g, "\n")
    )
      return workflowYaml("Workflow", "workflow_dispatch", [command]);
    if (!command.insertOn)
      return appendPair(source, jobs, jobId, jobValue(command));
    const edge = command.insertOn;
    const target = jobs.get(edge.target, true);
    if (!isMap(target) || !needs.includes(edge.source))
      throw new EditRejected(
        "INVALID_DEPENDENCY",
        "Choose an existing dependency to insert this job.",
      );
    const previous = target.get("needs", true);
    const path: (string | number)[] = ["jobs", edge.target, "needs"];
    if (isSeq(previous)) {
      if (
        previous.items.some(
          (item) => !isScalar(item) || typeof item.value !== "string",
        )
      )
        return unsupported();
      const positions = previous.items.flatMap((item, index) =>
        isScalar(item) && item.value === edge.source ? [index] : [],
      );
      if (positions.length !== 1)
        throw new EditRejected(
          "INVALID_DEPENDENCY",
          "The dependency changed. Select the connection again.",
        );
      path.push(positions[0]!);
    } else if (!isScalar(previous) || previous.value !== edge.source) {
      throw new EditRejected(
        "INVALID_DEPENDENCY",
        "The dependency changed. Select the connection again.",
      );
    }
    let downstream: unknown;
    try {
      downstream = document.toJS({ maxAliasCount: 32 }).jobs[edge.target];
    } catch (error) {
      if (
        error instanceof ReferenceError ||
        error instanceof RangeError ||
        error instanceof TypeError
      )
        return unsupported();
      throw error;
    }
    if (containsJobReference(downstream, edge.source, "needs")) {
      throw new EditRejected(
        "INVALID_DEPENDENCY",
        `Job "${edge.target}" reads needs.${edge.source}. Update that reference before replacing its prerequisite.`,
      );
    }
    // Replace only this edge's scalar, preserving its position, comments and sibling prerequisites.
    const rewired = replaceYamlScalar(source, root, {
      type: "yaml.setScalar",
      path,
      value: jobId,
    });
    const { insertOn: _, ...addition } = command;
    return applyCommand(rewired, addition);
  }

  if (!jobs.has(jobId))
    throw new EditRejected(
      "TARGET_NOT_FOUND",
      `Job "${jobId}" does not exist.`,
    );
  if (!isMap(job)) return unsupported();
  requireDirect(job);

  switch (command.type) {
    case "job.remove":
      return removeWorkflowJob(source, jobs, jobId);
    case "job.addNeed":
      validateDependency(jobs, jobId, command.need);
      return replaceDependency(source, job, command.need, true);
    case "job.removeNeed":
      return replaceDependency(source, job, command.need, false);
    case "job.setRunner": {
      if (job.has("uses")) return unsupported();
      const runner = job.get("runs-on", true);
      if (!job.has("runs-on"))
        return appendPair(source, job, "runs-on", command.runsOn);
      if (!isScalar(runner)) return unsupported();
      requireDirect(runner);
      if (runner.value === command.runsOn) return source;
      const [start, end] = range(runner);
      if (/[\r\n]/.test(source.slice(start, end))) return unsupported();
      return replace(
        source,
        start,
        end,
        padEmptyScalar(source, start, end, encode(command.runsOn, true)),
      );
    }
    case "step.add": {
      if (job.has("uses")) return unsupported();
      const steps = job.get("steps", true);
      if (!job.has("steps"))
        return appendPair(source, job, "steps", [stepValue(command.step)]);
      if (!isSeq(steps)) return unsupported();
      return appendItem(source, steps, stepValue(command.step));
    }
    case "step.move":
      return moveWorkflowStep(source, document, job, command);
    case "step.remove":
      return removeWorkflowStep(source, document, job, command);
    case "step.setRun":
      return updateStepValue(source, job, command.index, "run", command.run);
    case "step.setUses":
      return updateStepValue(source, job, command.index, "uses", command.uses);
    case "step.pinAction": {
      const { node, value } = stepScalar(
        editableStep(job, command.index),
        "uses",
      );
      if (value !== command.ref)
        throw new EditRejected(
          "TARGET_NOT_FOUND",
          "This action reference changed. Review the current uses field before pinning.",
        );
      const [start, end] = range(node);
      const original = source.slice(start, end);
      if (![value, `'${value}'`, `"${value}"`].includes(original))
        return unsupported();
      const pinned =
        value.split("@", 1)[0] +
        "@" +
        reviewedActionReleaseCommits[command.ref];
      return replace(source, start, end, original.replace(value, pinned));
    }
    case "step.convert":
      return convertStep(source, job, command.index, command.replacement);
  }
}

function movableStepRange(source: string, steps: YAMLSeq, index: number) {
  const item = steps.items[index];
  if (!isMap(item)) return unsupported();
  requireDirect(item);
  const [start, end] = range(item);
  if (steps.flow) return { start, end };

  const token = steps.srcToken;
  if (token?.type !== "block-seq") return unsupported();
  const dash = token.items[index]?.start.find(
    ({ type }) => type === "seq-item-ind",
  );
  if (!dash) return unsupported();

  const indent = indentation(source, dash.offset);
  let firstLine = dash.offset - indent.length;
  // Comments immediately above a step at its indentation move with that step.
  while (firstLine > 0) {
    const previous = source.lastIndexOf("\n", firstLine - 2) + 1;
    if (!source.slice(previous, firstLine).startsWith(indent + "#")) break;
    firstLine = previous;
  }

  const newline = source.slice(end - 2, end).match(/\r?\n$/)?.[0] ?? "";
  return { start: firstLine, end: end - newline.length };
}

function moveWorkflowStep(
  source: string,
  document: ReturnType<typeof parseDocument>,
  job: YAMLMap,
  { jobId, from, to }: Extract<WorkflowEditCommand, { type: "step.move" }>,
) {
  const steps = job.get("steps", true);
  if (job.has("uses") || !isSeq(steps)) return unsupported();
  requireDirect(steps);
  if (from >= steps.items.length || to >= steps.items.length) {
    throw new EditRejected(
      "TARGET_NOT_FOUND",
      "A step position is outside this job’s step list.",
    );
  }
  if (from === to) return source;

  const first = Math.min(from, to);
  const last = Math.max(from, to);
  const ranges = steps.items
    .slice(first, last + 1)
    .map((_, offset) => movableStepRange(source, steps, first + offset));
  const order = ranges.map(({ start, end }) => source.slice(start, end));
  order.splice(to - first, 0, ...order.splice(from - first, 1));
  const replacement = ranges
    .map(({ end }, index) => {
      const after = ranges[index + 1];
      const gap = after ? source.slice(end, after.start) : "";
      if (
        after &&
        (end > after.start || !(steps.flow ? /^\s*,\s*$/ : /^\s+$/).test(gap))
      ) {
        return unsupported();
      }
      return order[index] + gap;
    })
    .join("");
  const next = replace(
    source,
    ranges[0].start,
    ranges.at(-1)!.end,
    replacement,
  );
  return verifyStepEdit(document, next, jobId, (steps) =>
    steps.splice(to, 0, ...steps.splice(from, 1)),
  );
}

function removeWorkflowStep(
  source: string,
  document: ReturnType<typeof parseDocument>,
  job: YAMLMap,
  { jobId, index }: Extract<WorkflowEditCommand, { type: "step.remove" }>,
) {
  const steps = job.get("steps", true);
  if (job.has("uses") || !isSeq(steps)) return unsupported();
  requireDirect(steps);
  if (index >= steps.items.length)
    throw new EditRejected(
      "TARGET_NOT_FOUND",
      "The selected step does not exist.",
    );
  if (
    !steps.items.some(
      (step, i) =>
        i !== index && isMap(step) && (step.has("run") || step.has("uses")),
    )
  ) {
    throw new EditRejected(
      "INVALID_WORKFLOW",
      "A job must keep at least one shell or action step.",
    );
  }

  let { start, end } = movableStepRange(source, steps, index);
  if (steps.flow) {
    if (index < steps.items.length - 1) {
      const next = movableStepRange(source, steps, index + 1).start;
      if (!/^\s*,\s*$/.test(source.slice(end, next))) return unsupported();
      end = next;
    } else {
      const previous = movableStepRange(source, steps, index - 1).end;
      if (!/^\s*,\s*$/.test(source.slice(previous, start)))
        return unsupported();
      start = previous;
    }
  } else {
    const newline = source.slice(end).match(/^[^\S\r\n]*(?:#[^\r\n]*)?\r?\n/);
    if (newline) end += newline[0].length;
    else if (end === source.length) {
      // Preserve the absence of a final newline after deleting the final step.
      const previous = source.slice(0, start).match(/\r?\n$/);
      if (previous) start -= previous[0].length;
    } else return unsupported();
  }

  const next = replace(source, start, end, "");
  return verifyStepEdit(document, next, jobId, (steps) =>
    steps.splice(index, 1),
  );
}

function verifyStepEdit(
  document: ReturnType<typeof parseDocument>,
  next: string,
  jobId: string,
  edit: (steps: unknown[]) => void,
) {
  // Compare the parsed source to the intended list change. Reject unexpected
  // changes to a neighboring block scalar, alias binding, or any other value.
  try {
    const expected = safeToJS(document) as {
      jobs: Record<string, { steps: unknown[] }>;
    };
    edit(expected.jobs[jobId].steps);
    const reordered = parseDocument(next, { schema: "core" });
    if (
      reordered.errors.length ||
      !cycleSafeEqual(safeToJS(reordered), expected)
    ) {
      return unsupported();
    }
  } catch (error) {
    if (error instanceof EditRejected) throw error;
    if (
      error instanceof TypeError ||
      error instanceof ReferenceError ||
      error instanceof RangeError
    )
      return unsupported();
    throw error;
  }
  return next;
}

function removeWorkflowJob(source: string, jobs: YAMLMap, jobId: string) {
  if (jobs.items.length === 1) {
    throw new EditRejected(
      "INVALID_WORKFLOW",
      "A workflow must keep at least one job.",
    );
  }
  const inspection = inspectWorkflow(source);
  const dependentIds = new Set(
    inspection.edges
      .filter(({ source }) => source === jobId)
      .map(({ target }) => target),
  );
  // Edit from the end so earlier YAML source offsets stay valid.
  const dependents = [...dependentIds]
    .map((id) => {
      const job = jobs.get(id, true);
      if (!isMap(job)) return unsupported();
      return { job, offset: range(job)[0] };
    })
    .sort((left, right) => right.offset - left.offset);
  for (const { job } of dependents) {
    source = replaceDependency(source, job, jobId, false);
  }

  const updated = parseDocument(source, {
    schema: "core",
    keepSourceTokens: true,
  });
  const currentJobs = updated.get("jobs", true);
  if (!isMap(currentJobs)) return unsupported();
  const pair = currentJobs.items.find(
    ({ key }) => isScalar(key) && key.value === jobId,
  );
  if (!pair) return unsupported();

  const [keyStart] = range(pair.key);
  const [, valueEnd] = range(pair.value);
  const token = currentJobs.srcToken;
  let next: string;
  if (token?.type === "flow-collection") {
    const index = currentJobs.items.indexOf(pair);
    const nextPair = currentJobs.items[index + 1];
    const nextStart =
      nextPair && isScalar(nextPair.key) ? range(nextPair.key)[0] : undefined;
    next = removeFlowCollectionItem(
      source,
      currentJobs,
      index,
      keyStart,
      valueEnd,
      nextStart,
    );
  } else if (token?.type === "block-map") {
    const start = keyStart - indentation(source, keyStart).length;
    let end = valueEnd;
    if (source[end - 1] !== "\n") {
      const newline = source.indexOf("\n", end);
      const lineEnd = newline === -1 ? source.length : newline + 1;
      if (!/^\s*(?:#[^\r\n]*)?\r?\n?$/.test(source.slice(end, lineEnd)))
        return unsupported();
      end = lineEnd;
    }
    next = replace(source, start, end, "");
  } else {
    return unsupported();
  }

  const remaining = parseDocument(next, { schema: "core" });
  if (remaining.errors.length) return unsupported();
  let actual: unknown;
  try {
    const expected = updated.toJS({ maxAliasCount: 32 });
    delete expected.jobs[jobId];
    actual = remaining.toJS({ maxAliasCount: 32 });
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      return unsupported();
  } catch (error) {
    if (
      error instanceof ReferenceError ||
      error instanceof RangeError ||
      error instanceof TypeError
    ) {
      return unsupported();
    }
    throw error;
  }
  if (containsJobReference(actual, jobId, "needs|jobs")) {
    throw new EditRejected(
      "INVALID_DEPENDENCY",
      `Update the remaining workflow reference to "${jobId}" before removing this job.`,
    );
  }
  return next;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsJobReference(
  root: unknown,
  jobId: string,
  scope: "needs" | "needs|jobs",
) {
  const escaped = escapeRegExp(jobId);
  const reference = new RegExp(
    String.raw`(?:^|[^\w.-])(?:${scope})\s*(?:\.\s*${escaped}(?![\w-])|\[\s*["']${escaped}["']\s*\])`,
    "i",
  );
  const expressionOnly = new Set([
    "if",
    "run",
    "env",
    "with",
    "outputs",
    "value",
    "url",
    "group",
    "matrix",
    "run-name",
  ]);
  const seen = new Set<object>();
  function visit(node: unknown, key?: string): boolean {
    if (typeof node === "string") {
      if (key === "if") return reference.test(node);
      if (key === "name" && !node.includes("${{")) return false;
      const matches = node.matchAll(/\$\{\{([\s\S]*?)\}\}/g);
      for (const m of matches) {
        if (reference.test(m[1])) return true;
      }
      if (key && expressionOnly.has(key) && node.includes("${{")) return false;
      return false;
    }
    if (!node || typeof node !== "object" || seen.has(node)) return false;
    seen.add(node);
    if (Array.isArray(node)) return node.some((item) => visit(item, key));
    return Object.entries(node).some(([k, v]) => visit(v, k));
  }
  return visit(root);
}

function editableStep(job: YAMLMap, index: number) {
  if (job.has("uses")) return unsupported();
  const steps = job.get("steps", true);
  if (!isSeq(steps)) return unsupported();
  requireDirect(steps);
  if (index >= steps.items.length) {
    throw new EditRejected(
      "TARGET_NOT_FOUND",
      "The selected step does not exist.",
    );
  }
  const step = steps.items[index];
  if (!isMap(step)) return unsupported();
  requireDirect(step);
  return step;
}

function stepScalar(step: YAMLMap, field: "run" | "uses") {
  if (step.has(field === "run" ? "uses" : "run")) return unsupported();
  const previous = step.get(field, true);
  if (!isScalar(previous) || typeof previous.value !== "string")
    return unsupported();
  requireDirect(previous);
  return { node: previous, value: previous.value };
}

export function readWorkflowStep(
  source: string,
  jobId: string,
  index: number,
  field: "run" | "uses",
): string | undefined {
  if (source.length > MAX_WORKFLOW_SOURCE_LENGTH) return;
  const document = parseDocument(source, { schema: "core" });
  const root = document.contents;
  const jobs = document.get("jobs", true);
  if (document.errors.length || !isMap(root) || !isMap(jobs)) return;
  const job = jobs.get(jobId, true);
  if (!isMap(job)) return;
  try {
    requireDirect(root);
    requireDirect(jobs);
    requireDirect(job);
    return stepScalar(editableStep(job, index), field).value;
  } catch (error) {
    if (!(error instanceof EditRejected)) throw error;
  }
}

function updateStepValue(
  source: string,
  job: YAMLMap,
  index: number,
  field: "run" | "uses",
  value: string,
) {
  const { node: previous, value: prior } = stepScalar(
    editableStep(job, index),
    field,
  );
  return value === prior ? source : replaceStepValue(source, previous, value);
}

function replaceStepValue(source: string, previous: Scalar, value: string) {
  const [start, end] = range(previous);
  const token = previous.srcToken;
  let replacement = encode(value, true);
  if (token?.type === "block-scalar") {
    const comment = token.props.find((part) => part.type === "comment");
    if (comment && "source" in comment) replacement += " " + comment.source;
    if (source[end - 1] === "\n")
      replacement += source[end - 2] === "\r" ? "\r\n" : "\n";
  }
  return replace(source, start, end, replacement);
}

function convertStep(
  source: string,
  job: YAMLMap,
  index: number,
  replacement: z.infer<typeof workflowStepConversionSchema>,
) {
  const step = editableStep(job, index);
  const priorKind = replacement.type === "run" ? "uses" : "run";
  if (step.has(replacement.type) || !step.has(priorKind)) {
    throw new EditRejected(
      "STEP_CONVERSION_CONFLICT",
      `Conversion requires a single "${priorKind}" field. Review this step’s YAML and retry.`,
    );
  }
  if (step.has("<<")) return unsupported();

  const incompatible = (
    replacement.type === "run" ? ["with"] : ["shell", "working-directory"]
  ).filter((field) => step.has(field));
  if (incompatible.length) {
    const fields = incompatible.map((field) => `"${field}"`).join(" and ");
    throw new EditRejected(
      "STEP_CONVERSION_CONFLICT",
      `Remove ${fields} from this step’s YAML before converting it to "${replacement.type}".`,
    );
  }

  const { node } = stepScalar(step, priorKind);
  const key = step.items.find(
    ({ key }) => isScalar(key) && key.value === priorKind,
  )?.key;
  if (!isScalar(key)) return unsupported();
  requireDirect(key);
  const [start, end] = range(key);
  const keyText = source.slice(start, end);
  if (![priorKind, `'${priorKind}'`, `"${priorKind}"`].includes(keyText))
    return unsupported();

  const value = replacement.type === "run" ? replacement.run : replacement.uses;
  const updated = replaceStepValue(source, node, value);
  return replace(
    updated,
    start,
    end,
    keyText.replace(priorKind, replacement.type),
  );
}

function validateDependency(jobs: YAMLMap, jobId: string, need: string) {
  if (need === jobId || !isMap(jobs.get(need, true))) {
    throw new EditRejected(
      "INVALID_DEPENDENCY",
      `"${need}" must be another job in this workflow.`,
    );
  }
}

function hasIncompleteCredentialEdit(
  source: string,
  commands: WorkflowEditCommand[],
) {
  const targets = commands.flatMap((command) => {
    if (command.type !== "field.set") return [];
    const spec = lookupField(command.field);
    if (!spec || !/\.credentials\.(username|password)$/.test(spec.path))
      return [];
    return [resolveFieldPath(spec, command).slice(0, -1)];
  });
  if (targets.length === 0) return false;
  const model = readFieldValues(source);
  return targets.some((path) => {
    if (valueAtPath(model, path) === undefined) return false;
    const username = valueAtPath(model, [...path, "username"]);
    const password = valueAtPath(model, [...path, "password"]);
    return (
      typeof username !== "string" ||
      !username.trim() ||
      typeof password !== "string" ||
      !password.trim()
    );
  });
}

function firstNewError(
  before: WorkflowInspection,
  after: WorkflowInspection,
  removalOnly: boolean,
) {
  const remaining = before.diagnostics.filter(
    ({ severity }) => severity === "error",
  );
  return after.diagnostics.find((diagnostic) => {
    if (diagnostic.severity !== "error") return false;
    // Removing prerequisites cannot introduce a cycle. An existing cycle must
    // still block commands that could introduce additional cycles.
    if (diagnostic.code === "NEEDS_CYCLE" && !removalOnly) return true;
    const index = remaining.findIndex(
      (old) =>
        old.code === diagnostic.code &&
        old.message === diagnostic.message &&
        old.line === diagnostic.line,
    );
    if (index === -1) return true;
    remaining.splice(index, 1);
    return false;
  });
}

function patchPath(path?: string) {
  // A unified diff header is only descriptive. Untrusted names cannot add extra header lines.
  return path &&
    /^[a-zA-Z0-9_./-]{1,250}$/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
    ? path
    : ".github/workflows/workflow.yml";
}

/** Create an applicable unified diff between two workflow versions. */
export function createWorkflowDiff(
  before: string,
  after: string,
  path?: string,
) {
  if (before === after) return "";
  if (
    before.length > MAX_WORKFLOW_SOURCE_LENGTH ||
    after.length > MAX_WORKFLOW_SOURCE_LENGTH
  ) {
    throw new RangeError("Workflow diff input exceeds maximum size.");
  }
  const name = patchPath(path);
  return createTwoFilesPatch(
    `a/${name}`,
    `b/${name}`,
    before,
    after,
    undefined,
    undefined,
    { context: 3 },
  );
}

/**
 * Produce an updated snapshot and a unified diff without doing any I/O.
 * Callers must compare-and-swap the stored revision and record operation IDs
 * in the same transaction before exposing a successful commit.
 */
export function applyWorkflowEdit(
  snapshot: WorkflowSnapshot,
  request: WorkflowEditRequest,
): WorkflowEditResult {
  if (
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 0 ||
    snapshot.revision !== request.expectedRevision
  ) {
    return {
      ok: false,
      code: "REVISION_CONFLICT",
      message:
        "The workflow changed before this edit. Refresh it and try again.",
    };
  }

  const parsed = workflowEditCommandsSchema.safeParse(request.commands);
  if (!parsed.success)
    return {
      ok: false,
      code: "INVALID_COMMAND",
      message: "The edit request contains unsupported or invalid commands.",
    };

  let source = snapshot.source;
  const before = inspectWorkflow(source);
  if (
    before.kind !== "workflow" &&
    !(
      source.replace(/\r\n/g, "\n") === BLANK_WORKFLOW.replace(/\r\n/g, "\n") &&
      parsed.data[0]?.type === "job.add"
    )
  )
    return {
      ok: false,
      code: "INVALID_WORKFLOW",
      message: "Fix the YAML workflow structure before editing its jobs.",
    };

  let lastInspection: WorkflowInspection = before;
  for (const [commandIndex, command] of parsed.data.entries()) {
    try {
      const next = applyCommand(source, command);
      if (next.length > MAX_WORKFLOW_SOURCE_LENGTH) {
        throw new EditRejected(
          "VALIDATION_FAILED",
          "The edit would exceed the workflow size limit.",
        );
      }
      if (next !== source) {
        const inspected = inspectWorkflow(next);
        if (inspected.kind !== "workflow") {
          throw new EditRejected(
            "VALIDATION_FAILED",
            "The edit would produce invalid workflow YAML.",
          );
        }
        lastInspection = inspected;
      }
      source = next;
    } catch (error) {
      if (!(error instanceof EditRejected)) throw error;
      return {
        ok: false,
        code: error.code,
        message: error.message,
        commandIndex,
      };
    }
  }

  const changed = snapshot.source !== source;
  if (changed && snapshot.revision === Number.MAX_SAFE_INTEGER) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "The workflow revision cannot be incremented.",
    };
  }
  if (changed && hasIncompleteCredentialEdit(source, parsed.data)) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "Set both registry credential fields together.",
    };
  }
  const inspection = changed ? lastInspection : before;
  const diagnostic = changed
    ? firstNewError(
        before,
        inspection,
        parsed.data.every(
          ({ type }) => type === "job.removeNeed" || type === "job.remove",
        ),
      )
    : undefined;
  if (diagnostic)
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: diagnostic.message,
    };

  return {
    ok: true,
    source,
    revision: snapshot.revision + Number(changed),
    diff: createWorkflowDiff(snapshot.source, source, snapshot.path),
    inspection,
    changed,
  };
}

/** Preview a current diagnostic using the revisioned, source-only edit engine. */
export function previewWorkflowRepair(
  snapshot: WorkflowSnapshot,
  diagnostic: WorkflowDiagnostic,
) {
  const command = diagnostic.repair;
  if (!command) return;
  if (command.type === "yaml.removeJobKey") {
    if (KNOWN_VALID_JOB_KEYS.has(command.key)) return;
    const indicated = actionlintJobKeyRepair(diagnostic);
    if (
      !indicated ||
      indicated.key !== command.key ||
      indicated.line !== command.line ||
      indicated.column !== command.column
    )
      return;
  }
  if (
    command.type === "job.removeNeed" &&
    diagnostic.code !== "NEEDS_SELF" &&
    diagnostic.code !== "NEEDS_UNKNOWN"
  )
    return;
  if (
    command.type === "step.pinAction" &&
    diagnostic.code !== "SEC_MUTABLE_REF"
  )
    return;

  const matches = (candidate: WorkflowDiagnostic) => {
    if (
      command.type === "yaml.removeJobKey" ||
      !candidate.repair ||
      candidate.repair.type === "yaml.removeJobKey" ||
      candidate.code !== diagnostic.code ||
      candidate.repair.jobId !== command.jobId
    )
      return false;
    if (command.type === "job.removeNeed")
      return (
        candidate.repair.type === command.type &&
        candidate.repair.need === command.need
      );
    return (
      candidate.repair.type === command.type &&
      candidate.repair.index === command.index &&
      candidate.repair.ref === command.ref
    );
  };

  if (
    command.type !== "yaml.removeJobKey" &&
    !inspectWorkflow(snapshot.source).diagnostics.some(matches)
  )
    return;
  const preview = applyWorkflowEdit(snapshot, {
    expectedRevision: snapshot.revision,
    commands: [command],
  });
  if (
    !preview.ok ||
    !preview.changed ||
    preview.inspection.diagnostics.some(matches)
  )
    return;
  return {
    command,
    revision: snapshot.revision,
    source: preview.source,
    diff: preview.diff,
  };
}
