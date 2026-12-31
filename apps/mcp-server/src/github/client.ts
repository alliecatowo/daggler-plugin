import { isDeepStrictEqual } from "node:util";
import {
  hasFailureConclusion,
  maxRunListPage,
  runActionReviewedSha,
  repositoryWorkflowOriginSchema,
  repositoryWorkflowPath,
  type PublicationComparison,
  type PublicationComparisonInput,
  type SandboxPublishPolicy,
  type RunFilters,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import {
  MAX_WORKFLOW_SOURCE_LENGTH,
  sandboxPublicationTriggers,
} from "@daggler/workflow";
import { Octokit, type RestEndpointMethodTypes } from "@octokit/rest";
import { checkedLogUrl, logExcerpt, readLog } from "./logs.ts";
import { associatedPullRequestNumbers } from "./pull-request-associations.ts";

type RepositoryTarget = { owner: string; repo: string };
type RunTarget = RepositoryTarget & { runId: number; attempt?: number };
type VerifiedRunTarget = RunTarget & {
  expectedRepositoryId?: number;
  workflowId?: number;
  headSha?: string;
};
type Run =
  RestEndpointMethodTypes["actions"]["getWorkflowRun"]["response"]["data"];
type RunAttempt = Run & { run_attempt: number };
type Job =
  RestEndpointMethodTypes["actions"]["listJobsForWorkflowRunAttempt"]["response"]["data"]["jobs"][number];
type Repository =
  RestEndpointMethodTypes["apps"]["listInstallationReposForAuthenticatedUser"]["response"]["data"]["repositories"][number];

const apiVersion = "2026-03-10";
const maxInstallations = 100;
const maxRepoPages = 30;
const maxRepositorySearchPages = 3;
const maxJobPages = 3;
const requestTimeout = 8_000;

export class GitHubToolError extends Error {}

export class GitHubRunFilterMismatch extends GitHubToolError {}

function summarizeRepo(repository: Repository) {
  return {
    id: repository.id,
    owner: repository.owner.login,
    name: repository.name,
    private: repository.private,
    defaultBranch: repository.default_branch,
    url: `https://github.com/${repository.owner.login}/${repository.name}`,
  };
}

function checkPageUrl(
  target: RepositoryTarget,
  value: string | null | undefined,
) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const repositoryPath = `/${target.owner}/${target.repo}/`.toLowerCase();
    if (
      url.origin !== "https://github.com" ||
      url.username ||
      url.password ||
      !url.pathname.toLowerCase().startsWith(repositoryPath)
    )
      return null;
    const relative = url.pathname.slice(repositoryPath.length);
    if (
      !/^(?:runs\/[1-9]\d*|actions\/runs\/[1-9]\d*(?:\/job\/[1-9]\d*)?)\/?$/.test(
        relative,
      )
    )
      return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function hasRunAttempt(run: Run): run is RunAttempt {
  return (
    typeof run.run_attempt === "number" &&
    Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt > 0
  );
}

function summarizeRun(target: RepositoryTarget, run: RunAttempt) {
  const path = repositoryWorkflowPath.safeParse(run.path?.split("@", 1)[0]);
  return {
    id: run.id,
    ...(run.run_number && { runNumber: run.run_number }),
    ...(run.workflow_id && { workflowId: run.workflow_id }),
    ...(path.success && { path: path.data }),
    name: run.name?.trim() || "Workflow run",
    status: run.status ?? "unknown",
    conclusion: run.conclusion,
    attempt: run.run_attempt,
    branch: run.head_branch,
    headSha: run.head_sha,
    startedAt: run.run_started_at ?? null,
    updatedAt: run.updated_at,
    url: `https://github.com/${target.owner}/${target.repo}/actions/runs/${run.id}/attempts/${run.run_attempt}`,
  };
}

function assertJobMatchesRun(job: Job, run: RunAttempt) {
  if (
    job.run_id !== run.id ||
    job.head_sha?.toLowerCase() !== run.head_sha.toLowerCase() ||
    (job.run_attempt !== undefined && job.run_attempt !== run.run_attempt)
  ) {
    throw new GitHubRunFilterMismatch(
      "GitHub returned a job from a different run, attempt or commit.",
    );
  }
}

function summarizeJob(target: RunTarget, job: Job) {
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    conclusion: job.conclusion,
    startedAt: job.started_at,
    completedAt: job.completed_at,
    url: `https://github.com/${target.owner}/${target.repo}/actions/runs/${target.runId}/job/${job.id}`,
    steps: (job.steps ?? []).map((step) => ({
      number: step.number,
      name: step.name,
      status: step.status,
      conclusion: step.conclusion,
    })),
  };
}

export function githubRequestStatus(error: unknown): number | undefined {
  return error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
    ? error.status
    : undefined;
}

export function githubAuthenticationExpired(error: unknown) {
  return githubRequestStatus(error) === 401;
}

export function githubEventAccessRevoked(error: unknown) {
  return (
    error instanceof GitHubToolError ||
    [401, 404, 410].includes(githubRequestStatus(error) ?? 0)
  );
}

export function githubErrorMessage(error: unknown) {
  if (error instanceof GitHubToolError) return error.message;
  switch (githubRequestStatus(error)) {
    case 403:
      return "GitHub denied the request or rate-limited it. Check the GitHub App’s repository permissions and try again.";
    case 404:
      return "GitHub could not find the requested run, job, or workflow with your current access.";
    case 410:
      return "GitHub no longer has the requested logs.";
    case 429:
      return "GitHub rate-limited this request. Try again after the limit resets.";
    default:
      return "Daggler could not complete this request to GitHub. Try again shortly.";
  }
}

export class GitHubActions {
  readonly #api: Octokit;
  readonly #fetch: typeof fetch;

  constructor(
    token: string,
    { fetch: fetchFn = fetch }: { fetch?: typeof fetch } = {},
  ) {
    this.#fetch = fetchFn;
    this.#api = new Octokit({
      auth: token,
      userAgent: "daggler-plugin",
      request: {
        fetch: (async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          if (
            url.origin !== "https://api.github.com" ||
            url.username ||
            url.password
          ) {
            throw new Error("GitHub returned an unexpected API destination.");
          }
          const signal = init?.signal
            ? AbortSignal.any([
                init.signal,
                AbortSignal.timeout(requestTimeout),
              ])
            : AbortSignal.timeout(requestTimeout);
          const response = await fetchFn(input, {
            ...init,
            redirect: "manual",
            signal,
          });
          if (
            response.status >= 300 &&
            response.status < 400 &&
            !/\/actions\/jobs\/\d+(?:\/steps\/\d+)?\/logs$/.test(url.pathname)
          ) {
            await response.body?.cancel().catch(() => {});
            throw new Error("GitHub returned an unexpected redirect.");
          }
          return response;
        }) satisfies typeof fetch,
      },
    });
    this.#api.hook.before("request", (options) => {
      options.headers["x-github-api-version"] = apiVersion;
      options.headers.accept = "application/vnd.github+json";
    });
  }

  async *#repositories(
    owner?: string,
    {
      purpose = "read",
      pageLimit = maxRepoPages,
    }: { purpose?: "read" | "run" | "publish"; pageLimit?: number } = {},
  ) {
    let seen = 0;
    const matching = [];
    for await (const { data: installationsPage } of this.#api.paginate.iterator(
      this.#api.rest.apps.listInstallationsForAuthenticatedUser,
      { per_page: maxInstallations },
    )) {
      const installations = Array.isArray(installationsPage)
        ? installationsPage
        : ((
            installationsPage as unknown as {
              installations?: typeof installationsPage;
            }
          ).installations ?? []);
      for (const installation of installations) {
        if (++seen > maxInstallations) break;
        if (
          !installation.suspended_at &&
          (purpose === "publish"
            ? installation.permissions.contents === "write" &&
              installation.permissions.workflows === "write"
            : installation.permissions.actions === "write" ||
              (purpose === "read" &&
                installation.permissions.actions === "read")) &&
          (owner === undefined ||
            (installation.account != null &&
              "login" in installation.account &&
              installation.account.login.toLowerCase() === owner.toLowerCase()))
        ) {
          matching.push(installation);
        }
      }
      if (seen >= maxInstallations) break;
    }

    let pages = 0;
    for (const installation of matching) {
      if (pages >= pageLimit) return;
      for await (const { data } of this.#api.paginate.iterator(
        this.#api.rest.apps.listInstallationReposForAuthenticatedUser,
        { installation_id: installation.id, per_page: 100 },
      )) {
        yield* data;
        if (++pages >= pageLimit) return;
      }
    }
  }

  async getProfile() {
    const { data: user } = await this.#api.rest.users.getAuthenticated();
    return {
      id: String(user.id),
      name: user.name ?? user.login,
      nickname: user.login,
    };
  }

  async listRepositories(
    limit: number,
    search?: { query: string; owner?: string },
  ) {
    if (limit <= 0) return [];
    const normalizedQuery = search?.query.toLowerCase();
    const repositories = [];
    for await (const repository of this.#repositories(search?.owner, {
      pageLimit:
        normalizedQuery && !search?.owner
          ? maxRepositorySearchPages
          : maxRepoPages,
    })) {
      if (
        normalizedQuery &&
        !`${repository.owner.login}/${repository.name}`
          .toLowerCase()
          .includes(normalizedQuery)
      )
        continue;
      repositories.push(summarizeRepo(repository));
      if (repositories.length === limit) break;
    }
    return repositories;
  }

  async #findRepository(
    target: RepositoryTarget,
    purpose: "read" | "run" | "publish" = "read",
  ) {
    for await (const repository of this.#repositories(target.owner, {
      purpose,
    })) {
      if (
        repository.owner.login.toLowerCase() === target.owner.toLowerCase() &&
        repository.name.toLowerCase() === target.repo.toLowerCase()
      ) {
        return repository;
      }
    }
    throw new GitHubToolError(
      "This repository is not available to your GitHub App account. Install Daggler for this repository and verify your repository access.",
    );
  }

  async resolveRepository(target: RepositoryTarget) {
    const repository = await this.#findRepository(target);
    return {
      repositoryId: repository.id,
      owner: repository.owner.login,
      repo: repository.name,
    };
  }

  async #authorizeActionsRepository(
    target: RepositoryTarget,
    requirePrivate = false,
  ) {
    const repository = await this.#findRepository(target, "run");
    const params = { owner: repository.owner.login, repo: repository.name };
    const { data } = await this.#api.rest.repos.get(params);
    if (
      data.id !== repository.id ||
      data.permissions?.push !== true ||
      (requirePrivate && !data.private) ||
      data.archived ||
      data.disabled
    ) {
      throw new GitHubToolError(
        "Your connected GitHub account cannot run Actions in this repository.",
      );
    }
    return { params, repositoryId: repository.id };
  }

  async getRerunState(request: RepositoryTarget & { runId: number }) {
    const { params, repositoryId } =
      await this.#authorizeActionsRepository(request);
    // Fetch the latest run state. GitHub's rerun endpoint cannot act on a historical attempt.
    const { data: run } = await this.#api.rest.actions.getWorkflowRun({
      ...params,
      run_id: request.runId,
    });
    return {
      repositoryId,
      sourceRepositoryId: run.head_repository?.id,
      runRepositoryId: run.repository?.id,
      workflowId: run.workflow_id,
      runId: run.id,
      attempt: run.run_attempt,
      status: run.status,
      ref: run.head_branch,
      headSha: run.head_sha,
    };
  }

  async verifyRerunJob(
    target: RepositoryTarget & {
      runId: number;
      attempt: number;
      jobId: number;
      headSha: string;
    },
  ) {
    for await (const page of this.#jobPages(
      { owner: target.owner, repo: target.repo },
      { id: target.runId, run_attempt: target.attempt },
    )) {
      const job = page.find(({ id }) => id === target.jobId);
      if (!job) continue;
      if (
        job.run_id === target.runId &&
        job.head_sha?.toLowerCase() === target.headSha.toLowerCase() &&
        (job.run_attempt === undefined || job.run_attempt === target.attempt) &&
        job.status === "completed" &&
        hasFailureConclusion(job.conclusion)
      )
        return { id: job.id, name: job.name.trim() || `Job ${job.id}` };
      break;
    }
    throw new GitHubToolError(
      "GitHub did not verify a failed job at the selected run attempt and commit.",
    );
  }

  async verifySandboxPublishBase(policy: SandboxPublishPolicy) {
    const repository = await this.#findRepository(policy, "publish");
    const target = { owner: repository.owner.login, repo: repository.name };
    const { data } = await this.#api.rest.repos.get(target);
    if (
      repository.id !== policy.repositoryId ||
      data.id !== policy.repositoryId ||
      !data.private ||
      data.archived ||
      data.disabled ||
      data.permissions?.push !== true
    ) {
      throw new GitHubToolError(
        "The connected account cannot publish to this private sandbox repository.",
      );
    }
    const { data: branch } = await this.#api.rest.repos.getBranch({
      ...target,
      branch: policy.baseBranch,
    });
    if (branch.commit.sha !== policy.baseSha)
      throw new GitHubToolError(
        "The sandbox base has moved. Open the reviewed workflow at the current allowed base.",
      );
    return target;
  }

  async verifySandboxWorkflow(
    policy: SandboxPublishPolicy,
    branch: string,
    source: string,
  ) {
    const draftTriggers = sandboxPublicationTriggers(source, branch);
    if (!draftTriggers)
      throw new GitHubToolError(
        "The draft must use manual dispatch or literal push branches that exclude the publication branch.",
      );

    const target = await this.verifySandboxPublishBase(policy);
    const { data: parent } = await this.#api.rest.git.getCommit({
      ...target,
      commit_sha: policy.baseSha,
    });
    if (
      parent.sha !== policy.baseSha ||
      !runActionReviewedSha.safeParse(parent.tree.sha).success
    )
      throw new GitHubToolError(
        "GitHub did not return the reviewed commit tree.",
      );
    const { data: base } = await this.#api.rest.git.getTree({
      ...target,
      tree_sha: parent.tree.sha,
      recursive: "1",
    });
    const workflows = base.tree.filter(
      ({ path }) => path && /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path),
    );
    if (base.truncated || base.sha !== parent.tree.sha || workflows.length > 20)
      throw new GitHubToolError(
        "GitHub did not return a reviewable sandbox workflow tree.",
      );

    const validated = workflows.map((entry) => {
      if (
        entry.type !== "blob" ||
        (entry.mode !== "100644" && entry.mode !== "100755") ||
        !entry.sha ||
        !runActionReviewedSha.safeParse(entry.sha).success ||
        entry.size === undefined ||
        entry.size > MAX_WORKFLOW_SOURCE_LENGTH
      )
        throw new GitHubToolError(
          "The sandbox workflow is not a supported regular file.",
        );
      return entry;
    });

    let mode: "100644" | "100755" | undefined;
    const batchSize = 5;
    for (let offset = 0; offset < validated.length; offset += batchSize) {
      const batch = validated.slice(offset, offset + batchSize);
      const blobs = await Promise.all(
        batch.map(async (entry) => ({
          entry,
          blob: (
            await this.#api.rest.git.getBlob({
              ...target,
              file_sha: entry.sha!,
            })
          ).data,
        })),
      );
      for (const { entry, blob } of blobs) {
        if (
          blob.sha !== entry.sha ||
          blob.encoding !== "base64" ||
          typeof blob.content !== "string" ||
          blob.size !== entry.size
        )
          throw new GitHubToolError(
            "GitHub did not return the reviewed workflow blob.",
          );

        const bytes = Buffer.from(blob.content, "base64");
        if (bytes.byteLength !== entry.size)
          throw new GitHubToolError(
            "GitHub did not return complete workflow source.",
          );
        let baseSource: string;
        try {
          baseSource = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(bytes);
        } catch {
          throw new GitHubToolError(
            "The sandbox workflow is not valid UTF-8 text.",
          );
        }
        const baseTriggers = sandboxPublicationTriggers(baseSource, branch);
        if (!baseTriggers)
          throw new GitHubToolError(
            "A workflow in the pinned sandbox tree has triggers that cannot be verified to exclude publication.",
          );
        if (entry.path === policy.path) {
          if (!isDeepStrictEqual(baseTriggers, draftTriggers))
            throw new GitHubToolError(
              "The draft changes the workflow triggers. Preserve the reviewed sandbox triggers before publishing.",
            );
          mode = entry.mode as "100644" | "100755";
        }
      }
    }
    if (!mode)
      throw new GitHubToolError("The reviewed sandbox workflow is missing.");
    return { target, baseTree: parent.tree.sha, mode };
  }

  async stageSandboxWorkflow(
    policy: SandboxPublishPolicy,
    branch: string,
    source: string,
  ) {
    const { target, baseTree, mode } = await this.verifySandboxWorkflow(
      policy,
      branch,
      source,
    );
    const { data: tree } = await this.#api.rest.git.createTree({
      ...target,
      base_tree: baseTree,
      tree: [{ path: policy.path, mode, type: "blob", content: source }],
    });
    const { data: commit } = await this.#api.rest.git.createCommit({
      ...target,
      message: "Publish reviewed Daggler workflow draft",
      tree: runActionReviewedSha.parse(tree.sha),
      parents: [policy.baseSha],
    });
    if (
      commit.tree.sha !== tree.sha ||
      commit.parents.length !== 1 ||
      commit.parents[0]?.sha !== policy.baseSha
    )
      throw new GitHubToolError(
        "GitHub did not confirm the reviewed commit contents and parent.",
      );
    return runActionReviewedSha.parse(commit.sha);
  }

  async createSandboxPublicationBranch(
    policy: SandboxPublishPolicy,
    branch: string,
    sha: string,
  ) {
    if (
      !/^daggler\/publish\/[a-f0-9-]{36}-[1-9]\d*$/.test(branch) ||
      branch === policy.baseBranch
    )
      throw new GitHubToolError(
        "Publication requires a new Daggler sandbox branch.",
      );
    const target = { owner: policy.owner, repo: policy.repo };
    const ref = `refs/heads/${branch}`;
    const matches = (value: {
      ref: string;
      object: { type: string; sha: string };
    }) =>
      value.ref === ref &&
      value.object.type === "commit" &&
      value.object.sha === sha;
    try {
      const { data } = await this.#api.rest.git.createRef({
        ...target,
        ref,
        sha,
      });
      if (matches(data)) return true;
    } catch (error) {
      const status = githubRequestStatus(error);
      if (status === 401 || status === 403 || status === 429) throw error;
      // A lost receipt or a racing creation is resolved by checking the exact ref.
    }
    try {
      const { data } = await this.#api.rest.git.getRef({
        ...target,
        ref: `heads/${branch}`,
      });
      return matches(data);
    } catch (error) {
      const status = githubRequestStatus(error);
      if (status === 401 || status === 403 || status === 429) throw error;
      return false;
    }
  }

  async getSandboxDispatchState(
    request: RepositoryTarget & {
      workflowId: number;
      ref: string;
      publishedPath?: string;
      sourcePath?: string;
    },
  ) {
    const { params, repositoryId } = await this.#authorizeActionsRepository(
      request,
      Boolean(request.publishedPath),
    );
    const { data: workflow } = await this.#api.rest.actions.getWorkflow({
      ...params,
      workflow_id: request.workflowId,
    });
    if (workflow.state !== "active") {
      throw new GitHubToolError("The sandbox workflow is not active.");
    }
    if (request.sourcePath && workflow.path !== request.sourcePath)
      throw new GitHubToolError("GitHub returned a different workflow path.");
    if (request.publishedPath) {
      if (workflow.path !== request.publishedPath)
        throw new GitHubToolError(
          "GitHub returned a different published workflow path.",
        );
      const sameNameTag = await this.#api.rest.git
        .getRef({
          ...params,
          ref: `tags/${request.ref}`,
        })
        .catch((error: unknown) => {
          if (githubRequestStatus(error) !== 404) throw error;
        });
      if (sameNameTag)
        throw new GitHubToolError(
          "The published branch name also identifies a tag.",
        );
      const expected = `refs/heads/${request.ref}`;
      const { data: branch } = await this.#api.rest.git.getRef({
        ...params,
        ref: `heads/${request.ref}`,
      });
      if (branch.ref !== expected || branch.object.type !== "commit")
        throw new GitHubToolError(
          "GitHub did not return the exact published branch.",
        );
      return {
        repositoryId,
        workflowId: workflow.id,
        ref: request.ref,
        headSha: branch.object.sha,
      };
    }
    const { data: commit } = await this.#api.rest.repos.getCommit({
      ...params,
      ref: request.ref,
    });
    return {
      repositoryId,
      workflowId: workflow.id,
      ref: request.ref,
      headSha: commit.sha,
    };
  }

  async getManualDispatchWorkflow(
    request: RepositoryTarget & {
      workflowId: number;
      ref: string;
      sourcePath?: string;
    },
  ) {
    const { params, repositoryId } =
      await this.#authorizeActionsRepository(request);
    const name = request.ref.replace(/^refs\/(?:heads|tags)\//, "");
    const branchRef = `refs/heads/${name}`;
    const tagRef = `refs/tags/${name}`;
    const getRef = (ref: string) =>
      this.#api.rest.git
        .getRef({ ...params, ref: ref.slice("refs/".length) })
        .then(({ data }) => data)
        .catch((error: unknown) => {
          if (githubRequestStatus(error) !== 404) throw error;
        });
    const [{ data: workflow }, branch, tag] = await Promise.all([
      this.#api.rest.actions.getWorkflow({
        ...params,
        workflow_id: request.workflowId,
      }),
      getRef(branchRef),
      getRef(tagRef),
    ]);
    if (
      workflow.state !== "active" ||
      workflow.id !== request.workflowId ||
      !repositoryWorkflowPath.safeParse(workflow.path).success ||
      (request.sourcePath !== undefined && workflow.path !== request.sourcePath)
    )
      throw new GitHubToolError(
        "GitHub did not verify the selected active workflow and path.",
      );
    if (branch && tag)
      throw new GitHubToolError(
        "A branch and a tag share this name. Open an unambiguous ref to dispatch.",
      );
    const selected = branch ?? tag;
    if (
      !selected ||
      selected.ref !== (branch ? branchRef : tagRef) ||
      (request.ref !== name && request.ref !== selected.ref)
    )
      throw new GitHubToolError(
        "GitHub did not verify the selected branch or tag.",
      );
    let headSha: string;
    if (selected.object.type === "commit") {
      headSha = selected.object.sha;
    } else if (!branch && selected.object.type === "tag") {
      const { data: commit } = await this.#api.rest.repos.getCommit({
        ...params,
        ref: selected.ref,
      });
      headSha = commit.sha;
    } else {
      throw new GitHubToolError("The selected ref does not point to a commit.");
    }
    const source = await this.#readWorkflowFile(params, workflow.path, headSha);
    return {
      repositoryId,
      workflowId: workflow.id,
      path: workflow.path,
      ref: selected.ref,
      headSha,
      source,
    };
  }

  async verifyDispatchRun(
    request: RepositoryTarget & {
      repositoryId: number;
      workflowId: number;
      ref: string;
      headSha: string;
    },
    runId: number,
  ) {
    const { data: run } = await this.#api.rest.actions.getWorkflowRunAttempt({
      owner: request.owner,
      repo: request.repo,
      run_id: runId,
      attempt_number: 1,
    });
    if (
      run.id === runId &&
      run.run_attempt === 1 &&
      run.event === "workflow_dispatch" &&
      run.repository?.id === request.repositoryId &&
      run.head_repository?.id === request.repositoryId &&
      run.workflow_id === request.workflowId &&
      run.head_branch === request.ref.replace(/^refs\/(?:heads|tags)\//, "") &&
      run.head_sha === request.headSha
    )
      return run.run_attempt;
  }

  async postRerun(target: RepositoryTarget & { runId: number }) {
    const { status } = await this.#api.rest.actions.reRunWorkflow({
      owner: target.owner,
      repo: target.repo,
      run_id: target.runId,
      enable_debug_logging: false,
    });
    return status;
  }

  async postJobRerun(target: RepositoryTarget & { jobId: number }) {
    const { status } = await this.#api.rest.actions.reRunJobForWorkflowRun({
      owner: target.owner,
      repo: target.repo,
      job_id: target.jobId,
      enable_debug_logging: false,
    });
    return status;
  }

  async postSandboxDispatch(
    target: RepositoryTarget & {
      workflowId: number;
      ref: string;
      inputs: Record<string, string | number | boolean>;
    },
  ) {
    const response = await this.#api.rest.actions.createWorkflowDispatch({
      owner: target.owner,
      repo: target.repo,
      workflow_id: target.workflowId,
      ref: target.ref,
      inputs: target.inputs,
    });
    const data: unknown = response.data;
    return {
      status: response.status,
      runId:
        data &&
        typeof data === "object" &&
        "workflow_run_id" in data &&
        typeof data.workflow_run_id === "number" &&
        Number.isSafeInteger(data.workflow_run_id) &&
        data.workflow_run_id > 0
          ? data.workflow_run_id
          : undefined,
    };
  }

  async resolveEventScope(
    request: RepositoryTarget & {
      runId?: number;
      attempt?: number;
      workflowId?: number;
      pullRequestNumber?: number;
      conclusion?: string;
      headSha?: string;
    },
  ) {
    const repository = await this.#findRepository(request);
    const target = { owner: repository.owner.login, repo: repository.name };
    if (request.runId !== undefined) {
      const params = { ...target, run_id: request.runId };
      const { data } = await (
        request.attempt === undefined
          ? this.#api.rest.actions.getWorkflowRun(params)
          : this.#api.rest.actions.getWorkflowRunAttempt({
              ...params,
              attempt_number: request.attempt,
            })
      ).catch((error: unknown) => {
        if (
          request.headSha !== undefined &&
          [404, 410].includes(githubRequestStatus(error) ?? 0)
        ) {
          throw new GitHubRunFilterMismatch(
            "GitHub did not return this run attempt for verification.",
          );
        }
        throw error;
      });
      if (
        (data.repository?.id !== undefined &&
          data.repository.id !== repository.id) ||
        (request.workflowId !== undefined &&
          data.workflow_id !== request.workflowId)
      ) {
        throw new GitHubRunFilterMismatch(
          "That GitHub run belongs to a different repository or workflow.",
        );
      }
      if (
        (request.pullRequestNumber !== undefined &&
          !associatedPullRequestNumbers(
            data.pull_requests,
            repository.id,
          ).includes(request.pullRequestNumber)) ||
        (request.conclusion !== undefined &&
          data.conclusion !== request.conclusion) ||
        (request.headSha !== undefined &&
          (data.id !== request.runId ||
            (request.attempt !== undefined &&
              data.run_attempt !== request.attempt) ||
            data.head_sha?.toLowerCase() !== request.headSha.toLowerCase()))
      ) {
        throw new GitHubRunFilterMismatch(
          "GitHub did not verify the pull request, conclusion or commit for this run attempt.",
        );
      }
    } else if (request.workflowId !== undefined) {
      await this.#api.rest.actions.getWorkflow({
        ...target,
        workflow_id: request.workflowId,
      });
    }
    return { repositoryId: repository.id };
  }

  async #browseRepository(
    request: RepositoryTarget & { expectedRepositoryId?: number },
  ) {
    const found = await this.#findRepository(request);
    const repositoryId = found.id;
    const target = { owner: found.owner.login, repo: found.name };
    if (
      request.expectedRepositoryId !== undefined &&
      request.expectedRepositoryId !== repositoryId
    ) {
      throw new GitHubToolError(
        "The selected repository has changed. Choose a connected repository to continue.",
      );
    }
    return {
      target,
      repositoryId,
      repository: { owner: target.owner, name: target.repo },
      defaultBranch: found.default_branch,
    };
  }

  async listWorkflows(
    request: RepositoryTarget & { page: number; expectedRepositoryId?: number },
  ) {
    const { target, repositoryId, repository } =
      await this.#browseRepository(request);
    const { data, headers } = await this.#api.rest.actions.listRepoWorkflows({
      ...target,
      page: request.page,
      per_page: 20,
    });
    return {
      repository,
      expectedRepositoryId: repositoryId,
      workflows: data.workflows.map(({ id, name, path, state }) => ({
        id,
        name,
        path,
        state,
      })),
      total: data.total_count,
      page: request.page,
      hasNextPage:
        request.page < maxRunListPage &&
        (headers.link?.includes('rel="next"') ?? false),
    };
  }

  async listPullRequests(
    request: RepositoryTarget & { page: number; expectedRepositoryId?: number },
  ) {
    const { target, repositoryId, repository } =
      await this.#browseRepository(request);
    const { data, headers } = await this.#api.rest.pulls.list({
      ...target,
      state: "open",
      page: request.page,
      per_page: 20,
    });
    return {
      repository,
      expectedRepositoryId: repositoryId,
      pullRequests: data.map(({ number, title }) => ({ number, title })),
      page: request.page,
      hasNextPage:
        request.page < maxRunListPage &&
        (headers.link?.includes('rel="next"') ?? false),
    };
  }

  async listRuns(
    request: RepositoryTarget &
      RunFilters & { page: number; expectedRepositoryId?: number },
  ) {
    const { target, repositoryId, repository } =
      await this.#browseRepository(request);
    const { branch, status, workflowId, pullRequestNumber, page } = request;
    const params = { ...target, branch, status, page, per_page: 20 };
    const { data, headers } =
      workflowId === undefined
        ? await this.#api.rest.actions.listWorkflowRunsForRepo(params)
        : await this.#api.rest.actions.listWorkflowRuns({
            ...params,
            workflow_id: workflowId,
          });
    // A matching branch or SHA alone cannot identify a PR. Fork runs may have an empty association list.
    const runs =
      pullRequestNumber === undefined
        ? data.workflow_runs
        : data.workflow_runs.filter((run) =>
            associatedPullRequestNumbers(
              run.pull_requests,
              repositoryId,
            ).includes(pullRequestNumber),
          );
    return {
      repository,
      expectedRepositoryId: repositoryId,
      runs: runs.filter(hasRunAttempt).map((run) => summarizeRun(target, run)),
      total: pullRequestNumber === undefined ? data.total_count : null,
      page,
      hasNextPage:
        page < maxRunListPage &&
        (headers.link?.includes('rel="next"') ?? false),
    };
  }

  async #getRun(request: VerifiedRunTarget) {
    const { target, repository, repositoryId } =
      await this.#browseRepository(request);
    const runId = { ...target, run_id: request.runId };
    const { data: run } =
      request.attempt === undefined
        ? await this.#api.rest.actions.getWorkflowRun(runId)
        : await this.#api.rest.actions.getWorkflowRunAttempt({
            ...runId,
            attempt_number: request.attempt,
          });
    if (
      run.id !== request.runId ||
      !hasRunAttempt(run) ||
      (request.attempt !== undefined && run.run_attempt !== request.attempt) ||
      run.repository?.id !== repositoryId ||
      (request.workflowId !== undefined &&
        run.workflow_id !== request.workflowId) ||
      typeof run.head_sha !== "string" ||
      !/^[a-f\d]{40}$/i.test(run.head_sha) ||
      (request.headSha !== undefined &&
        run.head_sha.toLowerCase() !== request.headSha.toLowerCase())
    ) {
      throw new GitHubRunFilterMismatch(
        "GitHub did not verify the selected workflow run and attempt.",
      );
    }
    return {
      target,
      repository,
      repositoryId,
      run,
      summary: summarizeRun(target, run),
    };
  }

  async *#jobPages(
    target: RepositoryTarget,
    run: Pick<RunAttempt, "id" | "run_attempt">,
  ) {
    let pageCount = 0;
    for await (const { data: page } of this.#api.paginate.iterator(
      this.#api.rest.actions.listJobsForWorkflowRunAttempt,
      {
        ...target,
        run_id: run.id,
        attempt_number: run.run_attempt,
        per_page: 100,
      },
    )) {
      yield page;
      if (++pageCount >= maxJobPages) break;
    }
  }

  async getCommitChecks(request: RunTarget) {
    const { target, repository, run } = await this.#getRun(request);
    return this.#commitChecks(target, repository, run.head_sha);
  }

  async #commitChecks(
    target: RepositoryTarget,
    repository: { owner: string; name: string },
    headSha: string,
  ) {
    const { data } = await this.#api.rest.checks.listForRef({
      ...target,
      ref: headSha,
      filter: "latest",
      per_page: 50,
    });
    return {
      kind: "github-checks" as const,
      repository,
      headSha,
      total: data.total_count,
      checks: data.check_runs.map((check) => ({
        id: check.id,
        name: check.name,
        app: check.app?.name ?? null,
        startedAt: check.started_at ?? null,
        url: checkPageUrl(target, check.html_url),
        status: check.status,
        conclusion: check.conclusion,
      })),
    };
  }

  async getRunDetails(request: VerifiedRunTarget) {
    const { target, repository, run, summary } = await this.#getRun(request);
    return { repository, run: summary, ...(await this.#runJobs(target, run)) };
  }

  async #runJobs(target: RepositoryTarget, run: RunAttempt) {
    const jobs = [];
    let jobsTruncated = false;
    for await (const page of this.#jobPages(target, run)) {
      for (const job of page) {
        if (jobs.length >= 60) {
          jobsTruncated = true;
          break;
        }
        assertJobMatchesRun(job, run);
        jobs.push(summarizeJob({ ...target, runId: run.id }, job));
      }
      if (jobsTruncated) break;
    }
    return { jobs, jobsTruncated };
  }

  async comparePublicationRuns(
    request: PublicationComparisonInput,
  ): Promise<PublicationComparison> {
    const { repository, repositoryId, target } = await this.#browseRepository({
      ...request,
      expectedRepositoryId: request.repositoryId,
    });
    const { path, baseSha, commitSha, baseline, changed } = request;
    const { data: workflow } = await this.#api.rest.actions.getWorkflow({
      ...target,
      workflow_id: path.slice(path.lastIndexOf("/") + 1),
    });
    if (workflow.path !== path)
      throw new GitHubToolError("GitHub returned a different workflow path.");

    const common = {
      ...target,
      repositoryId,
      path,
      baseSha,
      commitSha,
      evidence: "github-actions" as const,
      workflowId: workflow.id,
    };
    const matches = (run: Run, headSha: string): run is RunAttempt =>
      run.head_sha === headSha &&
      run.workflow_id === workflow.id &&
      run.path?.split("@", 1)[0] === path &&
      run.repository?.id === repositoryId &&
      run.head_repository?.id === repositoryId &&
      hasRunAttempt(run);

    if (!baseline || !changed) {
      const list = async (headSha: string) => {
        const { data } = await this.#api.rest.actions.listWorkflowRuns({
          ...target,
          workflow_id: workflow.id,
          head_sha: headSha,
          per_page: 20,
        });
        return data.workflow_runs
          .filter((run): run is RunAttempt => matches(run, headSha))
          .map((run) => summarizeRun(target, run));
      };
      const [baselineRuns, changedRuns] = await Promise.all([
        list(baseSha),
        list(commitSha),
      ]);
      return {
        ...common,
        kind: "github-publication-run-candidates",
        baseline: baselineRuns,
        changed: changedRuns,
      };
    }

    const fetchAttempt = async (
      selection: NonNullable<PublicationComparisonInput["baseline"]>,
      headSha: string,
    ) => {
      const { data: run } = await this.#api.rest.actions.getWorkflowRunAttempt({
        ...target,
        run_id: selection.runId,
        attempt_number: selection.attempt,
      });
      if (
        !matches(run, headSha) ||
        run.id !== selection.runId ||
        run.run_attempt !== selection.attempt
      )
        throw new GitHubRunFilterMismatch(
          "GitHub did not verify the selected attempt for this workflow, repository and commit.",
        );
      return run;
    };
    const [baselineRun, changedRun] = await Promise.all([
      fetchAttempt(baseline, baseSha),
      fetchAttempt(changed, commitSha),
    ]);
    const evidence = async (run: RunAttempt) => {
      const [jobs, checks] = await Promise.all([
        this.#runJobs(target, run),
        this.#commitChecks(target, repository, run.head_sha).catch(
          (error: unknown) => {
            if ([403, 404, 410, 429].includes(githubRequestStatus(error) ?? 0))
              return null;
            throw error;
          },
        ),
      ]);
      return { run: summarizeRun(target, run), ...jobs, checks };
    };
    const [baselineEvidence, changedEvidence] = await Promise.all([
      evidence(baselineRun),
      evidence(changedRun),
    ]);
    return {
      ...common,
      kind: "github-publication-run-comparison",
      baseline: baselineEvidence,
      changed: changedEvidence,
    };
  }

  async getJobLog(
    request: VerifiedRunTarget & { jobId: number; stepNumber?: number },
    failedOnly = false,
  ) {
    const { target, repository, run, summary } = await this.#getRun(request);
    for await (const page of this.#jobPages(target, run)) {
      const job = page.find(({ id }) => id === request.jobId);
      if (!job) continue;
      assertJobMatchesRun(job, run);

      const jobSummary = summarizeJob({ ...target, runId: run.id }, job);
      if (failedOnly && !hasFailureConclusion(job.conclusion)) {
        throw new GitHubToolError(
          "This job has no completed failure to investigate.",
        );
      }
      if (job.status !== "completed") {
        throw new GitHubToolError(
          "Logs can be read when GitHub completes the job.",
        );
      }
      const step =
        request.stepNumber === undefined
          ? undefined
          : jobSummary.steps.find(
              ({ number }) => number === request.stepNumber,
            );
      if (request.stepNumber !== undefined && !step) {
        throw new GitHubToolError(
          "GitHub did not list that step for this job.",
        );
      }

      const logUnavailable = new GitHubToolError(
        step
          ? "GitHub could not return this step’s log. Open the log for the same job and attempt to investigate."
          : "GitHub could not return the job log. It may have expired or been deleted.",
      );
      const response = await (
        step
          ? this.#api.request(
              "GET /repos/{owner}/{repo}/actions/jobs/{job_id}/steps/{step_number}/logs",
              {
                ...target,
                job_id: job.id,
                step_number: step.number,
              },
            )
          : this.#api.rest.actions.downloadJobLogsForWorkflowRun({
              ...target,
              job_id: job.id,
            })
      ).catch((error: unknown) => {
        const status = githubRequestStatus(error);
        if (status === 404 || status === 410) throw logUnavailable;
        throw error;
      });
      const url =
        response.status === 302 && response.headers.location
          ? checkedLogUrl(response.headers.location)
          : undefined;
      if (!url)
        throw new GitHubToolError(
          "GitHub did not provide a supported log download.",
        );

      // The signed storage URL already authorizes the file. Never forward the GitHub credential.
      const download = await this.#fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeout),
      });
      if (!download.ok) {
        await download.body?.cancel();
        throw logUnavailable;
      }
      const { text, sourceTruncated } = await readLog(download);
      return {
        repository,
        run: summary,
        job: jobSummary,
        log: {
          ...logExcerpt(text, sourceTruncated),
          scope: step ? ("step" as const) : ("job" as const),
          stepNumber: step?.number ?? null,
        },
      };
    }
    throw new GitHubToolError(
      "GitHub did not list that job for this run attempt.",
    );
  }

  async listBranches(
    request: RepositoryTarget & { page: number; expectedRepositoryId?: number },
  ) {
    const { target, repositoryId, repository, defaultBranch } =
      await this.#browseRepository(request);
    const { data, headers } = await this.#api.rest.repos.listBranches({
      ...target,
      page: request.page,
      per_page: 20,
    });
    return {
      repository,
      expectedRepositoryId: repositoryId,
      branches: data.map(({ name, commit }) => ({ name, headSha: commit.sha })),
      defaultBranch,
      page: request.page,
      hasNextPage:
        request.page < maxRunListPage &&
        (headers.link?.includes('rel="next"') ?? false),
    };
  }

  async listTags(
    request: RepositoryTarget & { page: number; expectedRepositoryId?: number },
  ) {
    const { target, repositoryId, repository } =
      await this.#browseRepository(request);
    const { data, headers } = await this.#api.rest.repos.listTags({
      ...target,
      page: request.page,
      per_page: 20,
    });
    return {
      repository,
      expectedRepositoryId: repositoryId,
      page: request.page,
      tags: data.map(({ name, commit }) => ({ name, headSha: commit.sha })),
      hasNextPage:
        request.page < maxRunListPage &&
        (headers.link?.includes('rel="next"') ?? false),
    };
  }

  async getRepositoryWorkflowSource(
    request: RepositoryTarget & {
      workflowId: number;
      ref?: string;
      expectedRepositoryId?: number;
    },
  ) {
    const repository = await this.#findRepository(request);
    if (
      request.expectedRepositoryId !== undefined &&
      request.expectedRepositoryId !== repository.id
    ) {
      throw new GitHubToolError(
        "The selected repository changed. Reopen the workflow catalog.",
      );
    }
    const target = { owner: repository.owner.login, repo: repository.name };
    const ref = request.ref ?? `refs/heads/${repository.default_branch}`;
    const [{ data: workflow }, { data: commit }] = await Promise.all([
      this.#api.rest.actions.getWorkflow({
        ...target,
        workflow_id: request.workflowId,
      }),
      this.#api.rest.repos.getCommit({ ...target, ref }),
    ]);
    if (
      workflow.id !== request.workflowId ||
      !repositoryWorkflowPath.safeParse(workflow.path).success
    ) {
      throw new GitHubToolError(
        "GitHub did not return the selected workflow and a supported YAML path.",
      );
    }
    const fileOrigin = repositoryWorkflowOriginSchema.parse({
      ...target,
      workflowId: workflow.id,
      expectedRepositoryId: repository.id,
      ref,
      headSha: commit.sha.toLowerCase(),
      path: workflow.path,
    });
    const source = await this.#readWorkflowFile(
      target,
      fileOrigin.path,
      fileOrigin.headSha,
    );
    return { fileOrigin, source };
  }

  async getWorkflowSource(request: VerifiedRunTarget & { path?: string }) {
    const { target, repository, repositoryId, summary } =
      await this.#getRun(request);
    const path = summary.path;
    if (!path) {
      throw new GitHubToolError(
        "This run does not identify a workflow file in its repository.",
      );
    }
    if (request.path !== undefined && request.path !== path) {
      throw new GitHubRunFilterMismatch(
        "The workflow path changed. Reopen the run’s workflow to review its source.",
      );
    }
    const origin: RunWorkflowOrigin = {
      ...target,
      expectedRepositoryId: repositoryId,
      runId: summary.id,
      attempt: summary.attempt,
      workflowId: summary.workflowId,
      headSha: summary.headSha.toLowerCase(),
      path,
    };
    const source = await this.#readWorkflowFile(target, path, origin.headSha);
    return { repository, run: summary, path, source, origin };
  }

  async #readWorkflowFile(
    target: RepositoryTarget,
    path: string,
    headSha: string,
  ) {
    const { data } = await this.#api.rest.repos.getContent({
      ...target,
      path,
      ref: headSha,
    });
    if (
      Array.isArray(data) ||
      data.type !== "file" ||
      data.encoding !== "base64" ||
      typeof data.content !== "string" ||
      data.path !== path ||
      data.size > MAX_WORKFLOW_SOURCE_LENGTH
    ) {
      throw new GitHubToolError(
        "GitHub did not return the requested workflow YAML file at this commit.",
      );
    }
    const bytes = Buffer.from(data.content, "base64");
    if (bytes.byteLength > MAX_WORKFLOW_SOURCE_LENGTH) {
      throw new GitHubToolError("This workflow is too large to display.");
    }
    if (bytes.byteLength !== data.size) {
      throw new GitHubToolError(
        "GitHub returned incomplete workflow YAML for this commit.",
      );
    }
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      );
    } catch {
      throw new GitHubToolError(
        "The requested workflow file is not valid UTF-8 text.",
      );
    }
  }
}
