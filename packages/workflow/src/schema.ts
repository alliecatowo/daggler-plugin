import { z } from "zod";

export const workflowJobIdSchema = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/);

export const workflowDependencyRepairSchema = z.strictObject({
  type: z.literal("job.removeNeed"),
  jobId: workflowJobIdSchema,
  need: workflowJobIdSchema,
});

const diagnostic = z.object({
  code: z.string(),
  severity: z.enum(["error", "warning"]),
  message: z.string(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  repair: workflowDependencyRepairSchema.optional(),
});

const step = z.object({
  name: z.string(),
  kind: z.enum(["run", "uses", "unknown"]),
});

const job = z.object({
  id: z.string(),
  name: z.string(),
  runsOn: z.string().nullable(),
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
