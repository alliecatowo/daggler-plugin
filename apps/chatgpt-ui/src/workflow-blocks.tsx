import { outlineWorkflowYAML, type YAMLOutlineNode } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ChevronDown,
  ChevronRight,
  Edit,
} from "@openai/apps-sdk-ui/components/Icon";
import { Fragment, useMemo, useRef, useState } from "react";
import { WorkflowSource } from "./workflow-diagnostics";
import { ScalarFields, type CommitEdit } from "./workflow-scalar-fields";

function visibleRows(
  nodes: YAMLOutlineNode[],
  expanded: ReadonlySet<string>,
  depth = 0,
): { node: YAMLOutlineNode; depth: number }[] {
  return nodes.flatMap((node) => [
    { node, depth },
    ...(node.children && expanded.has(node.id)
      ? visibleRows(node.children, expanded, depth + 1)
      : []),
  ]);
}

export function WorkflowBlocks({
  source,
  revision,
  onEdit,
}: {
  source: string;
  revision: number;
  onEdit?: CommitEdit;
}) {
  const outline = useMemo(() => outlineWorkflowYAML(source), [source]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<{
    id: string;
    line: number;
    source: string;
  } | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    revision: number;
  } | null>(null);
  const anchor = selected?.source === source ? selected : null;
  const selectedKey = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const outlinePanel = useRef<HTMLElement>(null);

  function toggle(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div className="yaml-blocks">
      <section ref={outlinePanel} tabIndex={-1} aria-label="YAML outline">
        <h2>Outline</h2>
        <div className="yaml-outline-scroll">
          {outline.nodes.length > 0 && (
            <table aria-label="YAML outline fields">
              <thead>
                <tr>
                  <th scope="col">Key</th>
                  <th scope="col">Type</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows(outline.nodes, expanded).map(({ node, depth }) => {
                  const isSelected = node.id === anchor?.id;
                  const isExpanded = expanded.has(node.id);
                  return (
                    <Fragment key={node.id}>
                      <tr data-selected={isSelected}>
                        <td>
                          <div
                            className="yaml-outline-key"
                            style={{
                              paddingInlineStart: `${Math.min(depth, 10) * 10}px`,
                            }}
                          >
                            {node.children?.length ? (
                              <Button
                                color="secondary"
                                variant="ghost"
                                size="xs"
                                uniform
                                aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.key}`}
                                aria-expanded={isExpanded}
                                onClick={() => toggle(node.id)}
                              >
                                {isExpanded ? (
                                  <ChevronDown aria-hidden="true" />
                                ) : (
                                  <ChevronRight aria-hidden="true" />
                                )}
                              </Button>
                            ) : (
                              <span
                                className="yaml-outline-indent"
                                aria-hidden="true"
                              />
                            )}
                            <Button
                              ref={isSelected ? selectedKey : undefined}
                              color="secondary"
                              variant="ghost"
                              size="xs"
                              pill={false}
                              title={node.key}
                              aria-label={`Go to ${node.key}, level ${depth + 1}, line ${node.line}`}
                              aria-current={isSelected || undefined}
                              onClick={() =>
                                setSelected({
                                  id: node.id,
                                  line: node.line,
                                  source,
                                })
                              }
                            >
                              <code>{node.key}</code>
                            </Button>
                          </div>
                        </td>
                        <td>{node.type}</td>
                        <td>
                          <div className="yaml-outline-value">
                            <code title={node.value}>{node.value}</code>
                            {onEdit && node.scalarEdit && (
                              <Button
                                color="secondary"
                                variant="ghost"
                                size="xs"
                                uniform
                                aria-label={`Edit value of ${node.key}`}
                                aria-expanded={editing?.id === node.id}
                                onClick={(event) => {
                                  editTrigger.current = event.currentTarget;
                                  setEditing({ id: node.id, revision });
                                }}
                              >
                                <Edit aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {editing?.id === node.id && onEdit && node.scalarEdit && (
                        <tr>
                          <td colSpan={3}>
                            <ScalarFields
                              node={node}
                              scalar={node.scalarEdit}
                              stale={editing.revision !== revision}
                              commit={onEdit}
                              close={() => {
                                setEditing(null);
                                editTrigger.current?.focus();
                              }}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          {outline.message && (
            <p className="yaml-outline-message">{outline.message}</p>
          )}
        </div>
      </section>
      <section aria-label="YAML source">
        <div className="yaml-source-heading">
          <h2>Source</h2>
          {anchor && (
            <Button
              color="secondary"
              variant="ghost"
              size="xs"
              onClick={() =>
                (selectedKey.current ?? outlinePanel.current)?.focus()
              }
            >
              Back to outline
            </Button>
          )}
        </div>
        <WorkflowSource source={source} anchor={anchor} />
      </section>
    </div>
  );
}
