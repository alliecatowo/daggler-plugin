import highlighter from "highlight.js/lib/core";
import yaml from "highlight.js/lib/languages/yaml";
import { useMemo } from "react";

highlighter.registerLanguage("yaml", yaml);

export function WorkflowSource({ source }: { source: string }) {
  // Highlight.js escapes the source before inserting token markup.
  const code = useMemo(
    () => highlighter.highlight(source, { language: "yaml" }).value,
    [source],
  );

  return (
    <pre
      className="source-view yaml-source"
      tabIndex={0}
      aria-label="Workflow YAML"
    >
      <code dangerouslySetInnerHTML={{ __html: code }} />
    </pre>
  );
}
