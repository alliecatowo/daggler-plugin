import {
  BLANK_WORKFLOW,
  stepYaml,
  workflowYaml,
  workflowStepConversionSchema,
  type JobDefinition,
  type WorkflowEditCommand,
  type WorkflowEditStep,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Branch,
  Code,
  FileCode,
  Plus,
  Terminal,
} from "@openai/apps-sdk-ui/components/Icon";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { checkout, nodeCheckSteps } from "@daggler/workflow";
import "./workflow-authoring.css";
import { ComposerSpaceHint } from "./composer-layout";
import { WorkflowSource } from "./workflow-source";

const starters = [
  {
    id: "command",
    title: "Single command",
    detail: "One job, one shell step",
    Icon: Terminal,
  },
  {
    id: "node",
    title: "Node.js tests",
    detail: "Checkout, install and test",
    Icon: Code,
  },
  {
    id: "parallel",
    title: "Parallel checks",
    detail: "Lint and test independently",
    Icon: Branch,
  },
  {
    id: "blank",
    title: "Blank workflow",
    detail: "Add your own jobs",
    Icon: FileCode,
  },
] as const;
type Starter = (typeof starters)[number]["id"];
type Trigger = Parameters<typeof workflowYaml>[1];

function starterJobs(
  starter: Starter,
  runsOn: string,
  command: string,
  lintCommand: string,
): JobDefinition[] {
  if (starter === "blank") return [];
  const job = (
    jobId: string,
    name: string,
    steps: WorkflowEditStep[],
  ): JobDefinition => ({
    type: "job.add",
    jobId,
    name,
    runsOn,
    steps,
  });
  if (starter === "command")
    return [
      job("check", "Check", [{ type: "run", name: "Run check", run: command }]),
    ];
  const setup = nodeCheckSteps.slice(0, -1);
  const test = job("test", "Test", [...setup, { type: "run", run: command }]);
  if (starter === "node") return [test];
  return [
    job("lint", "Lint", [...setup, { type: "run", run: lintCommand }]),
    test,
  ];
}

export function NewWorkflow({
  onCreate,
  launchKey,
}: {
  onCreate: (path: string, source: string) => void;
  launchKey?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const title = useId();

  useLayoutEffect(() => {
    if (launchKey && dialog.current && !dialog.current.open) {
      setOpen(true);
      dialog.current.showModal();
    }
  }, [launchKey]);

  function close() {
    dialog.current?.close();
  }

  return (
    <>
      <Button
        color="secondary"
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <Plus aria-hidden="true" /> New workflow
      </Button>
      <dialog
        ref={dialog}
        className="author-dialog"
        aria-labelledby={title}
        onClose={() => setOpen(false)}
      >
        <ComposerSpaceHint />
        {open && (
          <WorkflowForm
            title={title}
            cancel={close}
            create={(path, source) => {
              close();
              onCreate(path, source);
            }}
          />
        )}
      </dialog>
    </>
  );
}

function WorkflowForm({
  title,
  cancel,
  create,
}: {
  title: string;
  cancel: () => void;
  create: (path: string, source: string) => void;
}) {
  const [starter, setStarter] = useState<Starter>("command");
  const [name, setName] = useState("Project checks");
  const [trigger, setTrigger] = useState<Trigger>("workflow_dispatch");
  const [runner, setRunner] = useState("ubuntu-latest");
  const [commands, setCommands] = useState({
    shell: 'echo "Workflow ready"',
    test: "npm test",
  });
  const [lintCommand, setLintCommand] = useState("npm run lint");
  const [filename, setFilename] = useState<string>();
  const blank = starter === "blank";
  const suggested =
    (name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "workflow") + ".yml";
  const defaultFilename = blank ? "workflow.yml" : suggested;
  const path = ".github/workflows/" + (filename ?? defaultFilename);
  const commandKey = starter === "command" ? "shell" : "test";
  const command = commands[commandKey];
  const jobs = starterJobs(starter, runner, command, lintCommand);
  const source = blank
    ? BLANK_WORKFLOW
    : workflowYaml(name.trim(), trigger, jobs);
  const canReview = Boolean(
    blank ||
    (name.trim() &&
      command.trim() &&
      (starter !== "parallel" || lintCommand.trim())),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canReview) create(path, source);
  }

  return (
    <form onSubmit={submit}>
      <header className="author-heading">
        <FileCode aria-hidden="true" />
        <div>
          <h2 id={title}>New workflow</h2>
          <p>
            Set up the draft, then edit its jobs, steps or YAML before saving.
          </p>
        </div>
      </header>
      <div className="author-columns">
        <div className="author-fields">
          {!blank && (
            <label>
              Workflow name
              <input
                autoFocus
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
              />
            </label>
          )}
          <label>
            Workflow file
            <input
              aria-label="Workflow filename"
              value={filename ?? defaultFilename}
              required
              pattern="[A-Za-z0-9_\-][A-Za-z0-9_.\-]*\.ya?ml"
              maxLength={100}
              onChange={(e) => setFilename(e.currentTarget.value)}
            />
          </label>
          <fieldset className="starter-options">
            <legend>Start with</legend>
            {starters.map(({ id, title, detail, Icon }) => (
              <label
                key={id}
                className="starter-option"
                data-picked={id === starter}
              >
                <input
                  type="radio"
                  name="starter"
                  value={id}
                  checked={id === starter}
                  onChange={() => setStarter(id)}
                />
                <Icon aria-hidden="true" />
                <span>
                  <strong>{title}</strong>
                  <small>{detail}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {!blank && (
            <>
              <label>
                Trigger
                <select
                  aria-label="Trigger"
                  value={trigger}
                  onChange={(e) => setTrigger(e.currentTarget.value as Trigger)}
                >
                  <option value="workflow_dispatch">Manual dispatch</option>
                  <option value="pull_request">Pull request</option>
                  <option value="push">Push</option>
                </select>
              </label>
              <label>
                Runner
                <select
                  aria-label="Runner"
                  value={runner}
                  onChange={(e) => setRunner(e.currentTarget.value)}
                >
                  <option>ubuntu-latest</option>
                  <option>macos-latest</option>
                  <option>windows-latest</option>
                </select>
              </label>
              <label>
                {starter === "command" ? "Shell command" : "Test command"}
                <textarea
                  rows={2}
                  maxLength={16384}
                  required
                  value={command}
                  onChange={(event) =>
                    setCommands({
                      ...commands,
                      [commandKey]: event.currentTarget.value,
                    })
                  }
                />
              </label>
            </>
          )}
          {starter === "parallel" && (
            <label>
              Lint command
              <textarea
                rows={2}
                maxLength={16384}
                required
                value={lintCommand}
                onChange={(event) => setLintCommand(event.currentTarget.value)}
              />
            </label>
          )}
        </div>
        <div className="author-source">
          <div>
            <Code aria-hidden="true" />
            <span>{path}</span>
          </div>
          <WorkflowSource
            source={source}
            anchor={null}
            label="Generated workflow YAML"
          />
        </div>
      </div>
      <footer className="author-footer">
        <span>
          {(() => {
            const stepCount = jobs.reduce((n, j) => n + j.steps.length, 0);
            return `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"} · ${stepCount} ${stepCount === 1 ? "step" : "steps"}`;
          })()}
        </span>
        <Button
          type="button"
          color="secondary"
          variant="ghost"
          onClick={cancel}
        >
          Cancel
        </Button>
        <Button type="submit" color="primary" disabled={!canReview}>
          Review workflow
        </Button>
      </footer>
    </form>
  );
}

type BlockKind = "command" | "action" | "checkout";
export function AddStepBlock({
  jobId,
  commit,
}: {
  jobId: string;
  commit: (command: WorkflowEditCommand) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<BlockKind>("command");
  const [name, setName] = useState("");
  const [run, setRun] = useState("");
  const [uses, setUses] = useState("");
  const [pending, setPending] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const step: WorkflowEditStep =
    kind === "checkout"
      ? { ...checkout, name: name.trim() || "Check out repository" }
      : kind === "action"
        ? { type: "uses", uses: uses.trim(), name: name.trim() || undefined }
        : { type: "run", run, name: name.trim() || undefined };
  const valid =
    kind === "checkout" ||
    (kind === "command"
      ? Boolean(run.trim())
      : workflowStepConversionSchema.safeParse({
          type: "uses",
          uses: uses.trim(),
        }).success);
  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || pending) return;
    setPending(true);
    try {
      if (await commit({ type: "step.add", jobId, step })) {
        setRun("");
        setUses("");
        setName("");
        setKind("command");
        close();
      }
    } finally {
      setPending(false);
    }
  }
  return open ? (
    <form
      aria-label="Add step block"
      className="author-block author-fields"
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !pending) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <h3>Add step block</h3>
      <fieldset disabled={pending} className="author-fields">
        <label>
          Block type
          <select
            aria-label="Block type"
            autoFocus
            value={kind}
            onChange={(e) => setKind(e.currentTarget.value as BlockKind)}
          >
            <option value="command">Shell command</option>
            <option value="checkout">Checkout repository</option>
            <option value="action">GitHub Action</option>
          </select>
        </label>
        <label>
          Step name
          <input
            value={name}
            maxLength={256}
            placeholder="Optional"
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </label>
        {kind === "command" && (
          <label>
            Shell command
            <textarea
              required
              maxLength={16384}
              value={run}
              placeholder="npm test"
              onChange={(e) => setRun(e.currentTarget.value)}
            />
          </label>
        )}
        {kind === "action" && (
          <label>
            Action reference
            <input
              required
              value={uses}
              maxLength={512}
              placeholder="owner/action@version"
              onChange={(e) => setUses(e.currentTarget.value)}
            />
          </label>
        )}
        <details className="author-preview">
          <summary>Preview step YAML</summary>
          <pre>{stepYaml(step)}</pre>
        </details>
        <div className="edit-actions">
          <Button
            type="submit"
            color="primary"
            size="sm"
            disabled={!valid || pending}
          >
            Insert step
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
    </form>
  ) : (
    <Button
      ref={trigger}
      color="secondary"
      variant="outline"
      size="sm"
      onClick={() => setOpen(true)}
    >
      <Plus aria-hidden="true" /> Add step block
    </Button>
  );
}
