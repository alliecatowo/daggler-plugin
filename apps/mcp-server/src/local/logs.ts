import { stripVTControlCharacters } from "node:util";
import { z } from "zod";

const localRunLogSchema = z.object({
  level: z.enum(["info", "warning", "error"]),
  context: z.string().optional(),
  text: z.string(),
});

export type LocalRunLog = z.infer<typeof localRunLogSchema>;

const actRecord = z.object({
  level: z.string(),
  msg: z.string(),
  job: z.string().optional(),
  jobID: z.string().optional(),
  step: z.string().optional(),
  raw_output: z.boolean().optional(),
  jobResult: z.string().optional(),
});

function severity(level?: string): LocalRunLog["level"] {
  if (level === "warning" || level === "warn") return "warning";
  if (level === "error" || level === "fatal" || level === "panic")
    return "error";
  return "info";
}

export function parseActLog(line: string): {
  log: LocalRunLog;
  completedJob: boolean;
} {
  let value: unknown;
  if (line.startsWith("{")) {
    try {
      value = JSON.parse(line);
    } catch {
      // Keep output from act and its dependencies even when it is not JSON.
    }
  }
  const record = actRecord.safeParse(value).data;
  if (record) {
    const job = record.job || record.jobID;
    const context = [job, record.step]
      .filter((part): part is string => Boolean(part))
      .map(stripVTControlCharacters)
      .join(" · ");
    const text = stripVTControlCharacters(record.msg).replace(/\r?\n$/, "");
    return {
      log: {
        level: severity(record.level),
        ...(context ? { context } : {}),
        text: record.raw_output ? "| " + text : text,
      },
      completedJob: Boolean(
        job && !record.raw_output && record.jobResult === "success",
      ),
    };
  }

  const text = stripVTControlCharacters(line);
  const level = /^(?:time="[^"]*" )?level=(\w+)\s/.exec(text)?.[1];
  return { log: { level: severity(level), text }, completedJob: false };
}

export function formatActLog({ context, text }: LocalRunLog) {
  return context ? "[" + context + "] " + text : text;
}
