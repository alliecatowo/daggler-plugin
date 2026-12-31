import { yamlLanguage } from "@codemirror/lang-yaml";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import type { ReactNode } from "react";

export function renderHighlightedYaml(source: string): ReactNode[] {
  if (!source) return [];
  const tree = yamlLanguage.parser.parse(source);
  const nodes: ReactNode[] = [];
  let cursor = 0;

  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > cursor) {
      nodes.push(source.slice(cursor, from));
    }
    if (to > from) {
      nodes.push(
        <span key={`${from}-${to}`} className={classes || undefined}>
          {source.slice(from, to)}
        </span>,
      );
    }
    cursor = to;
  });

  if (cursor < source.length) {
    nodes.push(source.slice(cursor));
  }
  return nodes;
}
