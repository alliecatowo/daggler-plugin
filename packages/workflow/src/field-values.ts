import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { workflowJobIdSchema } from "./schema.ts";
import {
  workflowFields,
  type FieldSpec,
  type FieldValue,
} from "./field-catalog.ts";

const atom = z.union([
  z.string().max(16_384),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const fieldMap = z
  .record(z.string().min(1).max(256), atom)
  .refine((value) => Object.keys(value).length <= 128);
export const workflowFieldValue = z.union([
  atom,
  z.array(atom).max(256),
  fieldMap,
  z.array(fieldMap).max(128),
]);
const registry = new Map(workflowFields.map((field) => [field.id, field]));

export const workflowFieldCommandSchema = z.strictObject({
  type: z.literal("field.set"),
  field: z
    .string()
    .max(200)
    .refine((id) => registry.has(id), "Unknown workflow field."),
  jobId: workflowJobIdSchema.optional(),
  stepIndex: z.number().int().min(0).max(9999).optional(),
  binding: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z_][A-Za-z0-9_-]*$/)
    .optional(),
  value: workflowFieldValue,
});

export type FieldTarget = {
  jobId?: string;
  stepIndex?: number;
  binding?: string;
};
export function fieldBinding(spec: FieldSpec) {
  if (spec.scope === "Services") return "db";
  if (spec.scope === "Dispatch inputs" || spec.scope === "Reusable interface")
    return spec.path.split(".")[3];
  if (spec.type === "typedList" && spec.scope === "Matrix") return "node";
}

export function resolveFieldPath(
  spec: FieldSpec,
  target: FieldTarget,
): (string | number)[] {
  const path: (string | number)[] = spec.path.split(".");
  if (path[0] === "jobs") {
    if (!target.jobId) throw new Error("Select a job for this field.");
    path[1] = target.jobId;
    if (spec.scope === "Step") path[3] = target.stepIndex ?? 0;
  }
  if (path[0] === "on" && path[1] === "schedule") path[2] = 0;
  const binding = fieldBinding(spec);
  if (binding && target.binding) {
    const index = spec.scope === "Matrix" ? 4 : 3;
    path[index] = target.binding;
  }
  return path;
}

export function fieldFragment(path: (string | number)[], value: FieldValue) {
  let nested: unknown = value;
  for (const key of [...path].reverse())
    nested = typeof key === "number" ? [nested] : { [key]: nested };
  return stringify(nested, { lineWidth: 0 }).trimEnd();
}

export function lookupField(id: string) {
  return registry.get(id);
}

export function isRegistrySecretReference(value: unknown) {
  return (
    typeof value === "string" &&
    /^\s*\$\{\{\s*secrets(?:\.[A-Za-z_][A-Za-z0-9_]*|\[(['"])[A-Za-z_][A-Za-z0-9_]*\1\])\s*\}\}\s*$/.test(
      value,
    )
  );
}

export function fieldValueError(
  spec: FieldSpec,
  value: FieldValue,
): string | undefined {
  let valid: boolean;
  switch (spec.type) {
    case "integer":
      valid =
        typeof value === "number" && Number.isSafeInteger(value) && value > 0;
      break;
    case "toggle":
      valid = typeof value === "boolean";
      break;
    case "marker":
      valid = value === null;
      break;
    case "choice":
      valid = typeof value === "string" && spec.options.includes(value);
      break;
    case "tokens":
    case "multi":
      valid =
        Array.isArray(value) &&
        value.every((v) => typeof v === "string" && v.trim()) &&
        (spec.path.endsWith(".needs") || value.length > 0);
      break;
    case "typedList":
      valid =
        Array.isArray(value) &&
        value.length > 0 &&
        value.every(
          (v) =>
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean",
        );
      break;
    case "objects":
      valid =
        Array.isArray(value) &&
        value.every(
          (v) => v !== null && typeof v === "object" && !Array.isArray(v),
        );
      break;
    case "map":
    case "permissions":
      valid =
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.values(value).every((v) => v !== null);
      break;
    case "credentials":
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).length !== 2 ||
        typeof value.username !== "string" ||
        !value.username.trim() ||
        typeof value.password !== "string" ||
        !value.password.trim()
      )
        return "Enter a registry username and a password secret reference.";
      if (!isRegistrySecretReference(value.password))
        return "Use a named GitHub secret reference for the registry password.";
      valid = true;
      break;
    case "scalar":
      valid = value !== null && typeof value !== "object";
      break;
    default:
      valid = typeof value === "string" && !!value.trim();
  }
  if (!valid) return "Choose a value supported by this field.";
  if (
    spec.type === "permissions" &&
    typeof value === "object" &&
    value &&
    !Array.isArray(value)
  ) {
    const scopes = new Set([
      "actions",
      "artifact-metadata",
      "attestations",
      "checks",
      "code-quality",
      "contents",
      "deployments",
      "discussions",
      "id-token",
      "issues",
      "models",
      "packages",
      "pages",
      "pull-requests",
      "security-events",
      "statuses",
    ]);
    for (const [key, grant] of Object.entries(value)) {
      if (
        !scopes.has(key) ||
        !["none", "read", "write"].includes(String(grant)) ||
        (key === "id-token" && grant === "read") ||
        (key === "models" && grant === "write")
      )
        return "Choose a supported access level for " + key + ".";
    }
  }
  if (
    spec.path.endsWith(".credentials.password") &&
    !(typeof value === "string" && /^\$\{\{\s*secrets(?:\.|\[)/.test(value))
  )
    return "Use a GitHub secret reference for the registry password.";
  if (
    spec.scope === "Workflow call" &&
    spec.type === "map" &&
    spec.path.endsWith(".secrets") &&
    Object.values(value as Record<string, unknown>).some(
      (v) => typeof v !== "string" || !/^\$\{\{/.test(v),
    )
  )
    return "Bind each secret name to an expression.";
}

export function readFieldValues(source: string): Record<string, unknown> {
  try {
    const doc = parseDocument(source, { prettyErrors: false, schema: "core" });
    if (doc.errors.length) return {};
    return doc.toJS({ maxAliasCount: 32 }) ?? {};
  } catch {
    return {};
  }
}

export function valueAtPath(
  model: unknown,
  path: readonly (number | string)[],
): unknown {
  let value = model;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string | number, unknown>)[key];
  }
  return value;
}
