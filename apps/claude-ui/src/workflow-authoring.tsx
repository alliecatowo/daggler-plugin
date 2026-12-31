import {
  BLANK_WORKFLOW,
  jobTemplates,
  nodeCheckSteps,
  workflowYaml,
  type WorkflowEditCommand,
  type WorkflowJob,
} from "@daggler/workflow";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/primitives";
import { renderHighlightedYaml } from "./yaml-highlight";

export function NewWorkflowModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (path: string, source: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [starter, setStarter] = useState<"blank" | "node">("node");
  const [filename, setFilename] = useState("checks.yml");
  const [name, setName] = useState("CI checks");
  const [error, setError] = useState<string>();

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  if (!open) return null;

  const preview =
    starter === "blank"
      ? BLANK_WORKFLOW
      : workflowYaml(name.trim() || "CI checks", "pull_request", [
          {
            type: "job.add",
            jobId: "checks",
            name: "Node.js checks",
            runsOn: "ubuntu-latest",
            steps: [...nodeCheckSteps],
          },
        ]);

  function submit() {
    const clean = filename.trim();
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ya?ml$/.test(clean)) {
      setError("Use a filename like checks.yml or ci.yaml.");
      return;
    }
    setError(undefined);
    onCreate(`.github/workflows/${clean}`, preview);
    onClose();
  }

  return (
    <dialog
      ref={ref}
      className="d-dialog"
      aria-label="New workflow"
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="d-dialog-body">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>New workflow</h2>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="d-row">
          <Button
            variant={starter === "node" ? "soft" : "outline"}
            aria-pressed={starter === "node"}
            onClick={() => setStarter("node")}
          >
            Node.js checks
          </Button>
          <Button
            variant={starter === "blank" ? "soft" : "outline"}
            aria-pressed={starter === "blank"}
            onClick={() => setStarter("blank")}
          >
            Blank workflow
          </Button>
        </div>
        <label className="d-field">
          File path
          <input
            value={filename}
            onChange={(e) => setFilename(e.currentTarget.value)}
            placeholder="checks.yml"
          />
        </label>
        {starter === "node" && (
          <label className="d-field">
            Workflow name
            <input
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          </label>
        )}
        <pre
          className="d-source"
          style={{
            maxHeight: 220,
            border: "1px solid var(--d-border-subtle)",
            borderRadius: "var(--d-radius-sm)",
          }}
        >
          <code>{renderHighlightedYaml(preview)}</code>
        </pre>
        {error && (
          <p role="alert" style={{ margin: 0, color: "var(--d-danger)" }}>
            {error}
          </p>
        )}
        <div className="d-row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit}>
            Create workflow draft
          </Button>
        </div>
      </div>
    </dialog>
  );
}

export function AddJobPanel({
  existingJobs,
  onCommit,
  onClose,
}: {
  existingJobs: WorkflowJob[];
  onCommit: (command: WorkflowEditCommand) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const [templateId, setTemplateId] = useState(jobTemplates[0]!.id);
  const [jobId, setJobId] = useState("verify");
  const [jobName, setJobName] = useState("Verify");
  const [runsOn, setRunsOn] = useState("ubuntu-latest");
  const [needs, setNeeds] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function submit() {
    const cleanId = jobId.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(cleanId)) {
      setError("Use a valid job ID (letters, digits, _ or -).");
      return;
    }
    const template =
      jobTemplates.find((t) => t.id === templateId) ?? jobTemplates[0]!;
    setSaving(true);
    setError(undefined);
    try {
      const err = await onCommit({
        type: "job.add",
        jobId: cleanId,
        name: jobName.trim() || cleanId,
        runsOn: runsOn.trim() || "ubuntu-latest",
        ...(needs.length > 0 && { needs }),
        steps: [...template.steps],
      });
      if (err) setError(err);
      else onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="d-inspector" aria-label="Add job">
      <div className="d-row" style={{ justifyContent: "space-between" }}>
        <h2>Add job</h2>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <label className="d-field">
        Template
        <select
          value={templateId}
          onChange={(e) => setTemplateId(e.currentTarget.value)}
        >
          {jobTemplates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <label className="d-field">
        Job ID
        <input
          value={jobId}
          onChange={(e) => setJobId(e.currentTarget.value)}
        />
      </label>
      <label className="d-field">
        Display name
        <input
          value={jobName}
          onChange={(e) => setJobName(e.currentTarget.value)}
        />
      </label>
      <label className="d-field">
        Runner
        <input
          value={runsOn}
          onChange={(e) => setRunsOn(e.currentTarget.value)}
        />
      </label>
      {existingJobs.length > 0 && (
        <div className="d-field">
          <span>Needs</span>
          <div className="d-row">
            {existingJobs.map((job) => {
              const checked = needs.includes(job.id);
              return (
                <Button
                  key={job.id}
                  variant={checked ? "soft" : "outline"}
                  aria-pressed={checked}
                  onClick={() =>
                    setNeeds((prev) =>
                      checked
                        ? prev.filter((x) => x !== job.id)
                        : [...prev, job.id],
                    )
                  }
                >
                  {job.id}
                </Button>
              );
            })}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" style={{ margin: 0, color: "var(--d-danger)" }}>
          {error}
        </p>
      )}
      <Button variant="primary" disabled={saving} onClick={() => void submit()}>
        Add job to workflow
      </Button>
    </aside>
  );
}

export function JobInspectorEditor({
  job,
  otherJobs,
  editable,
  onCommit,
  onClose,
  onAskClaude,
}: {
  job: WorkflowJob;
  otherJobs: WorkflowJob[];
  editable: boolean;
  onCommit: (command: WorkflowEditCommand) => Promise<string | undefined>;
  onClose: () => void;
  onAskClaude: () => void;
}) {
  const [name, setName] = useState(job.name);
  const [runsOn, setRunsOn] = useState(job.runsOn ?? "");
  const [stepKind, setStepKind] = useState<"run" | "uses">("run");
  const [stepValue, setStepValue] = useState("");
  const [stepName, setStepName] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(job.name);
    setRunsOn(job.runsOn ?? "");
    setConfirmRemove(false);
    setError(undefined);
  }, [job.id, job.name, job.runsOn]);

  async function runCommand(cmd: WorkflowEditCommand) {
    setSaving(true);
    setError(undefined);
    try {
      const err = await onCommit(cmd);
      if (err) setError(err);
      return !err;
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="d-inspector" aria-label="Job details">
      <div className="d-row" style={{ justifyContent: "space-between" }}>
        <h2>{job.name}</h2>
        <Button
          variant="ghost"
          aria-label="Close job details"
          onClick={onClose}
        >
          Close
        </Button>
      </div>
      <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
        ID: <code className="d-mono">{job.id}</code>
        {" · "}
        {job.uses ? `Uses ${job.uses}` : (job.runsOn ?? "Runner unspecified")}
      </div>

      {editable && !job.uses && (
        <div
          className="d-card"
          style={{ padding: 10, background: "var(--d-bg-elevated)" }}
        >
          <label className="d-field">
            Job name
            <input
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <label className="d-field">
            Runner
            <input
              value={runsOn}
              onChange={(e) => setRunsOn(e.currentTarget.value)}
            />
          </label>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              const trimmedName = name.trim();
              const trimmedRunner = runsOn.trim() || "ubuntu-latest";
              void (async () => {
                if (trimmedRunner !== (job.runsOn ?? "")) {
                  const ok = await runCommand({
                    type: "job.setRunner",
                    jobId: job.id,
                    runsOn: trimmedRunner,
                  });
                  if (!ok) return;
                }
                if (trimmedName && trimmedName !== job.name) {
                  await runCommand({
                    type: "field.set",
                    field: "jobs.<job>.name",
                    jobId: job.id,
                    value: trimmedName,
                  });
                }
              })();
            }}
          >
            Save job details
          </Button>
        </div>
      )}

      <div>
        <strong style={{ fontSize: 12 }}>Steps ({job.steps.length})</strong>
        <ol style={{ margin: "6px 0 0", paddingInlineStart: 20 }}>
          {job.steps.map((step, i) => (
            <li key={`${job.id}-${i}`} style={{ paddingBlock: 3 }}>
              <div
                className="d-row"
                style={{ justifyContent: "space-between" }}
              >
                <span>
                  {step.name}{" "}
                  <code
                    className="d-mono"
                    style={{ fontSize: 11, color: "var(--d-text-soft)" }}
                  >
                    {step.kind}
                  </code>
                </span>
                {editable && (
                  <span className="d-row" style={{ gap: 2 }}>
                    <Button
                      variant="ghost"
                      style={{ minHeight: 24, padding: "0 5px" }}
                      disabled={saving || i === 0}
                      aria-label={`Move step ${i + 1} up`}
                      onClick={() =>
                        void runCommand({
                          type: "step.move",
                          jobId: job.id,
                          from: i,
                          to: i - 1,
                        })
                      }
                    >
                      ↑
                    </Button>
                    <Button
                      variant="ghost"
                      style={{ minHeight: 24, padding: "0 5px" }}
                      disabled={saving || i === job.steps.length - 1}
                      aria-label={`Move step ${i + 1} down`}
                      onClick={() =>
                        void runCommand({
                          type: "step.move",
                          jobId: job.id,
                          from: i,
                          to: i + 1,
                        })
                      }
                    >
                      ↓
                    </Button>
                    <Button
                      variant="ghost"
                      style={{ minHeight: 24, padding: "0 5px" }}
                      disabled={saving || job.steps.length <= 1}
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() =>
                        void runCommand({
                          type: "step.remove",
                          jobId: job.id,
                          index: i,
                        })
                      }
                    >
                      ×
                    </Button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>

      {editable && !job.uses && (
        <div
          className="d-card"
          style={{ padding: 10, background: "var(--d-bg-elevated)" }}
        >
          <strong style={{ fontSize: 12 }}>Add step</strong>
          <div className="d-row">
            <select
              aria-label="Step type"
              value={stepKind}
              onChange={(e) =>
                setStepKind(e.currentTarget.value as "run" | "uses")
              }
            >
              <option value="run">run</option>
              <option value="uses">uses</option>
            </select>
            <input
              style={{ flex: 1, minWidth: 100 }}
              placeholder="Step name (optional)"
              value={stepName}
              onChange={(e) => setStepName(e.currentTarget.value)}
            />
          </div>
          <input
            aria-label={stepKind === "run" ? "Shell command" : "Action ref"}
            placeholder={
              stepKind === "run"
                ? "npm test"
                : "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"
            }
            value={stepValue}
            onChange={(e) => setStepValue(e.currentTarget.value)}
          />
          <Button
            variant="outline"
            disabled={saving || !stepValue.trim()}
            onClick={async () => {
              const ok = await runCommand({
                type: "step.add",
                jobId: job.id,
                step:
                  stepKind === "run"
                    ? {
                        type: "run",
                        ...(stepName.trim() && { name: stepName.trim() }),
                        run: stepValue.trim(),
                      }
                    : {
                        type: "uses",
                        ...(stepName.trim() && { name: stepName.trim() }),
                        uses: stepValue.trim(),
                      },
              });
              if (ok) {
                setStepName("");
                setStepValue("");
              }
            }}
          >
            Add step
          </Button>
        </div>
      )}

      {error && (
        <p role="alert" style={{ margin: 0, color: "var(--d-danger)" }}>
          {error}
        </p>
      )}

      <div className="d-row">
        <Button variant="soft" onClick={onAskClaude}>
          Ask Claude about job
        </Button>
        {editable && otherJobs.length > 0 && !confirmRemove && (
          <Button variant="ghost" onClick={() => setConfirmRemove(true)}>
            Remove job
          </Button>
        )}
      </div>

      {confirmRemove && (
        <div
          className="d-card"
          style={{ padding: 10, borderColor: "var(--d-danger)" }}
          role="region"
          aria-label="Confirm job removal"
        >
          <span style={{ fontSize: 12 }}>
            Remove job <strong>{job.id}</strong>?
          </span>
          <div className="d-row">
            <Button
              variant="danger"
              disabled={saving}
              onClick={async () => {
                const ok = await runCommand({
                  type: "job.remove",
                  jobId: job.id,
                });
                if (ok) onClose();
              }}
            >
              Confirm removal
            </Button>
            <Button variant="ghost" onClick={() => setConfirmRemove(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
