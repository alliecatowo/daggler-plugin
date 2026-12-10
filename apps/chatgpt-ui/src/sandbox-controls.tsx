import type { GitHubView } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useState } from "react";

export function SandboxRunControls({
  view,
  openTool,
}: {
  view: Extract<GitHubView, { kind: "github-run" }>;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<Record<string, number>>({});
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
          Review rerun
        </Button>
      )}
      {dispatch && !editing && (
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          onClick={() => setEditing(true)}
        >
          Run workflow…
        </Button>
      )}
      {dispatch && editing && (
        <form
          className="edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            const inputs = Object.fromEntries(
              Object.entries(dispatch.choices).map(([name, choices]) => [
                name,
                choices[selected[name] ?? 0],
              ]),
            );
            void openTool("prepare_run_action", {
              ...repo,
              action: "dispatch",
              ref: dispatch.ref,
              workflowId: dispatch.workflowId,
              inputs,
            });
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
                onChange={(e) =>
                  setSelected({ ...selected, [name]: Number(e.target.value) })
                }
              >
                {choices.map((value, i) => (
                  <option key={i} value={i}>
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
      )}
    </div>
  );
}
