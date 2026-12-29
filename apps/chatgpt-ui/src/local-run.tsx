import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import "./local-run.css";

type RunStatus =
  | "starting"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "timed-out"
  | "no-jobs";

type Review = {
  kind: "review";
  source: string;
  draft: boolean;
  token: string;
  expiresAt: number;
  target: {
    path: string;
    workspace: string;
    revision: string;
    sha256: string;
    image: string;
    imageId: string;
    event: string;
    jobs: string[];
    timeoutMs: number;
  };
};

const reviewTargetSchema = z.object({
  path: z.string(),
  workspace: z.string(),
  revision: z.string(),
  sha256: z.string(),
  image: z.string(),
  imageId: z.string(),
  event: z.string(),
  jobs: z.array(z.string()),
  timeoutMs: z.number().positive().finite(),
});

const reviewMetaSchema = z.object({
  approvalToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().finite(),
  target: reviewTargetSchema,
});

const logsSchema = z.array(
  z.object({
    level: z.enum(["info", "warning", "error"]),
    context: z.string().optional(),
    text: z.string(),
  }),
);

const runSourceSchema = z.object({
  path: z.string(),
  mode: z.enum(["file", "draft"]),
  revision: z.string(),
  sha256: z.string(),
});

const logLabels = { info: "Info", warning: "Warning", error: "Error" } as const;

type Execution = {
  kind: "execution";
  handle: string;
  status: RunStatus;
  output: string;
  source?: z.infer<typeof runSourceSchema>;
  logs?: z.infer<typeof logsSchema>;
  truncated: boolean;
};

export type LocalRunActions = { review: () => void };

type Props = {
  ref: Ref<LocalRunActions>;
  path: string;
  source: string;
  draft: boolean;
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};

function result(value: unknown): CallToolResult {
  const response = value as CallToolResult | undefined;
  if (response?.isError) {
    const content = Array.isArray(response.content) ? response.content : [];
    const message = content.find((entry) => entry.type === "text");
    throw new Error(message?.text ?? "The paired runner could not respond.");
  }
  if (!response?.structuredContent)
    throw new Error("The paired runner sent no readable evidence.");
  return response;
}

const statuses = {
  starting: "Starting",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  "timed-out": "Timed out",
  "no-jobs": "No jobs completed",
} as const;

function execution(value: unknown): Execution {
  const response = result(value);
  const data = response.structuredContent;
  const handle = response._meta?.runHandle;
  if (
    data?.kind !== "local-run" ||
    data.evidence !== "local-act" ||
    typeof data.status !== "string" ||
    !Object.hasOwn(statuses, data.status) ||
    typeof data.output !== "string" ||
    typeof data.truncated !== "boolean" ||
    typeof handle !== "string"
  )
    throw new Error("The paired runner sent an unreadable execution receipt.");
  return {
    kind: "execution",
    handle,
    status: data.status as RunStatus,
    output: data.output,
    source: runSourceSchema.safeParse(response._meta?.source).data,
    logs: logsSchema.safeParse(data.logs).data,
    truncated: data.truncated,
  };
}

export function LocalRun({ ref, path, source, draft, callTool }: Props) {
  const [state, setView] = useState<Review | Execution>();
  const view =
    state?.kind === "review" &&
    (state.target.path !== path ||
      state.source !== source ||
      state.draft !== draft)
      ? undefined
      : state;
  const [previous, setPrevious] = useState<Execution>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retry, setRetry] = useState(0);
  const requestSeq = useRef(0);
  const handle = view?.kind === "execution" ? view.handle : undefined;
  const running =
    view?.kind === "execution" &&
    (view.status === "starting" || view.status === "running");

  useEffect(() => {
    if (!handle || !running) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = execution(
          await callTool("get_local_run", { runHandle: handle }),
        );
        if (stopped) return;
        if (next.handle !== handle)
          throw new Error("The paired runner returned a different execution.");
        setError("");
        setView(next);
        if (next.status === "starting" || next.status === "running")
          timer = setTimeout(poll, 750);
      } catch (issue) {
        if (!stopped)
          setError(
            issue instanceof Error
              ? issue.message
              : "Local run updates are unavailable.",
          );
      }
    }
    timer = setTimeout(poll, 750);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [callTool, handle, running, retry]);

  async function prepare() {
    const seq = ++requestSeq.current;
    setBusy(true);
    setError("");
    if (view?.kind === "execution") setPrevious(view);
    setView(undefined);
    try {
      const response = result(
        await callTool("prepare_local_run", {
          path,
          source,
          ...(draft && { draft: true }),
        }),
      );
      if (seq !== requestSeq.current) return;
      const review = reviewMetaSchema.safeParse(response._meta);
      if (
        response.structuredContent?.kind !== "local-run-review" ||
        !review.success
      )
        throw new Error("The paired runner sent an unreadable review.");
      setView({
        kind: "review",
        source,
        draft,
        token: review.data.approvalToken,
        expiresAt: review.data.expiresAt,
        target: review.data.target,
      });
    } catch (issue) {
      if (seq === requestSeq.current) {
        setError(
          issue instanceof Error
            ? issue.message
            : "Local review is unavailable.",
        );
      }
    } finally {
      if (seq === requestSeq.current) setBusy(false);
    }
  }

  useImperativeHandle(
    ref,
    () => ({
      review() {
        if (
          !busy &&
          (!view || (view.kind === "review" && view.expiresAt <= Date.now()))
        )
          void prepare();
      },
    }),
    [busy, view, path, source, draft],
  );

  async function confirm(token: string) {
    if (view?.kind === "review" && view.expiresAt <= Date.now()) {
      setView(undefined);
      setError("This local run approval expired. Prepare a fresh review.");
      return;
    }
    const seq = ++requestSeq.current;
    setBusy(true);
    setError("");
    setCancelling(false);
    try {
      const next = execution(
        await callTool("execute_local_run", { approvalToken: token }),
      );
      if (seq === requestSeq.current) setView(next);
    } catch (issue) {
      if (seq === requestSeq.current) {
        setView(undefined);
        setError(
          issue instanceof Error
            ? issue.message
            : "The local run could not start.",
        );
      }
    } finally {
      if (seq === requestSeq.current) setBusy(false);
    }
  }

  async function cancel(runHandle: string) {
    setCancelling(true);
    setError("");
    try {
      const receipt = execution(
        await callTool("cancel_local_run", { runHandle }),
      );
      if (receipt.handle === runHandle) setView(receipt);
    } catch (issue) {
      setCancelling(false);
      setError(
        issue instanceof Error
          ? issue.message
          : "The local run could not be cancelled.",
      );
    }
    setRetry((attempt) => attempt + 1);
  }

  return (
    <section className="local-run" aria-label="Local runner">
      <header>
        <h3>Local runner</h3>
        {view?.kind === "execution" && (
          <span role="status">{statuses[view.status]}</span>
        )}
      </header>
      {!view && (
        <Button
          color="secondary"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void prepare()}
        >
          {busy
            ? "Preparing review…"
            : error
              ? "Retry review"
              : "Review local run"}
        </Button>
      )}
      {view?.kind === "review" && (
        <>
          <p>
            Plan for local Docker execution. Containers start after you confirm.
          </p>
          <dl>
            <dt>Workflow</dt>
            <dd>
              {view.target.path}
              {view.draft && " · Unsaved draft"}
            </dd>
            <dt>Paired checkout</dt>
            <dd>{view.target.workspace}</dd>
            <dt>Supporting files</dt>
            <dd>
              <code>{view.target.revision}</code>
            </dd>
            <dt>Workflow SHA-256</dt>
            <dd>
              <code>{view.target.sha256}</code>
            </dd>
            <dt>Image</dt>
            <dd>
              {view.target.image}
              <br />
              <code>{view.target.imageId}</code>
            </dd>
            <dt>Event</dt>
            <dd>
              <code>{view.target.event}</code>
            </dd>
            <dt>Jobs</dt>
            <dd>{view.target.jobs.join(", ")}</dd>
            <dt>Execution limit</dt>
            <dd>{view.target.timeoutMs / 1_000} seconds</dd>
          </dl>
          <p>
            Approval expires at{" "}
            {new Date(view.expiresAt).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
            .
          </p>
          <div className="ci-actions">
            <Button
              color="primary"
              size="sm"
              disabled={busy}
              onClick={() => void confirm(view.token)}
            >
              {busy ? "Starting…" : "Run locally"}
            </Button>
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setView(undefined)}
            >
              Dismiss
            </Button>
          </div>
        </>
      )}
      {view?.kind === "execution" && (
        <>
          <p>Local act / Docker output</p>
          {running && !view.output && <p>Waiting for output…</p>}
          <LocalRunOutput execution={view} label="Local run output" />
          <div className="ci-actions">
            {running ? (
              <>
                <Button
                  color="secondary"
                  variant="outline"
                  size="sm"
                  disabled={cancelling}
                  onClick={() => void cancel(view.handle)}
                >
                  {cancelling ? "Cancelling…" : "Cancel run"}
                </Button>
                {error && (
                  <Button
                    color="secondary"
                    size="sm"
                    onClick={() => {
                      setError("");
                      setRetry((attempt) => attempt + 1);
                    }}
                  >
                    Retry status
                  </Button>
                )}
              </>
            ) : (
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void prepare()}
              >
                Review another run
              </Button>
            )}
          </div>
        </>
      )}
      {previous && (
        <details key={previous.handle}>
          <summary>Previous local run · {statuses[previous.status]}</summary>
          <LocalRunOutput
            execution={previous}
            label="Previous local run output"
          />
        </details>
      )}
      {(view || previous) && (
        <p>
          Local results are available for the current and previous run in this
          paired session.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function LocalRunOutput({
  execution,
  label,
}: {
  execution: Execution;
  label: string;
}) {
  const { source, truncated, output, logs } = execution;
  return (
    <>
      {source && (
        <dl>
          <dt>Workflow</dt>
          <dd>
            {source.path}
            {source.mode === "draft" && " · Unsaved draft"}
          </dd>
          <dt>Supporting files</dt>
          <dd>
            <code>{source.revision}</code>
          </dd>
          <dt>Workflow SHA-256</dt>
          <dd>
            <code>{source.sha256}</code>
          </dd>
        </dl>
      )}
      {truncated && <p>Showing the most recent output.</p>}
      {(output || Boolean(logs?.length)) && (
        <pre tabIndex={0} aria-label={label}>
          {logs?.length
            ? logs.map(({ level, context, text }, index) => (
                <span className="local-run-log-line" key={index}>
                  <span className="local-run-log-level" data-level={level}>
                    {logLabels[level]}
                  </span>
                  {context && (
                    <span className="local-run-log-context">{context}</span>
                  )}{" "}
                  {text}
                </span>
              ))
            : output}
        </pre>
      )}
    </>
  );
}
