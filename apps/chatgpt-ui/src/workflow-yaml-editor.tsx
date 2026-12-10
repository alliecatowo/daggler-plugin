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
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { largeFileMessage, maxWorkflowBytes } from "./workflow-document";

const fromWorkflow = Annotation.define<boolean>();
const fixedSource = Annotation.define<string>();

function findingRange(doc: Text, issue: WorkflowDiagnostic) {
  const line = doc.line(Math.min(issue.line ?? 1, doc.lines));
  const from = Math.min(line.to, line.from + (issue.column ?? 1) - 1);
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
  diagnostics,
  engineStatus,
  visible,
  anchor,
  onEdit,
}: {
  source: string;
  path: string | null;
  revision: number;
  diagnostics: WorkflowDiagnostic[];
  engineStatus?: string;
  visible: boolean;
  anchor: { line: number } | null;
  onEdit: (source: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const text = useRef(source);
  const edit = useRef(onEdit);
  const [feedback, setFeedback] = useState<string>();
  const keyboardHelpId = useId();
  const [issueIndex, setIssueIndex] = useState(0);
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
      if (!marks.has(position) || item.severity === "error")
        marks.set(position, {
          index,
          severity: item.severity,
          line: item.line,
        });
    });
    return [...marks];
  }, [source, diagnostics]);
  const currentIndex = Math.min(issueIndex, diagnostics.length - 1);
  const issue = diagnostics[currentIndex];
  const repair = useMemo(
    () =>
      visible && issue?.repair
        ? previewWorkflowRepair(
            { source, path: path ?? undefined, revision },
            issue,
          )
        : undefined,
    [visible, issue, source, path, revision],
  );
  const latest = useRef({ source, revision, diagnostics });
  useLayoutEffect(() => {
    latest.current = { source, revision, diagnostics };
  }, [source, revision, diagnostics]);

  function jumpTo(index: number) {
    const view = editor.current;
    if (!view || !diagnostics[index]) return;
    setIssueIndex(index);
    const { from, to } = findingRange(view.state.doc, diagnostics[index]);
    view.dispatch({
      selection: { anchor: from, head: to },
      scrollIntoView: true,
    });
    view.focus();
  }

  function fixIssue() {
    const view = editor.current;
    if (!view || !repair) return;
    if (
      text.current !== source ||
      latest.current.source !== source ||
      latest.current.revision !== repair.revision
    ) {
      setFeedback("The YAML changed. Select the current finding to fix it.");
      return;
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
        : `Removed ${repair.command.need} from ${repair.command.jobId} dependencies.`,
    );
  }

  useLayoutEffect(() => {
    edit.current = onEdit;
  }, [onEdit]);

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
          if (
            update.selectionSet &&
            !update.docChanged &&
            latest.current.source === text.current
          ) {
            const { anchor } = update.state.selection.main;
            const index = latest.current.diagnostics.findIndex((item) => {
              const { from, to } = findingRange(update.state.doc, item);
              return from <= anchor && anchor <= to;
            });
            if (index >= 0) setIssueIndex(index);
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
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: source },
      annotations: [fromWorkflow.of(true), Transaction.addToHistory.of(false)],
    });
  }, [source]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || !visible) return;
    view.requestMeasure();
    if (anchor && anchor.line <= view.state.doc.lines) {
      view.dispatch({
        selection: { anchor: view.state.doc.line(anchor.line).from },
        scrollIntoView: true,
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
        <span>
          {diagnostics.length
            ? `${diagnostics.length} lint ${diagnostics.length === 1 ? "issue" : "issues"}`
            : engineStatus
              ? "Daggler checks clean"
              : "Lint clean"}
          {engineStatus && (
            <small className="lint-engine-status" role="status">
              {engineStatus}
            </small>
          )}
        </span>
      </header>
      {issue && (
        <div
          className="yaml-lint-issue"
          aria-label="Current lint finding"
          role="group"
          data-severity={issue.severity}
        >
          <div className="yaml-lint-copy">
            <strong>{issue.severity}</strong> <span>{issue.message}</span>
          </div>
          <div className="yaml-lint-actions">
            <button
              type="button"
              className="diagnostic-source-link"
              onClick={() => jumpTo(currentIndex)}
            >
              Line {issue.line ?? 1}
            </button>
            {repair && (
              <Button
                type="button"
                color="secondary"
                variant="outline"
                size="xs"
                key={`${revision}:${currentIndex}`}
                aria-label={
                  repair.command.type === "step.pinAction"
                    ? `Fix ${issue.code}: pin ${repair.command.ref} to the reviewed commit`
                    : `Fix ${issue.code}: remove ${repair.command.need} from ${repair.command.jobId}`
                }
                onClick={fixIssue}
              >
                Fix
              </Button>
            )}
            {diagnostics.length > 1 && (
              <Button
                type="button"
                color="secondary"
                variant="ghost"
                size="xs"
                onClick={() => jumpTo((currentIndex + 1) % diagnostics.length)}
              >
                Next issue{" "}
                <span aria-hidden="true">
                  {currentIndex + 1}/{diagnostics.length}
                </span>
              </Button>
            )}
          </div>
        </div>
      )}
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
