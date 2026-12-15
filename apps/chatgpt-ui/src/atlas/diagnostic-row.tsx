import type { WorkflowDiagnostic } from "@daggler/workflow";
import type { ReactNode } from "react";
import "./atlas.css";

export function DiagnosticRow({
  diagnostic,
  onSelectDiagnostic,
  children,
}: {
  diagnostic: WorkflowDiagnostic;
  onSelectDiagnostic: (diagnostic: WorkflowDiagnostic) => void;
  children?: ReactNode;
}) {
  const { line, column, severity, message, code } = diagnostic;
  const copy = (
    <>
      <span className="atlas-diagnostic-heading">
        <span className="atlas-diagnostic-severity">{severity}</span>
        <code>{code}</code>
      </span>
      <span className="atlas-diagnostic-message">{message}</span>
    </>
  );
  return (
    <li className="atlas-diagnostic" data-severity={severity}>
      {line ? (
        <button
          type="button"
          className="diagnostic-row-source"
          onClick={() => onSelectDiagnostic(diagnostic)}
        >
          {copy}
          <span className="diagnostic-source-link">
            YAML line {line}
            {column ? `, column ${column}` : ""}
          </span>
        </button>
      ) : (
        copy
      )}
      {children && <div className="atlas-diagnostic-actions">{children}</div>}
    </li>
  );
}
