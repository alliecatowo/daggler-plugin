import { outlineWorkflowYAML, type YAMLOutlineNode } from "@daggler/workflow";
import { useMemo, useState } from "react";

function OutlineRows({
  nodes,
  depth,
  onJump,
}: {
  nodes: YAMLOutlineNode[];
  depth: number;
  onJump: (line: number) => void;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  return (
    <>
      {nodes.map((node) => {
        const hasChildren = Boolean(node.children?.length);
        const isCollapsed = Boolean(collapsed[node.id]);
        return (
          <div key={node.id}>
            <div
              className="d-outline-row"
              style={{ paddingInlineStart: 8 + depth * 14 }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="d-outline-toggle"
                  aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${node.key}`}
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setCollapsed((prev) => ({
                      ...prev,
                      [node.id]: !isCollapsed,
                    }))
                  }
                >
                  {isCollapsed ? "▸" : "▾"}
                </button>
              ) : (
                <span className="d-outline-spacer" />
              )}
              <button
                type="button"
                className="d-outline-jump"
                onClick={() => onJump(node.line)}
              >
                <strong>{node.key}</strong>
                <span>{node.value}</span>
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <OutlineRows
                nodes={node.children!}
                depth={depth + 1}
                onJump={onJump}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function WorkflowYamlOutline({
  source,
  onJump,
}: {
  source: string;
  onJump: (line: number) => void;
}) {
  const outline = useMemo(() => outlineWorkflowYAML(source), [source]);
  return (
    <aside className="d-outline" aria-label="YAML outline">
      <div className="d-outline-header">Outline</div>
      {outline.nodes.length > 0 ? (
        <div role="tree" aria-label="YAML outline fields">
          <OutlineRows nodes={outline.nodes} depth={0} onJump={onJump} />
        </div>
      ) : (
        <p
          style={{
            margin: 0,
            padding: 10,
            fontSize: 12,
            color: "var(--d-text-muted)",
          }}
        >
          {outline.message ?? "No YAML nodes."}
        </p>
      )}
    </aside>
  );
}
