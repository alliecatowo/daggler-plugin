import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import type { WorkflowDiagnostic } from "@daggler/workflow";
import { useEffect, useRef } from "react";

const yamlStyle = HighlightStyle.define([
  { tag: tags.propertyName, color: "light-dark(#1d4ed8, #93c5fd)" },
  { tag: tags.string, color: "light-dark(#166534, #86efac)" },
  {
    tag: [tags.number, tags.bool, tags.null],
    color: "light-dark(#7e22ce, #d8b4fe)",
  },
  { tag: tags.comment, color: "var(--d-text-muted)" },
]);

function offsetFor(state: EditorState, line: number, column = 1) {
  const safeLine = Math.max(1, Math.min(state.doc.lines, line));
  const info = state.doc.line(safeLine);
  const col = Math.max(1, column);
  return Math.min(info.to, info.from + col - 1);
}

export function WorkflowYamlEditor({
  source,
  diagnostics,
  readOnly,
  chatEditRevision,
  jumpTo,
  onChange,
  onSelectionContext,
}: {
  source: string;
  diagnostics: WorkflowDiagnostic[];
  readOnly: boolean;
  chatEditRevision?: number;
  jumpTo?: { line: number; column?: number; nonce: number } | null;
  onChange: (next: string) => void;
  onSelectionContext?: (context: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const diagnosticsRef = useRef(diagnostics);
  const onChangeRef = useRef(onChange);
  const onSelectionRef = useRef(onSelectionContext);
  diagnosticsRef.current = diagnostics;
  onChangeRef.current = onChange;
  onSelectionRef.current = onSelectionContext;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const view = new EditorView({
      state: EditorState.create({
        doc: source,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          history(),
          yaml(),
          syntaxHighlighting(yamlStyle),
          indentationMarkers(),
          EditorState.readOnly.of(readOnly),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.contentAttributes.of({
            "aria-label": "Workflow YAML",
            role: "textbox",
          }),
          linter((editorView): Diagnostic[] => {
            return diagnosticsRef.current.map((d) => {
              const from = offsetFor(
                editorView.state,
                d.line ?? 1,
                d.column ?? 1,
              );
              const lineEnd = editorView.state.doc.lineAt(from).to;
              const to = Math.max(from, Math.min(lineEnd, from + 12));
              return {
                from,
                to,
                severity: d.severity,
                message: `${d.code}: ${d.message}`,
              };
            });
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.selectionSet && onSelectionRef.current) {
              const sel = update.state.selection.main;
              if (!sel.empty) {
                const startLine = update.state.doc.lineAt(sel.from).number;
                const endLine = update.state.doc.lineAt(sel.to).number;
                const snippet = update.state.doc
                  .sliceString(sel.from, Math.min(sel.to, sel.from + 1200))
                  .trim();
                if (snippet) {
                  onSelectionRef.current(
                    `Selected YAML lines ${startLine}-${endLine}:\n${snippet}`,
                  );
                }
              }
            }
          }),
        ],
      }),
      parent,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly]);

  // Apply external / chat buffer revisions as undoable transactions.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== source) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: source },
      });
    }
  }, [source, chatEditRevision]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpTo) return;
    const pos = offsetFor(view.state, jumpTo.line, jumpTo.column);
    view.dispatch({
      selection: { anchor: pos },
      scrollIntoView: true,
    });
    view.focus();
  }, [jumpTo]);

  return <div ref={containerRef} className="d-yaml-editor" />;
}
