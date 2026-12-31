import {
  githubId,
  repositoryInput,
  runActionInputKey,
  runActionInputValue,
  runActionRefName,
  runActionReviewedSha,
  sandboxPublishPolicySchema,
  type DispatchInputs,
} from "@daggler/ci-contracts";
import { z } from "zod";

const sandboxPolicySchema = repositoryInput
  .strict()
  .extend({
    repositoryId: githubId,
    workflowId: githubId,
    ref: runActionRefName,
    headSha: runActionReviewedSha,
    rerun: z.literal(true).optional(),
    dispatch: z
      .strictObject({
        published: z
          .strictObject({ path: sandboxPublishPolicySchema.shape.path })
          .optional(),
        inputs: z
          .record(
            runActionInputKey,
            z.array(runActionInputValue).min(1).max(10),
          )
          .refine(
            (inputs) => Object.keys(inputs).length <= 25,
            "GitHub dispatch supports up to 25 inputs.",
          ),
      })
      .optional(),
  })
  .refine(
    (policy) => Boolean(policy.rerun || policy.dispatch),
    "Enable dispatch or rerun explicitly.",
  );

export type SandboxRunPolicy = z.infer<typeof sandboxPolicySchema>;

export function parseSandboxRunAllowlist(
  raw: string | undefined,
): SandboxRunPolicy[] {
  if (!raw) return [];
  try {
    const policies = z
      .array(sandboxPolicySchema)
      .max(10)
      .parse(JSON.parse(raw));
    const keys = policies.map(
      ({ owner, repo, repositoryId, workflowId, ref }) =>
        JSON.stringify([
          owner.toLowerCase(),
          repo.toLowerCase(),
          repositoryId,
          workflowId,
          ref,
        ]),
    );
    if (new Set(keys).size !== keys.length)
      throw new Error("Duplicate sandbox targets.");
    const publicationKeys = policies.flatMap((policy) =>
      policy.dispatch?.published
        ? [
            JSON.stringify([
              policy.owner.toLowerCase(),
              policy.repo.toLowerCase(),
              policy.repositoryId,
              policy.ref,
              policy.headSha,
              policy.dispatch.published.path,
            ]),
          ]
        : [],
    );
    if (new Set(publicationKeys).size !== publicationKeys.length)
      throw new Error("Duplicate publication dispatch policies.");
    return policies;
  } catch (error) {
    const detail =
      error instanceof Error && error.message ? ` (${error.message})` : "";
    throw new Error(
      `DAGGLER_SANDBOX_RUN_ACTIONS must describe distinct exact GitHub sandbox repository, workflow and ref targets.${detail}`,
    );
  }
}

export function canonicalInputs(
  policy: SandboxRunPolicy,
  inputs: DispatchInputs,
) {
  const allowed = policy.dispatch?.inputs;
  if (
    !allowed ||
    Object.keys(allowed).length !== Object.keys(inputs).length ||
    Object.entries(allowed).some(
      ([key, choices]) =>
        !Object.hasOwn(inputs, key) || !choices.includes(inputs[key]!),
    )
  ) {
    throw new Error(
      "Provide every approved workflow input with one of its configured sandbox values.",
    );
  }

  return Object.fromEntries(
    Object.keys(inputs)
      .sort()
      .map((key) => [key, inputs[key]]),
  );
}
