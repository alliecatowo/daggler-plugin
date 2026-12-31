import {
  githubId,
  publicationComparisonSchema,
  type PublicationComparison,
  type PublishReceipt,
} from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useRef, useState, type FormEvent } from "react";
import { CheckList } from "./check-list";
import { parseGitHubUrl } from "./github-url";
import type { WorkflowTool } from "./workflow-lint";
import "./publish-run-comparison.css";

type Candidates = Extract<
  PublicationComparison,
  { kind: "github-publication-run-candidates" }
>;
type Comparison = Extract<
  PublicationComparison,
  { kind: "github-publication-run-comparison" }
>;

function matchedSelection(data: FormData, name: string) {
  const run = githubId.safeParse(Number(data.get(name)));
  const attempt = githubId.safeParse(Number(data.get(name + "Attempt")));
  if (run.success && attempt.success)
    return { runId: run.data, attempt: attempt.data };
}

function RunSelection({
  name,
  title,
  runs,
}: {
  name: "baseline" | "changed";
  title: string;
  runs: Candidates["baseline"];
}) {
  const [id, setId] = useState("");
  const run = runs.find(({ id: runId }) => String(runId) === id);
  return (
    <fieldset>
      <legend>{title}</legend>
      <label>
        GitHub run
        <select
          name={name}
          value={id}
          required
          onChange={(event) => setId(event.target.value)}
        >
          <option value="">Choose a run</option>
          {runs.map(({ id, status, conclusion, name }) => (
            <option key={id} value={id}>
              {id} · {name} · {conclusion ?? status}
            </option>
          ))}
        </select>
      </label>
      <label>
        Attempt
        <input
          key={id}
          type="number"
          name={name + "Attempt"}
          min={1}
          max={run?.attempt}
          defaultValue={run?.attempt}
          required
          disabled={!run}
        />
      </label>
    </fieldset>
  );
}

function Outcome({
  title,
  value,
  openLink,
}: {
  title: string;
  value: Comparison["baseline"];
  openLink: (url: string) => void;
}) {
  const { run, jobs, jobsTruncated, checks } = value;
  const safeUrl = parseGitHubUrl(run.url);
  return (
    <section className="publication-outcome" aria-label={title}>
      <h4>{title}</h4>
      <p>
        <code>{run.headSha}</code>
      </p>
      <p>{(run.conclusion ?? run.status).replaceAll("_", " ")}</p>
      {safeUrl && (
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          onClick={() => openLink(safeUrl)}
        >
          GitHub run {run.id} · attempt {run.attempt} ↗
        </Button>
      )}
      <h5>Jobs in this attempt</h5>
      {jobs.length ? (
        <ul>
          {jobs.map((job) => (
            <li key={job.id}>
              {job.name} · {(job.conclusion ?? job.status).replaceAll("_", " ")}
            </li>
          ))}
        </ul>
      ) : (
        <p>GitHub returned no jobs for this attempt.</p>
      )}
      {jobsTruncated && <p>Showing the first {jobs.length} jobs.</p>}
      <h5>Latest checks on this commit</h5>
      {checks ? (
        <CheckList view={checks} openLink={openLink} limit={10} />
      ) : (
        <p>GitHub did not provide commit checks with the current access.</p>
      )}
    </section>
  );
}

export function PublishRunComparison({
  receipt,
  readTool,
  openLink,
}: {
  receipt: PublishReceipt;
  readTool: WorkflowTool;
  openLink: (url: string) => void;
}) {
  const [result, setResult] = useState<PublicationComparison>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);
  const { owner, repo, repositoryId, path, baseSha } = receipt.target;
  const { commitSha } = receipt;

  async function read(selection?: {
    baseline: NonNullable<ReturnType<typeof matchedSelection>>;
    changed: NonNullable<ReturnType<typeof matchedSelection>>;
  }) {
    const seq = ++requestSeq.current;
    setBusy(true);
    setError("");
    try {
      const response = await readTool("compare_published_workflow_runs", {
        owner,
        repo,
        repositoryId,
        path,
        baseSha,
        commitSha,
        ...selection,
      });
      if (seq !== requestSeq.current) return;
      if (response.isError) {
        const entry = response.content.find((entry) => entry.type === "text");
        throw new Error(entry?.text ?? "GitHub evidence is unavailable.");
      }
      const data = publicationComparisonSchema.parse(
        response.structuredContent,
      );
      if (
        data.repositoryId !== repositoryId ||
        data.path !== path ||
        data.baseSha.toLowerCase() !== baseSha.toLowerCase() ||
        data.commitSha.toLowerCase() !== commitSha.toLowerCase()
      )
        throw new Error(
          "GitHub returned evidence for a different publication.",
        );
      if (
        selection &&
        (data.kind !== "github-publication-run-comparison" ||
          data.baseline.run.headSha.toLowerCase() !== baseSha.toLowerCase() ||
          data.changed.run.headSha.toLowerCase() !== commitSha.toLowerCase() ||
          data.baseline.run.id !== selection.baseline.runId ||
          data.baseline.run.attempt !== selection.baseline.attempt ||
          data.changed.run.id !== selection.changed.runId ||
          data.changed.run.attempt !== selection.changed.attempt)
      )
        throw new Error("GitHub returned different run attempts.");
      setResult(data);
    } catch (issue) {
      if (seq === requestSeq.current) {
        setError(
          issue instanceof Error && issue.name !== "ZodError"
            ? issue.message
            : "GitHub returned unreadable comparison evidence.",
        );
      }
    } finally {
      if (seq === requestSeq.current) setBusy(false);
    }
  }

  function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const baseline = matchedSelection(data, "baseline");
    const changed = matchedSelection(data, "changed");
    if (baseline && changed) void read({ baseline, changed });
  }

  return (
    <section
      className="publication-comparison"
      aria-label="Published workflow outcomes"
    >
      <h3>GitHub run comparison</h3>
      <Button
        color="secondary"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => void read()}
      >
        {busy
          ? "Reading GitHub…"
          : result
            ? "Refresh GitHub runs"
            : "Find GitHub runs"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {result?.kind === "github-publication-run-candidates" &&
        (!result.changed.length ? (
          <p role="status">
            Awaiting a matching GitHub run at the published commit.
          </p>
        ) : !result.baseline.length ? (
          <p role="status">
            GitHub has no matching baseline run at the reviewed commit.
          </p>
        ) : (
          <form onSubmit={compare}>
            <div className="publication-outcomes">
              <RunSelection
                name="baseline"
                title="Baseline at reviewed commit"
                runs={result.baseline}
              />
              <RunSelection
                name="changed"
                title="Run at published commit"
                runs={result.changed}
              />
            </div>
            <Button type="submit" color="primary" size="sm" disabled={busy}>
              Compare attempts
            </Button>
          </form>
        ))}
      {result?.kind === "github-publication-run-comparison" && (
        <div className="publication-outcomes">
          <Outcome
            title="Baseline attempt"
            value={result.baseline}
            openLink={openLink}
          />
          <Outcome
            title="Published-commit attempt"
            value={result.changed}
            openLink={openLink}
          />
        </div>
      )}
    </section>
  );
}
