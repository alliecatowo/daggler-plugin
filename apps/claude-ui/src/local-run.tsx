import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useState } from "react";
import { Badge, Button } from "./ui/primitives";
import type { WorkflowDocument } from "./workflow-document";

export function LocalRunPanel({
  document,
  enabled,
  callTool,
}: {
  document: WorkflowDocument;
  enabled: boolean;
  callTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
}) {
  const [job, setJob] = useState(document.inspection.jobs[0]?.id ?? "");
  const [status, setStatus] = useState<string>();
  const [approvalId, setApprovalId] = useState<string>();
  const [log, setLog] = useState<string>();
  const [busy, setBusy] = useState(false);

  if (!enabled) {
    return (
      <section className="d-panel" aria-label="Local runner">
        <div className="d-card">
          <h2 style={{ margin: 0 }}>Local runner unavailable</h2>
          <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
            Configure a paired workspace directory and Docker /{" "}
            <code className="d-mono">act</code> in Daggler&apos;s Claude
            extension settings to execute workflows locally.
          </p>
        </div>
      </section>
    );
  }

  async function prepare() {
    setBusy(true);
    setStatus("Preparing local run…");
    try {
      const res = await callTool("prepare_local_run", {
        path: document.path ?? ".github/workflows/ci.yml",
        source: document.source,
        jobId: job,
        event: "push",
      });
      const data = res.structuredContent as
        { approvalId?: string; digest?: string } | undefined;
      if (res.isError || !data?.approvalId) {
        const text = res.content.find((c) => c.type === "text");
        setStatus(
          text && "text" in text ? text.text : "Could not prepare local run.",
        );
        return;
      }
      setApprovalId(data.approvalId);
      setStatus("Ready to run. Review and confirm below.");
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!approvalId) return;
    setBusy(true);
    setStatus("Starting local run…");
    try {
      const res = await callTool("execute_local_run", { approvalId });
      const data = res.structuredContent as
        { status?: string; log?: string } | undefined;
      if (res.isError) {
        const text = res.content.find((c) => c.type === "text");
        setStatus(text && "text" in text ? text.text : "Local run failed.");
        return;
      }
      setApprovalId(undefined);
      setStatus(`Status: ${data?.status ?? "completed"}`);
      if (typeof data?.log === "string") setLog(data.log);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="d-panel" aria-label="Local runner">
      <div className="d-card">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Run locally with act</h2>
          <Badge tone="info">Local execution</Badge>
        </div>
        <label className="d-field" style={{ maxWidth: 260 }}>
          Job
          <select value={job} onChange={(e) => setJob(e.currentTarget.value)}>
            {document.inspection.jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name} ({j.id})
              </option>
            ))}
          </select>
        </label>
        <div className="d-row">
          <Button variant="outline" disabled={busy || !job} onClick={prepare}>
            Prepare local run
          </Button>
          {approvalId && (
            <Button variant="primary" disabled={busy} onClick={execute}>
              Confirm and run
            </Button>
          )}
        </div>
        {status && (
          <p role="status" style={{ margin: 0 }}>
            {status}
          </p>
        )}
        {log && <pre className="d-source">{log}</pre>}
      </div>
    </section>
  );
}
