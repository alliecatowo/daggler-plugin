import highlighter from "highlight.js/lib/core";
import yaml from "highlight.js/lib/languages/yaml";
import { useEffect, useMemo, useRef } from "react";

highlighter.registerLanguage("yaml", yaml);

function textPosition(root: DocumentFragment, offset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length;
    if (offset <= length) return { node, offset };
    offset -= length;
  }
}

function markLine(code: string, source: string, line: number) {
  const lines = source.split("\n");
  const target = lines[line - 1];
  if (target === undefined) return code;
  const startOffset =
    lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
  const template = document.createElement("template");
  template.innerHTML = code;
  const start = textPosition(template.content, startOffset);
  const end = textPosition(template.content, startOffset + target.length);
  if (!start || !end) return code;

  // Wrap the selected text after tokenizing the whole document so multiline
  // YAML tokens keep their highlighting across the diagnostic line.
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const anchor = document.createElement("span");
  anchor.className = "source-anchor";
  anchor.tabIndex = -1;
  anchor.append(range.extractContents());
  range.insertNode(anchor);
  return template.innerHTML.replaceAll("\r", "&#13;");
}

export function WorkflowSource({
  source,
  anchor,
  label = "Workflow YAML",
}: {
  source: string;
  label?: string;
  anchor: { line: number } | null;
}) {
  const codeElement = useRef<HTMLElement>(null);
  // HTML parsing drops NUL. Use text nodes for that input so diagnostics keep
  // pointing into the original source. Escape CR in the highlighted path.
  const code = useMemo(
    () =>
      source.includes("\0")
        ? null
        : highlighter
            .highlight(source, { language: "yaml" })
            .value.replaceAll("\r", "&#13;"),
    [source],
  );
  const line = anchor?.line;
  const markup = useMemo(
    () =>
      code === null || line === undefined ? code : markLine(code, source, line),
    [code, source, line],
  );
  const plainLines =
    markup === null && line !== undefined ? source.split("\n") : [];
  const lineIndex = (line ?? 0) - 1;
  const plainTarget = plainLines[lineIndex];
  useEffect(() => {
    if (!anchor) return;
    const target =
      codeElement.current?.querySelector<HTMLElement>(".source-anchor");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [anchor, markup, source]);

  return (
    <pre className="source-view yaml-source" tabIndex={0} aria-label={label}>
      {markup === null ? (
        <code ref={codeElement}>
          {plainTarget === undefined ? (
            source
          ) : (
            <>
              {lineIndex > 0
                ? plainLines.slice(0, lineIndex).join("\n") + "\n"
                : ""}
              <span className="source-anchor" tabIndex={-1}>
                {plainTarget}
              </span>
              {lineIndex < plainLines.length - 1
                ? "\n" + plainLines.slice(lineIndex + 1).join("\n")
                : ""}
            </>
          )}
        </code>
      ) : (
        <code ref={codeElement} dangerouslySetInnerHTML={{ __html: markup }} />
      )}
    </pre>
  );
}
