import { stripVTControlCharacters } from "node:util";
import { preferredLogErrorIndex } from "@daggler/ci-contracts";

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
      /^(?:[a-z0-9-]+\.)+(?:actions\.githubusercontent\.com|blob\.core\.windows\.net)$/i.test(
        hostname,
      )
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

  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const reader = response.body.getReader();
  const chunks: string[] = [];
  let received = 0;
  let sourceTruncated = false;

  try {
    while (received <= MAX_LOG_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (received + value.byteLength > MAX_LOG_BYTES) {
        const part = value.subarray(0, MAX_LOG_BYTES - received);
        if (part.byteLength > 0) {
          chunks.push(decoder.decode(part, { stream: true }));
          received += part.byteLength;
        }
        sourceTruncated = true;
        await reader.cancel();
        break;
      }

      chunks.push(decoder.decode(value, { stream: true }));
      received += value.byteLength;
    }
    chunks.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }

  const text = chunks.join("");
  const lastNewline = text.lastIndexOf("\n");
  return {
    text:
      sourceTruncated && lastNewline >= 0 ? text.slice(0, lastNewline) : text,
    sourceTruncated,
  };
}

const REDACTED = "[REDACTED]";
const PEM_BEGIN =
  /-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const PEM_END = /-----END (?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;

function stripControl(line: string) {
  return stripVTControlCharacters(line).replace(/[\p{Cc}\p{Cf}]/gu, (ch) =>
    ch === "\t" ? ch : "",
  );
}

export function redactLogLine(line: string): string {
  return stripControl(line)
    .replace(
      /\b(?:gh[pousr]_[\dA-Za-z]{15,}|github_pat_[\w+-]{15,}|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|sk-[\w-]{15,}|sk_(?:live|test)_[0-9A-Za-z]{16,}|xox[baprs]-[\w-]{10,}|npm_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g,
      REDACTED,
    )
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, REDACTED)
    .replace(/\b(Bearer|Basic)\s+[\w+/=.-]+/gi, `$1 ${REDACTED}`)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
    .replace(/\b(AccountKey=)[^\s;]+/gi, `$1${REDACTED}`)
    .replace(
      /(^|[\s?&;,{"'[(])([\w.-]{0,64}(?:token|secret|password|passwd|credential|api[-_]?key|private[-_]?key|signature)[\w.-]{0,64}["']*\s*[:=]\s*)(?:\\?"(?:\\.|[^"\\])*"|'[^']*'|[^\s&,;}\])]+)/gi,
      `$1$2${REDACTED}`,
    )
    .replace(/([?&](?:sig|code|key|token)=)[^\s&,;}\])]+/gi, `$1${REDACTED}`);
}

export function logExcerpt(text: string, sourceTruncated: boolean) {
  const lines = text.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();

  const stripped = lines.map(stripControl);
  const failure = preferredLogErrorIndex(stripped);
  const end = failure < 0 ? lines.length : Math.min(lines.length, failure + 7);
  const start = Math.max(0, end - MAX_EXCERPT_LINES);
  let privateKey = false;
  let clipped = false;
  const selected: Array<{ number: number; text: string }> = [];

  for (let index = 0; index < end; index++) {
    const clean = stripped[index]!;
    if (PEM_BEGIN.test(clean)) privateKey = true;
    const isPrivate = privateKey;
    if (PEM_END.test(clean)) privateKey = false;
    if (index < start) continue;

    const visible = isPrivate ? REDACTED : redactLogLine(clean);
    if (visible.length <= MAX_LINE_LENGTH) {
      selected.push({ number: index + 1, text: visible });
    } else {
      clipped = true;
      selected.push({
        number: index + 1,
        text: `${visible.slice(0, MAX_LINE_LENGTH - 1)}…`,
      });
    }
  }

  return {
    lines: selected,
    truncated: sourceTruncated || clipped || start > 0 || end < lines.length,
  };
}
