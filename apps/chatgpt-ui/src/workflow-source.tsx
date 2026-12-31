import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  sourceAnchorRange,
  sourceTextSelection,
  type SourceAnchor,
  type YamlTextSelection,
} from "./workflow-source-anchor";
import { renderHighlightedYaml } from "./yaml-highlight";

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
  const range = useMemo(
    () => anchor && sourceAnchorRange(source, anchor),
    [source, anchor],
  );
  const content = useMemo(
    () => renderHighlightedYaml(source, range),
    [source, range],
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
      const selected =
        selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
      if (
        !element ||
        !selected ||
        selected.collapsed ||
        !element.contains(selected.startContainer) ||
        !element.contains(selected.endContainer)
      ) {
        onSelectionChange?.(null);
        return;
      }
      const before = owner.createRange();
      before.selectNodeContents(element);
      before.setEnd(selected.startContainer, selected.startOffset);
      const from = before.toString().length;
      onSelectionChange?.(
        sourceTextSelection(source, from, from + selected.toString().length),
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
  }, [anchor, source]);

  return (
    <pre className="source-view yaml-source" tabIndex={0} aria-label={label}>
      <code ref={codeElement}>{content}</code>
    </pre>
  );
}
