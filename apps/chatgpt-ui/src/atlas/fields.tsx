import { useId, useRef, useState, type ReactNode } from "react";
import { WorkflowSource } from "../workflow-source";
import "./atlas.css";

type FieldPanelProps = {
  path: string;
  title: string;
  hint?: string;
  children: ReactNode;
  actions?: ReactNode;
};

export function FieldPanel({
  path,
  title,
  hint,
  children,
  actions,
}: FieldPanelProps) {
  const heading = useId();
  return (
    <section className="atlas-field-panel" aria-labelledby={heading}>
      <div className="atlas-field-heading">
        <code className="atlas-field-path">{path}</code>
        <h2 id={heading}>{title}</h2>
        {hint && <p>{hint}</p>}
      </div>
      {children}
      {actions && <div className="atlas-field-actions">{actions}</div>}
    </section>
  );
}

export function YamlFragment({
  source,
  label = "YAML fragment",
}: {
  source: string;
  label?: string;
}) {
  return (
    <div className="atlas-fragment">
      <div className="atlas-fragment-heading">{label}</div>
      <WorkflowSource source={source} anchor={null} label={label} />
    </div>
  );
}

type PresetProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  presets: readonly string[];
  allowCustom?: boolean;
  disabled?: boolean;
};

export function PresetField({
  label,
  value,
  onChange,
  presets,
  allowCustom = false,
  disabled,
}: PresetProps) {
  const listId = useId();
  return (
    <label className="atlas-field-control">
      <span>{label}</span>
      {allowCustom ? (
        <>
          <input
            value={value}
            disabled={disabled}
            list={listId}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
          <datalist id={listId}>
            {presets.map((preset) => (
              <option key={preset} value={preset} />
            ))}
          </datalist>
        </>
      ) : (
        <select
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {!presets.includes(value) && (
            <option value={value}>{value || "Choose a value"}</option>
          )}
          {presets.map((preset) => (
            <option key={preset}>{preset}</option>
          ))}
        </select>
      )}
    </label>
  );
}

type TokenProps = {
  label: string;
  inputLabel?: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
};

export function TokenField({
  label,
  inputLabel,
  values,
  onChange,
  disabled,
}: TokenProps) {
  const [entry, setEntry] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const text = entry.trim();
  const canAdd = Boolean(text && !values.includes(text));
  function add() {
    if (!canAdd || disabled) return;
    onChange([...values, text]);
    setEntry("");
    input.current?.focus();
  }
  return (
    <fieldset className="atlas-token-field" disabled={disabled}>
      <legend id={labelId}>{label}</legend>
      {values.length > 0 && (
        <ul aria-labelledby={labelId}>
          {values.map((value, index) => (
            <li key={value + "-" + index}>
              <span>{value}</span>
              <button
                type="button"
                aria-label={"Remove " + value}
                onClick={() => {
                  onChange(values.filter((_, i) => i !== index));
                  input.current?.focus();
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="atlas-token-entry">
        <input
          ref={input}
          aria-label={inputLabel ?? "New value for " + label}
          value={entry}
          onChange={(e) => setEntry(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" disabled={!canAdd} onClick={add}>
          Add
        </button>
      </div>
    </fieldset>
  );
}
