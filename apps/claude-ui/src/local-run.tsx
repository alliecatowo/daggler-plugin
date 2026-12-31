import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Badge, Button } from "./ui/primitives";
import type { WorkflowDocument } from "./workflow-document";

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const targetSchema = z.object({
  path: z.string(),
  mode: z.enum(["draft", "file"]),
  workspace: z.string(),
  revision: z.string(),
  sha256: z.string(),
  image: z.string(),
  imageId: z.string().optional(),
  event: z.string().optional(),
  jobs: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

const runStateSchema = z.object({
  kind: z.literal("local-run"),
  evidence: z.literal("local-act"),
  status: z.enum([
    "starting",
    "running",
    "passed",
    "failed",
    "cancelled",
    "timed-out",
    "no-jobs",
  ]),
  output: z.string(),
  truncated: z.boolean().optional(),
});

type ApprovalState = {
  approvalToken: string;
  expiresAt: number;
  target: z.infer<typeof targetSchema>;
};

type RunState = {
  runHandle: string;
  status: z.infer<typeof runStateSchema>["status"];
  output: string;
  truncated: boolean;
};

function readText(result: CallToolResult, fallback: string) {
  const entry = result.content.find((c) => c.type === "text");
  return entry && "text" in entry && entry.text ? entry.text : fallback;
}

export function LocalRunPanel({
  document,
  enabled,
  readTool,
}: {
  document: WorkflowDocument;
  enabled: boolean;
  readTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
}) {
  const [approval, setApproval] = useState<ApprovalState>();
  const [run, setRun] = useState<RunState>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const requestSeq = useRef(0);

  const isDraft =
    document.sourceKind === "draft" ||
    document.source !== document.base ||
    Boolean(document.newFile);
  const active = run?.status === "starting" || run?.status === "running";
  const expired = Boolean(approval && approval.expiresAt <= now);

  useEffect(() => {
    if (!approval) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [approval]);

  useEffect(() => {
    if (!run || !active) return;
    let cancelled = false;
    let timer: number | undefined;
    const handle = run.runHandle;
    const seq = ++requestSeq.current;

    async function poll() {
      if (cancelled || window.document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void poll(), 1000);
        return;
      }
      try {
        const res = await readTool("get_local_run", { runHandle: handle });
        if (cancelled || seq !== requestSeq.current) return;
        const parsed = runStateSchema.safeParse(res.structuredContent);
        if (res.isError || !parsed.success) {
          setError(readText(res, "Could not read local run status."));
          return;
        }
        setError(undefined);
        setRun({
          runHandle: handle,
          status: parsed.data.status,
          output: parsed.data.output,
          truncated: Boolean(parsed.data.truncated),
        });
        if (
          parsed.data.status === "starting" ||
          parsed.data.status === "running"
        ) {
          timer = window.setTimeout(() => void poll(), 1000);
        }
      } catch {
        if (!cancelled && seq === requestSeq.current) {
          setError("Could not poll local run status.");
        }
      }
    }

    timer = window.setTimeout(() => void poll(), 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, readTool, run]);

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
    if (busy || active) return;
    setBusy(true);
    setError(undefined);
    setApproval(undefined);
    try {
      const res = await readTool("prepare_local_run", {
        path: document.path ?? ".github/workflows/ci.yml",
        source: document.source,
        draft: isDraft,
      });
      if (res.isError) {
        setError(readText(res, "Could not prepare local run."));
        return;
      }
      const meta = res._meta as Record<string, unknown> | undefined;
      const token = tokenSchema.safeParse(meta?.approvalToken);
      const expiresAt =
        typeof meta?.expiresAt === "number" ? meta.expiresAt : undefined;
      const target = targetSchema.safeParse(meta?.target);
      if (!token.success || !expiresAt || !target.success) {
        setError("Local runner returned an unreadable review payload.");
        return;
      }
      setNow(Date.now());
      setApproval({
        approvalToken: token.data,
        expiresAt,
        target: target.data,
      });
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!approval || expired || busy || active) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await readTool("execute_local_run", {
        approvalToken: approval.approvalToken,
      });
      if (res.isError) {
        setError(readText(res, "Local run could not start."));
        return;
      }
      const meta = res._meta as Record<string, unknown> | undefined;
      const runHandle = tokenSchema.safeParse(meta?.runHandle);
      const parsed = runStateSchema.safeParse(res.structuredContent);
      if (!runHandle.success || !parsed.success) {
        setError("Local runner returned an unreadable run receipt.");
        return;
      }
      setApproval(undefined);
      setRun({
        runHandle: runHandle.data,
        status: parsed.data.status,
        output: parsed.data.output,
        truncated: Boolean(parsed.data.truncated),
      });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!run || !active || busy) return;
    setBusy(true);
    try {
      const res = await readTool("cancel_local_run", {
        runHandle: run.runHandle,
      });
      const parsed = runStateSchema.safeParse(res.structuredContent);
      if (!res.isError && parsed.success) {
        setRun({
          runHandle: run.runHandle,
          status: parsed.data.status,
          output: parsed.data.output,
          truncated: Boolean(parsed.data.truncated),
        });
      }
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
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--d-text-muted)" }}>
          Reviews {document.path ?? ".github/workflows/ci.yml"} (
          {isDraft ? "unsaved draft" : "checkout file"}) before running in
          Docker via <code className="d-mono">act</code>.
        </p>
        <div className="d-row">
          <Button
            variant="outline"
            disabled={busy || active}
            onClick={() => void prepare()}
          >
            Prepare local run
          </Button>
          {approval && (
            <Button
              variant="primary"
              disabled={busy || expired || active}
              onClick={() => void execute()}
            >
              {expired ? "Review expired" : "Confirm and run"}
            </Button>
          )}
          {active && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void cancel()}
            >
              Cancel run
            </Button>
          )}
        </div>

        {approval && (
          <div
            className="d-card"
            style={{ background: "var(--d-bg-elevated)" }}
            aria-label="Local run review"
          >
            <strong>Review execution target</strong>
            <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
              File: <code className="d-mono">{approval.target.path}</code> (
              {approval.target.mode}) · Commit:{" "}
              <code className="d-mono">
                {approval.target.revision.slice(0, 12)}
              </code>
            </div>
            <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
              SHA-256: <code className="d-mono">{approval.target.sha256}</code>
            </div>
            <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
              Image: <code className="d-mono">{approval.target.image}</code>
              {approval.target.jobs?.length
                ? ` · Jobs: ${approval.target.jobs.join(", ")}`
                : ""}
            </div>
            <div style={{ fontSize: 12 }}>
              {expired
                ? "Approval expired — prepare a fresh review."
                : `Expires in ${Math.max(0, Math.ceil((approval.expiresAt - now) / 1000))}s`}
            </div>
          </div>
        )}

        {error && (
          <p role="alert" style={{ margin: 0, color: "var(--d-danger)" }}>
            {error}
          </p>
        )}

        {run && (
          <div
            className="d-card"
            style={{ background: "var(--d-bg-elevated)" }}
          >
            <div className="d-row">
              <strong>Run status</strong>
              <Badge
                tone={
                  run.status === "passed"
                    ? "success"
                    : run.status === "failed" || run.status === "timed-out"
                      ? "failure"
                      : active
                        ? "info"
                        : "warning"
                }
              >
                {run.status}
              </Badge>
              {run.truncated && <Badge tone="warning">Truncated</Badge>}
            </div>
            {run.output && (
              <pre className="d-source" aria-label="Local run log">
                {run.output}
              </pre>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
