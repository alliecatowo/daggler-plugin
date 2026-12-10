import { useEffect, useState } from "react";
import { z } from "zod";
import type { WorkflowDocument } from "./workflow-document";
import type { WorkflowTool } from "./workflow-lint";

const catalogSchema = z.object({
  branch: z.string().nullable(),
  branches: z.array(z.string()),
  paths: z.array(z.string()),
  revision: z.string(),
});

export function LocalWorkspaceSelectors({
  document,
  readTool,
  openTool,
}: {
  document?: WorkflowDocument;
  readTool: WorkflowTool;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState(document?.localOrigin?.ref ?? "");
  const [catalog, setCatalog] = useState<z.infer<typeof catalogSchema>>();
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!open) return;
    let current = true;
    setCatalog(undefined);
    setMessage("");
    void readTool("list_local_workflows", ref ? { ref } : {})
      .then((result) => {
        if (result.isError) throw new Error();
        const data = catalogSchema.parse(result.structuredContent);
        if (current) setCatalog(data);
      })
      .catch(() => {
        if (current) setMessage("Could not read the paired checkout.");
      });
    return () => {
      current = false;
    };
  }, [open, ref, readTool]);
  return (
    <details
      className="local-file-picker"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {document ? "Local" : "Open workflow"}
        {document?.localOrigin?.ref
          ? " · " +
            document?.localOrigin.ref.replace(/^refs\/(heads|remotes)\//, "")
          : document?.localOrigin?.branch
            ? " · " + document?.localOrigin.branch
            : document
              ? " checkout"
              : ""}{" "}
        <span aria-hidden="true">⌄</span>
      </summary>
      {open && (
        <div className="checkout-popover">
          <label>
            Branch
            <select
              value={ref}
              onChange={(event) => setRef(event.target.value)}
            >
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
          <label>
            Workflow file
            <select
              disabled={!catalog?.paths.length}
              value=""
              onChange={(event) => {
                if (!event.target.value) return;
                setOpen(false);
                void openTool("open_local_workflow", {
                  path: event.target.value,
                  ...(ref && { ref }),
                });
              }}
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
