import { githubId } from "@daggler/ci-contracts";
import { z } from "zod";

const association = z.object({
  number: githubId,
  base: z.object({ repo: z.object({ id: githubId }) }),
});

/** GitHub sometimes omits associations. Only explicit PRs in this run's base repo count. */
export function associatedPullRequestNumbers(
  value: unknown,
  repositoryId: number,
) {
  if (!Array.isArray(value)) return [];
  const numbers = new Set<number>();
  for (const entry of value) {
    const parsed = association.safeParse(entry);
    if (parsed.success && parsed.data.base.repo.id === repositoryId) {
      numbers.add(parsed.data.number);
    }
  }
  return [...numbers].sort((a, b) => a - b);
}
