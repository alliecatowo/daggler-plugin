import { lookup } from "node:dns/promises";
import { request } from "node:https";
import ipaddr from "ipaddr.js";
import { Webhook } from "standardwebhooks";

const CALLBACK_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2_048;

export type CallbackTransport = (
  url: URL,
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: string }>;

export function parseCallbackUrl(
  raw: string,
  allowedHosts: ReadonlySet<string>,
): URL {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.port ||
    !allowedHosts.has(url.hostname)
  ) {
    throw new Error(
      "The callback URL must use an approved ChatGPT HTTPS host.",
    );
  }
  return url;
}

export function isPublicAddress(address: string): boolean {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}

// Resolve for every delivery and pin Node's TLS socket to a validated public IP.
export const postCallback: CallbackTransport = async (url, headers, body) => {
  const signal = AbortSignal.timeout(CALLBACK_TIMEOUT_MS);
  const addresses = await lookup(url.hostname, { all: true });
  const address = addresses[0];
  if (!address || addresses.some((item) => !isPublicAddress(item.address))) {
    throw new Error(
      "The callback did not resolve exclusively to public addresses.",
    );
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: "POST",
        agent: false,
        signal,
        headers,
        servername: url.hostname,
        family: address.family,
        lookup(_hostname, options, done) {
          if (options.all) return done(null, [address]);
          return done(null, address.address, address.family);
        },
      },
      (response) => {
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) {
            response.destroy(new Error("Callback response is too large."));
          } else {
            chunks.push(chunk);
          }
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 500,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
};

export function signedHeaders({
  id,
  eventId,
  secret,
  oldSecret,
  body,
  now,
}: {
  id: string;
  eventId: string;
  secret: string;
  oldSecret?: string;
  body: string;
  now: number;
}): Record<string, string> {
  const date = new Date(now);
  const signatures = [secret, ...(oldSecret ? [oldSecret] : [])].map((key) =>
    new Webhook(key).sign(eventId, date, body),
  );
  return {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(body)),
    "webhook-id": eventId,
    "webhook-timestamp": String(Math.floor(now / 1000)),
    "webhook-signature": signatures.join(" "),
    "X-MCP-Subscription-Id": id,
  };
}
