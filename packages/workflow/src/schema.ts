import { z } from "zod";
import { isSafeIdentifier, MAX_STEP_INDEX } from "./constants.ts";

export const workflowJobIdSchema = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/)
  .refine(isSafeIdentifier, "Reserved identifier is not allowed.");

export const workflowDependencyRepairSchema = z.strictObject({
  type: z.literal("job.removeNeed"),
  jobId: workflowJobIdSchema,
  need: workflowJobIdSchema,
});

export const workflowJobKeyRepairSchema = z.strictObject({
  type: z.literal("yaml.removeJobKey"),
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,99}$/),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export function actionlintJobKeyRepair({
  code,
  message,
  line,
  column,
}: {
  code: string;
  message: string;
  line?: number;
  column?: number;
}) {
  const key =
    code === "actionlint/syntax-check"
      ? /^unexpected key "([A-Za-z_][A-Za-z0-9_-]{0,99})" for "job" section\./.exec(
          message,
        )?.[1]
      : undefined;
  return workflowJobKeyRepairSchema.safeParse({
    type: "yaml.removeJobKey",
    key,
    line,
    column,
  }).data;
}

// Exact release tag targets reviewed against the source repositories' GitHub
// Git References API. Never treat a moving major tag or branch as equivalent.
export const reviewedActionReleaseCommits = {
  "actions/checkout@v4.2.2": "11bd71901bbe5b1630ceea73d27597364c9af683",
  "actions/setup-node@v4.4.0": "49933ea5288caeca8642d1e84afbd3f7d6820020",
  "actions/upload-artifact@v4.6.2": "ea165f8d65b6e75b540449e92b4886f43607fa02",
} as const;

export const additionalReviewedActionPins = {
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1": "v7.0.1",
  "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020": "v7.0.0",
} as const;

export const workflowActionPinSchema = z.strictObject({
  type: z.literal("step.pinAction"),
  jobId: workflowJobIdSchema,
  index: z.number().int().min(0).max(MAX_STEP_INDEX),
  ref: z.enum(
    Object.keys(reviewedActionReleaseCommits) as Array<
      keyof typeof reviewedActionReleaseCommits
    >,
  ),
});

const diagnostic = z.object({
  code: z.string(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  repair: z
    .discriminatedUnion("type", [
      workflowDependencyRepairSchema,
      workflowActionPinSchema,
      workflowJobKeyRepairSchema,
    ])
    .optional(),
});

const step = z.object({
  name: z.string(),
  kind: z.enum(["run", "uses", "unknown"]),
});

const job = z.object({
  id: z.string(),
  name: z.string(),
  runsOn: z.string().nullable(),
  uses: z.string().nullable().optional(),
  steps: z.array(step),
});

const edge = z.object({ source: z.string(), target: z.string() });

export const workflowInspectionSchema = z.object({
  kind: z.enum(["workflow", "invalid", "unsupported"]),
  evidence: z.literal("static"),
  name: z.string().nullable(),
  jobs: z.array(job),
  edges: z.array(edge),
  diagnostics: z.array(diagnostic),
});

export type WorkflowInspection = z.infer<typeof workflowInspectionSchema>;
export type WorkflowDiagnostic = z.infer<typeof diagnostic>;
export type WorkflowStep = z.infer<typeof step>;
export type WorkflowJob = z.infer<typeof job>;
export type WorkflowEdge = z.infer<typeof edge>;
