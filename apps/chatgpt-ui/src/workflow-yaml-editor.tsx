import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { Annotation, EditorState, Transaction } from "@codemirror/state";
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
import { useId, useLayoutEffect, useRef, useState } from "react";
import { largeFileMessage, maxWorkflowBytes } from "./workflow-document";

const fromWorkflow = Annotation.define<boolean>();
const highlighter = HighlightStyle.define([
  { tag: tags.propertyName, class: "yaml-key" },
  { tag: [tags.string, tags.special(tags.string)], class: "yaml-string" },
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
  visible,
  anchor,
  onEdit,
}: {
  source: string;
  path: string | null;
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
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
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
          if (!update.docChanged) return;
          let changed = false;
          for (const transaction of update.transactions) {
            if (
              transaction.docChanged &&
              !transaction.annotation(fromWorkflow)
            ) {
              text.current = rawEdit(transaction, text.current);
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
    return () => {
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

  return (
    <section className="yaml-editor" aria-label="YAML editor" hidden={!visible}>
      <header className="yaml-editor-header">
        <code>{path ?? "Workflow YAML"}</code>
        <span>YAML</span>
      </header>
      <div ref={container} />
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
