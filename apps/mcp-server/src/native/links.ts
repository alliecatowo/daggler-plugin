import {
  workflowHomeToolName,
  githubId,
  repositoryInput,
  parseGitHubAppPath,
  runListFiltersSchema,
  type GitHubAppTarget,
} from "@daggler/ci-contracts";
import { z } from "zod";

export const githubLinkInput = repositoryInput
  .extend(runListFiltersSchema.shape)
  .extend({
    runId: githubId.optional(),
    attempt: githubId.optional(),
  })
  .refine(
    ({ runId, attempt }) => runId !== undefined || attempt === undefined,
    {
      message: "An attempt requires a run ID.",
    },
  )
  .refine(
    (input) =>
      input.runId === undefined ||
      !Object.values(runListFiltersSchema.parse(input)).some(
        (value) => value !== undefined,
      ),
    { message: "Choose an exact run or a filtered run list." },
  );

export type GitHubLinkInput = z.infer<typeof githubLinkInput>;
export type ReferenceTarget = GitHubAppTarget;
export interface HostedApplication {
  pluginId: string;
  entrypointTool: string;
}

export const referenceSchema = z.object({
  title: z.string(),
  path: z.string(),
  githubUrl: z.url(),
  chatgptUrl: z.url().optional(),
  desktopUrl: z.url().optional(),
  iosUrl: z.url().optional(),
});

export type GitHubReference = z.infer<typeof referenceSchema>;

export function appPath(target: ReferenceTarget): string {
  const base = `/repositories/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
  if ("runId" in target)
    return `${base}/runs/${target.runId}/attempts/${target.attempt}`;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(
    runListFiltersSchema.parse(target),
  )) {
    if (value !== undefined) query.set(key, String(value));
  }
  return query.size ? base + "?" + query : base;
}

export function referenceUri(target: ReferenceTarget): string {
  return `daggler://github${appPath(target)}`;
}

export function makeReference(
  target: ReferenceTarget,
  title: string,
  hostedApp?: HostedApplication,
): GitHubReference {
  const path = appPath(target);
  const githubRepo = `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
  const githubUrl =
    "runId" in target
      ? `${githubRepo}/actions/runs/${target.runId}/attempts/${target.attempt}`
      : target.pullRequestNumber
        ? `${githubRepo}/pull/${target.pullRequestNumber}/checks`
        : `${githubRepo}/actions`;

  if (!hostedApp) return { title, path, githubUrl };
  const app = `plugins/${encodeURIComponent(hostedApp.pluginId)}/app/${encodeURIComponent(hostedApp.entrypointTool)}?path=${encodeURIComponent(path)}`;
  return {
    title,
    path,
    githubUrl,
    chatgptUrl: `https://chatgpt.com/${app}`,
    desktopUrl: `codex://${app}`,
    iosUrl: `chatgpt://${app}`,
  };
}

export function parseReference(uri: URL): ReferenceTarget | undefined {
  if (
    uri.protocol !== "daggler:" ||
    uri.hostname !== "github" ||
    uri.port ||
    uri.username ||
    uri.password ||
    uri.hash
  )
    return undefined;

  return parseGitHubAppPath(uri.pathname + uri.search);
}

export function hostedApplication(
  pluginId?: string,
  entrypointTool = workflowHomeToolName,
) {
  if (pluginId === undefined) return undefined;
  return z
    .object({
      pluginId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
      entrypointTool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
    })
    .parse({ pluginId, entrypointTool });
}
