import { createReadStream } from "node:fs";
import {
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
} from "../packages/workflow/src/index.ts";

const usage = "Usage: mise run validate -- <path | ->";
const [file, ...extra] = process.argv.slice(2);

async function readSource(input) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let source = "";
  let bytes = 0;
  for await (const chunk of input) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_WORKFLOW_SOURCE_LENGTH) {
      throw new Error(
        `YAML exceeds the ${MAX_WORKFLOW_SOURCE_LENGTH}-byte limit.`,
      );
    }
    source += decoder.decode(chunk, { stream: true });
  }
  return source + decoder.decode();
}

function terminalText(value) {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

async function validate() {
  if (file === "--help" && extra.length === 0) {
    console.log(`${usage}\nUse - or pipe YAML to read from stdin.`);
    return 0;
  }
  const useStdin = file === undefined || file === "-";
  if (extra.length || (useStdin && process.stdin.isTTY)) {
    console.error(usage);
    return 2;
  }

  const label = useStdin ? "stdin" : terminalText(file);
  let source;
  try {
    source = await readSource(
      useStdin ? process.stdin : createReadStream(file),
    );
  } catch (error) {
    console.error(`${label}: ${terminalText(error.message)}`);
    return 2;
  }

  const { kind, diagnostics } = inspectWorkflow(source);
  for (const { line, column, severity, code, message } of diagnostics) {
    const position =
      line === undefined ? label : `${label}:${line}:${column ?? 1}`;
    console.log(`${position}: ${severity} ${code} ${terminalText(message)}`);
  }
  const errors = diagnostics.filter(
    ({ severity }) => severity === "error",
  ).length;
  const warnings = diagnostics.filter(
    ({ severity }) => severity === "warning",
  ).length;
  const info = diagnostics.length - errors - warnings;
  console.log(
    `Static inspection: ${kind}, ${errors} error(s), ${warnings} warning(s), ${info} advisory item(s).`,
  );
  return kind === "workflow" && errors === 0 ? 0 : 1;
}

process.exitCode = await validate();
