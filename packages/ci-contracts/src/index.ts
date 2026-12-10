import { z } from "zod";

export const githubOwner = z.string().regex(/^[A-Za-z\d][A-Za-z\d-]{0,38}$/);
export const githubRepository = z
  .string()
  .regex(/^[A-Za-z\d_.-]{1,100}$/)
  .refine((name) => name !== "." && name !== "..");
export const githubId = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);

export const repositorySchema = z.object({
  owner: githubOwner,
  name: githubRepository,
});
export const repositoryInput = z.object({
  owner: githubOwner,
  repo: githubRepository,
});
export const runInput = repositoryInput.extend({
  runId: githubId,
  attempt: githubId.optional(),
});

export const runWorkflowOriginSchema = runInput.extend({
  attempt: githubId,
  headSha: z.string().regex(/^[a-f\d]{40}$/i),
});
export type RunWorkflowOrigin = z.infer<typeof runWorkflowOriginSchema>;

export const liveRunSchema = z.object({
  id: githubId,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  attempt: githubId,
  branch: z.string().nullable(),
  headSha: z.string(),
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
  url: z.string(),
});

export const liveStepSchema = z.object({
  number: githubId,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
});

export const liveJobSchema = z.object({
  id: githubId,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  url: z.string().nullable(),
  steps: z.array(liveStepSchema),
});

export const liveLogSchema = z.object({
  lines: z.array(z.object({ number: githubId, text: z.string() })),
  truncated: z.boolean(),
  scope: z.enum(["step", "job"]),
  stepNumber: githubId.nullable(),
});

export const maxRunListPage = 50;

export const runListFiltersSchema = z.object({
  branch: z.string().trim().min(1).max(255).optional(),
  status: z.enum(["failure", "in_progress", "completed"]).optional(),
});

const failedConclusions = new Set([
  "failure",
  "startup_failure",
  "timed_out",
  "action_required",
]);

export function hasFailureConclusion(conclusion: string | null) {
  return conclusion !== null && failedConclusions.has(conclusion);
}

export const runListSchema = z.object({
  kind: z.literal("github-runs"),
  evidence: z.literal("github-actions"),
  repository: repositorySchema,
  runs: z.array(liveRunSchema),
  total: z.number().int().nonnegative(),
  page: githubId,
  expectedRepositoryId: githubId.optional(),
  filters: runListFiltersSchema.optional(),
  hasNextPage: z.boolean().optional(),
});

export const runDetailsSchema = z.object({
  kind: z.literal("github-run"),
  evidence: z.literal("github-actions"),
  repository: repositorySchema,
  run: liveRunSchema,
  jobs: z.array(liveJobSchema),
  jobsTruncated: z.boolean(),
});

export const jobLogSchema = z.object({
  kind: z.literal("github-job-log"),
  evidence: z.literal("github-actions"),
  repository: repositorySchema,
  run: liveRunSchema,
  job: liveJobSchema,
  log: liveLogSchema,
});

export const repositoryListSchema = z.object({
  kind: z.literal("github-repositories"),
  defaultRepository: repositoryInput
    .extend({ repositoryId: githubId })
    .optional(),
  repositories: z.array(
    repositorySchema.extend({
      id: githubId,
      private: z.boolean(),
      defaultBranch: z.string(),
      url: z.string(),
    }),
  ),
});

export const githubViewSchema = z.discriminatedUnion("kind", [
  repositoryListSchema,
  runListSchema,
  runDetailsSchema,
  jobLogSchema,
]);

export type GitHubView = z.infer<typeof githubViewSchema>;
export type LiveRun = z.infer<typeof liveRunSchema>;
