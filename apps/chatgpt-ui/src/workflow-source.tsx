import highlighter from "highlight.js/lib/core";
import yaml from "highlight.js/lib/languages/yaml";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  sourceAnchorRange,
  sourceTextSelection,
  type SourceAnchor,
  type YamlTextSelection,
} from "./workflow-source-anchor";

highlighter.registerLanguage("yaml", yaml);

function textPosition(root: DocumentFragment, offset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length;
    if (offset <= length) return { node, offset };
    offset -= length;
  }
}

function markRange(code: string, from: number, to: number) {
  const template = document.createElement("template");
  template.innerHTML = code;
  const start = textPosition(template.content, from);
  const end = textPosition(template.content, to);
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
  onSelectionChange,
}: {
  source: string;
  label?: string;
  anchor: SourceAnchor | null;
  onSelectionChange?: (selection: YamlTextSelection | null) => void;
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
  const range = useMemo(
    () => anchor && sourceAnchorRange(source, anchor),
    [source, anchor],
  );
  const markup = useMemo(
    () =>
      code !== null && range ? markRange(code, range.from, range.to) : code,
    [code, range],
  );
  useLayoutEffect(() => {
    const element = codeElement.current;
    if (!element || !onSelectionChange) return;
    const owner = element.ownerDocument;
    onSelectionChange(null);
    function selectionChanged() {
      if (owner.activeElement?.matches('textarea[aria-label="Prompt to copy"]'))
        return;
      const selection = owner.getSelection();
      const range =
        selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
      if (
        !element ||
        !range ||
        range.collapsed ||
        !element.contains(range.startContainer) ||
        !element.contains(range.endContainer)
      ) {
        onSelectionChange?.(null);
        return;
      }
      const before = owner.createRange();
      before.selectNodeContents(element);
      before.setEnd(range.startContainer, range.startOffset);
      const from = before.toString().length;
      onSelectionChange?.(
        sourceTextSelection(source, from, from + range.toString().length),
      );
    }
    owner.addEventListener("selectionchange", selectionChanged);
    return () => {
      owner.removeEventListener("selectionchange", selectionChanged);
      onSelectionChange(null);
    };
  }, [anchor, onSelectionChange, source]);
  useEffect(() => {
    if (!anchor) return;
    const target =
      codeElement.current?.querySelector<HTMLElement>(".source-anchor");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({
      block:
        anchor.endLine && anchor.endLine > anchor.line ? "start" : "center",
      inline: "nearest",
    });
  }, [anchor, markup, source]);

  return (
    <pre className="source-view yaml-source" tabIndex={0} aria-label={label}>
      {markup === null ? (
        <code ref={codeElement}>
          {range ? (
            <>
              {source.slice(0, range.from)}
              <span className="source-anchor" tabIndex={-1}>
                {source.slice(range.from, range.to)}
              </span>
              {source.slice(range.to)}
            </>
          ) : (
            source
          )}
        </code>
      ) : (
        <code ref={codeElement} dangerouslySetInnerHTML={{ __html: markup }} />
      )}
    </pre>
  );
}
