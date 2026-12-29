import { yamlLanguage } from "@codemirror/lang-yaml";
import {
  classHighlighter,
  highlightCode,
  tagHighlighter,
  tags,
} from "@lezer/highlight";
import { FileCode } from "@openai/apps-sdk-ui/components/Icon";
import { useMemo, type ReactNode } from "react";
import "./workflow-diff.css";

const yamlTokens = [
  classHighlighter,
  tagHighlighter([{ tag: tags.content, class: "tok-string" }]),
];

// Tokenize each side separately so deleted lines never change the YAML
// indentation or block scalar context of the replacement.
function highlightLines(lines: string[]) {
  const source = lines.join("\n");
  const result: ReactNode[][] = [[]];
  highlightCode(
    source,
    yamlLanguage.parser.parse(source),
    yamlTokens,
    (text, classes) => {
      const line = result[result.length - 1];
      line.push(
        classes ? (
          <span className={classes} key={line.length}>
            {text}
          </span>
        ) : (
          text
        ),
      );
    },
    () => result.push([]),
  );
  return result;
}

function reviewChanges(diff: string) {
  // createWorkflowDiff emits a single-file patch. Only consume metadata
  // before a hunk, never YAML comments, document markers or shell commands.
  const lines = diff.replace(/\r\n|\r/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
  const first = lines.findIndex((line) => header.test(line));
  const path = lines
    .slice(0, first < 0 ? lines.length : first)
    .find((line) => line.startsWith("+++ "))
    ?.slice(4)
    .split("\t")[0]
    .replace(/^b\//, "");
  const hunks: { before: number; after: number; lines: string[] }[] = [];
  for (const line of lines.slice(Math.max(0, first))) {
    if (first < 0 && (line.startsWith("--- ") || line.startsWith("+++ "))) {
      continue;
    }
    const match = header.exec(line);
    if (match) {
      hunks.push({
        before: Number(match[1]),
        after: Number(match[2]),
        lines: [],
      });
    } else {
      // Some preview hosts supply only the changed lines.
      if (!hunks.length) hunks.push({ before: 1, after: 1, lines: [] });
      hunks[hunks.length - 1].lines.push(line);
    }
  }
  let added = 0;
  let removed = 0;
  let digits = 3;
  const rows = hunks.map((hunk) => {
    digits = Math.max(
      digits,
      String(Math.max(hunk.before, hunk.after) + hunk.lines.length).length,
    );
    const oldLines = highlightLines(
      hunk.lines.filter((l) => !/^[+\\]/.test(l)).map((l) => l.slice(1)),
    );
    const newLines = highlightLines(
      hunk.lines.filter((l) => !/^[-\\]/.test(l)).map((l) => l.slice(1)),
    );
    let oldIndex = 0;
    let newIndex = 0;
    return hunk.lines.map((line) => {
      if (line.startsWith("\\")) return { note: line.slice(1).trim() };
      const plus = line.startsWith("+");
      const minus = line.startsWith("-");
      if (plus) added++;
      if (minus) removed++;
      const before = plus ? undefined : hunk.before + oldIndex;
      const after = minus ? undefined : hunk.after + newIndex;
      const content = minus ? oldLines[oldIndex] : newLines[newIndex];
      if (!plus) oldIndex++;
      if (!minus) newIndex++;
      return { before, after, content, sign: line[0] ?? "" };
    });
  });
  return { path, added, removed, rows, digits };
}

export function WorkflowDiff({
  diff,
  label = "Unified workflow diff",
  compact = false,
}: {
  diff: string;
  label?: string;
  compact?: boolean;
}) {
  const { path, added, removed, rows, digits } = useMemo(
    () => reviewChanges(diff),
    [diff],
  );
  return (
    <div className="review-diff" data-compact={compact}>
      {!compact && (
        <div className="diff-summary">
          <FileCode aria-hidden="true" />
          <strong title={path}>
            {path?.split("/").at(-1) || "Workflow YAML"}
          </strong>
          <span
            aria-label={added === 1 ? "1 line added" : added + " lines added"}
          >
            +{added}
          </span>
          <span
            aria-label={
              removed === 1 ? "1 line removed" : removed + " lines removed"
            }
          >
            −{removed}
          </span>
        </div>
      )}
      <div
        className="diff-scroll"
        style={{ "--diff-gutter": digits + 1 + "ch" } as React.CSSProperties}
        role="region"
        tabIndex={0}
        aria-label={label}
      >
        {rows.map((hunk, i) => (
          <div key={i} className="diff-hunk">
            {hunk.map((row, index) =>
              "note" in row ? (
                <div key={index} className="diff-note">
                  {row.note}
                </div>
              ) : (
                <div
                  key={index}
                  className="diff-line"
                  data-change={
                    row.sign === "+"
                      ? "added"
                      : row.sign === "-"
                        ? "removed"
                        : undefined
                  }
                >
                  <span
                    aria-hidden="true"
                    className="diff-numbers"
                    data-before={row.before}
                    data-after={row.after}
                  />
                  <span className="diff-sign">{row.sign}</span>
                  <code>{row.content}</code>
                  {"\n"}
                </div>
              ),
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
