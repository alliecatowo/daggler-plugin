import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Button } from "./ui/primitives";

const catalogSchema = z.object({
  repository: z.string().optional(),
  branch: z.string().nullable(),
  branches: z.array(z.string()),
  paths: z.array(z.string()),
  revision: z.string(),
});

export function LocalCheckoutPicker({
  readTool,
  openTool,
}: {
  readTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
  openTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
}) {
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState("");
  const [catalog, setCatalog] = useState<z.infer<typeof catalogSchema>>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(undefined);
    void readTool("list_local_workflows", ref ? { ref } : {})
      .then((res) => {
        if (cancelled) return;
        const parsed = catalogSchema.safeParse(res.structuredContent);
        if (res.isError || !parsed.success) {
          setError("Could not read the paired checkout.");
          return;
        }
        setCatalog(parsed.data);
      })
      .catch(() => {
        if (!cancelled) setError("Could not read the paired checkout.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, ref, readTool]);

  return (
    <details
      className="d-checkout-picker"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="d-btn d-btn-ghost">Local checkout</summary>
      {open && (
        <div className="d-checkout-menu" aria-label="Paired checkout">
          <label className="d-field">
            Branch
            <select value={ref} onChange={(e) => setRef(e.currentTarget.value)}>
              <option value="">
                Working tree{catalog?.branch ? ` · ${catalog.branch}` : ""}
              </option>
              {(catalog?.branches ?? []).map((value) => (
                <option key={value} value={value}>
                  {value.replace(/^refs\/(heads|remotes|tags)\//, "")}
                </option>
              ))}
            </select>
          </label>
          {error ? (
            <p role="status" style={{ margin: 0, fontSize: 12 }}>
              {error}
            </p>
          ) : !catalog ? (
            <p role="status" style={{ margin: 0, fontSize: 12 }}>
              Loading workflows…
            </p>
          ) : catalog.paths.length ? (
            <ul className="d-list">
              {catalog.paths.map((path) => (
                <li key={path}>
                  <Button
                    variant="ghost"
                    style={{ width: "100%", justifyContent: "flex-start" }}
                    onClick={() => {
                      setOpen(false);
                      void openTool("open_local_workflow", {
                        path,
                        ...(ref ? { ref } : {}),
                      });
                    }}
                  >
                    {path.split("/").pop()}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p
              style={{ margin: 0, fontSize: 12, color: "var(--d-text-muted)" }}
            >
              No workflows in .github/workflows.
            </p>
          )}
        </div>
      )}
    </details>
  );
}
