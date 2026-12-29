import { outlineWorkflowYAML, type YAMLOutlineNode } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ChevronDown,
  ChevronRight,
  Edit,
} from "@openai/apps-sdk-ui/components/Icon";
import {
  Fragment,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ScalarFields, type CommitEdit } from "./workflow-scalar-fields";

const minSplit = 25;
const maxSplit = 75;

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

export function WorkflowYamlWorkspace({
  visible,
  source,
  revision,
  onEdit,
  onSourceLine,
  actions,
  children,
}: {
  visible: boolean;
  source: string;
  revision: number;
  onEdit?: CommitEdit;
  onSourceLine: (line: number) => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const outline = useMemo(
    () => (visible ? outlineWorkflowYAML(source) : undefined),
    [source, visible],
  );
  const [split, setSplit] = useState(44);
  const layout = useRef<HTMLDivElement>(null);
  const dragOffset = useRef(0);
  const outlineId = useId();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<{
    id: string;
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

  function resize(next: number) {
    setSplit(Math.max(minSplit, Math.min(maxSplit, Math.round(next))));
  }

  function toggle(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div
      ref={layout}
      className="yaml-workspace"
      hidden={!visible}
      style={{ "--yaml-blocks-width": `${split}%` } as CSSProperties}
    >
      <section
        id={outlineId}
        ref={outlinePanel}
        tabIndex={-1}
        aria-label="YAML outline"
      >
        <h2>Blocks</h2>
        <div className="yaml-outline-scroll">
          {outline && outline.nodes.length > 0 && (
            <table aria-label="YAML outline fields">
              <thead>
                <tr>
                  <th scope="col">Key</th>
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
                              onClick={() => {
                                setSelected({ id: node.id, source });
                                onSourceLine(node.line);
                              }}
                            >
                              <code>{node.key}</code>
                            </Button>
                          </div>
                        </td>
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
                                  setEditing((current) =>
                                    current?.id === node.id
                                      ? null
                                      : { id: node.id, revision },
                                  );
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
                          <td colSpan={2}>
                            <ScalarFields
                              key={`${node.id}:${editing.revision}`}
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
          {outline?.message && (
            <p className="yaml-outline-message">{outline.message}</p>
          )}
        </div>
      </section>
      <div
        className="yaml-divider"
        role="separator"
        aria-label="Resize YAML panes"
        aria-orientation="vertical"
        aria-controls={outlineId}
        aria-valuemin={minSplit}
        aria-valuemax={maxSplit}
        aria-valuenow={split}
        aria-valuetext={`${split}% for Blocks`}
        tabIndex={0}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          const divider = event.currentTarget;
          dragOffset.current =
            event.clientX - divider.getBoundingClientRect().left;
          divider.focus();
          divider.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const bounds = layout.current?.getBoundingClientRect();
          if (bounds?.width)
            resize(
              ((event.clientX - bounds.left - dragOffset.current) /
                bounds.width) *
                100,
            );
        }}
        onKeyDown={(event) => {
          const positions: Record<string, number> = {
            ArrowLeft: split - 5,
            ArrowRight: split + 5,
            Home: minSplit,
            End: maxSplit,
          };
          if (!Object.hasOwn(positions, event.key)) return;
          event.preventDefault();
          resize(positions[event.key]);
        }}
      />
      <section className="yaml-raw-pane" aria-label="YAML source">
        {(anchor || actions) && (
          <div className="yaml-source-actions">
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
            {actions}
          </div>
        )}
        {children}
      </section>
    </div>
  );
}
