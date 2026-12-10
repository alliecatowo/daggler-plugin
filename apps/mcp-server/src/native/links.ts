import { githubId, repositoryInput, runInput } from "@daggler/ci-contracts";
import { z } from "zod";

export const githubLinkInput = repositoryInput
  .extend({
    runId: githubId.optional(),
    attempt: githubId.optional(),
  })
  .refine(
    ({ runId, attempt }) => runId !== undefined || attempt === undefined,
    {
      message: "An attempt requires a run ID.",
    },
  );

export type GitHubLinkInput = z.infer<typeof githubLinkInput>;
export type ReferenceTarget =
  | z.infer<typeof repositoryInput>
  | (z.infer<typeof runInput> & { attempt: number });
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
  return "runId" in target
    ? `${base}/runs/${target.runId}/attempts/${target.attempt}`
    : base;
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
    uri.search ||
    uri.hash
  )
    return undefined;

  const parts = uri.pathname.split("/");
  if (parts[0] !== "" || parts[1] !== "repositories") return undefined;
  try {
    const [owner, repo] = parts.slice(2, 4).map(decodeURIComponent);
    if (parts.length === 4) {
      return repositoryInput.parse({ owner, repo });
    }

    if (
      parts.length === 8 &&
      parts[4] === "runs" &&
      parts[6] === "attempts" &&
      /^[1-9]\d*$/.test(parts[5] ?? "") &&
      /^[1-9]\d*$/.test(parts[7] ?? "")
    ) {
      return runInput.required().parse({
        owner,
        repo,
        runId: Number(parts[5]),
        attempt: Number(parts[7]),
      });
    }
  } catch {
    // Malformed or out-of-scope URIs are not valid resource references.
  }
  return undefined;
}

export function hostedApplication(
  pluginId?: string,
  entrypointTool = "open_example_workflow",
) {
  if (pluginId === undefined) return undefined;
  return z
    .object({
      pluginId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
      entrypointTool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
    })
    .parse({ pluginId, entrypointTool });
}
