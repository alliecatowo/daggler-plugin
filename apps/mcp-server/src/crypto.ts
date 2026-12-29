import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { z } from "zod";

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256Base64Url(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("base64url");
}

export function safeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

export function assertAes256Key(encryptionKey: Buffer): Buffer {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.byteLength !== 32) {
    throw new Error("Encryption key must be exactly 32 bytes.");
  }
  return Buffer.from(encryptionKey);
}

export function sealJson(key: Buffer, aad: string, value: unknown): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function unsealJson<T>(
  key: Buffer,
  aad: string,
  payload: Uint8Array,
): T {
  if (payload.byteLength < 28) {
    throw new Error("Encrypted payload is truncated.");
  }
  const bytes = Buffer.from(
    payload.buffer,
    payload.byteOffset,
    payload.byteLength,
  );
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const decrypted = Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString("utf8")) as T;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

export const workflowSourceSchema = z
  .string()
  .max(MAX_WORKFLOW_SOURCE_LENGTH)
  .refine(
    (source) => Buffer.byteLength(source, "utf8") <= MAX_WORKFLOW_SOURCE_LENGTH,
    `Workflow YAML must be under ${MAX_WORKFLOW_SOURCE_LENGTH} bytes.`,
  );

export function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}
