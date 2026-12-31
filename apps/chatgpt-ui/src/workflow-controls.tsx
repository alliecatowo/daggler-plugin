import {
  applyWorkflowEdit,
  jobYaml,
  workflowStepConversionSchema,
  type JobDefinition,
  type WorkflowEditCommand,
  type WorkflowEditStep,
  type WorkflowJob,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { Select, type Option } from "@openai/apps-sdk-ui/components/Select";
import { Textarea } from "@openai/apps-sdk-ui/components/Textarea";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { WorkflowDiff } from "./workflow-diagnostics";
import type { WorkflowDocument } from "./workflow-document";
import { jobTemplates } from "@daggler/workflow";

type Commit = (command: WorkflowEditCommand) => Promise<boolean>;
type StepKind = WorkflowEditStep["type"];

type JobActionInput = {
  id: string;
  name: string;
  value: string | number | boolean;
};

type JobStepFields = {
  id: string;
  kind: StepKind;
  run: string;
  uses: string;
  inputs: JobActionInput[];
};

function newStep(step?: WorkflowEditStep): JobStepFields {
  return {
    id: crypto.randomUUID(),
    kind: step?.type ?? "run",
    run: step?.type === "run" ? step.run : "",
    uses: step?.type === "uses" ? step.uses : "",
    inputs:
      step?.type === "uses"
        ? Object.entries(step.with ?? {}).map(([name, value]) => ({
            id: crypto.randomUUID(),
            name,
            value,
          }))
        : [],
  };
}

export function AddJob({
  prerequisite,
  blank,
  insertBefore,
  document,
  expectedRevision,
  jobs,
  commit,
  close,
}: {
  prerequisite?: string;
  blank?: boolean;
  insertBefore?: string;
  document: Pick<WorkflowDocument, "source" | "revision" | "path">;
  expectedRevision: number;
  jobs: WorkflowJob[];
  commit: Commit;
  close: () => void;
}) {
  const [steps, setSteps] = useState(() => (blank ? [] : [newStep()]));
  const [jobId, setJobId] = useState("");
  const [name, setName] = useState("");
  const [runner, setRunner] = useState(blank ? "" : "ubuntu-latest");
  const [needs, setNeeds] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [feedback, setFeedback] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const optionalNeeds = jobs.filter(
    ({ id }) => id !== prerequisite && id !== insertBefore,
  );
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{
    request: string;
    revision: number;
    source: string;
    diff: string;
  }>();
  const previewRegion = useRef<HTMLElement>(null);
  const template = jobTemplates.find(({ id }) => id === templateId);
  const [first] = steps;
  const empty =
    steps.length === 0 ||
    (steps.length === 1 && !first.run && !first.uses && !first.inputs.length);
  const canInsert = Boolean(
    template && (empty ? 0 : steps.length) + template.steps.length <= 50,
  );

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    form.current
      ?.querySelector<HTMLElement>(`[data-job-focus="${target}"]`)
      ?.focus();
  }, [steps]);

  useLayoutEffect(() => {
    previewRegion.current?.focus();
  }, [preview]);

  function insertTemplate() {
    if (!template || !canInsert) return;
    const additions = template.steps.map((step) => newStep(step));
    pendingFocus.current = additions[0].id;
    setSteps(empty ? additions : [...steps, ...additions]);
    setTemplateId("");
  }

  function updateStep(id: string, fields: Partial<JobStepFields>) {
    setSteps((previous) =>
      previous.map((step) => (step.id === id ? { ...step, ...fields } : step)),
    );
    setFeedback(undefined);
  }

  const command: JobDefinition = {
    type: "job.add",
    jobId: jobId.trim(),
    name: name.trim() || undefined,
    runsOn: runner,
    needs: prerequisite ? [prerequisite, ...needs] : needs,
    ...(prerequisite &&
      insertBefore && {
        insertOn: { source: prerequisite, target: insertBefore },
      }),
    steps: steps.map(({ kind, run, uses, inputs }) =>
      kind === "run"
        ? { type: "run", run }
        : {
            type: "uses",
            uses: uses.trim(),
            ...(inputs.length && {
              with: Object.fromEntries(
                inputs.map(({ name, value }) => [name, value]),
              ),
            }),
          },
    ),
  };
  const serialized = insertBefore ? JSON.stringify(command) : undefined;
  const currentPreview =
    preview?.revision === document.revision &&
    preview.revision === expectedRevision &&
    preview.source === document.source &&
    preview.request === serialized
      ? preview
      : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    for (const [index, step] of steps.entries()) {
      if (step.kind !== "uses") continue;
      const names = step.inputs.map(({ name }) => name.toLowerCase());
      if (names.includes("__proto__")) {
        setFeedback(`Use a different action input name in step ${index + 1}.`);
        return;
      }
      if (new Set(names).size !== names.length) {
        setFeedback(`Use each action input name once in step ${index + 1}.`);
        return;
      }
    }
    setFeedback(undefined);
    if (serialized && !currentPreview) {
      const result = applyWorkflowEdit(
        {
          source: document.source,
          revision: document.revision,
          path: document.path ?? undefined,
        },
        { expectedRevision, commands: [command] },
      );
      if (result.ok) {
        setPreview({
          request: serialized,
          revision: expectedRevision,
          source: document.source,
          diff: result.diff,
        });
      } else {
        setFeedback(result.message);
      }
      return;
    }
    setSaving(true);
    try {
      // A successful add selects the new job and opens its inspector.
      await commit(command);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      ref={form}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.preventDefault();
          close();
        }
      }}
      className="edit-form"
      onSubmit={(event) => void submit(event)}
    >
      <h2>
        {insertBefore
          ? `Insert job between ${prerequisite} and ${insertBefore}`
          : prerequisite
            ? `Add job after ${prerequisite}`
            : "Add job"}
      </h2>
      <fieldset className="job-add-fields" disabled={saving}>
        <label>
          Job ID
          <Input
            value={jobId}
            onChange={(event) => setJobId(event.currentTarget.value)}
            name="jobId"
            pattern="[A-Za-z_][A-Za-z0-9_\-]*"
            maxLength={100}
            required
            autoFocus
          />
        </label>
        <label>
          Display name
          <Input
            name="name"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            maxLength={256}
          />
        </label>
        <label>
          Runner
          <select
            name="runner"
            aria-label="Runner"
            value={runner}
            required
            onChange={(event) => setRunner(event.currentTarget.value)}
          >
            <option value="" disabled>
              Choose a runner
            </option>
            <option value="ubuntu-latest">Ubuntu</option>
            <option value="macos-latest">macOS</option>
            <option value="windows-latest">Windows</option>
          </select>
        </label>
        {optionalNeeds.length > 0 && (
          <details className="job-prerequisites">
            <summary>Additional prerequisites</summary>
            {optionalNeeds.map(({ id, name }) => (
              <Checkbox
                key={id}
                checked={needs.includes(id)}
                onCheckedChange={(checked) =>
                  setNeeds((prior) =>
                    checked
                      ? [...prior, id]
                      : prior.filter((need) => need !== id),
                  )
                }
                name="need"
                value={id}
                label={name}
                className="job-prerequisite"
              />
            ))}
          </details>
        )}
        <div className="job-template-controls">
          <label>
            Job template
            <select
              value={templateId}
              onChange={(event) => setTemplateId(event.currentTarget.value)}
            >
              <option value="">Choose a template</option>
              {jobTemplates.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            color="secondary"
            variant="outline"
            size="sm"
            disabled={!canInsert}
            onClick={insertTemplate}
          >
            Insert template steps
          </Button>
        </div>
        {steps.map(({ id, kind, run, uses, inputs }, index) => (
          <fieldset className="new-job-step" key={id}>
            <legend>Step {index + 1}</legend>
            <label>
              Step type
              <select
                value={kind}
                onChange={(event) =>
                  updateStep(id, {
                    kind: event.currentTarget.value === "uses" ? "uses" : "run",
                  })
                }
              >
                <option value="run">Run a command</option>
                <option value="uses">Use an action</option>
              </select>
            </label>
            {kind === "run" ? (
              <label>
                Command
                <Textarea
                  data-job-focus={id}
                  required
                  maxLength={16384}
                  rows={2}
                  value={run}
                  onChange={(event) =>
                    updateStep(id, { run: event.currentTarget.value })
                  }
                />
              </label>
            ) : (
              <>
                <label>
                  Action reference
                  <Input
                    data-job-focus={id}
                    required
                    maxLength={512}
                    value={uses}
                    placeholder="owner/action@version"
                    onChange={(event) =>
                      updateStep(id, { uses: event.currentTarget.value })
                    }
                  />
                </label>
                {inputs.map((input, inputIndex) => (
                  <div className="job-action-input" key={input.id}>
                    <label>
                      Input name
                      <Input
                        data-job-focus={input.id}
                        required
                        pattern={String.raw`[A-Za-z_][A-Za-z0-9_\-]*`}
                        maxLength={100}
                        value={input.name}
                        onChange={(event) =>
                          updateStep(id, {
                            inputs: inputs.map((entry) =>
                              entry.id === input.id
                                ? { ...entry, name: event.currentTarget.value }
                                : entry,
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      Input value
                      <Input
                        maxLength={4096}
                        value={String(input.value)}
                        onChange={(event) =>
                          updateStep(id, {
                            inputs: inputs.map((entry) =>
                              entry.id === input.id
                                ? { ...entry, value: event.currentTarget.value }
                                : entry,
                            ),
                          })
                        }
                      />
                    </label>
                    <Button
                      type="button"
                      color="secondary"
                      variant="ghost"
                      size="xs"
                      aria-label={`Remove action input ${inputIndex + 1}`}
                      onClick={() => {
                        pendingFocus.current =
                          (inputs[inputIndex + 1] ?? inputs[inputIndex - 1])
                            ?.id ?? `add-${id}`;
                        updateStep(id, {
                          inputs: inputs.filter(
                            (entry) => entry.id !== input.id,
                          ),
                        });
                      }}
                    >
                      Remove input
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    type="button"
                    color="secondary"
                    variant="ghost"
                    size="xs"
                    data-job-focus={`add-${id}`}
                    onClick={() => {
                      const input = {
                        id: crypto.randomUUID(),
                        name: "",
                        value: "",
                      };
                      pendingFocus.current = input.id;
                      updateStep(id, {
                        inputs: [...inputs, input],
                      });
                    }}
                  >
                    Add action input
                  </Button>
                </div>
              </>
            )}
            {steps.length > 1 && (
              <Button
                type="button"
                color="secondary"
                variant="ghost"
                size="xs"
                aria-label={`Remove step ${index + 1}`}
                onClick={() =>
                  setSteps((prior) => prior.filter((step) => step.id !== id))
                }
              >
                Remove
              </Button>
            )}
          </fieldset>
        ))}
        <div>
          <Button
            type="button"
            color="secondary"
            variant="ghost"
            size="sm"
            disabled={steps.length >= 50}
            onClick={() => setSteps((prior) => [...prior, newStep()])}
          >
            Add step
          </Button>
        </div>
        {insertBefore ? (
          currentPreview && (
            <section
              ref={previewRegion}
              className="author-preview"
              aria-label="Dependency insertion preview"
              tabIndex={-1}
            >
              <p>Changes to revision {currentPreview.revision}</p>
              <WorkflowDiff
                diff={currentPreview.diff}
                label="Dependency insertion diff"
                compact
              />
            </section>
          )
        ) : (
          <details className="author-preview">
            <summary>Preview job YAML</summary>
            {command.jobId ? (
              <pre aria-label="Generated job YAML">{jobYaml(command)}</pre>
            ) : (
              <p>Enter a job ID to preview its YAML.</p>
            )}
          </details>
        )}
        {feedback && <p role="alert">{feedback}</p>}
        <div className="edit-actions">
          <Button
            type="submit"
            color="primary"
            size="sm"
            disabled={steps.length === 0}
          >
            {insertBefore
              ? currentPreview
                ? "Insert job"
                : "Preview insertion"
              : "Add job"}
          </Button>
          <Button
            type="button"
            color="secondary"
            variant="ghost"
            size="sm"
            onClick={close}
          >
            Cancel
          </Button>
        </div>
      </fieldset>
      {saving && (
        <p role="status">{insertBefore ? "Inserting job…" : "Adding job…"}</p>
      )}
    </form>
  );
}

export function EditJob({
  jobId,
  runner,
  prerequisites,
  availableJobs,
  commit,
}: {
  jobId: string;
  runner: string | null;
  prerequisites: string[];
  availableJobs: string[];
  commit: Commit;
}) {
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedNeed, setSelectedNeed] = useState("");
  const otherJobs = availableJobs.filter(
    (id) => id !== jobId && !prerequisites.includes(id),
  );
  const activeNeed = otherJobs.includes(selectedNeed) ? selectedNeed : "";
  return (
    <div className="edit-form">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
          const runsOn = String(
            new FormData(event.currentTarget).get("runner"),
          ).trim();
          setSaving(true);
          void commit({ type: "job.setRunner", jobId, runsOn }).finally(() =>
            setSaving(false),
          );
        }}
      >
        <label>
          Runner label
          <Input
            key={runner}
            name="runner"
            defaultValue={runner ?? ""}
            maxLength={256}
            disabled={saving}
            required
          />
        </label>
        <Button
          type="submit"
          color="secondary"
          variant="soft"
          size="sm"
          disabled={saving}
        >
          Set runner
        </Button>
      </form>
      {otherJobs.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (saving || !activeNeed) return;
            setSaving(true);
            void commit({
              type: "job.addNeed",
              jobId,
              need: activeNeed,
            })
              .then((ok) => {
                if (ok) setSelectedNeed("");
              })
              .finally(() => setSaving(false));
          }}
        >
          <label>
            Add prerequisite
            <select
              name="need"
              value={activeNeed}
              disabled={saving}
              onChange={(event) => setSelectedNeed(event.currentTarget.value)}
              required
            >
              <option value="" disabled>
                Select a job
              </option>
              {otherJobs.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="submit"
            color="secondary"
            variant="soft"
            size="sm"
            disabled={saving || !activeNeed}
          >
            Connect
          </Button>
        </form>
      )}
      {prerequisites.map((need) => (
        <Button
          key={need}
          color="secondary"
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => {
            if (saving) return;
            setSaving(true);
            void commit({ type: "job.removeNeed", jobId, need }).finally(() =>
              setSaving(false),
            );
          }}
        >
          Disconnect {need}
        </Button>
      ))}
      <Button
        color="secondary"
        variant="soft"
        size="sm"
        disabled={saving}
        onClick={() => setAdding(!adding)}
        aria-expanded={adding}
      >
        Add command step
      </Button>
      {adding && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (saving) return;
            const run = String(
              new FormData(event.currentTarget).get("run"),
            ).trim();
            setSaving(true);
            void commit({
              type: "step.add",
              jobId,
              step: { type: "run", run },
            })
              .then((success) => {
                if (success) setAdding(false);
              })
              .finally(() => setSaving(false));
          }}
        >
          <label>
            Command
            <Textarea
              name="run"
              required
              rows={2}
              maxLength={16384}
              disabled={saving}
            />
          </label>
          <Button
            type="submit"
            color="secondary"
            variant="soft"
            size="sm"
            disabled={saving}
          >
            Add step
          </Button>
        </form>
      )}
    </div>
  );
}

const stepKinds: Option<StepKind>[] = [
  { value: "run", label: "Run a command" },
  { value: "uses", label: "Use an action" },
];

export function EditStep({
  jobId,
  index,
  kind,
  value,
  newerRevision,
  onDirty,
  commit,
  close,
}: {
  jobId: string;
  index: number;
  kind: StepKind;
  value: string;
  newerRevision?: number;
  onDirty: (dirty: boolean) => void;
  commit: Commit;
  close: () => void;
}) {
  const fieldId = useId();
  const errorId = useId();
  const [targetKind, setTargetKind] = useState(kind);
  const [values, setValues] = useState({ run: "", uses: "", [kind]: value });
  const [inputError, setInputError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const reportDirty = useRef(onDirty);
  useLayoutEffect(() => {
    reportDirty.current = onDirty;
  }, [onDirty]);
  useLayoutEffect(() => () => reportDirty.current(false), []);

  function setValue(text: string) {
    reportDirty.current(true);
    setValues((previous) => ({ ...previous, [targetKind]: text }));
    setInputError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || newerRevision !== undefined) return;
    const body = values[targetKind];
    let command: WorkflowEditCommand;
    if (targetKind === kind) {
      command =
        targetKind === "run"
          ? { type: "step.setRun", jobId, index, run: body }
          : { type: "step.setUses", jobId, index, uses: body.trim() };
    } else {
      const parsed = workflowStepConversionSchema.safeParse(
        targetKind === "run"
          ? { type: targetKind, run: body }
          : { type: targetKind, uses: body.trim() },
      );
      if (!parsed.success) {
        setInputError(
          targetKind === "run"
            ? "Enter the command to run."
            : "Enter an action reference such as owner/action@ref, ./path, or docker://image.",
        );
        return;
      }
      command = {
        type: "step.convert",
        jobId,
        index,
        replacement: parsed.data,
      };
    }
    setSaving(true);
    try {
      if (await commit(command)) close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="edit-form"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <fieldset className="min-w-0">
        <legend className="mb-1 text-xs">Step type</legend>
        <Select
          options={stepKinds}
          value={targetKind}
          onChange={({ value }) => {
            reportDirty.current(true);
            setTargetKind(value);
            setInputError(undefined);
          }}
          size="sm"
          disabled={saving}
        />
      </fieldset>
      <label htmlFor={fieldId}>
        {targetKind === "run" ? "Command" : "Action reference"}
      </label>
      {targetKind === "run" ? (
        <Textarea
          id={fieldId}
          value={values.run}
          onChange={(event) => setValue(event.currentTarget.value)}
          aria-invalid={Boolean(inputError)}
          aria-describedby={inputError ? errorId : undefined}
          maxLength={16384}
          rows={3}
          required
          autoFocus={kind === targetKind}
        />
      ) : (
        <Input
          id={fieldId}
          value={values.uses}
          onChange={(event) => setValue(event.currentTarget.value)}
          aria-invalid={Boolean(inputError)}
          aria-describedby={inputError ? errorId : undefined}
          maxLength={512}
          placeholder="owner/action@ref"
          required
          autoFocus={kind === targetKind}
        />
      )}
      {inputError && (
        <p id={errorId} role="alert">
          {inputError}
        </p>
      )}
      {newerRevision !== undefined && (
        <p role="alert">
          Draft revision {newerRevision} is available. Copy your unfinished edit
          before opening the latest revision.
        </p>
      )}
      <div className="edit-actions">
        <Button
          type="submit"
          color="primary"
          size="sm"
          disabled={saving || newerRevision !== undefined}
        >
          Save step
        </Button>
        <Button
          type="button"
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={close}
        >
          {newerRevision === undefined
            ? "Cancel"
            : "Discard edit and show latest"}
        </Button>
      </div>
    </form>
  );
}
