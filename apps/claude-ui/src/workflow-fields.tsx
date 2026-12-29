import {
  applyWorkflowEdit,
  fieldScopes,
  readFieldValues,
  resolveFieldPath,
  valueAtPath,
  workflowFields,
  type FieldSpec,
  type FieldValue,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import { useMemo, useState } from "react";
import { Badge, Button } from "./ui/primitives";
import type { WorkflowDocument } from "./workflow-document";

export function WorkflowFields({
  document,
  editable,
  onEdit,
}: {
  document: WorkflowDocument;
  editable: boolean;
  onEdit: (command: WorkflowEditCommand) => string | undefined;
}) {
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("All");
  const [selectedId, setSelectedId] = useState(workflowFields[0]!.id);
  const [jobId, setJobId] = useState<string>(
    document.inspection.jobs[0]?.id ?? "",
  );
  const [draftValue, setDraftValue] = useState("");
  const [message, setMessage] = useState<string>();

  const model = useMemo(
    () => readFieldValues(document.source),
    [document.source],
  );
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workflowFields.filter(
      (f) =>
        (scope === "All" || f.scope === scope) &&
        (!q || `${f.label} ${f.scope} ${f.path}`.toLowerCase().includes(q)),
    );
  }, [scope, search]);

  const spec: FieldSpec =
    workflowFields.find((f) => f.id === selectedId) ?? workflowFields[0]!;
  const needsJob = spec.path.startsWith("jobs.");
  const targetJob =
    document.inspection.jobs.find((j) => j.id === jobId) ??
    document.inspection.jobs[0];
  const target = {
    ...(needsJob && targetJob ? { jobId: targetJob.id } : {}),
    ...(spec.scope === "Step" ? { stepIndex: 0 } : {}),
  };
  const path = resolveFieldPath(spec, target);
  const current = valueAtPath(model, path);

  function selectField(field: FieldSpec) {
    setSelectedId(field.id);
    setMessage(undefined);
    const nextPath = resolveFieldPath(field, {
      ...(field.path.startsWith("jobs.") && targetJob
        ? { jobId: targetJob.id }
        : {}),
      ...(field.scope === "Step" ? { stepIndex: 0 } : {}),
    });
    const existing = valueAtPath(model, nextPath);
    setDraftValue(
      existing === undefined
        ? ""
        : typeof existing === "string"
          ? existing
          : JSON.stringify(existing, null, 2),
    );
  }

  function apply() {
    if (!editable) return;
    let parsed: FieldValue = draftValue;
    if (spec.type === "toggle") {
      parsed = draftValue.trim().toLowerCase() === "true";
    } else if (spec.type === "integer") {
      const n = Number(draftValue);
      if (!Number.isInteger(n) || n < 1) {
        setMessage("Enter a positive integer.");
        return;
      }
      parsed = n;
    } else if (
      spec.type === "tokens" ||
      spec.type === "typedList" ||
      spec.type === "multi" ||
      spec.type === "map" ||
      spec.type === "permissions" ||
      spec.type === "objects" ||
      spec.type === "credentials"
    ) {
      try {
        parsed = JSON.parse(draftValue) as FieldValue;
      } catch {
        setMessage("Enter valid JSON for this structured field.");
        return;
      }
    }
    const command: WorkflowEditCommand = {
      type: "field.set",
      field: spec.id,
      ...(needsJob && targetJob ? { jobId: targetJob.id } : {}),
      ...(spec.scope === "Step" ? { stepIndex: 0 } : {}),
      value: parsed,
    };
    const preview = applyWorkflowEdit(
      {
        source: document.source,
        revision: document.revision,
        path: document.path ?? "workflow.yml",
      },
      {
        expectedRevision: document.revision,
        commands: [command],
      },
    );
    if (!preview.ok) {
      setMessage(preview.message);
      return;
    }
    const err = onEdit(command);
    setMessage(err ?? "Applied to workflow.");
  }

  return (
    <section className="d-fields" aria-label="Workflow field editor">
      <aside className="d-fields-nav">
        <label className="d-field">
          Find a field
          <input
            type="search"
            value={search}
            placeholder="Name or YAML key"
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
        </label>
        <label className="d-field">
          Scope
          <select
            value={scope}
            onChange={(e) => setScope(e.currentTarget.value)}
          >
            {["All", ...fieldScopes].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <div className="d-fields-list" role="navigation" aria-label="Fields">
          {filtered.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-current={f.id === spec.id || undefined}
              onClick={() => selectField(f)}
            >
              {f.label}
              <code>{f.path}</code>
            </button>
          ))}
        </div>
      </aside>
      <div className="d-fields-body">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <div>
            <code className="d-mono" style={{ fontSize: 12 }}>
              {path.join(".")}
            </code>
            <h2 style={{ margin: "2px 0 0", fontSize: 16 }}>{spec.label}</h2>
          </div>
          <Badge tone="neutral">{spec.scope}</Badge>
        </div>
        <p style={{ margin: 0, color: "var(--d-text-muted)" }}>{spec.hint}</p>
        {needsJob && document.inspection.jobs.length > 0 && (
          <label className="d-field" style={{ maxWidth: 260 }}>
            Target job
            <select
              value={targetJob?.id ?? ""}
              onChange={(e) => setJobId(e.currentTarget.value)}
            >
              {document.inspection.jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name} ({j.id})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="d-field">
          Value
          <textarea
            rows={5}
            className="d-mono"
            value={draftValue}
            placeholder={
              current === undefined
                ? "Enter value"
                : typeof current === "string"
                  ? current
                  : JSON.stringify(current)
            }
            onChange={(e) => setDraftValue(e.currentTarget.value)}
          />
        </label>
        <div className="d-row">
          <Button variant="primary" disabled={!editable} onClick={apply}>
            Apply field
          </Button>
          {message && (
            <span role="status" style={{ fontSize: 12.5 }}>
              {message}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
