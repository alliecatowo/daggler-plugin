import { stripVTControlCharacters } from "node:util";

export const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_EXCERPT_LINES = 32;
const MAX_LINE_LENGTH = 320;

export function checkedLogUrl(location: string): URL | undefined {
  try {
    const url = new URL(location);
    const { hostname } = url;
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (hostname.endsWith(".actions.githubusercontent.com") ||
        hostname.endsWith(".blob.core.windows.net"))
    ) {
      return url;
    }
  } catch {
    // An invalid location is treated the same as an unsupported log host.
  }
  return undefined;
}

export async function readLog(
  response: Response,
): Promise<{ text: string; sourceTruncated: boolean }> {
  if (!response.body) return { text: "", sourceTruncated: false };

  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const chunks: string[] = [];
  let received = 0;
  let sourceTruncated = false;

  try {
    while (received < MAX_LOG_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;

      const part = value.subarray(0, MAX_LOG_BYTES - received);
      chunks.push(decoder.decode(part, { stream: true }));
      received += part.byteLength;

      if (received === MAX_LOG_BYTES) {
        sourceTruncated = true;
        await reader.cancel();
      }
    }
    chunks.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }

  const text = chunks.join("");
  const lastNewline = text.lastIndexOf("\n");
  return {
    text: sourceTruncated ? text.slice(0, Math.max(0, lastNewline)) : text,
    sourceTruncated,
  };
}

const REDACTED = "[REDACTED]";

function redact(line: string) {
  return stripVTControlCharacters(line)
    .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
      character === "\t" ? character : "",
    )
    .replace(
      /\b(?:gh[pousr]_[\dA-Za-z]{15,}|github_pat_[\w+-]{15,}|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|sk-[\w-]{15,}|xox[baprs]-[\w-]{10,})\b/g,
      REDACTED,
    )
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, REDACTED)
    .replace(/\b(Bearer|Basic)\s+[\w+/=.-]+/gi, `$1 ${REDACTED}`)
    .replace(/(https?:\/\/)[^\s\/@]+:[^\s\/@]+@/gi, `$1${REDACTED}@`)
    .replace(
      /(^|[\s?&;,{"'])([\w.-]*(?:token|secret|password|passwd|credential|api[-_]?key|private[-_]?key|signature)[\w.-]*["']*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;}]+)/gi,
      `$1$2${REDACTED}`,
    )
    .replace(/([?&](?:sig|code)=)[^\s&,;}]+/gi, `$1${REDACTED}`);
}

export function logExcerpt(text: string, sourceTruncated: boolean) {
  const lines = text.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();

  // Prefer the last GitHub error annotation over post-job cleanup at the end.
  const failure = lines.findLastIndex((line) => line.includes("##[error]"));
  const end = failure < 0 ? lines.length : Math.min(lines.length, failure + 7);
  const start = Math.max(0, end - MAX_EXCERPT_LINES);
  let privateKey = false;
  let clipped = false;
  const selected = lines
    .map((line, index) => {
      if (/-----BEGIN [^-\n]*PRIVATE KEY-----/.test(line)) privateKey = true;
      const visible = privateKey ? REDACTED : redact(line);
      if (/-----END [^-\n]*PRIVATE KEY-----/.test(line)) privateKey = false;
      if (index < start || index >= end) return null;
      if (visible.length <= MAX_LINE_LENGTH)
        return { number: index + 1, text: visible };
      clipped = true;
      return {
        number: index + 1,
        text: `${visible.slice(0, MAX_LINE_LENGTH - 1)}…`,
      };
    })
    .filter((line) => line !== null);

  return {
    lines: selected,
    truncated: sourceTruncated || clipped || start > 0 || end < lines.length,
  };
}
