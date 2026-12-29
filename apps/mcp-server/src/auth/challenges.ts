export const BEARER_TOKEN_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/i;

export function extractBearerToken(
  authorization: string | undefined,
): string | undefined {
  return BEARER_TOKEN_PATTERN.exec(authorization ?? "")?.[1];
}

export function wwwAuthenticateHeader({
  resourceMetadataUrl,
  scope,
  error,
  description,
}: {
  resourceMetadataUrl: string;
  scope?: string;
  error?: "invalid_token" | "insufficient_scope";
  description?: string;
}): string {
  const parts = [`resource_metadata=${JSON.stringify(resourceMetadataUrl)}`];
  if (scope) parts.push(`scope=${JSON.stringify(scope)}`);
  if (error) parts.push(`error=${JSON.stringify(error)}`);
  if (description)
    parts.push(`error_description=${JSON.stringify(description)}`);
  return `Bearer ${parts.join(", ")}`;
}
