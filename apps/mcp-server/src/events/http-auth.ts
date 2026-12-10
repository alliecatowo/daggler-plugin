import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  MAX_BATCH_SIZE,
  requestBodyTooLargeMessage,
} from "@modelcontextprotocol/sdk/server/requestBody.js";
import { isJsonContentType } from "@modelcontextprotocol/sdk/shared/mediaType.js";
import { isJSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";
import { DAGGLER_CI_READ_SCOPE } from "../auth/provider.ts";

const bodyTooLarge = Symbol("MCP request body too large");

async function readMcpBody(request: IncomingMessage): Promise<unknown> {
  if (
    Number(request.headers["content-length"]) > DEFAULT_MAX_REQUEST_BODY_SIZE
  ) {
    request.resume();
    return bodyTooLarge;
  }

  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > DEFAULT_MAX_REQUEST_BODY_SIZE) {
      request.resume();
      return bodyTooLarge;
    }
    text += decoder.decode(chunk, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    // Let the SDK report a JSON-RPC parse error after the request is consumed.
    return null;
  }
}

function protectedMethod(message: unknown) {
  if (
    typeof message === "object" &&
    message !== null &&
    "method" in message &&
    (message.method === "events/subscribe" ||
      message.method === "events/unsubscribe") &&
    isJSONRPCRequest(message)
  )
    return message.method;
}

/** Read the JSON-RPC body once and apply the OAuth challenge only to event mutations. */
export async function authenticateEventRequest(
  request: IncomingMessage & { auth?: AuthInfo },
  response: ServerResponse,
  resourceMetadataUrl: string,
): Promise<{ handled: boolean; body?: unknown }> {
  const accept = request.headers.accept;
  if (
    request.method !== "POST" ||
    !accept?.includes("application/json") ||
    !accept.includes("text/event-stream") ||
    !isJsonContentType(request.headers["content-type"] ?? null)
  ) {
    return { handled: false };
  }

  const body = await readMcpBody(request);
  if (body === bodyTooLarge) {
    response.writeHead(413, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32000,
          message: requestBodyTooLargeMessage(DEFAULT_MAX_REQUEST_BODY_SIZE),
        },
      }),
    );
    return { handled: true };
  }

  const messages = Array.isArray(body) ? body : [body];
  // Leave oversized batches for the SDK to reject.
  if (messages.length > MAX_BATCH_SIZE) return { handled: false, body };
  const method = messages
    .map(protectedMethod)
    .find((value) => value !== undefined);
  if (!method) return { handled: false, body };

  const hasBearer = /^Bearer(?:\s|$)/i.test(
    request.headers.authorization ?? "",
  );
  let outcome:
    "authenticated" | "insufficient_scope" | "invalid_token" | "missing_token";
  if (!request.auth) outcome = hasBearer ? "invalid_token" : "missing_token";
  else if (!request.auth.scopes.includes(DAGGLER_CI_READ_SCOPE))
    outcome = "insufficient_scope";
  else outcome = "authenticated";

  console.info("Daggler MCP event authorization", {
    method,
    outcome,
  });
  if (outcome === "authenticated") return { handled: false, body };

  const error = outcome === "missing_token" ? undefined : outcome;
  const status = error === "insufficient_scope" ? 403 : 401;
  const challenge = [
    `resource_metadata="${resourceMetadataUrl}"`,
    `scope="${DAGGLER_CI_READ_SCOPE}"`,
    ...(error ? [`error="${error}"`] : []),
  ];
  response
    .writeHead(status, {
      "WWW-Authenticate": `Bearer ${challenge.join(", ")}`,
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    })
    .end(JSON.stringify(error ? { error } : { error: "unauthorized" }));
  return { handled: true };
}
