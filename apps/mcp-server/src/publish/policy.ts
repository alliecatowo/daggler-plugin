import { sandboxPublishPolicySchema } from "@daggler/ci-contracts";

export function parseSandboxPublishPolicy(raw: string | undefined) {
  if (!raw) return;
  try {
    return sandboxPublishPolicySchema.parse(JSON.parse(raw));
  } catch (error) {
    const detail =
      error instanceof Error && error.message ? ` (${error.message})` : "";
    throw new Error(
      `DAGGLER_SANDBOX_PUBLISH must describe one exact, reviewed GitHub sandbox repository, base branch, base commit and workflow path.${detail}`,
    );
  }
}
