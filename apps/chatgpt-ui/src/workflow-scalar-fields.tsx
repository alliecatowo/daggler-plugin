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
  const [kind, setKind] = useState<(typeof primitiveTypes)[number]["value"]>(
    initial === null
      ? "Null"
      : typeof initial === "number"
        ? "Number"
        : typeof initial === "boolean"
          ? "Boolean"
          : "String",
  );
  const [text, setText] = useState(initial === null ? "" : String(initial));
  const [bool, setBool] = useState(initial === true);
  const [feedback, setFeedback] = useState<string>();
  const [pending, setPending] = useState(false);
  const number = text.trim() ? Number(text) : NaN;
  const invalidNumber = kind === "Number" && !Number.isFinite(number);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || pending || invalidNumber) return;
    const value =
      kind === "String"
        ? text
        : kind === "Number"
          ? number
          : kind === "Boolean"
            ? bool
            : null;
    setPending(true);
    const failure = await commit({
      type: "yaml.setScalar",
      path: scalar.path,
      value,
    });
    setPending(false);
    if (failure) setFeedback(failure);
    else close();
  }

  return (
    <form
      className="yaml-scalar-form"
      onSubmit={(event) => void save(event)}
      aria-label={`Edit ${node.key}`}
    >
      <div className="yaml-scalar-fields">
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
        {kind === "Boolean" && (
          <Checkbox
            label="Value"
            checked={bool}
            onCheckedChange={setBool}
            disabled={pending || stale}
          />
        )}
        {(kind === "String" || kind === "Number") && (
          <div>
            <label htmlFor={`${id}-value`}>Value</label>
            {kind === "String" ? (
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
          disabled={stale || pending || invalidNumber}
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
