import {
  applyWorkflowEdit,
  fieldBinding,
  fieldFragment,
  fieldScopes,
  fieldValueError,
  isRegistrySecretReference,
  readFieldValues,
  resolveFieldPath,
  valueAtPath,
  workflowFields,
  workflowFieldValue,
  type FieldMap,
  type FieldScalar,
  type FieldSpec,
  type FieldTarget,
  type FieldValue,
  type WorkflowEditCommand,
} from "@daggler/workflow";
import { useEffect, useId, useMemo, useState } from "react";
import { Badge, Button } from "./ui/primitives";
import type { WorkflowDocument } from "./workflow-document";
import { renderHighlightedYaml } from "./yaml-highlight";

const permissionNames = [
  "actions",
  "artifact-metadata",
  "attestations",
  "checks",
  "code-quality",
  "contents",
  "deployments",
  "discussions",
  "id-token",
  "issues",
  "models",
  "packages",
  "pages",
  "pull-requests",
  "security-events",
  "statuses",
];

const isMapValue = (value: unknown): value is FieldMap =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parseTypedScalar(text: string): FieldScalar {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "number" ||
      typeof parsed === "boolean" ||
      typeof parsed === "string" ||
      parsed === null
    ) {
      return parsed;
    }
  } catch {
    /* Plain text stays a string. */
  }
  return text;
}

function displayScalar(value: FieldScalar) {
  if (typeof value === "string" && parseTypedScalar(value) !== value) {
    return JSON.stringify(value);
  }
  return String(value);
}

function hasLiteralPassword(spec: FieldSpec, value: unknown) {
  if (spec.type !== "credentials") return false;
  const password = valueAtPath(value, ["password"]);
  return password !== undefined && !isRegistrySecretReference(password);
}

function TypedFieldControl({
  spec,
  value,
  options,
  disabled,
  onChange,
}: {
  spec: FieldSpec;
  value: FieldValue;
  options: string[];
  disabled: boolean;
  onChange: (value: FieldValue, error?: string) => void;
}) {
  const listId = useId();
  const [tokenInput, setTokenInput] = useState("");
  const [rawObjects, setRawObjects] = useState(() =>
    JSON.stringify(value ?? [], null, 2),
  );
  const [scalarText, setScalarText] = useState(() =>
    value === null || value === undefined
      ? ""
      : typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
        ? displayScalar(value)
        : String(value),
  );
  const [mapRows, setMapRows] = useState(() =>
    isMapValue(value)
      ? Object.entries(value).map(([k, v]) => ({
          id: crypto.randomUUID(),
          key: k,
          value: displayScalar(v),
        }))
      : [],
  );

  useEffect(() => {
    if (spec.type === "scalar") {
      const formatted =
        value === null || value === undefined
          ? ""
          : typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"
            ? displayScalar(value)
            : String(value);
      setScalarText((cur) =>
        parseTypedScalar(cur) === value ? cur : formatted,
      );
    }
  }, [spec.type, value]);

  if (spec.type === "toggle") {
    return (
      <label className="d-row" style={{ cursor: "pointer" }}>
        <input
          type="checkbox"
          disabled={disabled}
          checked={value === true}
          onChange={(e) => onChange(e.currentTarget.checked)}
        />
        <span>{spec.label}</span>
      </label>
    );
  }

  if (spec.type === "marker") {
    return <code className="d-mono">{spec.path.split(".").at(-1)}:</code>;
  }

  if (spec.type === "integer") {
    return (
      <label className="d-field" style={{ maxWidth: 220 }}>
        {spec.label}
        <input
          type="number"
          min={1}
          disabled={disabled}
          value={value === null || value === undefined ? "" : String(value)}
          onChange={(e) =>
            onChange(
              e.currentTarget.value === "" ? "" : Number(e.currentTarget.value),
            )
          }
        />
      </label>
    );
  }

  if (spec.type === "credentials") {
    const map = isMapValue(value) ? value : {};
    return (
      <div className="d-card" style={{ background: "var(--d-bg-elevated)" }}>
        <label className="d-field">
          Registry username
          <input
            disabled={disabled}
            value={String(map.username ?? "")}
            onChange={(e) =>
              onChange({ ...map, username: e.currentTarget.value })
            }
          />
        </label>
        <label className="d-field">
          Password secret reference
          <input
            disabled={disabled}
            autoComplete="off"
            placeholder="${{ secrets.REGISTRY_TOKEN }}"
            value={String(map.password ?? "")}
            onChange={(e) =>
              onChange({ ...map, password: e.currentTarget.value })
            }
          />
        </label>
      </div>
    );
  }

  if (spec.type === "tokens" || spec.type === "typedList") {
    const items = Array.isArray(value) ? value : [];
    const addToken = () => {
      const trimmed = tokenInput.trim();
      if (!trimmed || disabled) return;
      const nextItem =
        spec.type === "typedList" ? parseTypedScalar(trimmed) : trimmed;
      if (items.some((x) => x === nextItem)) return;
      onChange([...(items as FieldScalar[]), nextItem]);
      setTokenInput("");
    };
    return (
      <div className="d-field">
        <span>{spec.label}</span>
        {items.length > 0 && (
          <div className="d-row">
            {items.map((item, idx) => {
              const label =
                spec.type === "typedList"
                  ? displayScalar(item as FieldScalar)
                  : String(item);
              return (
                <span key={`${label}-${idx}`} className="d-chip">
                  {label}
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Remove ${label}`}
                    onClick={() =>
                      onChange(
                        (items as FieldScalar[]).filter((_, i) => i !== idx),
                      )
                    }
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <div className="d-row">
          <input
            style={{ maxWidth: 260 }}
            disabled={disabled}
            aria-label={`Add value for ${spec.label}`}
            value={tokenInput}
            placeholder="Add item…"
            onChange={(e) => setTokenInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addToken();
              }
            }}
          />
          <Button
            variant="outline"
            disabled={disabled || !tokenInput.trim()}
            onClick={addToken}
          >
            Add
          </Button>
        </div>
      </div>
    );
  }

  if (spec.type === "multi") {
    const selected = Array.isArray(value) ? value : [];
    const all = Array.from(new Set([...options, ...selected.map(String)]));
    return (
      <div className="d-row" role="group" aria-label={spec.label}>
        {all.map((opt) => {
          const active = selected.some((x) => x === opt);
          return (
            <Button
              key={opt}
              variant={active ? "soft" : "outline"}
              disabled={disabled}
              aria-pressed={active}
              onClick={() =>
                onChange(
                  active
                    ? (selected.filter((x) => x !== opt) as FieldScalar[])
                    : ([...selected, opt] as FieldScalar[]),
                )
              }
            >
              {opt}
            </Button>
          );
        })}
        {!all.length && (
          <span style={{ color: "var(--d-text-muted)", fontSize: 12.5 }}>
            No options available.
          </span>
        )}
      </div>
    );
  }

  if (spec.type === "map" || spec.type === "permissions") {
    const isPerm = spec.type === "permissions";
    const pushRows = (next: typeof mapRows) => {
      setMapRows(next);
      const keys = next.map((r) => r.key.trim());
      const err =
        keys.some((k) => !k) || new Set(keys).size !== keys.length
          ? "Give each row a unique name."
          : undefined;
      onChange(
        Object.fromEntries(
          next.map((r) => [
            r.key.trim(),
            isPerm ? r.value : parseTypedScalar(r.value),
          ]),
        ),
        err,
      );
    };
    return (
      <div style={{ display: "grid", gap: 6 }}>
        {mapRows.map((row, i) => (
          <div key={row.id} className="d-row">
            {isPerm ? (
              <select
                aria-label={`Scope ${i + 1}`}
                disabled={disabled}
                value={row.key}
                onChange={(e) =>
                  pushRows(
                    mapRows.map((r) =>
                      r.id === row.id
                        ? { ...r, key: e.currentTarget.value, value: "none" }
                        : r,
                    ),
                  )
                }
              >
                {Array.from(new Set([row.key, ...permissionNames])).map(
                  (name) => (
                    <option
                      key={name}
                      value={name}
                      disabled={mapRows.some(
                        (r) => r.id !== row.id && r.key === name,
                      )}
                    >
                      {name}
                    </option>
                  ),
                )}
              </select>
            ) : (
              <input
                style={{ width: 160 }}
                aria-label={`Key ${i + 1}`}
                placeholder="Name"
                disabled={disabled}
                value={row.key}
                onChange={(e) =>
                  pushRows(
                    mapRows.map((r) =>
                      r.id === row.id
                        ? { ...r, key: e.currentTarget.value }
                        : r,
                    ),
                  )
                }
              />
            )}
            {isPerm ? (
              <select
                aria-label={`Access for ${row.key}`}
                disabled={disabled}
                value={row.value}
                onChange={(e) =>
                  pushRows(
                    mapRows.map((r) =>
                      r.id === row.id
                        ? { ...r, value: e.currentTarget.value }
                        : r,
                    ),
                  )
                }
              >
                {(row.key === "id-token"
                  ? ["none", "write"]
                  : row.key === "models"
                    ? ["none", "read"]
                    : ["none", "read", "write"]
                ).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            ) : (
              <input
                style={{ width: 180 }}
                aria-label={`Value for ${row.key || "new key"}`}
                placeholder="Value"
                disabled={disabled}
                value={row.value}
                onChange={(e) =>
                  pushRows(
                    mapRows.map((r) =>
                      r.id === row.id
                        ? { ...r, value: e.currentTarget.value }
                        : r,
                    ),
                  )
                }
              />
            )}
            <Button
              variant="ghost"
              disabled={disabled}
              aria-label={`Remove ${row.key || "row"}`}
              onClick={() => pushRows(mapRows.filter((r) => r.id !== row.id))}
            >
              ×
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="outline"
            disabled={
              disabled || (isPerm && mapRows.length >= permissionNames.length)
            }
            onClick={() =>
              pushRows([
                ...mapRows,
                {
                  id: crypto.randomUUID(),
                  key: isPerm
                    ? (permissionNames.find(
                        (n) => !mapRows.some((r) => r.key === n),
                      ) ?? "")
                    : "",
                  value: isPerm ? "none" : "",
                },
              ])
            }
          >
            + {isPerm ? "Add scope" : "Add row"}
          </Button>
        </div>
      </div>
    );
  }

  if (spec.type === "choice" || spec.type === "suggest") {
    return (
      <label className="d-field" style={{ maxWidth: 280 }}>
        {spec.label}
        {spec.type === "suggest" ? (
          <>
            <input
              list={listId}
              disabled={disabled}
              value={String(value ?? "")}
              onChange={(e) => onChange(e.currentTarget.value)}
            />
            <datalist id={listId}>
              {spec.options.map((opt) => (
                <option key={opt} value={opt} />
              ))}
            </datalist>
          </>
        ) : (
          <select
            disabled={disabled}
            value={String(value ?? "")}
            onChange={(e) => onChange(e.currentTarget.value)}
          >
            {!spec.options.includes(String(value ?? "")) && (
              <option value={String(value ?? "")}>
                {String(value ?? "") || "Choose a value"}
              </option>
            )}
            {spec.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        )}
      </label>
    );
  }

  if (spec.type === "script" || spec.type === "objects") {
    return (
      <label className="d-field">
        {spec.label}
        <textarea
          rows={5}
          className="d-mono"
          disabled={disabled}
          value={spec.type === "objects" ? rawObjects : String(value ?? "")}
          onChange={(e) => {
            const next = e.currentTarget.value;
            if (spec.type !== "objects") {
              onChange(next);
              return;
            }
            setRawObjects(next);
            try {
              onChange(workflowFieldValue.parse(JSON.parse(next)));
            } catch {
              onChange(value, "Enter a valid JSON list.");
            }
          }}
        />
      </label>
    );
  }

  return (
    <label className="d-field" style={{ maxWidth: 320 }}>
      {spec.label}
      <input
        disabled={disabled}
        value={spec.type === "scalar" ? scalarText : String(value ?? "")}
        onChange={(e) => {
          const next = e.currentTarget.value;
          if (spec.type === "scalar") {
            setScalarText(next);
            onChange(parseTypedScalar(next));
            return;
          }
          onChange(next);
        }}
      />
    </label>
  );
}

export function WorkflowFields({
  document,
  editable,
  onEdit,
}: {
  document: WorkflowDocument;
  editable: boolean;
  onEdit: (command: WorkflowEditCommand) => Promise<string | undefined>;
}) {
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("All");
  const [selectedId, setSelectedId] = useState(workflowFields[0]!.id);
  const [jobId, setJobId] = useState(document.inspection.jobs[0]?.id ?? "");
  const [stepIndex, setStepIndex] = useState(0);
  const [binding, setBinding] = useState<string>();
  const [draftState, setDraftState] = useState<{
    key: string;
    value: FieldValue;
    error?: string;
    dirty: boolean;
  }>();
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);

  const model = useMemo(
    () => readFieldValues(document.source),
    [document.source],
  );
  const spec: FieldSpec =
    workflowFields.find((f) => f.id === selectedId) ?? workflowFields[0]!;
  const needsJob = spec.path.startsWith("jobs.");
  const targetJob =
    document.inspection.jobs.find((j) => j.id === jobId) ??
    document.inspection.jobs[0];
  const safeStepIndex = Math.min(
    stepIndex,
    Math.max(0, (targetJob?.steps.length ?? 0) - 1),
  );
  const defaultBinding = fieldBinding(spec);
  const selectedBinding = binding ?? defaultBinding;
  const target: FieldTarget = {
    ...(needsJob && targetJob ? { jobId: targetJob.id } : {}),
    ...(spec.scope === "Step" ? { stepIndex: safeStepIndex } : {}),
    ...(selectedBinding !== undefined ? { binding: selectedBinding } : {}),
  };
  const path = resolveFieldPath(spec, target);
  const existing = valueAtPath(model, path);
  const draftKey = JSON.stringify([spec.id, target]);

  const value =
    draftState?.key === draftKey && draftState.dirty
      ? draftState.value
      : ((existing ?? spec.value) as FieldValue);

  const validationError =
    draftState?.key === draftKey && draftState.error
      ? draftState.error
      : fieldValueError(spec, value);

  const command: WorkflowEditCommand = {
    type: "field.set",
    field: spec.id,
    ...(target.jobId ? { jobId: target.jobId } : {}),
    ...(target.stepIndex !== undefined ? { stepIndex: target.stepIndex } : {}),
    ...(target.binding !== undefined ? { binding: target.binding } : {}),
    value,
  };

  const preview = useMemo(
    () =>
      applyWorkflowEdit(
        {
          source: document.source,
          revision: document.revision,
          path: document.path ?? "workflow.yml",
        },
        {
          expectedRevision: document.revision,
          commands: [command],
        },
      ),
    [document.source, document.revision, document.path, command],
  );

  const hideSecretPreview = hasLiteralPassword(spec, value);
  const otherJobs = document.inspection.jobs
    .map((j) => j.id)
    .filter((id) => id !== targetJob?.id);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workflowFields.filter(
      (f) =>
        (scope === "All" || f.scope === scope) &&
        (!q || `${f.label} ${f.scope} ${f.path}`.toLowerCase().includes(q)),
    );
  }, [scope, search]);

  async function apply() {
    if (!editable || pending || validationError || !preview.ok) return;
    setPending(true);
    setMessage(undefined);
    try {
      const err = await onEdit(command);
      if (err) {
        setMessage(err);
      } else {
        setDraftState(undefined);
        setMessage("Applied to workflow.");
      }
    } finally {
      setPending(false);
    }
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
            onChange={(e) => {
              const next = e.currentTarget.value;
              setSearch(next);
              if (
                next.trim() &&
                !workflowFields.some(
                  (f) =>
                    (scope === "All" || f.scope === scope) &&
                    `${f.label} ${f.scope} ${f.path}`
                      .toLowerCase()
                      .includes(next.trim().toLowerCase()),
                )
              ) {
                setScope("All");
              }
            }}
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
              onClick={() => {
                setSelectedId(f.id);
                setBinding(undefined);
                setDraftState(undefined);
                setMessage(undefined);
              }}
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

        <div className="d-row">
          {needsJob && document.inspection.jobs.length > 0 && (
            <label className="d-field" style={{ minWidth: 180 }}>
              Target job
              <select
                value={targetJob?.id ?? ""}
                onChange={(e) => {
                  setJobId(e.currentTarget.value);
                  setStepIndex(0);
                  setDraftState(undefined);
                }}
              >
                {document.inspection.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.id})
                  </option>
                ))}
              </select>
            </label>
          )}
          {spec.scope === "Step" && targetJob && targetJob.steps.length > 0 && (
            <label className="d-field" style={{ minWidth: 180 }}>
              Target step
              <select
                value={safeStepIndex}
                onChange={(e) => {
                  setStepIndex(Number(e.currentTarget.value));
                  setDraftState(undefined);
                }}
              >
                {targetJob.steps.map((s, i) => (
                  <option key={i} value={i}>
                    {i + 1}. {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {defaultBinding && (
            <label className="d-field" style={{ minWidth: 160 }}>
              Binding key
              <input
                value={selectedBinding ?? ""}
                onChange={(e) => {
                  setBinding(e.currentTarget.value);
                  setDraftState(undefined);
                }}
              />
            </label>
          )}
        </div>

        <TypedFieldControl
          key={draftKey}
          spec={spec}
          value={value}
          options={spec.path.endsWith(".needs") ? otherJobs : spec.options}
          disabled={!editable || pending}
          onChange={(nextValue, error) => {
            setDraftState({
              key: draftKey,
              value: nextValue,
              error,
              dirty: true,
            });
            setMessage(undefined);
          }}
        />

        {!hideSecretPreview && (
          <pre
            className="d-source"
            aria-label="YAML fragment"
            style={{
              border: "1px solid var(--d-border-subtle)",
              borderRadius: "var(--d-radius-sm)",
            }}
          >
            <code>{renderHighlightedYaml(fieldFragment(path, value))}</code>
          </pre>
        )}

        {!hideSecretPreview && preview.ok && preview.changed && (
          <details>
            <summary style={{ cursor: "pointer", fontSize: 12.5 }}>
              Review diff
            </summary>
            <pre className="d-source" style={{ marginTop: 6 }}>
              {preview.diff}
            </pre>
          </details>
        )}

        {(validationError || (!preview.ok && preview.message)) && (
          <p role="alert" style={{ margin: 0, color: "var(--d-danger)" }}>
            {validationError ?? (!preview.ok ? preview.message : "")}
          </p>
        )}

        <div className="d-row">
          <Button
            variant="primary"
            disabled={
              !editable ||
              pending ||
              Boolean(validationError) ||
              !preview.ok ||
              !preview.changed
            }
            onClick={() => void apply()}
          >
            {existing === undefined ? "Add field" : "Apply change"}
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
