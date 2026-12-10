import type { GitHubView, SandboxControls } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useState } from "react";

export function SandboxDispatchControl({
  dispatch,
  label = "Run workflow…",
  initialOpen = false,
  prepare,
}: {
  dispatch: NonNullable<SandboxControls["dispatch"]>;
  label?: string;
  initialOpen?: boolean;
  prepare: (inputs: Record<string, string | boolean | number>) => void;
}) {
  const [editing, setEditing] = useState(initialOpen);
  const [selected, setSelected] = useState<Record<string, number>>({});
  if (!editing)
    return (
      <Button
        size="sm"
        color="secondary"
        variant="outline"
        onClick={() => setEditing(true)}
      >
        {label}
      </Button>
    );
  return (
    <form
      className="edit-form"
      onSubmit={(event) => {
        event.preventDefault();
        prepare(
          Object.fromEntries(
            Object.entries(dispatch.choices).map(([name, choices]) => [
              name,
              choices[selected[name] ?? 0],
            ]),
          ),
        );
      }}
    >
      <h3>Run on {dispatch.ref}</h3>
      <p>
        GitHub will use the reviewed commit on this ref. Review the target
        before confirming.
      </p>
      {Object.entries(dispatch.choices).map(([name, choices]) => (
        <label key={name}>
          {name}
          <select
            value={selected[name] ?? 0}
            onChange={(event) =>
              setSelected({ ...selected, [name]: Number(event.target.value) })
            }
          >
            {choices.map((value, index) => (
              <option key={index} value={index}>
                {JSON.stringify(value)}
              </option>
            ))}
          </select>
        </label>
      ))}
      <div className="ci-actions">
        <Button type="submit" color="primary" size="sm">
          Review dispatch
        </Button>
        <Button
          type="button"
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={() => setEditing(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function SandboxRunControls({
  view,
  openTool,
}: {
  view: Extract<GitHubView, { kind: "github-run" }>;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const controls = view.sandboxControls;
  if (!controls) return null;
  const dispatch = controls.dispatch;
  const repo = { owner: view.repository.owner, repo: view.repository.name };
  return (
    <div className="sandbox-controls">
      {controls.rerun && (
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          onClick={() =>
            void openTool("prepare_run_action", {
              ...repo,
              action: "rerun",
              runId: view.run.id,
              attempt: view.run.attempt,
            })
          }
        >
          Review workflow rerun
        </Button>
      )}
      {dispatch && (
        <SandboxDispatchControl
          dispatch={dispatch}
          prepare={(inputs) =>
            void openTool("prepare_run_action", {
              ...repo,
              action: "dispatch",
              ref: dispatch.ref,
              workflowId: dispatch.workflowId,
              inputs,
            })
          }
        />
      )}
    </div>
  );
}
