import { useEffect, useState } from "react";
import { z } from "zod";
import type { WorkflowDocument } from "./workflow-document";
import type { WorkflowTool } from "./workflow-lint";

const catalogSchema = z.object({
  repository: z.string().optional(),
  branch: z.string().nullable(),
  branches: z.array(z.string()),
  paths: z.array(z.string()),
  revision: z.string(),
});

export function LocalWorkspaceSelectors({
  document,
  home = false,
  readTool,
  openTool,
}: {
  document?: WorkflowDocument;
  home?: boolean;
  readTool: WorkflowTool;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const origin = document?.localOrigin;
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState(origin?.ref ?? "");
  const [result, setResult] = useState<{
    ref: string;
    catalog: z.infer<typeof catalogSchema>;
  }>();
  const catalog = result?.ref === ref ? result.catalog : undefined;
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!home && !open) return;
    let current = true;
    setResult(undefined);
    setMessage("");
    void readTool("list_local_workflows", ref ? { ref } : {})
      .then((result) => {
        if (result.isError) throw new Error();
        const data = catalogSchema.parse(result.structuredContent);
        if (current) setResult({ ref, catalog: data });
      })
      .catch(() => {
        if (current) setMessage("Could not read the paired checkout.");
      });
    return () => {
      current = false;
    };
  }, [home, open, ref, readTool]);
  function openWorkflow(path: string) {
    if (!path) return;
    setOpen(false);
    void openTool("open_local_workflow", { path, ...(ref && { ref }) });
  }

  const branch = (
    <label>
      Branch
      <select value={ref} onChange={(event) => setRef(event.target.value)}>
        <option value="">
          Working tree{catalog?.branch ? " · " + catalog.branch : ""}
        </option>
        {(catalog?.branches ?? (ref ? [ref] : [])).map((value) => (
          <option value={value} key={value}>
            {value.startsWith("refs/heads/")
              ? "Local · " + value.slice(11)
              : "Origin · " + value.slice(20)}
          </option>
        ))}
      </select>
    </label>
  );

  if (home)
    return (
      <section
        className="workspace-home-card checkout-home"
        aria-label="Paired checkout"
      >
        <header>
          <h2>{catalog?.repository ?? "Paired checkout"}</h2>
          {catalog && (
            <p>
              {catalog.branch
                ? `Local checkout · ${catalog.branch}`
                : catalog.revision
                  ? "Local checkout · Detached HEAD"
                  : "Local checkout"}
            </p>
          )}
        </header>
        {branch}
        {message ? (
          <p role="status">{message}</p>
        ) : !catalog ? (
          <p role="status">Loading workflows…</p>
        ) : catalog.paths.length ? (
          <ul aria-label="Workflow files">
            {catalog.paths.map((path) => (
              <li key={path}>
                <button type="button" onClick={() => openWorkflow(path)}>
                  {path.split("/").pop()}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No workflow YAML files in .github/workflows.</p>
        )}
      </section>
    );

  return (
    <details
      className="local-file-picker"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {document ? "Local" : "Open workflow"}
        {origin?.ref
          ? " · " + origin.ref.replace(/^refs\/(heads|remotes)\//, "")
          : origin?.branch
            ? " · " + origin.branch
            : document
              ? " checkout"
              : ""}{" "}
        <span aria-hidden="true">⌄</span>
      </summary>
      {open && (
        <div className="checkout-popover">
          {branch}
          <label>
            Workflow file
            <select
              disabled={!catalog?.paths.length}
              value=""
              onChange={(event) => openWorkflow(event.target.value)}
            >
              <option value="">
                {catalog?.paths.length === 0
                  ? "No workflows on this branch"
                  : "Choose workflow…"}
              </option>
              {catalog?.paths.map((path) => (
                <option key={path} value={path}>
                  {path.split("/").pop()}
                </option>
              ))}
            </select>
          </label>
          {message && <small role="status">{message}</small>}
        </div>
      )}
    </details>
  );
}
