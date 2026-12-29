import {
  runActionInputKey,
  runActionInputValue,
  type DispatchInputs,
} from "@daggler/ci-contracts";
import { readFieldValues } from "@daggler/workflow";
import { z } from "zod";
import { GitHubToolError } from "../github/client.ts";

const manualInputsSchema = z.record(
  runActionInputKey,
  z.object({
    type: z
      .enum(["boolean", "choice", "number", "string", "environment"])
      .default("string"),
    required: z.boolean().default(false),
    default: runActionInputValue.optional(),
    options: z.array(z.string().max(120)).min(1).max(50).optional(),
  }),
);
type ManualInput = z.infer<typeof manualInputsSchema>[string];

export function manualDispatchInputs(source: string) {
  const triggers = readFieldValues(source).on;
  const config =
    triggers === "workflow_dispatch" ||
    (Array.isArray(triggers) && triggers.includes("workflow_dispatch"))
      ? null
      : triggers &&
          typeof triggers === "object" &&
          "workflow_dispatch" in triggers
        ? triggers.workflow_dispatch
        : undefined;
  if (config === undefined)
    throw new GitHubToolError(
      "The selected workflow does not declare workflow_dispatch at this ref.",
    );
  if (config !== null && (typeof config !== "object" || Array.isArray(config)))
    throw new GitHubToolError(
      "The selected workflow declares an invalid manual trigger.",
    );
  const rawInputs =
    config && typeof config === "object" && "inputs" in config
      ? config.inputs
      : undefined;
  const coercedInputs: Record<string, unknown> = {};
  if (rawInputs && typeof rawInputs === "object" && !Array.isArray(rawInputs)) {
    for (const [key, entry] of Object.entries(
      rawInputs as Record<string, unknown>,
    )) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const record = { ...(entry as Record<string, unknown>) };
        if (typeof record.default === "string") {
          if (record.type === "boolean") {
            if (record.default === "true") record.default = true;
            else if (record.default === "false") record.default = false;
          } else if (record.type === "number" && record.default.trim() !== "") {
            const num = Number(record.default);
            if (Number.isFinite(num)) record.default = num;
          }
        }
        coercedInputs[key] = record;
      } else {
        coercedInputs[key] = entry;
      }
    }
  }
  const parsed = manualInputsSchema.safeParse(coercedInputs);
  if (!parsed.success || Object.keys(parsed.data).length > 25)
    throw new GitHubToolError(
      "This workflow declares unsupported manual-run inputs.",
    );
  for (const input of Object.values(parsed.data)) {
    if (
      (input.type === "choice" && !input.options?.length) ||
      (input.default !== undefined && !accepts(input, input.default))
    )
      throw new GitHubToolError(
        "This workflow declares unsupported manual-run inputs.",
      );
  }
  return parsed.data;
}

function accepts(input: ManualInput, value: DispatchInputs[string]) {
  switch (input.type) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number";
    case "choice":
      return typeof value === "string" && input.options?.includes(value);
    default:
      return typeof value === "string";
  }
}

export function reviewedManualInputs(
  declared: ReturnType<typeof manualDispatchInputs>,
  selected: DispatchInputs,
): DispatchInputs {
  for (const key of Object.keys(selected)) {
    if (!Object.hasOwn(declared, key))
      throw new GitHubToolError(
        `Input "${key}" is not declared by this workflow.`,
      );
  }
  const entries: [string, DispatchInputs[string]][] = [];
  for (const key of Object.keys(declared).sort()) {
    const input = declared[key]!;
    const value = Object.hasOwn(selected, key) ? selected[key] : input.default;
    if (value === undefined) {
      if (input.required)
        throw new GitHubToolError(
          `Provide the required workflow input "${key}".`,
        );
      continue;
    }
    if (!accepts(input, value))
      throw new GitHubToolError(
        `Input "${key}" must match its declared type and choices.`,
      );
    entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

export function manualInputChoices(
  declared: ReturnType<typeof manualDispatchInputs>,
) {
  const entries: [string, DispatchInputs[string][]][] = [];
  for (const [key, input] of Object.entries(declared)) {
    const choices =
      input.type === "boolean"
        ? [input.default === true, input.default !== true]
        : input.type === "choice"
          ? [
              ...new Set([
                ...(typeof input.default === "string" ? [input.default] : []),
                ...input.options!,
              ]),
            ]
          : input.default === undefined
            ? []
            : [input.default];
    if (choices.length > 10 || (input.required && choices.length === 0))
      return undefined;
    if (choices.length) entries.push([key, choices]);
  }
  return Object.fromEntries(entries);
}
