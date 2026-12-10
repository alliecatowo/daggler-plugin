import { repositoryInput, type liveRunSchema } from "@daggler/ci-contracts";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  type McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ErrorCode,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import {
  OPENAI_MENTIONS_CAPABILITY_KEY,
  OpenAIMentionsCapabilitySchema,
  OpenAIMentionSearchParamsSchema,
  OpenAIMentionSearchResultSchema,
  type OpenAIMentionItem,
} from "@openai/mcp-extensions";
import type { z } from "zod";
import {
  GitHubActions,
  githubAuthenticationExpired,
  githubErrorMessage,
  githubEventAccessRevoked,
} from "../github/client.ts";
import {
  githubLinkInput,
  hostedApplication,
  makeReference,
  parseReference,
  referenceSchema,
  referenceUri,
  type GitHubLinkInput,
  type HostedApplication,
  type ReferenceTarget,
} from "./links.ts";

interface GitHubNativeOptions {
  authorize(authInfo: AuthInfo | undefined): Promise<string | undefined>;
  resourceMetadataUrl: string;
  hostedPluginId?: string;
  hostedEntrypointTool?: string;
  fetch?: typeof fetch;
}

const mentionToolName = "search_mentions";
const oauthScope = "ci:read";
const authFailureCode = -32024;
const securitySchemes = [{ type: "oauth2", scopes: [oauthScope] }];
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const mimeType = "application/json";
const repositoryUri = "daggler://github/repositories/{owner}/{repo}";
const runUri = `${repositoryUri}/runs/{runId}/attempts/{attempt}`;
const maxResults = 10;

type Run = z.infer<typeof liveRunSchema>;

function mentionItem(
  target: ReferenceTarget,
  title: string,
  description: string,
): OpenAIMentionItem {
  return {
    type: "resource_link",
    uri: referenceUri(target),
    name: title,
    title,
    description,
    mimeType,
  };
}

function runTitle(run: Run) {
  return `${run.name} #${run.id} · attempt ${run.attempt}`;
}

function qualifiedQuery(query: string) {
  const [, owner, repo, match] =
    /^([^/\s]+)\/([^\s#]+)(?:[\s#]+(.+))?$/.exec(query) ?? [];
  const result = repositoryInput.safeParse({ owner, repo });
  return result.success ? { ...result.data, match: match?.trim() } : undefined;
}

async function findMentions(github: GitHubActions, query: string) {
  const text = query.trim().toLowerCase();
  const qualified = qualifiedQuery(text);
  if (qualified?.match) {
    try {
      return await findRunMentions(github, qualified, qualified.match);
    } catch (error) {
      if (
        !githubAuthenticationExpired(error) &&
        githubEventAccessRevoked(error)
      )
        return [];
      throw error;
    }
  }

  const repos = await github.listRepositories(50);
  const matching = repos.filter(({ owner, name }) =>
    `${owner}/${name}`.toLowerCase().includes(text),
  );
  const exact =
    qualified &&
    matching.find(
      ({ owner, name }) =>
        owner.toLowerCase() === qualified.owner &&
        name.toLowerCase() === qualified.repo,
    );
  if (!exact) {
    return matching
      .slice(0, maxResults)
      .map(({ owner, name }) =>
        mentionItem(
          { owner, repo: name },
          `${owner}/${name}`,
          "GitHub Actions repository",
        ),
      );
  }

  const repository = { owner: exact.owner, repo: exact.name };
  const repoItem = mentionItem(
    repository,
    `${exact.owner}/${exact.name}`,
    "GitHub Actions repository",
  );
  const runs = await findRunMentions(github, repository);
  return [repoItem, ...runs.slice(0, maxResults - 1)];
}

async function findRunMentions(
  github: GitHubActions,
  repository: z.infer<typeof repositoryInput>,
  match?: string,
) {
  const filters = { owner: repository.owner, repo: repository.repo };
  if (
    match &&
    /^[1-9]\d*$/.test(match) &&
    Number.isSafeInteger(Number(match))
  ) {
    const { repository, run } = await github.getRunDetails({
      ...filters,
      runId: Number(match),
    });
    return [
      mentionItem(
        {
          owner: repository.owner,
          repo: repository.name,
          runId: run.id,
          attempt: run.attempt,
        },
        runTitle(run),
        `${repository.owner}/${repository.name} · ${run.conclusion ?? run.status}`,
      ),
    ];
  }

  const { repository: actual, runs } = await github.listRuns({
    ...filters,
    page: 1,
  });
  return runs
    .filter(
      (run) =>
        !match ||
        `${run.name} ${run.id} ${run.branch ?? ""} ${run.conclusion ?? run.status}`
          .toLowerCase()
          .includes(match),
    )
    .slice(0, maxResults)
    .map((run) =>
      mentionItem(
        {
          owner: actual.owner,
          repo: actual.name,
          runId: run.id,
          attempt: run.attempt,
        },
        runTitle(run),
        `${actual.owner}/${actual.name} · ${run.conclusion ?? run.status}`,
      ),
    );
}

async function resolveReference(
  github: GitHubActions,
  target: GitHubLinkInput,
  app?: HostedApplication,
) {
  if (target.runId === undefined) {
    await github.resolveEventScope(target);
    return {
      reference: makeReference(target, `${target.owner}/${target.repo}`, app),
      data: { owner: target.owner, repo: target.repo },
    };
  }

  const { repository, run } = await github.getRunDetails({
    ...target,
    runId: target.runId,
  });
  const resolved = {
    owner: repository.owner,
    repo: repository.name,
    runId: run.id,
    attempt: run.attempt,
  };
  return {
    reference: makeReference(resolved, runTitle(run), app),
    data: { repository, run, evidence: "github-actions" },
  };
}

export function registerGitHubNativeExtensions(
  server: McpServer,
  options: GitHubNativeOptions,
) {
  const app = hostedApplication(
    options.hostedPluginId,
    options.hostedEntrypointTool,
  );
  const metadataUrl = new URL(options.resourceMetadataUrl).href;
  const capability = OpenAIMentionsCapabilitySchema.parse({
    searchTool: mentionToolName,
  });
  server.server.registerCapabilities({
    extensions: { [OPENAI_MENTIONS_CAPABILITY_KEY]: capability },
    experimental: { [OPENAI_MENTIONS_CAPABILITY_KEY]: capability },
  });

  function requireAuthentication(): CallToolResult {
    const text =
      "Connect your GitHub account to find your GitHub Actions repositories and runs.";
    return {
      content: [{ type: "text", text }],
      isError: true,
      _meta: {
        "mcp/www_authenticate": [
          `Bearer resource_metadata="${metadataUrl}", error="insufficient_scope", error_description="${text}"`,
        ],
      },
    };
  }

  async function githubClient(authInfo: AuthInfo | undefined) {
    const token = authInfo?.scopes.includes(oauthScope)
      ? await options.authorize(authInfo)
      : undefined;
    return token
      ? new GitHubActions(token, { fetch: options.fetch })
      : undefined;
  }

  async function withGitHub(
    authInfo: AuthInfo | undefined,
    action: (github: GitHubActions) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    try {
      const github = await githubClient(authInfo);
      return github ? await action(github) : requireAuthentication();
    } catch (error) {
      if (githubAuthenticationExpired(error)) return requireAuthentication();
      return {
        content: [{ type: "text", text: githubErrorMessage(error) }],
        isError: true,
      };
    }
  }

  server.registerTool(
    mentionToolName,
    {
      title: "Find GitHub Actions mentions",
      description:
        "Find installed repositories by owner or repository name. Type owner/repo followed by a run name, branch, or #run ID to find a particular run.",
      inputSchema: OpenAIMentionSearchParamsSchema.extend({
        query: OpenAIMentionSearchParamsSchema.shape.query.max(160),
      }),
      outputSchema: OpenAIMentionSearchResultSchema,
      annotations,
      _meta: { ui: { visibility: ["app"] }, securitySchemes },
    },
    ({ query }, { authInfo }) =>
      withGitHub(authInfo, async (github) => {
        const items = await findMentions(github, query);
        return { content: [], structuredContent: { items } };
      }),
  );

  server.registerTool(
    "get_github_link",
    {
      title: "Get a verified GitHub Actions link",
      description:
        "Get a verified link to an accessible repository’s Actions page or an exact run attempt. Where available, includes links to open this scope inside the Daggler plugin.",
      inputSchema: githubLinkInput,
      outputSchema: referenceSchema,
      annotations,
      _meta: { securitySchemes },
    },
    (target, { authInfo }) =>
      withGitHub(authInfo, async (github) => {
        const { reference } = await resolveReference(github, target, app);
        return {
          content: [
            {
              type: "text",
              text: `${reference.title}\n${reference.chatgptUrl ?? reference.githubUrl}`,
            },
          ],
          structuredContent: reference,
        };
      }),
  );

  async function readReference(uri: URL, authInfo: AuthInfo | undefined) {
    const target = parseReference(uri);
    if (!target)
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid GitHub Actions reference.",
      );
    const github = await githubClient(authInfo);
    if (!github)
      throw new McpError(
        authFailureCode,
        "Connect GitHub to read this Actions reference.",
      );
    try {
      const { reference, data } = await resolveReference(github, target, app);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType,
            text: JSON.stringify({ ...data, ...reference }),
          },
        ],
      };
    } catch (error) {
      throw new McpError(authFailureCode, githubErrorMessage(error));
    }
  }

  server.registerResource(
    "GitHub Actions repository reference",
    new ResourceTemplate(repositoryUri, { list: undefined }),
    {
      mimeType,
      description:
        "An authorized GitHub Actions repository linked from the composer.",
    },
    (uri, _, { authInfo }) => readReference(uri, authInfo),
  );
  server.registerResource(
    "GitHub Actions run attempt reference",
    new ResourceTemplate(runUri, { list: undefined }),
    {
      mimeType,
      description:
        "An authorized GitHub Actions run attempt linked from the composer.",
    },
    (uri, _, { authInfo }) => readReference(uri, authInfo),
  );
}
