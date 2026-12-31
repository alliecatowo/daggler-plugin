import { useEffect, useState } from "react";
import {
  runDetailsSchema,
  type GitHubView,
  type LiveRun,
} from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { RunMeta, RunStatus } from "./atlas/run-row";
import type { WorkflowTool } from "./workflow-lint";

export type RunMonitorHost = {
  readTool?: WorkflowTool;
  canPin?: boolean;
  onPin?: () => Promise<boolean>;
  onUnpin?: () => Promise<boolean>;
  isPinned?: boolean;
};

export type TrackedRun = Extract<GitHubView, { kind: "github-run" }>;

const refreshInterval = 15_000;
const maxRefreshInterval = 60_000;

export function RunMonitor({
  owner,
  repo,
  run,
  readTool,
  canPin,
  onPin,
  onUnpin,
  isPinned,
  onRefresh,
}: RunMonitorHost & {
  owner: string;
  repo: string;
  run: LiveRun;
  onRefresh: (run: TrackedRun) => void;
}) {
  const [tracking, setTracking] = useState(false);
  const [pending, setPending] = useState(false);
  const [completed, setCompleted] = useState(run.status === "completed");
  const [notice, setNotice] = useState<string>();
  const [issue, setIssue] = useState<string>();
  const [retry, setRetry] = useState(0);
  const { id, attempt, headSha } = run;

  useEffect(() => {
    setCompleted(run.status === "completed");
  }, [run.status]);

  useEffect(() => {
    if (!tracking || !readTool || completed) return;
    let cancelled = false;
    let failures = 0;
    let timer: number | undefined;

    function schedule(delayMs: number) {
      if (cancelled) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.visibilityState === "hidden") {
          schedule(delayMs);
          return;
        }
        void refresh(readTool!);
      }, delayMs);
    }

    async function refresh(read: WorkflowTool) {
      try {
        const result = await read("get_workflow_run", {
          owner,
          repo,
          runId: id,
          attempt,
        });
        if (cancelled) return;
        const parsed = runDetailsSchema.safeParse(result.structuredContent);
        if (result.isError || !parsed.success) {
          failures += 1;
          setIssue(
            "Couldn’t refresh this attempt. Its last confirmed status is shown.",
          );
          if (failures <= 4) {
            schedule(
              Math.min(
                maxRefreshInterval,
                refreshInterval * 2 ** (failures - 1),
              ),
            );
          }
          return;
        }

        const next = parsed.data;
        if (
          next.repository.owner.toLowerCase() !== owner.toLowerCase() ||
          next.repository.name.toLowerCase() !== repo.toLowerCase() ||
          next.run.id !== id ||
          next.run.attempt !== attempt ||
          next.run.headSha.toLowerCase() !== headSha.toLowerCase()
        ) {
          setIssue(
            "GitHub returned a different run or attempt. Its status was kept separate.",
          );
          return;
        }

        failures = 0;
        setIssue(undefined);
        onRefresh(next);
        if (next.run.status === "completed") {
          setCompleted(true);
          setTracking(false);
        } else {
          schedule(refreshInterval);
        }
      } catch {
        if (!cancelled) {
          failures += 1;
          setIssue(
            "Couldn’t refresh this attempt. Its last confirmed status is shown.",
          );
          if (failures <= 4) {
            schedule(
              Math.min(
                maxRefreshInterval,
                refreshInterval * 2 ** (failures - 1),
              ),
            );
          }
        }
      }
    }

    setIssue(undefined);
    void refresh(readTool);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    attempt,
    completed,
    headSha,
    id,
    onRefresh,
    owner,
    readTool,
    repo,
    retry,
    tracking,
  ]);

  async function start() {
    setPending(true);
    setNotice(undefined);
    try {
      if (canPin && onPin && !(await onPin())) {
        setNotice(
          "Picture-in-picture was unavailable. This panel will track the run.",
        );
      }
    } catch {
      setNotice(
        "Picture-in-picture was unavailable. This panel will track the run.",
      );
    } finally {
      setTracking(true);
      setPending(false);
    }
  }

  async function stop() {
    setTracking(false);
    setNotice(undefined);
    if (isPinned && onUnpin && !(await onUnpin().catch(() => false))) {
      setNotice(
        "Use the host’s picture-in-picture control to close this view.",
      );
    }
  }

  if (!readTool || (!tracking && !isPinned && completed)) return null;

  if (!tracking && !isPinned) {
    return (
      <Button
        color="secondary"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => void start()}
      >
        {canPin ? "Track in picture-in-picture" : "Track run"}
      </Button>
    );
  }

  return (
    <section aria-label="Run tracker" className="ci-view">
      <header className="ci-section-title">
        <div className="ci-row-name">
          <h2>{run.name}</h2>
          <span>
            {owner}/{repo} · GitHub Actions
          </span>
          <RunMeta run={run} />
        </div>
        <span role="status">
          <RunStatus {...run} />
        </span>
      </header>
      {notice && <p role="status">{notice}</p>}
      {issue && <p role="status">{issue}</p>}
      <div className="ci-actions">
        {issue && tracking && (
          <Button
            color="secondary"
            size="sm"
            variant="outline"
            onClick={() => setRetry((value) => value + 1)}
          >
            Refresh attempt
          </Button>
        )}
        <Button
          color="secondary"
          size="sm"
          variant="ghost"
          onClick={() => void stop()}
        >
          {isPinned ? "Return to run" : "Stop tracking"}
        </Button>
      </div>
    </section>
  );
}
