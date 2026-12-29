import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  indentWithTab,
} from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import {
  lintGutter,
  setDiagnostics,
  nextDiagnostic,
  previousDiagnostic,
} from "@codemirror/lint";
import {
  Annotation,
  EditorState,
  Transaction,
  type Text,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import {
  previewWorkflowRepair,
  type WorkflowDiagnostic,
} from "@daggler/workflow";
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  anchorRange,
  type SourceAnchor,
  type YamlTextSelection,
} from "./workflow-source-anchor";

export type YamlRepair = NonNullable<ReturnType<typeof previewWorkflowRepair>>;
export type YamlEditorActions = {
  applyRepair: (repair: YamlRepair) => boolean;
};
import { largeFileMessage, maxWorkflowBytes } from "./workflow-document";

const fromWorkflow = Annotation.define<boolean>();
const fixedSource = Annotation.define<string>();
const severityRank: Record<WorkflowDiagnostic["severity"], number> = {
  error: 3,
  warning: 2,
  info: 1,
};

function findingRange(doc: Text, issue: WorkflowDiagnostic) {
  const lineNo = Math.max(1, Math.min(issue.line ?? 1, doc.lines));
  const line = doc.line(lineNo);
  const col = Math.max(1, issue.column ?? 1);
  const from = Math.min(line.to, line.from + col - 1);
  const token = line.text.slice(from - line.from).match(/^[^\s,\[\]{}:]+/)?.[0];
  return { from, to: Math.min(line.to, from + (token?.length || 1)) };
}

/** Apply only the replaced span so selections, history and viewport stay attached. */
function changedSpan(before: string, after: string) {
  let from = 0;
  while (
    from < before.length &&
    from < after.length &&
    before[from] === after[from]
  )
    from++;
  let to = before.length;
  let end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  return { from, to, insert: after.slice(from, end) };
}

const highlighter = HighlightStyle.define([
  { tag: tags.propertyName, class: "yaml-key" },
  {
    tag: [tags.content, tags.string, tags.special(tags.string)],
    class: "yaml-string",
  },
  { tag: [tags.number, tags.bool, tags.null], class: "yaml-literal" },
  { tag: [tags.squareBracket, tags.brace], class: "yaml-bracket" },
  { tag: tags.comment, class: "yaml-comment" },
]);

function rawEdit(transaction: Transaction, source: string) {
  const lineBreaks = [...source.matchAll(/\r\n?|\n/g)];
  const newline = lineBreaks[0]?.[0] ?? "\n";
  function rawOffset(position: number) {
    const line = transaction.startState.doc.lineAt(position);
    const previousBreak = lineBreaks[line.number - 2];
    const start = previousBreak
      ? previousBreak.index + previousBreak[0].length
      : 0;
    return start + position - line.from;
  }
  let result = "";
  let end = 0;
  transaction.changes.iterChanges((from, to, _start, _end, inserted) => {
    result +=
      source.slice(end, rawOffset(from)) +
      inserted.toString().replaceAll("\n", newline);
    end = rawOffset(to);
  });
  return result + source.slice(end);
}

export function WorkflowYamlEditor({
  source,
  path,
  revision,
  chatEditRevision,
  diagnostics,
  actions,
  visible,
  anchor,
  onEdit,
  onSelectionChange,
}: {
  source: string;
  path: string | null;
  revision: number;
  chatEditRevision?: number;
  diagnostics: WorkflowDiagnostic[];
  actions: Ref<YamlEditorActions>;
  visible: boolean;
  anchor: SourceAnchor | null;
  onEdit: (source: string) => void;
  onSelectionChange: (selection: YamlTextSelection | null) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const text = useRef(source);
  const edit = useRef(onEdit);
  const selectionChanged = useRef(onSelectionChange);
  const [feedback, setFeedback] = useState<string>();
  const keyboardHelpId = useId();
  const [ancestors, setAncestors] = useState<{ line: number; key: string }[]>(
    [],
  );
  const rail = useMemo(() => {
    const lines = source.split(/\r\n|\r|\n/).length;
    const marks = new Map<
      number,
      { index: number; severity: WorkflowDiagnostic["severity"]; line: number }
    >();
    diagnostics.forEach((item, index) => {
      if (!item.line) return;
      const position = Math.min(
        99,
        Math.round((98 * (item.line - 1)) / Math.max(1, lines - 1)),
      );
      const previous = marks.get(position);
      if (
        !previous ||
        severityRank[item.severity] > severityRank[previous.severity]
      )
        marks.set(position, {
          index,
          severity: item.severity,
          line: item.line,
        });
    });
    return [...marks];
  }, [source, diagnostics]);
  function jumpTo(index: number) {
    const view = editor.current;
    if (!view || !diagnostics[index]) return;
    const { from, to } = findingRange(view.state.doc, diagnostics[index]);
    view.dispatch({
      selection: { anchor: from, head: to },
      scrollIntoView: true,
    });
    view.focus();
  }

  useImperativeHandle(
    actions,
    () => ({
      applyRepair(repair) {
        const view = editor.current;
        if (!view || text.current !== source || revision !== repair.revision) {
          setFeedback(
            "The YAML changed. Select the current finding to fix it.",
          );
          return false;
        }
        if (
          new TextEncoder().encode(repair.source).byteLength > maxWorkflowBytes
        ) {
          setFeedback(largeFileMessage);
          return false;
        }
        const next = view.state.toText(repair.source).toString();
        view.dispatch({
          changes: changedSpan(view.state.doc.toString(), next),
          annotations: [
            fixedSource.of(repair.source),
            isolateHistory.of("full"),
            Transaction.userEvent.of("input.lint"),
          ],
          scrollIntoView: true,
        });
        view.focus();
        setFeedback(
          repair.command.type === "step.pinAction"
            ? `Pinned ${repair.command.ref} to the reviewed commit.`
            : repair.command.type === "yaml.removeJobKey"
              ? `Removed the job key ${repair.command.key}.`
              : `Removed ${repair.command.need} from ${repair.command.jobId} dependencies.`,
        );
        return true;
      },
    }),
    [source, revision],
  );

  useLayoutEffect(() => {
    edit.current = onEdit;
    selectionChanged.current = onSelectionChange;
  }, [onEdit, onSelectionChange]);

  useLayoutEffect(() => {
    if (!container.current) return;
    const view = new EditorView({
      parent: container.current,
      doc: text.current,
      extensions: [
        yaml(),
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        indentOnInput(),
        bracketMatching(),
        lineNumbers(),
        lintGutter(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        history(),
        keymap.of([
          { key: "F8", run: nextDiagnostic, shift: previousDiagnostic },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        indentationMarkers({
          highlightActiveBlock: false,
          colors: {
            light: "var(--color-border-subtle)",
            dark: "var(--color-border-subtle)",
          },
        }),
        syntaxHighlighting(highlighter),
        EditorView.scrollMargins.of(() => ({ top: 28, bottom: 0 })),
        EditorView.contentAttributes.of({
          "aria-label": "Workflow YAML",
          "aria-describedby": keyboardHelpId,
          "aria-keyshortcuts": "F8 Shift+F8",
          spellcheck: "false",
        }),
        EditorState.changeFilter.of((transaction) => {
          if (!transaction.docChanged || transaction.annotation(fromWorkflow))
            return true;
          const next = rawEdit(transaction, text.current);
          if (new TextEncoder().encode(next).byteLength <= maxWorkflowBytes)
            return true;
          setFeedback(largeFileMessage);
          return false;
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) selectionChanged.current(null);
          else if (update.selectionSet) {
            let action: Transaction | undefined;
            for (const transaction of update.transactions) {
              if (transaction.selection) action = transaction;
            }
            const { doc, selection } = update.state;
            const { from, to, empty } = selection.main;
            // Diagnostic jumps and other app-driven selections carry no select user event.
            if (
              !action?.isUserEvent("select") ||
              empty ||
              selection.ranges.length !== 1 ||
              (from === 0 && to === doc.length)
            ) {
              selectionChanged.current(null);
            } else {
              const first = doc.lineAt(from);
              const lastLine = doc.line(Math.min(doc.lines, first.number + 11));
              const end = Math.min(to, from + 1600, lastLine.to);
              const last = doc.lineAt(end);
              const anchor = {
                line: first.number,
                column: from - first.from + 1,
                endLine: last.number,
                endColumn: end - last.from + 1,
              };
              const excerpt = doc.sliceString(from, end);
              selectionChanged.current(
                excerpt.trim()
                  ? {
                      text: excerpt,
                      ...anchor,
                      truncated: end < to,
                    }
                  : null,
              );
            }
          }
          if (!update.docChanged) return;
          let changed = false;
          for (const transaction of update.transactions) {
            if (
              transaction.docChanged &&
              !transaction.annotation(fromWorkflow)
            ) {
              text.current =
                transaction.annotation(fixedSource) ??
                rawEdit(transaction, text.current);
              changed = true;
            }
          }
          if (changed) {
            setFeedback(undefined);
            edit.current(text.current);
          }
        }),
      ],
    });
    editor.current = view;
    function updateScope() {
      const { state } = view;
      const line = state.doc.lineAt(
        view.lineBlockAtHeight(view.scrollDOM.scrollTop).from,
      );
      const position = line.from + (line.text.match(/^\s*/)?.[0].length ?? 0);
      const scope: { line: number; key: string }[] = [];
      for (
        let node = syntaxTree(state).resolveInner(position, 1);
        node && scope.length < 3;
        node = node.parent!
      ) {
        const key = node.firstChild;
        if (node.name !== "Pair" || key?.name !== "Key") continue;
        const parentLine = state.doc.lineAt(key.from).number;
        if (parentLine < line.number)
          scope.unshift({
            line: parentLine,
            key: state.sliceDoc(key.from, key.to) + ":",
          });
      }
      setAncestors((previous) =>
        previous.length === scope.length &&
        previous.every(
          (item, i) => item.line === scope[i].line && item.key === scope[i].key,
        )
          ? previous
          : scope,
      );
    }
    view.scrollDOM.addEventListener("scroll", updateScope, { passive: true });
    return () => {
      view.scrollDOM.removeEventListener("scroll", updateScope);
      editor.current = null;
      view.destroy();
    };
  }, [keyboardHelpId]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || text.current === source) return;
    text.current = source;
    if (chatEditRevision === revision) {
      view.dispatch({
        changes: changedSpan(
          view.state.doc.toString(),
          view.state.toText(source).toString(),
        ),
        annotations: [fromWorkflow.of(true), isolateHistory.of("full")],
      });
      setFeedback("Chat edit applied to the open YAML.");
      return;
    }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: source },
      annotations: [fromWorkflow.of(true), Transaction.addToHistory.of(false)],
    });
  }, [source, revision, chatEditRevision]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (!visible) {
      selectionChanged.current(null);
      return;
    }
    view.requestMeasure();
    const range =
      anchor &&
      anchorRange(anchor, (line) =>
        line >= 1 && line <= view.state.doc.lines
          ? view.state.doc.line(line)
          : undefined,
      );
    if (range) {
      view.dispatch({
        selection: { anchor: range.from, head: range.to },
        effects: EditorView.scrollIntoView(range.from, { y: "center" }),
      });
      view.focus();
    }
  }, [anchor, visible]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || !visible || text.current !== source) return;
    view.dispatch(
      setDiagnostics(
        view.state,
        diagnostics.map((finding) => ({
          ...findingRange(view.state.doc, finding),
          severity: finding.severity,
          message: finding.message,
          source: finding.code,
        })),
      ),
    );
  }, [visible, source, diagnostics]);

  return (
    <section className="yaml-editor" aria-label="YAML editor" hidden={!visible}>
      <header className="yaml-editor-header">
        <code>{path ?? "Workflow YAML"}</code>
      </header>
      <div className="yaml-code-frame">
        {ancestors.length > 0 && (
          <div className="yaml-sticky-scope" aria-label="YAML scope">
            {ancestors.map((item) => (
              <button
                key={item.line}
                type="button"
                onClick={() => {
                  const view = editor.current;
                  if (!view || item.line > view.state.doc.lines) return;
                  view.dispatch({
                    selection: { anchor: view.state.doc.line(item.line).from },
                    scrollIntoView: true,
                  });
                  view.focus();
                }}
              >
                <span>{item.line}</span>
                {item.key}
              </button>
            ))}
          </div>
        )}
        <div ref={container} />
        {rail.length > 0 && (
          <div className="yaml-issue-rail" aria-label="Lint overview">
            {rail.map(([position, mark]) => (
              <button
                type="button"
                key={position}
                data-severity={mark.severity}
                style={{ top: position + "%" }}
                title={mark.severity + " · Line " + mark.line}
                aria-label={
                  "Jump to " + mark.severity + " on line " + mark.line
                }
                onClick={() => jumpTo(mark.index)}
              />
            ))}
          </div>
        )}
      </div>
      <p className="yaml-editor-keyboard-help" id={keyboardHelpId}>
        Press Escape, then Tab to leave the editor.
      </p>
      {feedback && (
        <p className="edit-feedback" role="alert">
          {feedback}
        </p>
      )}
    </section>
  );
}
