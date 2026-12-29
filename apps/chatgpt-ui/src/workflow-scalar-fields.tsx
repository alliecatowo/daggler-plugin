import type { WorkflowEditCommand, YAMLOutlineNode } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { Textarea } from "@openai/apps-sdk-ui/components/Textarea";
import { useId, useState, type FormEvent } from "react";

export type CommitEdit = (
  command: WorkflowEditCommand,
) => Promise<string | undefined>;
type ScalarEdit = NonNullable<YAMLOutlineNode["scalarEdit"]>;

const primitiveTypes = [
  { value: "String", label: "String" },
  { value: "Number", label: "Number" },
  { value: "Boolean", label: "Boolean" },
  { value: "Null", label: "Null" },
] as const;
type ScalarKind = (typeof primitiveTypes)[number]["value"];

const runnerGroups = [
  {
    label: "Linux",
    labels: [
      "ubuntu-latest",
      "ubuntu-24.04",
      "ubuntu-22.04",
      "ubuntu-26.04",
      "ubuntu-slim",
      "ubuntu-24.04-arm",
      "ubuntu-22.04-arm",
      "ubuntu-26.04-arm",
    ],
  },
  {
    label: "macOS",
    labels: [
      "macos-latest",
      "macos-26",
      "macos-15",
      "macos-26-intel",
      "macos-15-intel",
      "xcode-27",
    ],
  },
  {
    label: "Windows",
    labels: [
      "windows-latest",
      "windows-2025",
      "windows-2022",
      "windows-2025-vs2026",
      "windows-11-arm",
      "windows-11-vs2026-arm",
    ],
  },
  { label: "Other", labels: ["self-hosted"] },
];

const stringFields = new Set([
  "name",
  "run-name",
  "run",
  "uses",
  "shell",
  "working-directory",
  "needs",
  "image",
  "group",
  "url",
  "path",
  "paths",
  "paths-ignore",
  "branches",
  "branches-ignore",
  "tags",
  "tags-ignore",
  "types",
  "services",
  "environment",
]);
const numberFields = new Set(["timeout-minutes", "max-parallel"]);
const booleanFields = new Set([
  "fail-fast",
  "cancel-in-progress",
  "continue-on-error",
  "required",
]);

function workflowFieldType(path: ScalarEdit["path"]) {
  const [root, , field, subfield] = path;
  if (
    root === "jobs" &&
    field === "runs-on" &&
    (path.length === 3 || typeof subfield === "number" || subfield === "labels")
  )
    return "Runner";
  const fields = root === "jobs" ? path.slice(2) : path;
  if (
    fields
      .slice(0, -1)
      .some(
        (part) =>
          part === "env" ||
          part === "with" ||
          part === "matrix" ||
          part === "outputs" ||
          part === "secrets",
      )
  )
    return undefined;
  const key = fields.filter((part) => typeof part === "string").at(-1);
  if (!key) return undefined;
  if (stringFields.has(key)) return "String";
  if (numberFields.has(key)) return "Number";
  if (booleanFields.has(key)) return "Boolean";
}

export function ScalarFields({
  node,
  scalar,
  stale,
  commit,
  close,
}: {
  node: YAMLOutlineNode;
  scalar: ScalarEdit;
  stale: boolean;
  commit: CommitEdit;
  close: () => void;
}) {
  const id = useId();
  const initial = scalar.value;
  const fieldType = workflowFieldType(scalar.path);
  const isRunner = fieldType === "Runner";
  const existingExpression =
    typeof initial === "string" && initial.trimStart().startsWith("${{");
  const canUseExpression =
    fieldType === "Number" ||
    (fieldType === "Boolean" &&
      (scalar.path.at(-1) !== "required" || existingExpression));
  const [selectedKind, setKind] = useState<ScalarKind>(
    initial === null
      ? "Null"
      : typeof initial === "number"
        ? "Number"
        : typeof initial === "boolean"
          ? "Boolean"
          : "String",
  );
  const kind = isRunner ? "String" : (fieldType ?? selectedKind);
  const [expressionMode, setExpressionMode] = useState(
    canUseExpression && existingExpression,
  );
  const [expression, setExpression] = useState(
    canUseExpression && existingExpression ? String(initial) : "",
  );
  const [text, setText] = useState(
    initial === null || (canUseExpression && existingExpression)
      ? ""
      : String(initial),
  );
  const [bool, setBool] = useState(initial === true);
  const [feedback, setFeedback] = useState<string>();
  const [pending, setPending] = useState(false);
  const number = text.trim() ? Number(text) : NaN;
  const expressionValue = expression.trim();
  const invalidExpression =
    expressionMode &&
    (!expressionValue.startsWith("${{") ||
      !expressionValue.endsWith("}}") ||
      expressionValue.indexOf("}}", 3) !== expressionValue.length - 2 ||
      !expressionValue.slice(3, -2).trim());
  const invalidNumber =
    !expressionMode && kind === "Number" && !Number.isFinite(number);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || pending || invalidNumber || invalidExpression) return;
    const literals = {
      String: text,
      Number: number,
      Boolean: bool,
      Null: null,
    };
    const value = expressionMode ? expressionValue : literals[kind];
    setPending(true);
    try {
      const failure = await commit({
        type: "yaml.setScalar",
        path: scalar.path,
        value,
      });
      if (failure) setFeedback(failure);
      else close();
    } catch {
      setFeedback("Could not apply this edit. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="yaml-scalar-form"
      onSubmit={(event) => void save(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) {
          event.stopPropagation();
          close();
        }
      }}
      aria-label={`Edit ${node.key}`}
    >
      <div className="yaml-scalar-fields">
        {!fieldType && (
          <fieldset>
            <legend>Type</legend>
            <Select
              size="sm"
              options={[...primitiveTypes]}
              value={kind}
              onChange={({ value }) => setKind(value)}
              disabled={pending || stale}
            />
          </fieldset>
        )}
        {canUseExpression && (
          <div>
            <label htmlFor={`${id}-mode`}>Value mode</label>
            <select
              id={`${id}-mode`}
              value={expressionMode ? "expression" : "literal"}
              onChange={(event) =>
                setExpressionMode(event.currentTarget.value === "expression")
              }
              disabled={pending || stale}
            >
              <option value="literal">Literal value</option>
              <option value="expression">Expression</option>
            </select>
          </div>
        )}
        {expressionMode && (
          <div>
            <label htmlFor={`${id}-expression`}>Expression</label>
            <Input
              id={`${id}-expression`}
              placeholder={"${{ … }}"}
              maxLength={16_384}
              value={expression}
              onChange={(event) => setExpression(event.target.value)}
              disabled={pending || stale}
              aria-invalid={Boolean(expression && invalidExpression)}
              required
            />
          </div>
        )}
        {!expressionMode && kind === "Boolean" && (
          <Checkbox
            label="Value"
            checked={bool}
            onCheckedChange={setBool}
            disabled={pending || stale}
          />
        )}
        {!expressionMode && (kind === "String" || kind === "Number") && (
          <div>
            <label htmlFor={`${id}-value`}>
              {isRunner ? "Runner" : "Value"}
            </label>
            {isRunner ? (
              <select
                id={`${id}-value`}
                autoFocus
                value={text}
                disabled={pending || stale}
                required
                onChange={(event) => setText(event.currentTarget.value)}
              >
                {!text && (
                  <option value="" disabled>
                    Choose a runner
                  </option>
                )}
                {text &&
                  !runnerGroups.some(({ labels }) => labels.includes(text)) && (
                    <option value={text}>{text}</option>
                  )}
                {runnerGroups.map(({ label, labels }) => (
                  <optgroup key={label} label={label}>
                    {labels.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ) : kind === "String" ? (
              <Textarea
                id={`${id}-value`}
                rows={2}
                maxLength={16_384}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={pending || stale}
                autoFocus
              />
            ) : (
              <Input
                id={`${id}-value`}
                size="sm"
                type="number"
                step="any"
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={pending || stale}
                required
              />
            )}
          </div>
        )}
      </div>
      <div className="edit-actions">
        <Button
          type="submit"
          color="primary"
          size="sm"
          disabled={stale || pending || invalidNumber || invalidExpression}
        >
          Apply to draft
        </Button>
        <Button
          type="button"
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={close}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
      {(stale || feedback) && (
        <p role="alert">
          {stale
            ? "This draft changed. Close and reopen the field to edit the current value."
            : feedback}
        </p>
      )}
    </form>
  );
}
