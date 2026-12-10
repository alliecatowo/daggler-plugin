import type { WorkflowEditCommand } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { Textarea } from "@openai/apps-sdk-ui/components/Textarea";
import { useId, useState, type FormEvent } from "react";

type Commit = (command: WorkflowEditCommand) => Promise<boolean>;

export function AddJob({
  prerequisite,
  commit,
  close,
}: {
  prerequisite?: string;
  commit: Commit;
  close: () => void;
}) {
  const [stepType, setStepType] = useState<"run" | "uses">("run");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const body = String(data.get("step")).trim();
    setSaving(true);
    const saved = await commit({
      type: "job.add",
      jobId: String(data.get("jobId")).trim(),
      name: name || undefined,
      runsOn: String(data.get("runner")),
      needs: prerequisite ? [prerequisite] : undefined,
      steps: [
        stepType === "run"
          ? { type: "run", run: body }
          : { type: "uses", uses: body },
      ],
    });
    setSaving(false);
    if (saved) close();
  }

  return (
    <form className="edit-form" onSubmit={(event) => void submit(event)}>
      <h2>{prerequisite ? `Add job after ${prerequisite}` : "Add job"}</h2>
      <label>
        Job ID
        <Input
          name="jobId"
          pattern="[A-Za-z_][A-Za-z0-9_\-]*"
          maxLength={100}
          required
          autoFocus
        />
      </label>
      <label>
        Display name
        <Input name="name" maxLength={256} />
      </label>
      <label>
        Runner
        <select name="runner" defaultValue="ubuntu-latest">
          <option value="ubuntu-latest">Ubuntu</option>
          <option value="macos-latest">macOS</option>
          <option value="windows-latest">Windows</option>
        </select>
      </label>
      <label>
        Step type
        <select
          value={stepType}
          onChange={(event) =>
            setStepType(event.currentTarget.value === "uses" ? "uses" : "run")
          }
        >
          <option value="run">Run a command</option>
          <option value="uses">Use an action</option>
        </select>
      </label>
      {stepType === "run" ? (
        <label>
          Command
          <Textarea key="run" name="step" required maxLength={16384} rows={2} />
        </label>
      ) : (
        <label>
          Action reference
          <Input
            key="uses"
            name="step"
            required
            maxLength={512}
            placeholder="owner/action@version"
          />
        </label>
      )}
      <div className="edit-actions">
        <Button type="submit" color="primary" size="sm" disabled={saving}>
          Add job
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
  const otherJobs = availableJobs.filter(
    (id) => id !== jobId && !prerequisites.includes(id),
  );
  return (
    <div className="edit-form">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const runsOn = String(
            new FormData(event.currentTarget).get("runner"),
          ).trim();
          void commit({ type: "job.setRunner", jobId, runsOn });
        }}
      >
        <label>
          Runner label
          <Input
            key={runner}
            name="runner"
            defaultValue={runner ?? ""}
            maxLength={256}
            required
          />
        </label>
        <Button type="submit" color="secondary" variant="soft" size="sm">
          Set runner
        </Button>
      </form>
      {otherJobs.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const need = String(new FormData(event.currentTarget).get("need"));
            void commit({ type: "job.addNeed", jobId, need });
          }}
        >
          <label>
            Add prerequisite
            <select name="need" defaultValue="" required>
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
          <Button type="submit" color="secondary" variant="soft" size="sm">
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
          onClick={() => void commit({ type: "job.removeNeed", jobId, need })}
        >
          Disconnect {need}
        </Button>
      ))}
      <Button
        color="secondary"
        variant="soft"
        size="sm"
        onClick={() => setAdding(!adding)}
        aria-expanded={adding}
      >
        Add command step
      </Button>
      {adding && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const run = String(
              new FormData(event.currentTarget).get("run"),
            ).trim();
            void commit({
              type: "step.add",
              jobId,
              step: { type: "run", run },
            }).then((success) => {
              if (success) setAdding(false);
            });
          }}
        >
          <label>
            Command
            <Textarea name="run" required rows={2} maxLength={16384} />
          </label>
          <Button type="submit" color="secondary" variant="soft" size="sm">
            Add step
          </Button>
        </form>
      )}
    </div>
  );
}

export function EditStep({
  jobId,
  index,
  kind,
  value,
  commit,
  close,
}: {
  jobId: string;
  index: number;
  kind: "run" | "uses";
  value: string;
  commit: Commit;
  close: () => void;
}) {
  const fieldId = useId();
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value"));
    setSaving(true);
    const saved = await commit(
      kind === "run"
        ? { type: "step.setRun", jobId, index, run: value }
        : { type: "step.setUses", jobId, index, uses: value.trim() },
    );
    setSaving(false);
    if (saved) close();
  }

  return (
    <form className="edit-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={fieldId}>
        {kind === "run" ? "Command" : "Action reference"}
      </label>
      {kind === "run" ? (
        <Textarea
          id={fieldId}
          name="value"
          defaultValue={value}
          maxLength={16384}
          rows={3}
          required
          autoFocus
        />
      ) : (
        <Input
          id={fieldId}
          name="value"
          defaultValue={value}
          maxLength={512}
          required
          autoFocus
        />
      )}
      <div className="edit-actions">
        <Button type="submit" color="primary" size="sm" disabled={saving}>
          Save step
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
    </form>
  );
}
