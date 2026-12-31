import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { InfoCircle } from "@openai/apps-sdk-ui/components/Icon";
import { Tooltip } from "@openai/apps-sdk-ui/components/Tooltip";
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
import {
  FieldPanel,
  PresetField,
  TokenField,
  YamlFragment,
} from "./atlas/fields";
import type { WorkflowDocument } from "./workflow-document";
import "./workflow-fields.css";

type Props = {
  document: WorkflowDocument;
  jobId: string | null;
  onJob: (id: string) => void;
  onEdit?: (command: WorkflowEditCommand) => Promise<string | undefined>;
  onSource: () => void;
};

const firstField = workflowFields.find((f) => f.scope === "Matrix")!;
const ownsJob = (spec: FieldSpec) => spec.path.startsWith("jobs.");
const isNodeVersionKey = (key: string) =>
  key === "node" || key === "node-version";

function fieldLabel(spec: FieldSpec, matrixKey?: string) {
  if (spec.scope !== "Matrix" || spec.type !== "typedList" || !matrixKey)
    return spec.label;
  return isNodeVersionKey(matrixKey)
    ? "Node versions"
    : `Values for ${matrixKey}`;
}

const isMapValue = (value: unknown): value is FieldMap =>
  value !== null && typeof value === "object" && !Array.isArray(value);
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
function typed(text: string): FieldScalar {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "number" ||
      typeof parsed === "boolean" ||
      typeof parsed === "string" ||
      parsed === null
    )
      return parsed;
  } catch {
    /* Plain text is a string value. */
  }
  return text;
}
function displayScalar(value: FieldScalar) {
  if (typeof value === "string" && typed(value) !== value)
    return JSON.stringify(value);
  return String(value);
}

function registryPasswordIsLiteral(value: unknown) {
  return value !== undefined && !isRegistrySecretReference(value);
}

function fieldRegistryPassword(spec: FieldSpec, value: unknown) {
  if (spec.type === "credentials") return valueAtPath(value, ["password"]);
  if (spec.path.endsWith(".credentials.password")) return value;
}

function hasLiteralRegistryPassword(model: Record<string, unknown>) {
  const jobs = model.jobs;
  if (!isMapValue(jobs)) return false;
  return Object.values(jobs).some((job) => {
    const services = valueAtPath(job, ["services"]);
    const containers = [
      valueAtPath(job, ["container"]),
      ...(isMapValue(services) ? Object.values(services) : []),
    ];
    return containers.some((container) =>
      registryPasswordIsLiteral(
        valueAtPath(container, ["credentials", "password"]),
      ),
    );
  });
}

function editableFormValue(spec: FieldSpec, value: FieldValue): FieldValue {
  if (spec.type === "credentials" && isMapValue(value))
    return { username: value.username ?? "", password: value.password ?? "" };
  if (
    typeof value === "string" &&
    (spec.path === "on" || spec.path.endsWith(".needs"))
  )
    return [value];
  return value;
}

function existingFieldIssue(spec: FieldSpec, existing: unknown) {
  if (existing === undefined) return;
  if (registryPasswordIsLiteral(fieldRegistryPassword(spec, existing)))
    return "Replace the registry password with a GitHub secret reference in YAML.";
  if (spec.type === "credentials") {
    if (
      isMapValue(existing) &&
      Object.entries(existing).every(
        ([key, value]) =>
          ["username", "password"].includes(key) && typeof value === "string",
      )
    )
      return;
    return "Edit this YAML value in the source editor.";
  }
  const parsed = workflowFieldValue.safeParse(existing);
  if (
    !parsed.success ||
    fieldValueError(spec, editableFormValue(spec, parsed.data))
  )
    return "Edit this YAML value in the source editor.";
}

function MapControl({
  spec,
  value,
  change,
}: {
  spec: FieldSpec;
  value: FieldMap;
  change: (value: FieldValue, error?: string) => void;
}) {
  const [rows, setRows] = useState(() =>
    Object.entries(value).map(([key, v]) => ({
      id: crypto.randomUUID(),
      key,
      value: displayScalar(v),
    })),
  );
  const permissions = spec.type === "permissions";
  function update(next: typeof rows) {
    setRows(next);
    const keys = next.map((r) => r.key.trim());
    const error =
      keys.some((k) => !k) || new Set(keys).size !== keys.length
        ? "Give each row a unique name."
        : undefined;
    change(
      Object.fromEntries(
        next.map((r) => [r.key.trim(), permissions ? r.value : typed(r.value)]),
      ),
      error,
    );
  }
  function replace(id: string, partial: Partial<(typeof rows)[number]>) {
    update(rows.map((r) => (r.id === id ? { ...r, ...partial } : r)));
  }
  return (
    <div className="field-map-control">
      {rows.map((row, i) => (
        <div className="field-map-row" key={row.id}>
          {permissions ? (
            <select
              aria-label={"Scope " + (i + 1)}
              value={row.key}
              onChange={(e) =>
                replace(row.id, { key: e.currentTarget.value, value: "none" })
              }
            >
              {Array.from(new Set([row.key, ...permissionNames])).map(
                (name) => (
                  <option
                    key={name}
                    disabled={rows.some(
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
              aria-label={"Key " + (i + 1)}
              placeholder="Name"
              value={row.key}
              onChange={(e) => replace(row.id, { key: e.currentTarget.value })}
            />
          )}
          {permissions ? (
            <select
              aria-label={"Access for " + row.key}
              value={row.value}
              onChange={(e) =>
                replace(row.id, { value: e.currentTarget.value })
              }
            >
              {(row.key === "id-token"
                ? ["none", "write"]
                : row.key === "models"
                  ? ["none", "read"]
                  : ["none", "read", "write"]
              ).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          ) : (
            <input
              aria-label={"Value for " + (row.key || "new key")}
              placeholder="Value"
              value={row.value}
              onChange={(e) =>
                replace(row.id, { value: e.currentTarget.value })
              }
            />
          )}
          <button
            type="button"
            aria-label={"Remove " + (row.key || "row")}
            onClick={() => update(rows.filter((r) => r.id !== row.id))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="field-add-row"
        disabled={permissions && rows.length >= permissionNames.length}
        onClick={() =>
          update([
            ...rows,
            {
              id: crypto.randomUUID(),
              key: permissions
                ? (permissionNames.find(
                    (n) => !rows.some((r) => r.key === n),
                  ) ?? "")
                : "",
              value: permissions ? "none" : "",
            },
          ])
        }
      >
        + {permissions ? "Add scope" : "Add row"}
      </button>
    </div>
  );
}

function FieldControl({
  spec,
  value,
  change,
  options,
  matrixKey,
}: {
  spec: FieldSpec;
  value: FieldValue;
  change: (v: FieldValue, error?: string) => void;
  options: string[];
  matrixKey?: string;
}) {
  const [raw, setRaw] = useState(() => JSON.stringify(value, null, 2));
  const [scalarText, setScalarText] = useState(() =>
    value === null
      ? ""
      : typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
        ? displayScalar(value)
        : String(value),
  );
  // Keep scalar draft text intact while the user types partial JSON literals (e.g. quotes or digits).
  const isScalar = spec.type === "scalar";
  useEffect(() => {
    if (!isScalar) return;
    const formatted =
      value === null
        ? ""
        : typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
          ? displayScalar(value)
          : String(value);
    setScalarText((current) =>
      typed(current) === value ? current : formatted,
    );
  }, [isScalar, value]);
  const selected = Array.isArray(value) ? value : [];
  switch (spec.type) {
    case "toggle":
      return (
        <label className="field-toggle">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(e) => change(e.currentTarget.checked)}
          />
          {spec.label}
        </label>
      );
    case "marker":
      return <code>{spec.path.split(".").at(-1)}:</code>;
    case "credentials": {
      const values = isMapValue(value) ? value : {};
      return (
        <>
          <label className="atlas-field-control">
            <span>Registry username</span>
            <input
              value={String(values.username ?? "")}
              onChange={(event) =>
                change({ ...values, username: event.currentTarget.value })
              }
            />
          </label>
          <label className="atlas-field-control">
            <span>Password secret reference</span>
            <input
              value={String(values.password ?? "")}
              autoComplete="off"
              onChange={(event) =>
                change({ ...values, password: event.currentTarget.value })
              }
            />
          </label>
        </>
      );
    }
    case "map":
    case "permissions":
      return (
        <MapControl
          spec={spec}
          value={isMapValue(value) ? value : {}}
          change={change}
        />
      );
    case "tokens":
    case "typedList":
      return (
        <TokenField
          label={fieldLabel(spec, matrixKey)}
          inputLabel={
            matrixKey
              ? isNodeVersionKey(matrixKey)
                ? "Add Node version"
                : `Add value for ${matrixKey}`
              : spec.scope === "Matrix"
                ? "Add operating system"
                : undefined
          }
          values={selected.map((v) =>
            spec.type === "typedList"
              ? displayScalar(v as FieldScalar)
              : String(v),
          )}
          onChange={(v) => change(spec.type === "typedList" ? v.map(typed) : v)}
        />
      );
    case "multi":
      return (
        <div className="field-choice-set">
          {Array.from(new Set([...options, ...selected.map(String)])).map(
            (v) => (
              <button
                key={v}
                type="button"
                aria-pressed={selected.some((x) => x === v)}
                onClick={() =>
                  change(
                    selected.some((x) => x === v)
                      ? (selected.filter((x) => x !== v) as FieldScalar[])
                      : ([...selected, v] as FieldScalar[]),
                  )
                }
              >
                {v}
              </button>
            ),
          )}
          {!options.length && !selected.length && (
            <p>This job has no other jobs to depend on.</p>
          )}
        </div>
      );
    case "suggest":
    case "choice":
      return (
        <PresetField
          label={spec.label}
          value={String(value ?? "")}
          presets={spec.options}
          allowCustom={spec.type === "suggest"}
          onChange={(v) => change(v)}
        />
      );
    case "script":
    case "objects":
      return (
        <label className="atlas-field-control">
          <span>{spec.label}</span>
          <textarea
            rows={4}
            value={spec.type === "objects" ? raw : String(value ?? "")}
            onChange={(e) => {
              const next = e.currentTarget.value;
              if (spec.type !== "objects") return change(next);
              setRaw(next);
              try {
                const nextValue = workflowFieldValue.parse(JSON.parse(next));
                change(nextValue);
              } catch {
                change(
                  value,
                  spec.scope === "Matrix"
                    ? 'Enter combinations as a JSON list, such as [{"node": 24}].'
                    : "Enter the steps as a JSON list of objects.",
                );
              }
            }}
          />
        </label>
      );
    default:
      return (
        <label className="atlas-field-control">
          <span>{spec.label}</span>
          <input
            type={spec.type === "integer" ? "number" : "text"}
            min={spec.type === "integer" ? 1 : undefined}
            spellCheck={
              spec.type === "expression" || spec.type === "reference"
                ? false
                : undefined
            }
            value={
              spec.type === "scalar"
                ? scalarText
                : value === null
                  ? ""
                  : String(value)
            }
            onChange={(e) => {
              const next = e.currentTarget.value;
              if (spec.type === "scalar") {
                setScalarText(next);
                change(typed(next));
                return;
              }
              change(
                spec.type === "integer" && next !== "" ? Number(next) : next,
              );
            }}
          />
        </label>
      );
  }
}

function FieldDraft({
  spec,
  target,
  model,
  document,
  onEdit,
  onSource,
  onMatrixPreview,
}: {
  spec: FieldSpec;
  target: FieldTarget;
  model: Record<string, unknown>;
  document: WorkflowDocument;
  onEdit: Props["onEdit"];
  onSource: () => void;
  onMatrixPreview: (matrix?: string[]) => void;
}) {
  const path = resolveFieldPath(spec, target);
  const existing = valueAtPath(model, path);
  const initial = workflowFieldValue.safeParse(existing);
  const existingIssue = existingFieldIssue(spec, existing);
  const initialValue =
    initial.success && !existingIssue ? initial.data : spec.value;
  const [value, setValue] = useState<FieldValue>(() =>
    editableFormValue(spec, initialValue),
  );
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [atRevision, setAtRevision] = useState(document.revision);
  const [dirty, setDirty] = useState(false);
  const [receipt, setReceipt] = useState<string>();
  // An external revision must not silently rebase a pending form. After a successful local edit
  // the changed source becomes the next baseline and the inspector stays on the same field.
  useEffect(() => {
    if (!dirty && !pending && atRevision !== document.revision) {
      setAtRevision(document.revision);
      setValue(editableFormValue(spec, initialValue));
    }
  }, [dirty, pending, atRevision, document.revision, initialValue, spec]);
  const stale = dirty && atRevision !== document.revision;
  const command: WorkflowEditCommand = {
    type: "field.set",
    field: spec.id,
    ...target,
    value,
  };
  const passwordInput = fieldRegistryPassword(spec, value);
  const literalInput =
    passwordInput !== "" && registryPasswordIsLiteral(passwordInput);
  const otherCredential = spec.path.endsWith(".credentials.username")
    ? "password"
    : spec.path.endsWith(".credentials.password")
      ? "username"
      : undefined;
  const needsCredentialPair =
    otherCredential !== undefined &&
    !valueAtPath(model, [...path.slice(0, -1), otherCredential]);
  const preview = useMemo(
    () =>
      existingIssue || literalInput || needsCredentialPair
        ? undefined
        : applyWorkflowEdit(
            {
              source: document.source,
              revision: document.revision,
              path: document.path ?? undefined,
            },
            {
              expectedRevision: document.revision,
              commands: [
                { type: "field.set", field: spec.id, ...target, value },
              ],
            },
          ),
    [
      document.source,
      document.revision,
      document.path,
      spec.id,
      target.jobId,
      target.stepIndex,
      target.binding,
      value,
      existingIssue,
      literalInput,
      needsCredentialPair,
    ],
  );
  const issue =
    existingIssue ||
    (literalInput &&
      "Use a GitHub secret reference for the registry password.") ||
    (needsCredentialPair &&
      "Use Registry credentials to set both fields together.") ||
    error ||
    (stale
      ? "The workflow changed while this field was open."
      : preview?.ok === false
        ? preview.message
        : undefined);
  const pathText = path
    .map((s, i) => (typeof s === "number" ? "[" + s + "]" : (i ? "." : "") + s))
    .join("");
  const otherJobs = document.inspection.jobs
    .map((j) => j.id)
    .filter((id) => id !== target.jobId);
  async function apply() {
    if (!onEdit || issue || !preview?.ok || !preview.changed || pending) return;
    setPending(true);
    try {
      const failure = await onEdit(command);
      if (failure) setError(failure);
      else {
        setDirty(false);
        setReceipt("Applied to the workflow.");
      }
    } finally {
      setPending(false);
    }
  }
  const matrixList =
    spec.scope === "Matrix" &&
    (spec.type === "typedList" || spec.type === "tokens");
  const matrixKey = matrixList ? target.binding : undefined;
  const matrixHelpId = useId();
  const showMatrixHelp = matrixList && onEdit;
  const matrixPreview = useMemo(
    () =>
      !existingIssue && matrixList && Array.isArray(value)
        ? value.map((v) => displayScalar(v as FieldScalar))
        : undefined,
    [existingIssue, matrixList, value],
  );
  useEffect(() => {
    onMatrixPreview(matrixPreview);
  }, [matrixPreview, onMatrixPreview]);
  const hidesDiff = useMemo(() => hasLiteralRegistryPassword(model), [model]);
  return (
    <>
      <FieldPanel
        path={pathText}
        title={fieldLabel(spec, matrixKey)}
        hint={
          matrixList
            ? "GitHub runs this job once for each resulting combination of matrix values."
            : spec.hint
        }
        actions={
          <>
            {onEdit && !existingIssue && (
              <Button
                size="sm"
                color="primary"
                disabled={
                  pending || !!issue || !preview?.ok || !preview.changed
                }
                onClick={() => void apply()}
              >
                {existing === undefined ? "Add field" : "Apply change"}
              </Button>
            )}
            {stale && (
              <button
                type="button"
                onClick={() => {
                  setDirty(false);
                  setError(undefined);
                  setReceipt(undefined);
                }}
              >
                Reload field
              </button>
            )}
            <button type="button" onClick={onSource}>
              Open YAML
            </button>
          </>
        }
      >
        {!existingIssue && (
          <fieldset
            disabled={!onEdit || pending}
            className="field-input-set"
            aria-describedby={showMatrixHelp ? matrixHelpId : undefined}
          >
            <FieldControl
              key={atRevision}
              spec={spec}
              value={value}
              matrixKey={matrixKey}
              options={spec.path.endsWith(".needs") ? otherJobs : spec.options}
              change={(v, err) => {
                setDirty(true);
                setValue(v);
                setError(err);
                setReceipt(undefined);
              }}
            />
            {showMatrixHelp && (
              <p id={matrixHelpId} className="field-input-hint">
                Press Enter or select Add to include a value. Use × beside a
                value to remove it.
              </p>
            )}
          </fieldset>
        )}
        {!existingIssue && !literalInput && !needsCredentialPair && (
          <YamlFragment source={fieldFragment(path, value)} />
        )}
        {issue && (
          <p className="field-issue" role="status">
            {issue}
          </p>
        )}
        {receipt && !issue && <p role="status">{receipt}</p>}
        {!hidesDiff && preview?.ok && preview.changed && (
          <details className="field-diff">
            <summary>Review diff</summary>
            <pre>{preview.diff}</pre>
          </details>
        )}
      </FieldPanel>
    </>
  );
}

export function WorkflowFields({
  document,
  jobId,
  onJob,
  onEdit,
  onSource,
}: Props) {
  const [fieldId, setFieldId] = useState(firstField.id);
  const [scope, setScope] = useState(firstField.scope);
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState(0);
  const [binding, setBinding] = useState<string>();
  const [matrixPreview, setMatrixPreview] = useState<string[] | undefined>();
  const bindingId = useId();
  const spec = workflowFields.find((f) => f.id === fieldId)!;
  const defaultBinding = fieldBinding(spec);
  const selectedBinding = binding ?? defaultBinding;
  const model = useMemo(
    () => readFieldValues(document.source),
    [document.source],
  );
  const jobs = document.inspection.jobs;
  const eligible = jobs.filter(
    (j) =>
      spec.scope !== "Workflow call" ||
      valueAtPath(model, ["jobs", j.id, "uses"]) !== undefined,
  );
  const job =
    eligible.find((j) => j.id === jobId) ??
    eligible.find((j) => j.id === "test") ??
    eligible[0];
  useEffect(() => {
    if (ownsJob(spec) && job && job.id !== jobId) onJob(job.id);
  }, [spec, job, jobId, onJob]);
  const stepIndex = Math.min(index, Math.max(0, (job?.steps.length ?? 0) - 1));
  const target: FieldTarget = {
    ...(ownsJob(spec) && job && { jobId: job.id }),
    ...(spec.scope === "Step" && { stepIndex }),
    ...(selectedBinding !== undefined && { binding: selectedBinding }),
  };
  const match = (f: FieldSpec, group: string, term: string) =>
    (group === "All" || f.scope === group) &&
    [f.label, f.scope, f.path]
      .join(" ")
      .toLowerCase()
      .includes(term.trim().toLowerCase());
  const results = workflowFields.filter((f) => match(f, scope, search));
  function choose(f: FieldSpec) {
    setFieldId(f.id);
    setBinding(undefined);
  }
  function filter(group: string, term: string) {
    setScope(group);
    setSearch(term);
    if (!match(spec, group, term)) {
      const first = workflowFields.find((f) => match(f, group, term));
      if (first) choose(first);
    }
  }
  const invalidBinding =
    selectedBinding !== undefined &&
    !/^[A-Za-z_][A-Za-z0-9_-]{0,99}$/.test(selectedBinding);
  const targetValid =
    (!ownsJob(spec) || !!job) &&
    (spec.scope !== "Step" || !!job?.steps.length) &&
    !invalidBinding;
  function renderPlacement(matrix?: string[]) {
    return (
      <>
        <div className="field-location" aria-label="Field placement">
          <div className="location-node">
            <strong>
              {document.inspection.name ?? document.path ?? "Workflow"}
            </strong>
          </div>
          {ownsJob(spec) && job && (
            <>
              <i />
              <div className="location-node active">
                <select
                  aria-label="Target job"
                  value={job.id}
                  onChange={(e) => {
                    onJob(e.currentTarget.value);
                    setIndex(0);
                  }}
                >
                  {eligible.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name}
                    </option>
                  ))}
                </select>
                {matrix?.length ? (
                  <ul
                    className="matrix-preview"
                    aria-label="Proposed matrix values"
                  >
                    {matrix.slice(0, 6).map((value, i) => (
                      <li key={i} title={value}>
                        {value}
                      </li>
                    ))}
                    {matrix.length > 6 && <li>+{matrix.length - 6}</li>}
                  </ul>
                ) : null}
              </div>
            </>
          )}
          {spec.scope === "Step" && !!job?.steps.length && (
            <>
              <i />
              <label className="location-node">
                <select
                  aria-label="Target step"
                  value={stepIndex}
                  onChange={(e) => setIndex(Number(e.currentTarget.value))}
                >
                  {job.steps.map((s, i) => (
                    <option key={i} value={i}>
                      {i + 1}. {s.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
        {defaultBinding && (
          <div className="field-binding">
            <label htmlFor={bindingId}>
              {spec.scope === "Services"
                ? "Service"
                : spec.scope === "Matrix"
                  ? "Matrix key"
                  : "Binding name"}
            </label>
            <input
              id={bindingId}
              value={selectedBinding}
              aria-invalid={invalidBinding || undefined}
              onChange={(e) => setBinding(e.currentTarget.value)}
            />
            {spec.scope === "Matrix" && (
              <Tooltip
                compact
                content="Use the key to reference these values in expressions such as matrix.node."
              >
                <Button
                  type="button"
                  aria-label="About the matrix key"
                  color="secondary"
                  variant="ghost"
                  size="sm"
                  uniform
                >
                  <InfoCircle aria-hidden="true" />
                </Button>
              </Tooltip>
            )}
          </div>
        )}
      </>
    );
  }
  return (
    <section className="field-workspace" aria-label="Workflow field editor">
      <aside className="field-shelf">
        <label>
          Find a field
          <input
            type="search"
            value={search}
            placeholder="Name or YAML key"
            onChange={(e) => {
              const nextTerm = e.currentTarget.value;
              const nextScope =
                nextTerm.trim() &&
                !workflowFields.some((f) => match(f, scope, nextTerm))
                  ? "All"
                  : scope;
              filter(nextScope, nextTerm);
            }}
          />
        </label>
        <label>
          Scope
          <select
            value={scope}
            onChange={(e) => filter(e.currentTarget.value, search)}
          >
            {["All", ...fieldScopes].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <div className="field-count">{results.length} fields</div>
        <nav aria-label="Fields">
          {results.map((f) => (
            <button
              type="button"
              key={f.id}
              aria-current={f.id === fieldId}
              onClick={() => choose(f)}
            >
              {f.label}
              <code>{f.path}</code>
            </button>
          ))}
        </nav>
      </aside>
      <div className="field-detail">
        {results.length > 0 ? (
          <>
            {renderPlacement(targetValid ? matrixPreview : undefined)}
            {targetValid ? (
              <FieldDraft
                key={JSON.stringify([spec.id, target])}
                spec={spec}
                target={target}
                model={model}
                document={document}
                onEdit={onEdit}
                onSource={onSource}
                onMatrixPreview={setMatrixPreview}
              />
            ) : (
              <p className="field-empty">
                {invalidBinding
                  ? "Use a name that starts with a letter or underscore."
                  : spec.scope === "Workflow call"
                    ? "This workflow has no reusable workflow call."
                    : "Choose a job with an eligible step."}{" "}
                <button type="button" onClick={onSource}>
                  Open YAML
                </button>
              </p>
            )}
          </>
        ) : (
          <div className="field-empty">
            No matching fields.{" "}
            <button type="button" onClick={() => filter("All", "")}>
              Clear search
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
