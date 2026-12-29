import * as oauth from "oauth4webapi";
import { z } from "zod";
import { digest, now, type GitHubCredentials } from "./storage.ts";

const github: oauth.AuthorizationServer = {
  issuer: "https://github.com/login/oauth",
  authorization_response_iss_parameter_supported: true,
  authorization_endpoint: "https://github.com/login/oauth/authorize",
  token_endpoint: "https://github.com/login/oauth/access_token",
};
const githubUserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
});
const githubTokenSchema = z.object({
  access_token: z.string().startsWith("ghu_"),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().startsWith("ghr_").optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
});

export class GitHubRefreshError extends Error {
  readonly permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.name = "GitHubRefreshError";
    this.permanent = permanent;
  }
}

export type GitHubOAuth = ReturnType<typeof createGitHubOAuth>;

export function createGitHubOAuth({
  clientId,
  clientSecret,
  redirectUri,
  request = fetch,
}: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  request?: typeof fetch;
}) {
  const client = { client_id: clientId };
  const clientAuth = oauth.ClientSecretPost(clientSecret);
  const options = {
    [oauth.customFetch]: request,
    signal: () => AbortSignal.timeout(10_000),
  };
  function credentials(
    response: oauth.TokenEndpointResponse,
  ): GitHubCredentials {
    const token = githubTokenSchema.parse(response);
    const timestamp = now();
    return {
      accessToken: token.access_token,
      accessExpiresAt: token.expires_in
        ? timestamp + token.expires_in
        : undefined,
      refreshToken: token.refresh_token,
      refreshExpiresAt: token.refresh_token_expires_in
        ? timestamp + token.refresh_token_expires_in
        : undefined,
    };
  }

  return {
    authorizationUrl(state: string, verifier: string) {
      const url = new URL(github.authorization_endpoint!);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: digest(verifier),
        code_challenge_method: "S256",
      }).toString();
      return url.href;
    },

    async exchange(callback: URL, state: string, verifier: string) {
      const params = oauth.validateAuthResponse(
        github,
        client,
        callback,
        state,
      );
      const response = await oauth.authorizationCodeGrantRequest(
        github,
        client,
        clientAuth,
        params,
        redirectUri,
        verifier,
        options,
      );
      const auth = credentials(
        await oauth.processAuthorizationCodeResponse(github, client, response),
      );
      const profile = await request("https://api.github.com/user", {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${auth.accessToken}`,
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "Daggler",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!profile.ok) {
        await profile.body?.cancel().catch(() => {});
        throw new Error("GitHub account lookup failed.");
      }
      const user = githubUserSchema.parse(await profile.json());
      return { ...auth, userId: user.id, login: user.login };
    },

    async refresh(refreshToken: string) {
      let response: Response;
      try {
        response = await oauth.refreshTokenGrantRequest(
          github,
          client,
          clientAuth,
          refreshToken,
          options,
        );
      } catch {
        throw new GitHubRefreshError(
          "GitHub token refresh network request failed.",
          false,
        );
      }
      if (response.status >= 500 || response.status === 429) {
        await response.body?.cancel().catch(() => {});
        throw new GitHubRefreshError(
          "GitHub token refresh is temporarily unavailable.",
          false,
        );
      }
      try {
        const processed = await oauth.processRefreshTokenResponse(
          github,
          client,
          response,
        );
        return credentials(processed);
      } catch (error) {
        const isGrantError =
          error instanceof oauth.ResponseBodyError &&
          (error.error === "invalid_grant" ||
            error.error === "invalid_token" ||
            error.error === "unauthorized_client");
        throw new GitHubRefreshError(
          "GitHub token refresh failed.",
          isGrantError || response.status === 400 || response.status === 401,
        );
      }
    },
  };
}
