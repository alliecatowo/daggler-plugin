import { z } from "zod";

const githubOwner = z
  .string()
  .regex(/^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/);
const githubRepository = z
  .string()
  .regex(/^[A-Za-z\d_.-]{1,100}$/)
  .refine((name) => name !== "." && name !== "..");
export const githubId = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const githubHttpsUrl = z.url({
  protocol: /^https$/,
  hostname: /^github\.com$/,
});
const gitCommitSha = z
  .string()
  .regex(/^[a-f\d]{40}$/i)
  .transform((sha) => sha.toLowerCase());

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

export const runDetailsInputSchema = runInput.extend({
  expectedRepositoryId: githubId.optional(),
  workflowId: githubId.optional(),
  headSha: gitCommitSha.optional(),
});

export const repositoryWorkflowPath = z
  .string()
  .regex(/^\.github\/workflows\/[a-zA-Z0-9_.-]{1,150}\.ya?ml$/);

export const runWorkflowSourceInputSchema = runDetailsInputSchema.extend({
  path: repositoryWorkflowPath.optional(),
});
export const runWorkflowOriginSchema = runWorkflowSourceInputSchema.extend({
  attempt: githubId,
  headSha: gitCommitSha,
});
export type RunWorkflowOrigin = z.infer<typeof runWorkflowOriginSchema>;

const repositoryWorkflowRef = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\x00-\x1f\x7f\s~^:?*\[\\]+$/)
  .refine(
    (ref) =>
      ref !== "@" &&
      !ref.includes("..") &&
      !ref.includes("@{") &&
      !ref.includes("//") &&
      !ref.startsWith("/") &&
      !ref.endsWith("/") &&
      !ref.endsWith(".") &&
      ref
        .split("/")
        .every(
          (segment) => !segment.startsWith(".") && !segment.endsWith(".lock"),
        ),
  );

export const repositoryWorkflowInput = repositoryInput.extend({
  workflowId: githubId,
  expectedRepositoryId: githubId.optional(),
  ref: repositoryWorkflowRef.optional(),
});

export const repositoryWorkflowOriginSchema = repositoryWorkflowInput.extend({
  expectedRepositoryId: githubId,
  ref: repositoryWorkflowRef,
  headSha: gitCommitSha,
  path: repositoryWorkflowPath,
});

export type RepositoryWorkflowOrigin = z.infer<
  typeof repositoryWorkflowOriginSchema
>;

export const repositoryBranchesInput = repositoryInput.extend({
  expectedRepositoryId: githubId.optional(),
  page: z.number().int().min(1).max(50).default(1),
});
export const repositoryBranchesSchema = z.object({
  repository: repositorySchema,
  expectedRepositoryId: githubId,
  defaultBranch: z.string().optional(),
  branches: z.array(z.object({ name: z.string(), headSha: gitCommitSha })),
  page: z.number().int().positive(),
  hasNextPage: z.boolean(),
});
export type RepositoryBranches = z.infer<typeof repositoryBranchesSchema>;
export const repositoryTagsSchema = repositoryBranchesSchema
  .omit({ branches: true, defaultBranch: true })
  .extend({ tags: repositoryBranchesSchema.shape.branches });
export type RepositoryTags = z.infer<typeof repositoryTagsSchema>;

export const repositoryPullRequestsInput = repositoryBranchesInput;
export const repositoryPullRequestsSchema = repositoryBranchesSchema
  .omit({ branches: true })
  .extend({
    pullRequests: z.array(z.object({ number: githubId, title: z.string() })),
  });
export type RepositoryPullRequests = z.infer<
  typeof repositoryPullRequestsSchema
>;

export const liveRunSchema = z.object({
  id: githubId,
  runNumber: githubId.optional(),
  workflowId: githubId.optional(),
  path: repositoryWorkflowPath.optional(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  attempt: githubId,
  branch: z.string().nullable(),
  headSha: gitCommitSha,
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
  url: githubHttpsUrl,
});

const liveStepSchema = z.object({
  number: githubId,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
});

const liveJobSchema = z.object({
  id: githubId,
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  url: githubHttpsUrl.nullable(),
  steps: z.array(liveStepSchema),
});

const liveLogSchema = z.object({
  lines: z.array(z.object({ number: githubId, text: z.string() })),
  truncated: z.boolean(),
  scope: z.enum(["step", "job"]),
  stepNumber: githubId.nullable(),
});

export const maxRunListPage = 50;

export const runListFiltersSchema = z.object({
  workflowId: githubId.optional(),
  pullRequestNumber: githubId.optional(),
  branch: z.string().trim().min(1).max(255).optional(),
  status: z.enum(["failure", "in_progress", "completed"]).optional(),
});

const repositorySearchQuery = z.string().trim().min(1).max(160).optional();

export const repositoryListInputSchema = z.object({
  limit: githubId.max(50).optional(),
  includeDefault: z.boolean().optional(),
  query: repositorySearchQuery,
});

export const workflowListInputSchema = repositoryInput.extend({
  page: githubId.max(maxRunListPage).optional(),
  expectedRepositoryId: githubId.optional(),
  filters: runListFiltersSchema.optional(),
});
export const runListInputSchema = repositoryInput
  .extend(runListFiltersSchema.shape)
  .extend({
    page: githubId.max(maxRunListPage).optional(),
    expectedRepositoryId: githubId.optional(),
  });

export const jobLogInputSchema = runDetailsInputSchema.extend({
  jobId: githubId,
  stepNumber: githubId.optional(),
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

export function preferredLogErrorIndex(lines: readonly string[]) {
  let footer = -1;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (!line.includes("##[error]")) continue;
    if (
      !/##\[error\]\s*Process completed with exit code -?\d+\.?\s*$/i.test(line)
    )
      return index;
    if (footer === -1) footer = index;
  }
  return footer;
}

export const runListSchema = z.object({
  kind: z.literal("github-runs"),
  evidence: z.literal("github-actions"),
  repository: repositorySchema,
  runs: z.array(liveRunSchema),
  // GitHub supplies a repository/workflow total before PR association filtering.
  total: z.number().int().nonnegative().nullable(),
  page: githubId,
  expectedRepositoryId: githubId.optional(),
  filters: runListFiltersSchema.optional(),
  hasNextPage: z.boolean().optional(),
});

export type RunFilters = z.infer<typeof runListFiltersSchema>;

export type GitHubAppTarget =
  | (z.infer<typeof repositoryInput> & RunFilters)
  | (z.infer<typeof runInput> & { attempt: number });

export function parseGitHubAppPath(path: string): GitHubAppTarget | undefined {
  const queryAt = path.indexOf("?");
  const pathname = queryAt === -1 ? path : path.slice(0, queryAt);
  const match =
    /^\/repositories\/([^/]+)\/([^/]+)(?:\/runs\/([1-9]\d*)\/attempts\/([1-9]\d*))?$/.exec(
      pathname,
    );
  if (!match || path.includes("#")) return;
  try {
    const [, owner, repo, runId, attempt] = match;
    const repository = repositoryInput.parse({
      owner: decodeURIComponent(owner),
      repo: decodeURIComponent(repo),
    });
    if (runId) {
      if (queryAt !== -1) return;
      return runInput.required().parse({
        ...repository,
        runId: Number(runId),
        attempt: Number(attempt),
      });
    }
    const filters: Record<string, unknown> = Object.create(null);
    if (queryAt !== -1) {
      for (const [key, value] of new URLSearchParams(path.slice(queryAt + 1))) {
        if (
          !Object.hasOwn(runListFiltersSchema.shape, key) ||
          Object.hasOwn(filters, key)
        )
          return;
        if (key === "workflowId" || key === "pullRequestNumber") {
          if (!/^[1-9]\d*$/.test(value)) return;
          filters[key] = Number(value);
        } else {
          filters[key] = value;
        }
      }
    }
    return { ...repository, ...runListFiltersSchema.parse(filters) };
  } catch {
    return undefined;
  }
}

export const workflowListSchema = z.object({
  kind: z.literal("github-workflows"),
  repository: repositorySchema,
  expectedRepositoryId: githubId,
  workflows: z.array(
    z.object({
      id: githubId,
      name: z.string(),
      path: z.string(),
      state: z.string(),
    }),
  ),
  total: z.number().int().nonnegative(),
  page: githubId,
  hasNextPage: z.boolean(),
  filters: runListFiltersSchema.optional(),
});

export const runActionReviewedSha = z.string().regex(/^[a-f0-9]{40}$/);
export const runActionRefName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/)
  .refine(
    (ref) =>
      !ref.includes("..") &&
      !ref.includes("//") &&
      !ref.endsWith("/") &&
      !ref.endsWith(".") &&
      ref
        .split("/")
        .every(
          (segment) => !segment.startsWith(".") && !segment.endsWith(".lock"),
        ) &&
      !/^[a-f\d]{40}$/i.test(ref),
    "Use the exact configured branch or tag name.",
  );

export const runActionInputKey = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
  .refine((key) => !["__proto__", "constructor", "prototype"].includes(key));
export const runActionInputValue = z.union([
  z.string().max(120),
  z.number(),
  z.boolean(),
]);
export const sandboxControlsSchema = z.object({
  rerun: z.boolean(),
  dispatch: z
    .object({
      workflowId: githubId,
      ref: runActionRefName,
      choices: z
        .record(
          runActionInputKey,
          z.array(runActionInputValue).min(1).max(10),
        )
        .refine((choices) => Object.keys(choices).length <= 25),
    })
    .optional(),
});
export type SandboxControls = z.infer<typeof sandboxControlsSchema>;

export const runDetailsSchema = z.object({
  kind: z.literal("github-run"),
  evidence: z.literal("github-actions"),
  repository: repositorySchema,
  run: liveRunSchema,
  jobs: z.array(liveJobSchema),
  jobsTruncated: z.boolean(),
  sandboxControls: sandboxControlsSchema.optional(),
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
  query: repositorySearchQuery,
  defaultRepositoryUnavailable: z.literal(true).optional(),
  defaultRepository: repositoryInput
    .extend({ repositoryId: githubId })
    .optional(),
  repositories: z.array(
    repositorySchema.extend({
      id: githubId,
      private: z.boolean(),
      defaultBranch: z.string(),
      url: githubHttpsUrl,
    }),
  ),
});

export const commitChecksSchema = z.object({
  kind: z.literal("github-checks"),
  repository: repositorySchema,
  headSha: runActionReviewedSha,
  checks: z.array(
    z.object({
      id: githubId,
      name: z.string(),
      app: z.string().nullable(),
      startedAt: z.string().nullable().optional(),
      url: githubHttpsUrl.nullable().optional(),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
  total: z.number().int().nonnegative(),
});

export const githubViewSchema = z.discriminatedUnion("kind", [
  repositoryListSchema,
  runListSchema,
  workflowListSchema,
  runDetailsSchema,
  jobLogSchema,
  commitChecksSchema,
]);

export type GitHubView = z.infer<typeof githubViewSchema>;
export type LiveRun = z.infer<typeof liveRunSchema>;

export const workflowHomeToolName = "open_github_actions_workflow_home";
export const draftReviewTraceKey = "daggler/reviewTrace";

const dispatchInputs = z
  .record(runActionInputKey, runActionInputValue)
  .refine(
    (inputs) => Object.keys(inputs).length <= 25,
    "GitHub dispatch supports up to 25 inputs.",
  );

export const prepareRunActionSchema = z.discriminatedUnion("action", [
  repositoryInput.strict().extend({
    action: z.literal("rerun"),
    runId: githubId,
    attempt: githubId,
    jobId: githubId.optional(),
  }),
  repositoryInput.strict().extend({
    action: z.literal("dispatch"),
    workflowId: githubId,
    ref: runActionRefName,
    publicationApprovalId: z.uuid().optional(),
    sourcePath: repositoryWorkflowPath.optional(),
    inputs: dispatchInputs.default({}),
  }),
]);

const approvedTarget = repositoryInput.strict().extend({
  repositoryId: githubId,
  workflowId: githubId,
  ref: runActionRefName,
  headSha: runActionReviewedSha,
});

export const boundRunActionSchema = z.discriminatedUnion("action", [
  approvedTarget.extend({
    action: z.literal("rerun"),
    runId: githubId,
    attempt: githubId,
    job: z.object({ id: githubId, name: z.string().min(1) }).optional(),
  }),
  approvedTarget.extend({
    action: z.literal("dispatch"),
    publicationApprovalId: z.uuid().optional(),
    sourcePath: repositoryWorkflowPath.optional(),
    inputs: dispatchInputs,
  }),
]);

export type PrepareRunAction = z.infer<typeof prepareRunActionSchema>;
export type BoundRunAction = z.infer<typeof boundRunActionSchema>;
export type DispatchInputs = z.infer<typeof dispatchInputs>;

export const previewSchema = z.object({
  kind: z.literal("github-run-action-preview"),
  approvalId: z.uuid(),
  expiresAt: z.iso.datetime(),
  target: boundRunActionSchema,
});

export const receiptSchema = z.object({
  kind: z.literal("github-run-action-receipt"),
  evidence: z.literal("github-actions"),
  approvalId: z.uuid(),
  status: z.enum(["accepted", "rejected", "unknown"]),
  target: boundRunActionSchema,
  githubStatus: z.number().int().min(100).max(599).nullable(),
  runId: githubId.nullable(),
  attempt: githubId.optional(),
  url: githubHttpsUrl,
  observedAt: z.iso.datetime(),
  message: z.string(),
});

export type RunActionPreview = z.infer<typeof previewSchema>;
export type RunActionReceipt = z.infer<typeof receiptSchema>;

export const sandboxPublishPolicySchema = repositoryInput.strict().extend({
  repositoryId: githubId,
  baseBranch: runActionRefName,
  baseSha: runActionReviewedSha,
  path: repositoryWorkflowPath,
});
export type SandboxPublishPolicy = z.infer<typeof sandboxPublishPolicySchema>;

export const preparePublishSchema = z.strictObject({
  draftId: z.uuid(),
  expectedRevision: z.number().int().positive(),
});
export const publishTargetSchema = sandboxPublishPolicySchema
  .extend({
    branch: z.string().regex(/^daggler\/publish\/[a-fA-F0-9-]{36}-[1-9]\d*$/),
    draftId: z.uuid(),
    revision: z.number().int().positive(),
  })
  .refine(
    ({ branch, draftId, revision }) =>
      branch.toLowerCase() ===
      `daggler/publish/${draftId.toLowerCase()}-${revision}`,
    "Publication branch must match draft ID and revision.",
  );
export const publishPreviewSchema = z.object({
  kind: z.literal("github-publish-preview"),
  approvalId: z.uuid(),
  expiresAt: z.iso.datetime(),
  target: publishTargetSchema,
});
export const publishReceiptSchema = z.object({
  kind: z.literal("github-publish-receipt"),
  approvalId: z.uuid(),
  target: publishTargetSchema,
  status: z.enum(["published", "unknown"]),
  commitSha: runActionReviewedSha,
  url: githubHttpsUrl,
  dispatchEligible: z.literal(true).optional(),
  dispatch: sandboxControlsSchema.shape.dispatch,
});
export type PublishPreview = z.infer<typeof publishPreviewSchema>;
export type PublishReceipt = z.infer<typeof publishReceiptSchema>;

const publicationComparisonTarget = repositoryInput.strict().extend({
  repositoryId: githubId,
  path: repositoryWorkflowPath,
  baseSha: runActionReviewedSha,
  commitSha: runActionReviewedSha,
});
const runAttemptSelection = z.strictObject({
  runId: githubId,
  attempt: githubId,
});
export const publicationComparisonInput = publicationComparisonTarget
  .extend({
    baseline: runAttemptSelection.optional(),
    changed: runAttemptSelection.optional(),
  })
  .refine(
    ({ baseSha, commitSha, baseline, changed }) =>
      baseSha !== commitSha && Boolean(baseline) === Boolean(changed),
    "Supply distinct commits and either both exact attempts or neither.",
  );
export type PublicationComparisonInput = z.infer<
  typeof publicationComparisonInput
>;

const comparisonEvidence = z.object({
  run: liveRunSchema,
  jobs: z.array(liveJobSchema),
  jobsTruncated: z.boolean(),
  checks: commitChecksSchema.nullable(),
});
const publicationComparison = publicationComparisonTarget.extend({
  evidence: z.literal("github-actions"),
  workflowId: githubId,
});
export const publicationComparisonSchema = z.discriminatedUnion("kind", [
  publicationComparison.extend({
    kind: z.literal("github-publication-run-candidates"),
    baseline: z.array(liveRunSchema),
    changed: z.array(liveRunSchema),
  }),
  publicationComparison.extend({
    kind: z.literal("github-publication-run-comparison"),
    baseline: comparisonEvidence,
    changed: comparisonEvidence,
  }),
]);
export type PublicationComparison = z.infer<typeof publicationComparisonSchema>;
