import { repositoryInput } from "@daggler/ci-contracts";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  OPENAI_SETTINGS_CAPABILITY_KEY,
  OpenAISettingsCapabilitySchema,
  OpenAISettingsReadResultSchema,
  OpenAISettingsUpdateResultSchema,
} from "@openai/mcp-extensions";
import { z } from "zod";
import { wwwAuthenticateHeader } from "../auth/challenges.ts";
import { DAGGLER_CI_READ_SCOPE } from "../auth/provider.ts";
import type { RepositoryPreference } from "../auth/storage.ts";
import {
  GitHubActions,
  githubAuthenticationExpired,
  githubErrorMessage,
  githubEventAccessRevoked,
} from "../github/client.ts";

interface RepositorySettingsOptions {
  authorize(
    auth: AuthInfo | undefined,
  ): Promise<{ id: string; identity: { accessToken: string } } | undefined>;
  get(grantId: string): RepositoryPreference | undefined;
  set(grantId: string, preference: RepositoryPreference | null): boolean;
  resourceMetadataUrl: string;
  fetch?: typeof fetch;
}

const defaultRepository = z.string().trim().max(140);
const valuesSchema = z.strictObject({ defaultRepository });
const presentation = {
  type: "object" as const,
  properties: {
    defaultRepository: {
      type: "string",
      title: "Default repository",
      description:
        "Open this GitHub repository when browsing Daggler. Enter owner/repository, or leave it blank to browse connected repositories.",
      maxLength: 140,
    },
  },
  required: ["defaultRepository"],
};

export function registerRepositorySettings(
  server: McpServer,
  options: RepositorySettingsOptions,
) {
  const capability = OpenAISettingsCapabilitySchema.parse({
    readTool: "read_repository_settings",
    updateTool: "update_repository_settings",
  });
  server.server.registerCapabilities({
    extensions: { [OPENAI_SETTINGS_CAPABILITY_KEY]: capability },
    experimental: { [OPENAI_SETTINGS_CAPABILITY_KEY]: capability },
  });

  const scope = DAGGLER_CI_READ_SCOPE;
  const metadataUrl = new URL(options.resourceMetadataUrl).href;
  const _meta = {
    securitySchemes: [{ type: "oauth2", scopes: [scope] }],
    ui: { visibility: ["app"] },
  };

  function unauthorized(auth?: AuthInfo): CallToolResult {
    const text = "Connect your GitHub account to use repository settings.";
    return {
      isError: true,
      content: [{ type: "text", text }],
      _meta: {
        "mcp/www_authenticate": [
          wwwAuthenticateHeader({
            resourceMetadataUrl: metadataUrl,
            scope,
            error: auth ? "insufficient_scope" : "invalid_token",
            description: text,
          }),
        ],
      },
    };
  }

  function authorize(auth: AuthInfo | undefined) {
    return auth?.scopes.includes(scope) ? options.authorize(auth) : undefined;
  }

  async function authorized(
    auth: AuthInfo | undefined,
    action: (id: string, github: GitHubActions) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    try {
      const grant = await authorize(auth);
      if (!grant) return unauthorized(auth);
      return await action(
        grant.id,
        new GitHubActions(grant.identity.accessToken, { fetch: options.fetch }),
      );
    } catch (error) {
      if (githubAuthenticationExpired(error)) return unauthorized(auth);
      return {
        isError: true,
        content: [{ type: "text", text: githubErrorMessage(error) }],
      };
    }
  }

  async function effectiveRepository(grantId: string, github: GitHubActions) {
    const stored = options.get(grantId);
    if (!stored) return;
    try {
      const current = await github.resolveRepository(stored);
      if (current.repositoryId === stored.repositoryId) return current;
    } catch (error) {
      if (
        githubAuthenticationExpired(error) ||
        !githubEventAccessRevoked(error)
      )
        throw error;
    }
    return null;
  }

  server.registerTool(
    capability.readTool,
    {
      title: "Read Daggler settings",
      inputSchema: z.strictObject({}),
      outputSchema: OpenAISettingsReadResultSchema.safeExtend({
        values: valuesSchema,
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
      _meta,
    },
    (_, { authInfo }) =>
      authorized(authInfo, async (id, github) => {
        const repository = await effectiveRepository(id, github);
        return {
          content: [],
          structuredContent: {
            schema: presentation,
            values: {
              defaultRepository: repository
                ? `${repository.owner}/${repository.repo}`
                : "",
            },
          },
        };
      }),
  );

  server.registerTool(
    capability.updateTool,
    {
      title: "Update Daggler settings",
      inputSchema: z.strictObject({ set: valuesSchema }),
      outputSchema: OpenAISettingsUpdateResultSchema.extend({
        values: valuesSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      _meta,
    },
    ({ set }, { authInfo }) =>
      authorized(authInfo, async (id, github) => {
        let repository: RepositoryPreference | null = null;
        if (set.defaultRepository) {
          const [owner, repo, ...rest] = set.defaultRepository.split("/");
          const parsed = repositoryInput.safeParse({ owner, repo });
          if (!parsed.success || rest.length) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Enter the repository as owner/repository, or leave it blank.",
                },
              ],
            };
          }
          repository = await github.resolveRepository(parsed.data);
        }
        if (!options.set(id, repository)) return unauthorized();
        return {
          content: [],
          structuredContent: {
            values: {
              defaultRepository: repository
                ? `${repository.owner}/${repository.repo}`
                : "",
            },
          },
        };
      }),
  );

  return async (auth: AuthInfo | undefined, github: GitHubActions) => {
    const grant = await authorize(auth);
    if (grant) return effectiveRepository(grant.id, github);
  };
}
