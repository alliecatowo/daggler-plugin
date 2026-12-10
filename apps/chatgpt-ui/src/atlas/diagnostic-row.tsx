import type { WorkflowDiagnostic } from "@daggler/workflow";
import type { ReactNode } from "react";
import "./atlas.css";

export function DiagnosticRow({
  diagnostic,
  onSourceLine,
  children,
}: {
  diagnostic: WorkflowDiagnostic;
  onSourceLine: (line: number) => void;
  children?: ReactNode;
}) {
  const { line, column, severity, message, code } = diagnostic;
  return (
    <li className="atlas-diagnostic" data-severity={severity}>
      <div className="atlas-diagnostic-heading">
        <span className="atlas-diagnostic-severity">{severity}</span>
        <code>{code}</code>
      </div>
      <p>{message}</p>
      {(line || children) && (
        <div className="atlas-diagnostic-actions">
          {line && (
            <button
              type="button"
              className="diagnostic-source-link"
              onClick={() => onSourceLine(line)}
            >
              YAML line {line}
              {column ? `, column ${column}` : ""}
            </button>
          )}
          {children}
        </div>
      )}
    </li>
  );
}
