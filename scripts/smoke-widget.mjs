import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import {
  applyWorkflowEdit,
  BLANK_WORKFLOW,
  createWorkflowDiff,
} from "../packages/workflow/dist/index.js";
import { WORKFLOW_EXAMPLE } from "../packages/workflow/dist/example.js";

const widget = await readFile(
  new URL("../apps/chatgpt-ui/dist/index.html", import.meta.url),
  "utf8",
);
const example = {
  sourceKind: "example",
  path: ".github/workflows/ci.yml",
  source: WORKFLOW_EXAMPLE.replace(
    "on: pull_request",
    `on:
  pull_request:
    branches: [main, release]
env:
  FEATURE_ENABLED: true # keep this note
  BUILD_LABEL: fixture`,
  ).replace(
    "    name: Build",
    `    name: Build
    strategy:
      matrix:
        node: [22, 24]
        include:
          - os: macos-latest`,
  ),
};
const malformedSource =
  "name: Malformed\0 workflow\r\non: push\r\njobs: [unterminated";

const draftId = "83b6eb10-42da-4712-8be5-ff781abf1174";
const draftBase = example.source.replace(
  "        run: echo 'Checking formatting'",
  "        env: {MODE: fixture}",
);
const draftSources = [
  draftBase,
  draftBase.replace("runs-on: ubuntu-latest", "runs-on: macos-latest"),
];
draftSources.push(
  draftSources[1].replace("echo 'Running tests'", "echo 'Chat edit'"),
);
const draftResults = draftSources.map((source, revision) => ({
  content: [],
  structuredContent: {
    sourceKind: "draft",
    draftId,
    path: example.path,
    revision,
  },
  _meta: { source, diff: createWorkflowDiff(draftBase, source, example.path) },
}));
const templateDraftId = "9a358ed2-8430-4ba0-b7ce-b56125579527";
const blankDraft = {
  ...draftResults[0],
  structuredContent: {
    ...draftResults[0].structuredContent,
    creationOperationId: "a0672d06-32de-4d89-8e61-9ac4133a7d09",
  },
  _meta: { source: BLANK_WORKFLOW, diff: "" },
};
const templateDraft = {
  ...draftResults[0],
  structuredContent: {
    ...draftResults[0].structuredContent,
    draftId: templateDraftId,
    creationOperationId: "2d703f26-2f28-43b2-af6a-0d9ac0454ae9",
  },
};
const expressionDraft = {
  ...draftResults[1],
  _meta: {
    source: `name: Expression selection
on: workflow_dispatch
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Prepare inputs
        id: prepare
        run: echo prepared
      - name: Verify inputs
        if: steps.legacy.outcome == 'success'
        run: echo verified
`,
    diff: "",
  },
};
const addJobCommand = {
  type: "job.add",
  jobId: "pending_job",
  name: "Deferred build",
  runsOn: "ubuntu-latest",
  needs: ["build"],
  steps: [{ type: "run", run: "echo submitted command" }],
};
const addJobEdit = applyWorkflowEdit(
  { source: draftSources[2], revision: 2 },
  { expectedRevision: 2, commands: [addJobCommand] },
);
assert.ok(addJobEdit.ok);
const addedJobDraft = {
  ...draftResults[2],
  structuredContent: {
    ...draftResults[2].structuredContent,
    revision: addJobEdit.revision,
  },
  _meta: {
    source: addJobEdit.source,
    diff: createWorkflowDiff(draftBase, addJobEdit.source, example.path),
  },
};
const scalarDraftInitial = {
  ...draftResults[0],
  _meta: { source: example.source, diff: "" },
};
const scalarDraftSource = example.source.replace(
  "BUILD_LABEL: fixture",
  "BUILD_LABEL: reviewed",
);
const scalarDraftResult = {
  ...draftResults[1],
  _meta: {
    source: scalarDraftSource,
    diff: createWorkflowDiff(example.source, scalarDraftSource, example.path),
  },
};

const approvalToken = "A".repeat(43);
const approvalId = "380bb270-e7b2-4e4b-9493-4dd91fd3b1c6";
const rerunTarget = {
  action: "rerun",
  owner: "sample",
  repo: "sandbox",
  repositoryId: 21,
  workflowId: 34,
  ref: "main",
  headSha: "1".repeat(40),
  runId: 89,
  attempt: 2,
};
const approval = {
  content: [],
  structuredContent: {
    kind: "github-run-action-preview",
    approvalId,
    expiresAt: "2099-01-01T00:00:00.000Z",
    target: rerunTarget,
  },
  _meta: { approvalToken },
};
const receipt = {
  content: [],
  structuredContent: {
    kind: "github-run-action-receipt",
    evidence: "github-actions",
    approvalId,
    status: "accepted",
    target: rerunTarget,
    githubStatus: 201,
    runId: 89,
    url: "https://github.com/sample/sandbox/actions/runs/89",
    observedAt: "2026-12-10T00:00:00.000Z",
    message: "GitHub accepted the rerun.",
  },
};
const publishTarget = {
  owner: "sample",
  repo: "sandbox",
  repositoryId: 21,
  draftId: approvalId,
  revision: 2,
  branch: `daggler/publish/${approvalId}-2`,
  baseBranch: "main",
  baseSha: "1".repeat(40),
  path: example.path,
};
const publishReview = {
  content: [],
  structuredContent: {
    kind: "github-publish-preview",
    approvalId,
    target: publishTarget,
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  _meta: { approvalToken, diff: "+    runs-on: macos-latest" },
};
const publishReceipt = {
  content: [],
  structuredContent: {
    kind: "github-publish-receipt",
    approvalId,
    target: publishTarget,
    status: "published",
    commitSha: "2".repeat(40),
    url: `https://github.com/sample/sandbox/tree/${publishTarget.branch}`,
    dispatch: {
      workflowId: 61,
      ref: publishTarget.branch,
      choices: { suite: ["smoke"] },
    },
  },
};

const comparisonTarget = {
  kind: "github-publication-run-candidates",
  evidence: "github-actions",
  owner: publishTarget.owner,
  repo: publishTarget.repo,
  repositoryId: publishTarget.repositoryId,
  workflowId: 61,
  path: publishTarget.path,
  baseSha: publishTarget.baseSha,
  commitSha: publishReceipt.structuredContent.commitSha,
};
function comparisonRun(id, attempt, headSha, conclusion) {
  return {
    id,
    name: "Sandbox CI",
    attempt,
    status: "completed",
    conclusion,
    branch: "main",
    headSha,
    startedAt: null,
    updatedAt: "2026-12-10T17:00:00Z",
    url: `https://github.com/sample/sandbox/actions/runs/${id}/attempts/${attempt}`,
  };
}
const comparisonBaseline = comparisonRun(
  101,
  2,
  comparisonTarget.baseSha,
  "failure",
);
const comparisonPublished = comparisonRun(
  202,
  1,
  comparisonTarget.commitSha,
  "success",
);
const comparisonCandidates = {
  ...comparisonTarget,
  baseline: [comparisonBaseline],
  changed: [comparisonPublished],
};
const publishedRunTarget = {
  owner: comparisonTarget.owner,
  repo: comparisonTarget.repo,
  repositoryId: comparisonTarget.repositoryId,
  workflowId: comparisonTarget.workflowId,
  action: "dispatch",
  ref: publishTarget.branch,
  headSha: comparisonTarget.commitSha,
  publicationApprovalId: approvalId,
  inputs: { suite: "smoke" },
};
const publishedRunApproval = {
  ...approval,
  structuredContent: {
    ...approval.structuredContent,
    target: publishedRunTarget,
  },
};
const publishedRunReceipt = {
  ...receipt,
  structuredContent: {
    ...receipt.structuredContent,
    target: publishedRunTarget,
    runId: comparisonPublished.id,
    attempt: comparisonPublished.attempt,
    url: comparisonPublished.url,
    message:
      "GitHub verified the dispatched run and attempt at the published commit.",
  },
};
const comparisonResult = {
  ...comparisonTarget,
  kind: "github-publication-run-comparison",
  baseline: {
    run: comparisonBaseline,
    jobs: [
      {
        id: 3,
        name: "Baseline lint",
        status: "completed",
        conclusion: "failure",
        startedAt: null,
        completedAt: null,
        url: null,
        steps: [],
      },
    ],
    jobsTruncated: false,
    checks: null,
  },
  changed: {
    run: comparisonPublished,
    jobs: [
      {
        id: 4,
        name: "Published lint",
        status: "completed",
        conclusion: "success",
        startedAt: null,
        completedAt: null,
        url: null,
        steps: [],
      },
    ],
    jobsTruncated: false,
    checks: {
      kind: "github-checks",
      repository: {
        owner: comparisonTarget.owner,
        name: comparisonTarget.repo,
      },
      headSha: comparisonPublished.headSha,
      total: 2,
      checks: [
        {
          id: 5,
          name: "Provider checks",
          app: "GitHub Actions",
          url: "https://github.com/sample/sandbox/runs/5",
          status: "completed",
          conclusion: "success",
          startedAt: "2026-12-14T23:31:25Z",
        },
        {
          id: 6,
          name: "Provider checks",
          app: "GitHub Actions",
          url: "https://github.com/sample/sandbox/runs/6",
          status: "completed",
          conclusion: "success",
        },
      ],
    },
  },
};

const recoveryRun = {
  id: 718,
  name: "Recover after sign-in",
  status: "completed",
  conclusion: "success",
  attempt: 3,
  headSha: "d".repeat(40),
  branch: "main",
  startedAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:01:00.000Z",
  url: "https://github.com/Acme/pipeline/actions/runs/718/attempts/3",
};
const widgetWithState = widget.replace(
  "<head>",
  `<head><script>
    window.openai = {
      get widgetState() { return parent.testWidgetState; },
      setWidgetState(state) { parent.testWidgetState = state; }
    };
  </script>`,
);

const hostHtml = `<!doctype html>
<title>Local MCP Apps test host</title>
<iframe src="/widget" title="Daggler widget" style="width:100%;height:720px;border:0"></iframe>
<script>
  const frame = document.querySelector("iframe");
  const widget = frame.contentWindow;
  const send = (message) => widget.postMessage({jsonrpc: "2.0", ...message}, location.origin);
  const notify = (method, params) => send({method, params});
  const query = new URLSearchParams(location.search);
  if (query.has("scaledComposer")) {
    const starterPane = query.get("scaledComposer") === "starter";
    Object.assign(frame.style, {
      width: starterPane ? "776px" : "836px",
      height: starterPane ? "1336px" : "1334px",
      transform: "scale(0.5)",
      transformOrigin: "top left",
    });
  }
  const mode = query.get("mode") || "inline";
  const appPath = query.get("path");
  const openFile = query.has("file");
  const openScalarDraft = query.has("scalarDraft");
  const chatDraft = query.get("chatDraft");
  const openDraft = query.has("draft") || openScalarDraft || chatDraft !== null;
  const draftResults = ${JSON.stringify(draftResults)};
  const blankDraft = ${JSON.stringify(blankDraft)};
  const templateDraft = ${JSON.stringify(templateDraft)};
  let currentDraft = openScalarDraft ? ${JSON.stringify(scalarDraftInitial)} :
    chatDraft === "blank" ? blankDraft :
    chatDraft === "template" ? templateDraft :
    chatDraft === "expression" ? ${JSON.stringify(expressionDraft)} : draftResults[0];
  window.applyChatDraftEdit = () => { currentDraft = draftResults[2]; };
  window.deliverChatResult = (result) => notify("ui/notifications/tool-result", result);
  window.setChatDraft = (draft) => { currentDraft = draft; };
  window.reloadWidget = () => widget.location.reload();
  let rejectDraftReview = false;
  let unconfirmedDraftReview = false;
  let rejectModelContext = false;
  window.contextAttachment = [];
  window.rejectNextDraftReview = () => { rejectDraftReview = true; };
  window.returnUnconfirmedReview = () => { unconfirmedDraftReview = true; };
  window.rejectNextModelContext = () => { rejectModelContext = true; };
  let publishedRunAvailable = false;
  let preparedPublishedDispatch = false;
  window.revealPublishedRun = () => { publishedRunAvailable = true; };
  const github = query.has("github");
  const workspaceHome = {
    content: [],
    structuredContent: {kind: "workspace-home"},
    _meta: {githubAvailable: github}
  };
  const recoverGitHub = query.has("recoverGitHub");
  let authorized = false;
  if (recoverGitHub) frame.src = "/widget?widgetState";
  if (query.has("diagnosticContext")) frame.src = "/widget?diagnosticContext";
  if (query.has("remoteLint")) frame.src = "/widget?remoteLint";
  window.reloadAfterGitHubSignIn = () => {
    authorized = true;
    widget.location.reload();
  };
  const failDefault = query.has("failDefault");
  const lostDefault = query.has("lostDefault");
  let emptyDiscovery = query.has("emptyDiscovery");
  let delayRefresh = false;
  let failDiscovery = query.has("failDiscovery");
  let failPickerSearch = query.has("pickerSearch");
  const fileUri = "host-resource://workflow-fixture";
  const fixture = ${JSON.stringify(example)};
  if (query.has("inlineDiagnostics")) {
    fixture.sourceKind = "provided";
    fixture.source = ${JSON.stringify("name: Inline diagnostics\non: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    needs: missing\n    steps:\n      - uses: actions/setup-node@v4.4.0\n      - run: npm ci\n")};
  }
  if (query.has("malformed")) {
    fixture.sourceKind = "provided";
    fixture.source = ${JSON.stringify(malformedSource)};
    fixture.githubSnapshot = {
      owner: "Acme", repo: "pipeline", runId: 1, attempt: 1, headSha: "f".repeat(40)
    };
  }
  let fileText = query.has("crlf")
    ? fixture.source.replaceAll("\\n", "\\r\\n")
    : fixture.source;
  let etag = "fixture-1";
  window.requests = [];
  window.setDisplayMode = (displayMode) => {
    notify("ui/notifications/host-context-changed", {displayMode});
  };
  window.setHostStyles = (variables) => {
    notify("ui/notifications/host-context-changed", {styles: {variables}});
  };
  window.setComposerRectangle = (rectangle) => {
    document.getElementById("test-floating-composer")?.remove();
    if (rectangle) {
      const cover = document.createElement("div");
      cover.id = "test-floating-composer";
      const frameRect = frame.getBoundingClientRect();
      Object.assign(cover.style, {
        position: "fixed",
        left: frameRect.x + rectangle.x + "px",
        top: frameRect.y + rectangle.y + "px",
        width: rectangle.width + "px",
        height: rectangle.height + "px",
        zIndex: 100,
      });
      document.body.append(cover);
    }
    notify("ui/notifications/host-context-changed", {
      "openai/occludingRects": rectangle ? [rectangle] : [],
    });
  };
  window.openAppPath = (url) => {
    notify("ui/notifications/host-context-changed", {"openai/deepLink": {url}});
  };
  window.addEventListener("message", async (event) => {
    if (event.source !== widget || event.origin !== location.origin) return;
    const { id, method, params } = event.data;
    window.requests.push({method, params});
    if (method === "ui/initialize") {
      send({id, result: {
        protocolVersion: params.protocolVersion,
        hostInfo: {name: "Local MCP Apps test host", version: "1.0.0"},
        hostCapabilities: {
          ...(!query.has("noMessage") && {message: {text: {}}}),
          ...(openFile && {serverResources: {}}),
          ...(query.has("selectionContext") && {updateModelContext: {text: {}}}),
          experimental: {...(!query.has("baseMessage") && !query.has("noMessage") && {"openai/message": {}}), ...(openFile && {"openai/resource": {}}), ...(query.has("selectionContext") && {"openai/modelContext": {}})}
        },
        hostContext: {
          theme: query.get("theme") || (openDraft ? "light" : "dark"),
          ...(query.has("hostStyles") && {styles: {variables: {
            "--color-background-primary": "#171a1f",
            "--color-text-primary": "#ebeff5",
            "--color-border-primary": "#4b5260"
          }}}),
          displayMode: mode,
          ...(appPath !== null && {"openai/deepLink": {url: appPath}}),
          availableDisplayModes: query.has("noFullscreen") ? ["inline"] : ["inline", "fullscreen"]
        }
      }});
    }
    if (method === "ui/notifications/initialized") {
      if (openFile) {
        notify("ui/notifications/tool-input", {
          arguments: {file: {name: fixture.path, resourceUri: fileUri}}
        });
      } else if (!query.has("sidebarNoResult")) {
        notify("ui/notifications/tool-result", openDraft
          ? currentDraft
          : query.has("approval") ? ${JSON.stringify(approval)}
          : query.has("publish") ? ${JSON.stringify(publishReview)}
          : github ? workspaceHome
          : {content: [], structuredContent: fixture});
      }
    }
    if (method === "resources/read" && params.uri === fileUri) {
      send({id, result: {contents: [{
        uri: fileUri, text: fileText, _meta: {"openai/resource": {etag, writable: true}}
      }]}});
    }
    if (method === "openai/resources/write" && params.uri === fileUri) {
      if (params.ifMatch !== etag || etag === "fixture-2") {
        send({id, result: {outcome: "conflict", etag: "external-3"}});
      } else {
        fileText = params.text;
        etag = "fixture-2";
        const confirmSave = () => send({id, result: {outcome: "saved", etag}});
        if (query.has("crlf")) window.confirmFileSave = confirmSave;
        else confirmSave();
      }
    }
    if (method === "tools/call" && openDraft &&
        ["get_workflow_draft", "apply_workflow_edit", "review_workflow_draft"].includes(params.name)) {
      const args = params.arguments;
      if (args.draftId !== currentDraft.structuredContent.draftId) return;
      if (params.name === "get_workflow_draft") send({id, result: currentDraft});
      if (params.name === "apply_workflow_edit" && args.commands[0].type === "job.add") {
        window.completeAddJob = () => {
          if (args.expectedRevision !== currentDraft.structuredContent.revision) {
            send({id, result: {
              isError: true,
              content: [{type: "text", text: "The workflow changed before this edit. Refresh it and try again."}],
              _meta: {code: "REVISION_CONFLICT"},
            }});
            return;
          }
          currentDraft = ${JSON.stringify(addedJobDraft)};
          send({id, result: currentDraft});
        };
      }
      if (params.name === "apply_workflow_edit" &&
          args.commands[0].type === "yaml.setScalar" &&
          args.expectedRevision === currentDraft.structuredContent.revision) {
        currentDraft = ${JSON.stringify(scalarDraftResult)};
        send({id, result: currentDraft});
      }
      if (params.name === "apply_workflow_edit" &&
          args.commands[0].type === "job.setRunner" &&
          args.commands[0].jobId === "build" &&
          args.commands[0].runsOn === "macos-latest") {
        currentDraft = draftResults[1];
        send({id, result: currentDraft});
      }
      if (params.name === "review_workflow_draft" && args.decision === "accept") {
        if (unconfirmedDraftReview) {
          unconfirmedDraftReview = false;
          send({id, result: currentDraft});
          return;
        }
        if (rejectDraftReview) {
          rejectDraftReview = false;
          send({id, error: {code: -32601, message: "Internal host diagnostic"}});
          return;
        }
        if (args.expectedRevision !== currentDraft.structuredContent.revision) {
          send({id, result: {isError: true, content: [{type: "text", text: "The draft changed during review. Refresh the diff."}], _meta: {code: "REVISION_CONFLICT"}}});
        } else {
          currentDraft.structuredContent.accepted = true;
          send({id, result: currentDraft});
        }
      }
      if (params.name === "review_workflow_draft" && args.decision === "discard" &&
          args.expectedRevision === currentDraft.structuredContent.revision) {
        currentDraft = {
          ...currentDraft,
          structuredContent: {
            ...currentDraft.structuredContent,
            revision: args.expectedRevision + 1,
            accepted: undefined,
          },
          _meta: { source: draftResults[0]._meta.source, diff: "" },
        };
        send({id, result: currentDraft});
      }
    }
    if (method === "tools/call" && params.name === "prepare_run_action" && params.arguments.publicationApprovalId) {
      preparedPublishedDispatch = true;
      send({id, result: ${JSON.stringify(publishedRunApproval)}});
    }
    if (method === "tools/call" && params.name === "confirm_run_action") {
      send({id, result: preparedPublishedDispatch ? ${JSON.stringify(publishedRunReceipt)} : ${JSON.stringify(receipt)}});
    }
    if (method === "tools/call" && params.name === "confirm_workflow_publish") {
      send({id, result: ${JSON.stringify(publishReceipt)}});
    }
    if (method === "tools/call" && params.name === "compare_published_workflow_runs") {
      const candidates = ${JSON.stringify(comparisonCandidates)};
      const result = params.arguments.baseline && params.arguments.changed
        ? ${JSON.stringify(comparisonResult)}
        : { ...candidates, changed: publishedRunAvailable ? candidates.changed : [] };
      send({id, result: {content: [], structuredContent: result}});
    }
    if (method === "tools/call" && params.name === "get_workflow_environment") {
      send({id, result: {content: [], structuredContent: {
        transport: "http", localRun: false, githubAvailable: github,
        actionlint: query.has("remoteLint") ? {available: true, version: "1.7.12"} : {available: false}
      }}});
    }
    if (method === "tools/call" && params.name === "open_github_actions_workflow_home") {
      send({id, result: workspaceHome});
    }
    if (method === "ui/request-display-mode") {
      if (query.has("rejectFullscreen")) send({id, error: {code: -32602, message: "Denied"}});
      else send({id, result: {mode: query.has("inlineOnly") ? "inline" : params.mode}});
    }
    if (method === "ui/message") {
      const target = params._meta?.["openai/message"]?.target;
      if (query.has("rejectMessage") ||
          (query.has("rejectActiveMessage") && target === "active"))
        send({id, result: {isError: true}});
      else send({id, result: {}});
    }
    if (method === "ui/update-model-context") {
      if (rejectModelContext) {
        rejectModelContext = false;
        send({id, error: {code: -32602, message: "Context denied"}});
      } else {
        window.contextAttachment = params.content;
        send({id, result: {}});
      }
    }
    if (method === "tools/call" && params.name === "get_open_workflow_path") {
      const path = query.has("selectionContext") && !query.has("unpaired") ? fixture.path : undefined;
      send({id, result: {content: [], structuredContent: path ? {path} : {}}});
    }
    if (method === "tools/call" && params.name === "lint_workflow_actionlint" &&
        (query.has("diagnosticContext") || query.has("remoteLint"))) {
      const {source, revision} = params.arguments;
      const diagnostics = source.includes("concurrncy") ? [{
        code: "actionlint/syntax-check", severity: "error", line: 12, column: 3,
        message: 'unexpected key "concurrncy" near fixture-private-source'
      }] : source.includes("steps.legacy.outcome") ? [{
        code: "actionlint/expression", severity: "error", line: 13, column: 13,
        message: 'property "legacy" is not defined'
      }] : [];
      send({id, result: {content: [], structuredContent: {revision, version: "1.7.12", diagnostics}}});
    }
    if (github && method === "tools/call" && params.name === "list_repositories") {
      if (emptyDiscovery) {
        emptyDiscovery = false;
        delayRefresh = true;
        send({id, result: {content: [], structuredContent: {
          kind: "github-repositories", repositories: [], defaultRepositoryUnavailable: true
        }}});
        return;
      }
      if (delayRefresh) {
        delayRefresh = false;
        await new Promise((resolve) => { window.releaseDiscovery = resolve; });
      }
      if (failDiscovery && params.arguments.includeDefault === true) {
        failDiscovery = false;
        send({id, result: {
          isError: true, content: [{type: "text", text: "GitHub is temporarily unavailable."}]
        }});
        return;
      }
      const search = params.arguments.query;
      if (failPickerSearch && search === "Acme/archived-fixture") {
        failPickerSearch = false;
        send({id, result: {
          isError: true, content: [{type: "text", text: "Could not finish the repository search."}]
        }});
        return;
      }
      const names = search ? ["pipeline", "other", "archived-fixture"] : ["pipeline", "other"];
      const repositories = names.map((name, index) => ({
        id: 70 + index, owner: "Acme", name, private: true, defaultBranch: "main",
        url: "https://github.com/Acme/" + name
      })).filter(({name}) => (
        (!lostDefault || name !== "pipeline") &&
        (!search || ("Acme/" + name).toLowerCase().includes(search.toLowerCase()))
      ));
      const defaultRepository = params.arguments.includeDefault && !lostDefault && !search
        ? {owner: "Acme", repo: "pipeline", repositoryId: 70}
        : undefined;
      send({id, result: {
        content: [], structuredContent: {
          kind: "github-repositories",
          repositories,
          query: search,
          defaultRepository,
          ...(params.arguments.includeDefault && lostDefault && {defaultRepositoryUnavailable: true})
        }
      }});
    }
    if (github && method === "tools/call" && params.name === "list_workflow_runs") {
      if (failDefault && params.arguments.expectedRepositoryId === 70) {
        send({id, result: {
          isError: true, content: [{type: "text", text: "This repository is unavailable."}]
        }});
        return;
      }
      const deliverRuns = () => send({id, result: {content: [], structuredContent: {
        kind: "github-runs", evidence: "github-actions",
        repository: {owner: params.arguments.owner, name: params.arguments.repo},
        runs: recoverGitHub ? [${JSON.stringify(recoveryRun)}] : [],
        total: recoverGitHub ? 1 : 0, page: 1
      }}});
      if (query.has("delayRuns")) window.releaseRuns = deliverRuns;
      else deliverRuns();
    }
    if (recoverGitHub && method === "tools/call" && params.name === "get_workflow_run") {
      if (!authorized) {
        send({id, result: {
          isError: true,
          content: [{type: "text", text: "Connect GitHub to inspect this run."}],
          _meta: {"mcp/www_authenticate": ['Bearer error="insufficient_scope", error_description="Connect GitHub"']}
        }});
        return;
      }
      send({id, result: {content: [], structuredContent: {
        kind: "github-run", evidence: "github-actions",
        repository: {owner: "Acme", name: "pipeline"},
        run: ${JSON.stringify(recoveryRun)}, jobs: [], jobsTruncated: false
      }}});
    }
  });
</script>`;

const server = createServer((request, response) => {
  const path = request.url?.split("?")[0];
  if (path !== "/" && path !== "/widget") {
    response.writeHead(404).end();
    return;
  }
  let widgetSource =
    request.url === "/widget?widgetState" ? widgetWithState : widget;
  if (request.url === "/widget?diagnosticContext") {
    widgetSource = widget.replace(
      "<head>",
      `<head><meta name="daggler-environment" content='{"transport":"stdio","localRun":true,"actionlint":{"available":true}}'>`,
    );
  }
  if (request.url === "/widget?remoteLint") {
    widgetSource = widget.replace(
      "<head>",
      `<head><meta name="daggler-environment" content='{"transport":"http","localRun":false,"actionlint":{"available":true,"version":"1.7.12"}}'>`,
    );
  }
  response
    .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    .end(path === "/widget" ? widgetSource : hostHtml);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(url);

  const app = page.frameLocator('iframe[title="Daggler widget"]');
  const card = app.getByRole("main", { name: "Daggler result" });
  const workspace = app.getByRole("group", { name: "Workflow view" });
  await card.getByRole("heading", { name: "ci.yml" }).waitFor();
  assert.equal(await app.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await workspace.count(), 0);

  await page.goto(`${url}/?hostStyles`);
  await card.getByRole("heading", { name: "ci.yml" }).waitFor();
  const readColors = () =>
    card.evaluate((element) => {
      const { backgroundColor, color, borderTopColor } =
        getComputedStyle(element);
      return { backgroundColor, color, borderTopColor };
    });
  assert.deepEqual(await readColors(), {
    backgroundColor: "rgb(23, 26, 31)",
    color: "rgb(235, 239, 245)",
    borderTopColor: "rgb(75, 82, 96)",
  });
  await page.evaluate(() =>
    window.setHostStyles({ "--color-background-primary": "#20262c" }),
  );
  await page.waitForFunction(() => {
    const frame = document.querySelector('iframe[title="Daggler widget"]');
    const card = frame.contentDocument.querySelector(".inline-card");
    return getComputedStyle(card).backgroundColor === "rgb(32, 38, 44)";
  });
  assert.deepEqual(await readColors(), {
    backgroundColor: "rgb(32, 38, 44)",
    color: "rgb(235, 239, 245)",
    borderTopColor: "rgb(75, 82, 96)",
  });

  await page.goto(url);
  await card.getByRole("button", { name: "Explain workflow" }).click();
  await card.getByText("Follow-up added to your composer.").waitFor();
  const message = await page.evaluate(
    () => window.requests.find(({ method }) => method === "ui/message")?.params,
  );
  assert.equal(message._meta["openai/message"].send, false);
  assert.match(message.content[0].text, /example workflow/);

  await card.getByRole("button", { name: "Explore workflow" }).click();
  await workspace.waitFor();
  const displayMode = await page.evaluate(
    () =>
      window.requests.find(({ method }) => method === "ui/request-display-mode")
        ?.params.mode,
  );
  assert.equal(displayMode, "fullscreen");
  const graph = workspace.getByRole("button", { name: "Graph", exact: true });
  const yaml = workspace.getByRole("button", { name: "YAML", exact: true });
  const diff = workspace.getByRole("button", { name: "Diff", exact: true });
  const yamlSource = app.getByLabel("Workflow YAML");
  const editableYaml = app.getByRole("textbox", { name: "Workflow YAML" });
  const sourcePane = app.getByRole("region", { name: "YAML source" });
  const editorText = async () =>
    (await editableYaml.locator(".cm-line").allTextContents()).join("\n");
  await yaml.click();
  await editableYaml.locator(".yaml-key").first().waitFor();
  const yamlValue = editableYaml
    .locator(".yaml-string")
    .getByText("Pull request checks", { exact: true });
  assert.ok(
    await yamlValue.evaluate((value) => {
      const editor = value.closest(".cm-content");
      return (
        editor &&
        getComputedStyle(value).color !== getComputedStyle(editor).color
      );
    }),
  );
  assert.match(await editorText(), /name: Pull request checks/);
  assert.equal(
    await workspace
      .getByRole("button", { name: "Blocks", exact: true })
      .count(),
    0,
  );
  assert.equal(await sourcePane.locator(".yaml-source").count(), 0);
  const outline = app.getByRole("table", { name: "YAML outline fields" });
  const outlinePane = app.getByRole("region", { name: "YAML outline" });
  const divider = app.getByRole("separator", { name: "Resize YAML panes" });
  const narrowOutline = await outlinePane.boundingBox();
  const narrowSource = await sourcePane.boundingBox();
  assert.ok(narrowSource.x > narrowOutline.x);
  assert.equal(narrowSource.y, narrowOutline.y);
  await page.setViewportSize({ width: 1_200, height: 640 });
  const wideOutline = await outlinePane.boundingBox();
  const wideSource = await sourcePane.boundingBox();
  assert.ok(wideSource.x > wideOutline.x);
  assert.equal(wideSource.y, wideOutline.y);
  await divider.press("ArrowRight");
  assert.ok((await outlinePane.boundingBox()).width > wideOutline.width);
  await divider.press("Home");
  assert.equal(await divider.getAttribute("aria-valuenow"), "25");
  const handle = await divider.boundingBox();
  const handleX = handle.x + handle.width / 2;
  const handleY = handle.y + 50;
  await page.mouse.move(handleX, handleY);
  await page.mouse.down();
  await page.mouse.move(handleX + 240, handleY, { steps: 8 });
  await page.mouse.up();
  assert.ok(Number(await divider.getAttribute("aria-valuenow")) >= 44);
  assert.ok((await sourcePane.boundingBox()).width < wideSource.width);
  await page.setViewportSize({ width: 390, height: 640 });
  const field = (key) =>
    outline.getByRole("button", { name: `Expand ${key}`, exact: true });
  const jump = (key) =>
    outline.getByRole("button", { name: `Go to ${key},`, exact: false });
  assert.deepEqual(await outline.getByRole("columnheader").allTextContents(), [
    "Key",
    "Value",
  ]);
  assert.equal(await jump("pull_request").count(), 0);
  await field("on").press("Enter");
  await field("pull_request").press("Enter");
  await field("branches").press("Enter");
  const mainBranch = jump("[0]");
  assert.match(
    await mainBranch.locator("xpath=ancestor::tr").textContent(),
    /main/,
  );
  await mainBranch.press("Enter");
  const focusedLine = app.locator(".cm-editor.cm-focused .cm-activeLine");
  await focusedLine.waitFor();
  assert.equal(
    await focusedLine.textContent(),
    "    branches: [main, release]",
  );
  assert.equal(await mainBranch.getAttribute("aria-current"), "true");
  await app.getByRole("button", { name: "Back to outline" }).press("Enter");
  assert.equal(
    await mainBranch.evaluate(
      (button) => button === button.ownerDocument.activeElement,
    ),
    true,
  );
  await outline
    .getByRole("button", { name: "Collapse on", exact: true })
    .press("Enter");
  assert.equal(await jump("pull_request").count(), 0);

  await field("jobs").click();
  await field("build").click();
  await field("strategy").click();
  await field("matrix").click();
  await field("node").click();
  const firstNodeVersion = jump("[0]");
  assert.match(
    await firstNodeVersion.locator("xpath=ancestor::tr").textContent(),
    /22/,
  );
  await firstNodeVersion.press("Enter");
  assert.equal(await focusedLine.textContent(), "        node: [22, 24]");
  await field("include").click();
  await field("[0]").click();
  await jump("os").press("Enter");
  assert.equal(await focusedLine.textContent(), "          - os: macos-latest");
  assert.match(await editorText(), /node: \[22, 24\]/);
  await yaml.click();
  assert.match(await editorText(), /name: Pull request checks/);
  assert.equal(await diff.count(), 0);
  assert.equal(
    await page.evaluate(() =>
      window.requests.some(({ method }) =>
        ["tools/call", "openai/resources/write"].includes(method),
      ),
    ),
    false,
  );
  await app.locator(".cm-lineNumbers").waitFor();

  await page.evaluate(() => window.setDisplayMode("inline"));
  await card.getByRole("button", { name: "Explore workflow" }).waitFor();

  const diagnostics = app.locator('details[aria-label="Diagnostics"]');
  const expandDiagnostics = async () => {
    const lint = app.getByRole("button", { name: "Lint", exact: true });
    if ((await lint.getAttribute("aria-expanded")) !== "true")
      await lint.press("Enter");
    await diagnostics.locator("summary").waitFor();
    if ((await diagnostics.getAttribute("open")) === null)
      await diagnostics.locator("summary").press("Enter");
  };
  await page.goto(`${url}/?mode=fullscreen&malformed`);
  await expandDiagnostics();
  await diagnostics.getByRole("button", { name: /YAML line 3/ }).press("Enter");
  const malformedAnchor = yamlSource.locator(".source-anchor");
  assert.equal(await yamlSource.locator("code").textContent(), malformedSource);
  assert.ok(
    "jobs: [unterminated".includes(await malformedAnchor.textContent()),
  );
  assert.equal(
    await malformedAnchor.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
    true,
  );

  await page.goto(`${url}/?mode=fullscreen`);
  await workspace.waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(await app.getByRole("button", { name: "Open YAML" }).count(), 0);

  const build = app.getByRole("group", { name: "Inspect Build job" });
  await build.click();
  const graphRegion = app.locator(".react-flow");
  await graphRegion.locator(".react-flow__edge").nth(2).waitFor();
  const buildTile = build.locator(".atlas-job");
  await buildTile.hover();
  const originalPosition = await build.evaluate((node) => node.style.transform);
  const box = await buildTile.boundingBox();
  assert.ok(box);
  await graphRegion.evaluate((graph) => {
    window.dragVisibilityLost = false;
    window.dragObserver = new MutationObserver(() => {
      const jobs = [...graph.querySelectorAll(".react-flow__node")];
      if (
        jobs.length !== 4 ||
        jobs.some((node) => getComputedStyle(node).visibility !== "visible") ||
        graph.querySelectorAll(".react-flow__edge").length !== 3
      ) {
        window.dragVisibilityLost = true;
      }
    });
    window.dragObserver.observe(graph, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style"],
    });
  });
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 24, { steps: 12 });
  await page.mouse.up();
  assert.equal(
    await graphRegion.evaluate(() => {
      window.dragObserver.disconnect();
      return window.dragVisibilityLost;
    }),
    false,
    "Dragging a job must keep the graph visible",
  );
  assert.notEqual(
    await build.evaluate((node) => node.style.transform),
    originalPosition,
  );
  assert.equal(
    await workspace.getByRole("button", { name: "Diff", exact: true }).count(),
    0,
  );

  const buildJob = app.getByRole("group", { name: "Inspect Build job" });
  await buildJob.click();
  const removeJob = app.getByRole("button", {
    name: "Remove job",
    exact: true,
  });
  const review = app.getByRole("region", { name: "Review job removal" });
  await removeJob.click();
  await review
    .getByText("The draft will also remove this prerequisite from test.")
    .waitFor();
  await review.getByRole("button", { name: "Cancel" }).click();
  await buildJob.waitFor();
  await removeJob.click();
  await review.getByRole("button", { name: "Confirm removal" }).press("Enter");
  const removalDiff = app.getByLabel("Unified workflow diff");
  const removedYaml = await removalDiff
    .locator('[data-change="removed"]')
    .allInnerTexts();
  const addedYaml = await removalDiff
    .locator('[data-change="added"]')
    .allInnerTexts();
  assert.match(removedYaml.join("\n"), /\bbuild:/);
  assert.match(removedYaml.join("\n"), /\bneeds:/);
  assert.doesNotMatch(addedYaml.join("\n"), /\bneeds: \[\]/);
  await workspace.getByRole("button", { name: "Graph", exact: true }).click();
  assert.equal(await buildJob.count(), 0);

  await page.goto(`${url}/widget`);
  const localHome = page.getByRole("region", { name: "Local workflows" });
  await localHome.getByText(/No paired checkout/).waitFor();
  const homeFileChooser = page.waitForEvent("filechooser");
  await localHome.getByRole("button", { name: "Open YAML" }).click();
  await (
    await homeFileChooser
  ).setFiles({
    name: "from-home.yml",
    mimeType: "text/yaml",
    buffer: Buffer.from(example.source),
  });
  await page
    .getByRole("heading", { name: "from-home.yml", exact: true })
    .waitFor();

  await page.goto(`${url}/?mode=fullscreen&github&failDiscovery`);
  const githubHome = app.getByRole("region", { name: "GitHub Actions" });
  await githubHome.getByRole("heading", { name: "GitHub Actions" }).waitFor();
  const browseGitHub = githubHome.getByRole("button", {
    name: "Browse GitHub",
  });
  await browseGitHub.click();
  await app
    .getByRole("alert")
    .getByText("GitHub is temporarily unavailable.")
    .waitFor();
  await app.getByRole("button", { name: "Retry GitHub read" }).click();
  await app.getByRole("heading", { name: "Acme/pipeline" }).waitFor();
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await browseGitHub.click();
  await app.getByRole("heading", { name: "Acme/pipeline" }).waitFor();
  await app.getByRole("button", { name: "Browse repositories" }).click();
  const chooseOther = app.getByRole("button", {
    name: "View runs for Acme/other",
  });
  await chooseOther.click();
  const otherRuns = app.getByRole("heading", { name: "Acme/other" });
  await otherRuns.waitFor();
  const githubToolCalls = () =>
    page.evaluate(() =>
      window.requests
        .filter(
          ({ method, params }) =>
            method === "tools/call" &&
            params.name !== "get_workflow_environment",
        )
        .map(({ params }) => ({
          name: params.name,
          arguments: params.arguments,
        })),
    );
  const requestDefault = {
    name: "list_repositories",
    arguments: { includeDefault: true },
  };
  const openDefault = {
    name: "list_workflow_runs",
    arguments: { owner: "Acme", repo: "pipeline", expectedRepositoryId: 70 },
  };
  const openOther = {
    name: "list_workflow_runs",
    arguments: { owner: "Acme", repo: "other", expectedRepositoryId: 71 },
  };
  const linkedOther = {
    name: "list_workflow_runs",
    arguments: { owner: "Acme", repo: "other" },
  };
  assert.deepEqual(await githubToolCalls(), [
    requestDefault,
    requestDefault,
    openDefault,
    requestDefault,
    openDefault,
    { name: "list_repositories", arguments: {} },
    openOther,
  ]);

  await page.goto(`${url}/?mode=fullscreen&github&failDefault`);
  await browseGitHub.click();
  const defaultUnavailable = app.getByRole("status").filter({
    hasText:
      "Couldn’t open your default repository. Choose a connected repository.",
  });
  await defaultUnavailable.waitFor();
  await chooseOther.click();
  await otherRuns.waitFor();
  assert.deepEqual(await githubToolCalls(), [
    requestDefault,
    openDefault,
    openOther,
  ]);

  await page.goto(`${url}/?mode=fullscreen&github&lostDefault`);
  await browseGitHub.click();
  await defaultUnavailable.waitFor();
  assert.deepEqual(await githubToolCalls(), [requestDefault]);
  assert.equal(
    await app
      .getByRole("button", { name: "View runs for Acme/pipeline" })
      .count(),
    0,
  );
  await chooseOther.click();
  await otherRuns.waitFor();
  assert.deepEqual(await githubToolCalls(), [requestDefault, openOther]);

  await page.goto(`${url}/?mode=fullscreen&github&lostDefault&pickerSearch`);
  await browseGitHub.click();
  const searchRepository = app.getByRole("searchbox", {
    name: "Search repositories",
  });
  const archiveRepo = app.getByRole("button", {
    name: "View runs for Acme/archived-fixture",
  });
  await searchRepository.waitFor();
  assert.equal(await archiveRepo.count(), 0);
  await searchRepository.fill("unlisted-name");
  await searchRepository.press("Enter");
  await app
    .getByRole("status")
    .filter({ hasText: "No connected repositories match that search" })
    .waitFor();
  assert.equal(await searchRepository.inputValue(), "unlisted-name");
  await app.getByRole("button", { name: "Clear search" }).click();
  await searchRepository.waitFor();
  assert.equal(await searchRepository.inputValue(), "");
  await searchRepository.fill("Acme/archived-fixture");
  await app.getByRole("button", { name: "Search", exact: true }).click();
  await app
    .getByRole("alert")
    .filter({ hasText: "Could not finish the repository search." })
    .waitFor();
  await app.getByRole("button", { name: "Retry GitHub read" }).click();
  await archiveRepo.waitFor();
  assert.equal(await searchRepository.inputValue(), "Acme/archived-fixture");
  assert.equal(await chooseOther.count(), 0);
  await archiveRepo.click();
  await app.getByRole("heading", { name: "Acme/archived-fixture" }).waitFor();
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await archiveRepo.waitFor();
  const archiveSearch = {
    name: "list_repositories",
    arguments: { query: "Acme/archived-fixture" },
  };
  assert.deepEqual(await githubToolCalls(), [
    requestDefault,
    { name: "list_repositories", arguments: { query: "unlisted-name" } },
    { name: "list_repositories", arguments: {} },
    archiveSearch,
    archiveSearch,
    {
      name: "list_workflow_runs",
      arguments: {
        owner: "Acme",
        repo: "archived-fixture",
        expectedRepositoryId: 72,
      },
    },
  ]);

  const exactRead = {
    name: "get_workflow_run",
    arguments: {
      owner: "Acme",
      repo: "pipeline",
      runId: recoveryRun.id,
      attempt: recoveryRun.attempt,
    },
  };
  const pipelineLink = "/repositories/Acme/pipeline";
  const openLinkedRuns = {
    name: "list_workflow_runs",
    arguments: { owner: "Acme", repo: "pipeline" },
  };
  const inspectRun = app.getByRole("button", { name: "Inspect", exact: true });
  const retryRead = app.getByRole("button", { name: "Retry GitHub read" });
  for (const entrypoint of ["/", pipelineLink]) {
    await page.goto(
      `${url}/?mode=fullscreen&github&recoverGitHub&path=${encodeURIComponent(entrypoint)}`,
    );
    if (entrypoint === "/") await browseGitHub.click();
    const initialCalls =
      entrypoint === "/" ? [requestDefault, openDefault] : [openLinkedRuns];
    await inspectRun.click();
    await app
      .getByRole("alert")
      .filter({ hasText: "Connect GitHub to inspect this run." })
      .waitFor();
    assert.deepEqual(await page.evaluate(() => window.testWidgetState), {
      privateContent: { pendingGitHubRead: { entrypoint, request: exactRead } },
    });
    await page.evaluate(() => window.reloadAfterGitHubSignIn());
    await app
      .getByRole("alert")
      .filter({ hasText: "Retry your previous GitHub read" })
      .waitFor();
    assert.deepEqual(await githubToolCalls(), [...initialCalls, exactRead]);
    await retryRead.click();
    await app
      .getByRole("region", { name: "Run details" })
      .getByText("Run 718 · Attempt 3", { exact: true })
      .waitFor();
    assert.deepEqual(await githubToolCalls(), [
      ...initialCalls,
      exactRead,
      exactRead,
    ]);
    assert.deepEqual(await page.evaluate(() => window.testWidgetState), {
      privateContent: {},
    });
  }
  const allowedCalls = [openLinkedRuns, exactRead, exactRead];
  for (const saved of [
    {
      entrypoint: pipelineLink,
      request: { name: "confirm_run_action", arguments: {} },
    },
    { entrypoint: "/", request: exactRead },
  ]) {
    await page.evaluate((pendingGitHubRead) => {
      window.testWidgetState = { privateContent: { pendingGitHubRead } };
      window.reloadAfterGitHubSignIn();
    }, saved);
    allowedCalls.push(openLinkedRuns);
    await page.waitForFunction(
      (count) =>
        window.requests.filter(({ method }) => method === "tools/call")
          .length >= count,
      allowedCalls.length,
    );
    await inspectRun.waitFor();
    assert.equal(await retryRead.count(), 0);
    assert.deepEqual(await githubToolCalls(), allowedCalls);
  }

  const exactRunLink = `${pipelineLink}/runs/${recoveryRun.id}/attempts/${recoveryRun.attempt}`;
  await page.goto(
    `${url}/?mode=fullscreen&github&recoverGitHub&path=${encodeURIComponent(exactRunLink)}`,
  );
  const readError = app.getByRole("alert");
  await readError
    .filter({ hasText: "Connect GitHub to inspect this run." })
    .waitFor();
  assert.deepEqual(await page.evaluate(() => window.testWidgetState), {
    privateContent: {
      pendingGitHubRead: { entrypoint: exactRunLink, request: exactRead },
    },
  });
  await page.evaluate(() => window.reloadAfterGitHubSignIn());
  await readError
    .filter({ hasText: "Retry your previous GitHub read" })
    .waitFor();
  assert.deepEqual(await githubToolCalls(), [exactRead]);
  await retryRead.click();
  await app
    .getByRole("region", { name: "Run details" })
    .getByText("Run 718 · Attempt 3", { exact: true })
    .waitFor();
  assert.deepEqual(await githubToolCalls(), [exactRead, exactRead]);
  assert.deepEqual(await page.evaluate(() => window.testWidgetState), {
    privateContent: {},
  });

  await page.goto(`${url}/?mode=fullscreen&github&path=%2F`);
  const homeHeading = app.getByRole("heading", {
    name: "Daggler",
    exact: true,
  });
  const openHome = { name: "open_github_actions_workflow_home", arguments: {} };
  await homeHeading.waitFor();
  assert.deepEqual(await githubToolCalls(), []);
  await page.reload();
  await homeHeading.waitFor();
  assert.deepEqual(await githubToolCalls(), []);

  await page.evaluate(() => window.openAppPath("/unknown"));
  await app
    .getByRole("alert")
    .getByText("This Daggler link is invalid.")
    .waitFor();
  await app
    .getByRole("button", { name: "Back to workflows", exact: true })
    .click();
  await homeHeading.waitFor();
  assert.deepEqual(await githubToolCalls(), [openHome]);

  await page.evaluate(() => window.openAppPath("/repositories/Acme/other"));
  await otherRuns.waitFor();
  assert.deepEqual(await githubToolCalls(), [openHome, linkedOther]);
  await page.evaluate(() => window.openAppPath("/"));
  await homeHeading.waitFor();
  assert.deepEqual(await githubToolCalls(), [openHome, linkedOther, openHome]);

  await page.goto(`${url}/?mode=fullscreen&github&path=%2F&sidebarNoResult`);
  await app.getByRole("button", { name: "Browse GitHub", exact: true }).click();
  await app.getByRole("heading", { name: "GitHub repositories" }).waitFor();
  assert.deepEqual(await githubToolCalls(), [
    { name: "list_repositories", arguments: {} },
  ]);
  await app.getByText("Acme/pipeline", { exact: true }).waitFor();
  await app.getByText("Acme/other", { exact: true }).waitFor();

  await page.goto(`${url}/?mode=fullscreen&github&emptyDiscovery`);
  await browseGitHub.click();
  const repositories = app.getByRole("region", {
    name: "Connected repositories",
  });
  await repositories.getByText(/No connected repositories/).waitFor();
  assert.equal(
    await repositories.getByText(/Choose a connected repository/).count(),
    0,
  );
  await repositories
    .getByRole("button", { name: "Refresh repositories" })
    .click();
  await app
    .getByRole("status")
    .filter({ hasText: "Loading repositories…" })
    .waitFor();
  await page.waitForFunction(
    () => typeof window.releaseDiscovery === "function",
  );
  await page.evaluate(() => window.releaseDiscovery());
  await chooseOther.click();
  await otherRuns.waitFor();
  assert.deepEqual(await githubToolCalls(), [
    requestDefault,
    { name: "list_repositories", arguments: {} },
    openOther,
  ]);

  // A delayed repository result must not overwrite a newer navigation.
  await page.goto(`${url}/?mode=fullscreen&github&delayRuns`);
  await homeHeading.waitFor();
  await page.evaluate(() => window.openAppPath("/repositories/Acme/other"));
  await page.waitForFunction(() => typeof window.releaseRuns === "function");
  await page.evaluate(() => window.openAppPath("/"));
  await homeHeading.waitFor();
  await page.evaluate(() => window.releaseRuns());
  await app
    .locator("body")
    .evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  assert.ok(await homeHeading.isVisible());
  assert.equal(await otherRuns.count(), 0);

  await page.goto(`${url}/?mode=fullscreen&file&crlf&path=%2F`);
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  await yaml.click();
  await field("env").click();
  const editValue = (key) =>
    outline.getByRole("button", { name: `Edit value of ${key}`, exact: true });
  await editValue("BUILD_LABEL").press("Enter");
  const stringEditor = outline.getByRole("form", { name: "Edit BUILD_LABEL" });
  assert.equal(
    await stringEditor.getByText("Type", { exact: true }).count(),
    1,
  );
  await stringEditor.getByLabel("Value", { exact: true }).fill("true");
  await stringEditor.getByRole("button", { name: "Apply to draft" }).click();
  await stringEditor.waitFor({ state: "detached" });
  assert.match(await editorText(), /BUILD_LABEL: "true"/);
  await editValue("FEATURE_ENABLED").click();
  const booleanEditor = outline.getByRole("form", {
    name: "Edit FEATURE_ENABLED",
  });
  const booleanValue = booleanEditor.getByRole("checkbox", { name: "Value" });
  assert.equal(await booleanValue.getAttribute("aria-checked"), "true");
  await booleanValue.press("Space");
  assert.equal(await booleanValue.getAttribute("aria-checked"), "false");
  await booleanEditor.getByRole("button", { name: "Apply to draft" }).click();
  await booleanEditor.waitFor({ state: "detached" });
  assert.match(await editorText(), /FEATURE_ENABLED: false # keep this note/);
  assert.deepEqual(
    await page.evaluate(() =>
      window.requests.filter(
        ({ method }) => method === "openai/resources/write",
      ),
    ),
    [],
  );
  await diff.click();
  const primitiveDiff = await app
    .getByLabel("Unified workflow diff")
    .innerText();
  assert.match(primitiveDiff, /[+].*FEATURE_ENABLED: false # keep this note/);
  assert.match(primitiveDiff, /[+].*BUILD_LABEL: "true"/);
  await yaml.click();
  assert.match(await editorText(), /FEATURE_ENABLED: false # keep this note/);

  await field("jobs").click();
  await field("build").click();
  await editValue("runs-on").first().click();
  const runnerEditor = outline.getByRole("form", { name: "Edit runs-on" });
  assert.equal(
    await runnerEditor.getByText("Type", { exact: true }).count(),
    0,
  );
  await runnerEditor
    .getByRole("combobox", { name: "Runner" })
    .selectOption("ubuntu-22.04");
  await runnerEditor.getByRole("button", { name: "Apply to draft" }).click();
  await runnerEditor.waitFor({ state: "detached" });
  assert.match(await editorText(), /runs-on: ubuntu-22\.04/);

  await editableYaml.fill(
    example.source.replace(
      "  build:\n",
      "  build:\n    continue-on-error: false\n    timeout-minutes: 10\n",
    ),
  );
  for (const [key, expression] of [
    ["continue-on-error", "${{ vars.EXPERIMENTAL == 'true' }}"],
    ["timeout-minutes", "${{ fromJSON(vars.JOB_TIMEOUT) }}"],
  ]) {
    await editValue(key).click();
    const expressionForm = outline.getByRole("form", { name: `Edit ${key}` });
    const mode = expressionForm.getByLabel("Value mode");
    await mode.selectOption("expression");
    const apply = expressionForm.getByRole("button", {
      name: "Apply to draft",
    });
    assert.ok(await apply.isDisabled());
    await expressionForm
      .getByLabel("Expression", { exact: true })
      .fill(expression);
    await apply.click();
    await expressionForm.waitFor({ state: "detached" });
    await editValue(key).click();
    assert.equal(await mode.inputValue(), "expression");
    assert.equal(
      await expressionForm
        .getByLabel("Expression", { exact: true })
        .inputValue(),
      expression,
    );
    await expressionForm.getByRole("button", { name: "Cancel" }).click();
  }

  await page.goto(`${url}/?mode=fullscreen&file&crlf`);
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  const save = app.getByRole("button", { name: "Save file", exact: true });
  await editableYaml.waitFor();
  await graph.click();
  await app.getByRole("button", { name: "Add job", exact: true }).click();
  await app.getByLabel("Job ID").fill("save_fixture");
  await app.getByLabel("Runner", { exact: true }).selectOption("ubuntu-latest");
  await app.getByRole("button", { name: "Add step", exact: true }).click();
  await app.getByLabel("Command", { exact: true }).fill("echo first save");
  await app.getByRole("button", { name: "Add step", exact: true }).click();
  await app
    .getByRole("group", { name: "Step 2", exact: true })
    .getByLabel("Command", { exact: true })
    .fill("echo moved step");
  await app.getByRole("button", { name: "Add step", exact: true }).click();
  await app
    .getByRole("group", { name: "Step 3", exact: true })
    .getByLabel("Command", { exact: true })
    .fill("echo last step");
  await app
    .getByRole("button", { name: "Add job", exact: true })
    .last()
    .click();

  const moveUp = (number) =>
    app.getByRole("button", { name: `Move step ${number} up: Step ${number}` });
  await app.getByRole("button", { name: "Edit step 1: Step 1" }).click();
  const command = app.getByLabel("Command", { exact: true });
  await command.fill("echo unsaved");
  assert.equal(await moveUp(3).isEnabled(), false);
  await app
    .getByText("Save or cancel the step edit before reordering.")
    .waitFor();
  assert.equal(await command.inputValue(), "echo unsaved");
  await app.getByRole("button", { name: "Cancel", exact: true }).click();

  await moveUp(3).press("Enter");
  await app
    .locator(
      'button[data-step-move="up"]:focus[aria-label="Move step 2 up: Step 2"]',
    )
    .waitFor();
  await page.keyboard.press("Enter");
  await app
    .locator(
      'button[data-step-move="down"]:focus[aria-label="Move step 1 down: Step 1"]',
    )
    .waitFor();
  await diff.click();
  const movedDiff = await app.getByLabel("Unified workflow diff").innerText();
  assert.match(
    movedDiff,
    /echo last step[^\n]*\n[+].*echo first save[^\n]*\n[+].*echo moved step/,
  );
  await save.click();
  await page.waitForFunction(
    () => typeof window.confirmFileSave === "function",
  );
  const savedYaml = await page.evaluate(
    () =>
      window.requests.find(({ method }) => method === "openai/resources/write")
        .params.text,
  );
  assert.ok(savedYaml.includes("\r\n"));
  assert.equal(savedYaml.replaceAll("\r\n", "").includes("\n"), false);
  await workspace.getByRole("button", { name: "YAML" }).click();
  const raw = app.getByRole("textbox", { name: "Workflow YAML" });
  assert.equal(
    await raw.evaluate((node) => {
      const id = node.getAttribute("aria-describedby");
      return node.ownerDocument.getElementById(id)?.textContent.trim();
    }),
    "Press Escape, then Tab to leave the editor.",
  );
  await raw.press("Escape");
  await page.keyboard.press("Tab");
  assert.equal(
    await raw.evaluate((node) =>
      node.closest(".cm-editor").contains(node.ownerDocument.activeElement),
    ),
    false,
  );
  await raw.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    savedYaml.replace("echo last step", "echo second save"),
  );
  await page.evaluate(() => window.confirmFileSave());
  await app
    .getByRole("alert")
    .filter({ hasText: "Saved through the host." })
    .waitFor();
  await diff.click();
  await save.click();
  await app
    .getByRole("alert")
    .filter({ hasText: "This file changed outside Daggler" })
    .waitFor();
  const localDiff = await app.getByLabel("Unified workflow diff").innerText();
  assert.match(localDiff, /-.*echo last step/);
  assert.match(localDiff, /[+].*echo second save/);
  const writes = await page.evaluate(() =>
    window.requests
      .filter(({ method }) => method === "openai/resources/write")
      .map(({ params }) => params),
  );
  assert.equal(
    writes[1].text,
    savedYaml.replace("echo last step", "echo second save"),
  );
  assert.deepEqual(
    writes.map(({ ifMatch }) => ifMatch),
    ["fixture-1", "fixture-2"],
  );
  assert.ok(
    writes.every(({ uri }) => uri === "host-resource://workflow-fixture"),
  );
  assert.equal(
    await page.evaluate(() =>
      window.requests.some(({ method }) =>
        method.includes("update-model-context"),
      ),
    ),
    false,
  );
  // A native file selection sends only the verified relative file and job ID.
  await page.goto(`${url}/?mode=fullscreen&file&selectionContext`);
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  await graph.click();
  await app.getByLabel("Inspect Build job", { exact: true }).click();
  await page.waitForFunction(() =>
    window.requests.some(
      ({ method, params }) =>
        method === "ui/update-model-context" &&
        params.content[0]?.text.includes(".github/workflows/ci.yml"),
    ),
  );
  const readSelection = () =>
    page.evaluate(
      () =>
        window.requests
          .filter(({ method }) => method === "ui/update-model-context")
          .at(-1)?.params.content,
    );
  const [selected] = await readSelection();
  assert.equal(selected._meta["openai/title"], "ci.yml · build");
  assert.deepEqual(selected._meta["openai/group"], { title: "ci.yml · build" });
  assert.doesNotMatch(
    JSON.stringify(selected._meta),
    /host-resource:|\/Users\//,
  );
  assert.match(selected.text, /Selected job ID: build/i);
  assert.match(
    selected.text,
    /Use local file tools to read this exact checkout-relative file/,
  );
  assert.doesNotMatch(selected.text, /host-resource:|runs-on:|echo|\/Users\//);
  assert.equal(
    await page.evaluate(() =>
      window.requests.some(({ method }) => method === "ui/message"),
    ),
    false,
  );
  await app.getByRole("button", { name: "Ask about this job" }).click();
  await app.getByText("Follow-up added to your composer.").waitFor();
  const jobMessage = await page.evaluate(
    () => window.requests.find(({ method }) => method === "ui/message").params,
  );
  assert.equal(jobMessage._meta["openai/message"].send, false);
  assert.match(
    jobMessage.content[0].text,
    /Selected job ID: build.*\.github\/workflows\/ci\.yml/i,
  );
  await app.getByRole("button", { name: "Close job details" }).click();
  await page.waitForFunction(
    () =>
      window.requests
        .filter(({ method }) => method === "ui/update-model-context")
        .at(-1)?.params.content.length === 0,
  );

  await page.goto(`${url}/?mode=fullscreen&file&selectionContext&unpaired`);
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  await graph.click();
  await app.getByLabel("Inspect Build job", { exact: true }).click();
  await page.waitForFunction(() =>
    window.requests.some(({ method }) => method === "ui/update-model-context"),
  );
  const [unpaired] = await readSelection();
  assert.match(unpaired.text, /The host opened ci\.yml/);
  assert.doesNotMatch(unpaired.text, /\.github\/workflows/);

  await page.goto(
    `${url}/?mode=fullscreen&file&selectionContext&diagnosticContext`,
  );
  await raw.waitFor();
  const diagnosticSource = [
    "name: Selection smoke",
    "on: push",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo private-other-line",
    "",
    "",
    "",
    "",
    "concurrncy: fixture-private-source",
    "",
  ].join("\n");
  await raw.fill(diagnosticSource);
  await page.waitForFunction(() =>
    window.requests.some(
      ({ method, params }) =>
        method === "ui/update-model-context" &&
        params.content[0]?.text.includes(
          "actionlint/syntax-check at line 12, column 3",
        ),
    ),
  );
  const [diagnosticContext] = await readSelection();
  assert.equal(diagnosticContext._meta["openai/title"], "ci.yml · L12:3");
  assert.match(diagnosticContext.text, /1 errors.*unsaved editor buffer/);
  assert.doesNotMatch(
    diagnosticContext.text,
    /concurrncy|fixture-private-source|host-resource:/,
  );
  await app.getByRole("button", { name: "Ask about diagnostics" }).click();
  await app.getByText("Follow-up added to your composer.").waitFor();
  const diagnosticMessage = await page.evaluate(
    () => window.requests.find(({ method }) => method === "ui/message").params,
  );
  assert.equal(diagnosticMessage._meta["openai/message"].send, false);
  assert.match(
    diagnosticMessage.content[0].text,
    /workflow key `concurrncy` was unexpected/,
  );
  assert.doesNotMatch(
    diagnosticMessage.content[0].text,
    /fixture-private-source/,
  );
  await app.getByRole("button", { name: "Jump to error on line 12" }).click();
  assert.equal(
    await app.getByRole("button", { name: "Ask about selection" }).count(),
    0,
  );
  assert.equal(
    (await readSelection())[0]._meta["openai/title"],
    "ci.yml · L12:3",
  );

  const highlightedLine = raw
    .locator(".cm-line")
    .filter({ hasText: "concurrncy: fixture-private-source" });
  await highlightedLine.click();
  await raw.press("Home");
  await raw.press("Shift+End");
  await page.waitForFunction(
    () =>
      window.requests
        .filter(({ method }) => method === "ui/update-model-context")
        .at(-1)?.params.content[0]?._meta["openai/title"] === "ci.yml · L12",
  );
  const [excerpt] = await readSelection();
  assert.equal(excerpt._meta["openai/group"].title, "ci.yml · L12");
  assert.equal(
    excerpt._meta["openai/description"],
    "Selected YAML · Unsaved changes",
  );
  assert.doesNotMatch(JSON.stringify(excerpt._meta), /fixture-private-source/);
  assert.match(excerpt.text, /actionlint\/syntax-check at line 12, column 3/);
  assert.equal(excerpt._meta["openai/group"].title, "ci.yml · L12");
  assert.equal(
    excerpt._meta["openai/description"],
    "Selected YAML · Unsaved changes",
  );
  assert.doesNotMatch(JSON.stringify(excerpt._meta), /fixture-private-source/);
  assert.match(excerpt.text, /"concurrncy: fixture-private-source"/);
  assert.doesNotMatch(excerpt.text, /private-other-line/);
  await app.getByRole("button", { name: "Ask about selection" }).click();
  await app.getByText("Follow-up added to your composer.").waitFor();
  const selectionMessage = await page.evaluate(
    () =>
      window.requests.filter(({ method }) => method === "ui/message").at(-1)
        .params,
  );
  assert.match(
    selectionMessage.content[0].text,
    /"concurrncy: fixture-private-source"/,
  );

  await raw.press("ControlOrMeta+a");
  await page.waitForFunction(
    () =>
      window.requests
        .filter(({ method }) => method === "ui/update-model-context")
        .at(-1)?.params.content[0]?._meta["openai/title"] === "ci.yml · L12:3",
  );
  assert.doesNotMatch(
    (await readSelection())[0].text,
    /fixture-private-source/,
  );
  const noSelection = () =>
    page.waitForFunction(
      () =>
        window.requests
          .filter(({ method }) => method === "ui/update-model-context")
          .at(-1)?.params.content.length === 0,
    );
  await graph.click();
  await noSelection();
  const lint = app.getByRole("button", { name: "Lint", exact: true });
  await lint.press("Enter");
  await app.getByRole("button", { name: "Ask about diagnostics" }).waitFor();
  await page.waitForFunction(() =>
    window.requests
      .filter(({ method }) => method === "ui/update-model-context")
      .at(-1)
      ?.params.content[0]?.text.includes("unsaved editor buffer"),
  );
  await lint.press("Escape");
  await noSelection();

  await page.goto(
    `${url}/?mode=fullscreen&file&selectionContext&diagnosticContext&rejectActiveMessage`,
  );
  await raw.waitFor();
  await raw.fill(diagnosticSource);
  const askDiagnostic = app.getByRole("button", {
    name: "Ask about diagnostics",
  });
  await askDiagnostic.press("Enter");
  const recoverDiagnostic = app.getByRole("button", {
    name: "Open editable prompt in new chat",
  });
  await recoverDiagnostic.waitFor();
  assert.equal(
    await askDiagnostic.count(),
    0,
    "After host refusal the focused diagnostic action becomes the recovery action.",
  );
  assert.equal(
    await recoverDiagnostic.evaluate(
      (button) => button === document.activeElement,
    ),
    true,
  );
  const diagnosticRequests = () =>
    page.evaluate(() =>
      window.requests
        .filter(({ method }) => method === "ui/message")
        .map(({ params }) => params),
    );
  const [rejectedDiagnostic] = await diagnosticRequests();
  assert.equal((await diagnosticRequests()).length, 1);
  await page.keyboard.press("Enter");
  await app.getByText("Editable prompt opened in a new chat.").waitFor();
  const [activeDiagnostic, newChatDiagnostic] = await diagnosticRequests();
  assert.deepEqual(activeDiagnostic, rejectedDiagnostic);
  assert.deepEqual(activeDiagnostic._meta["openai/message"], {
    target: "active",
    send: false,
  });
  assert.deepEqual(newChatDiagnostic._meta["openai/message"], {
    target: "new",
    send: false,
  });
  assert.deepEqual(newChatDiagnostic.content, activeDiagnostic.content);
  assert.match(
    newChatDiagnostic.content[0].text,
    /actionlint\/syntax-check at line 12, column 3/,
  );

  await page.goto(
    `${url}/?mode=fullscreen&chatDraft=expression&remoteLint&selectionContext&rejectActiveMessage`,
  );
  await lint.press("Enter");
  await app.getByRole("button", { name: "Run actionlint" }).click();
  await app.getByText("Checked revision 1 · 1 finding").waitFor();
  await app
    .getByRole("button", { name: "Go to first actionlint issue" })
    .click();
  await page.waitForFunction(() =>
    window.contextAttachment[0]?._meta["openai/title"]?.endsWith("L13:13"),
  );
  let [expressionSelection] = await readSelection();
  assert.match(
    expressionSelection.text,
    /actionlint\/expression at line 13, column 13/,
    "The selected hosted error shares an anchor with a built-in warning.",
  );

  for (const code of ["EXPR_UNKNOWN_STEP", "actionlint/expression"]) {
    await lint.press("Enter");
    const expressionTray = app.locator('details[aria-label="Diagnostics"]');
    if ((await expressionTray.getAttribute("open")) === null) {
      await expressionTray.locator("summary").click();
    }
    await expressionTray
      .getByRole("button", { name: new RegExp(code) })
      .click();
    await page.waitForFunction(
      (selectedCode) =>
        window.contextAttachment[0]?.text.includes(selectedCode),
      code,
    );
    [expressionSelection] = await readSelection();
    assert.match(
      expressionSelection.text,
      new RegExp(`${draftId} at revision 1`),
    );
    assert.match(expressionSelection.text, /at line 13, column 13/);
  }
  await askDiagnostic.click();
  await recoverDiagnostic.click();
  await app.getByText("Editable prompt opened in a new chat.").waitFor();
  const [activeExpression, newChatExpression] = await diagnosticRequests();
  assert.deepEqual(newChatExpression.content, activeExpression.content);
  assert.deepEqual(newChatExpression._meta["openai/message"], {
    target: "new",
    send: false,
  });
  assert.match(
    newChatExpression.content[0].text,
    /actionlint\/expression at line 13, column 13/,
  );
  assert.doesNotMatch(newChatExpression.content[0].text, /EXPR_UNKNOWN_STEP/);

  // Lint the open host file's unsaved buffer. A quick fix is a single undoable
  // editor change and enters the same revision-guarded save path as typing.
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(
      `${url}/?mode=${width === 390 ? "inline" : "fullscreen"}&file&crlf`,
    );
    await raw.waitFor();
    assert.equal(await yaml.getAttribute("aria-pressed"), "true");
    const clean = example.source.replace(
      "BUILD_LABEL: fixture",
      "BUILD_LABEL: edited # keep local context",
    );
    const broken = clean.replace(
      "needs: [lint, test]",
      "needs: [lint, absent, test]",
    );
    const tray = app.locator('details[aria-label="Diagnostics"]');
    const issue = tray
      .locator(".atlas-diagnostic")
      .filter({ hasText: "NEEDS_UNKNOWN" });
    const preview = issue.getByRole("button", { name: "Preview fix" });
    const fix = issue.getByRole("button", { name: "Apply to draft" });
    const applyFix = async () => {
      await expandDiagnostics();
      await preview.press("Enter");
      await fix.press("Enter");
    };
    await raw.fill(broken);
    await expandDiagnostics();
    await preview.press("Enter");
    const stale = await fix.elementHandle();
    await raw.fill(broken.replace("absent", "absent, absent"));
    await expandDiagnostics();
    await issue
      .getByText(/Job "verify" references an unknown prerequisite/)
      .first()
      .waitFor();
    assert.equal(await fix.count(), 0);
    assert.ok(await stale.evaluate((node) => !node.isConnected));
    await stale.evaluate((node) => node.click());
    await stale.dispose();
    assert.equal(await fix.count(), 0);

    await raw.fill(broken);
    await expandDiagnostics();
    await preview.waitFor();
    const line =
      broken.split("\n").findIndex((text) => text.includes("absent")) + 1;
    await issue
      .getByRole("button", { name: new RegExp("YAML line " + line + ",") })
      .press("Enter");
    assert.equal(
      await raw.locator(".cm-lintRange-error").first().innerText(),
      "absent",
    );
    assert.equal(
      await raw.evaluate((node) => node.ownerDocument.activeElement === node),
      true,
    );
    await applyFix();
    await issue.waitFor({ state: "hidden" });
    assert.equal(
      await raw.evaluate((node) => node.ownerDocument.activeElement === node),
      true,
    );
    await raw.press("ControlOrMeta+z");
    await applyFix();
    const writes = () =>
      page.evaluate(() =>
        window.requests
          .filter(({ method }) => method === "openai/resources/write")
          .map(({ params }) => params),
      );
    assert.deepEqual(await writes(), []);
    await diff.click();
    await save.click();
    await page.waitForFunction(
      () => typeof window.confirmFileSave === "function",
    );
    const corrected = clean.replaceAll("\n", "\r\n");
    assert.deepEqual(
      (await writes()).map(({ text, ifMatch }) => [text, ifMatch]),
      [[corrected, "fixture-1"]],
    );
    await page.evaluate(() => window.confirmFileSave());
    await yaml.click();
    await raw.fill(broken.replace("edited #", "second edit #"));
    await applyFix();
    await diff.click();
    await save.click();
    await app
      .getByRole("alert")
      .filter({ hasText: "This file changed outside Daggler" })
      .waitFor();
    assert.deepEqual(
      (await writes()).map(({ ifMatch }) => ifMatch),
      ["fixture-1", "fixture-2"],
    );
    assert.equal(
      (await writes())[1].text,
      corrected.replace("edited #", "second edit #"),
    );
    assert.match(
      await app.getByLabel("Unified workflow diff").innerText(),
      /second edit # keep local context/,
    );
  }
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto(`${url}/?mode=fullscreen&scalarDraft`);
  await yaml.click();
  await field("env").click();
  await editValue("BUILD_LABEL").click();
  await stringEditor.getByLabel("Value", { exact: true }).fill("reviewed");
  await stringEditor.getByRole("button", { name: "Apply to draft" }).click();
  await stringEditor.waitFor({ state: "detached" });
  assert.equal(
    await sourcePane.getByLabel("Workflow YAML").textContent(),
    scalarDraftSource,
  );
  await app.locator("body").evaluate((body) => {
    const sandbox = body.ownerDocument.defaultView;
    Object.defineProperty(sandbox.navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          sandbox.copiedYaml = text;
        },
      },
    });
  });
  await sourcePane.getByLabel("YAML file actions").click();
  assert.equal(
    await sourcePane.getByRole("button", { name: "Download YAML" }).count(),
    0,
  );
  await sourcePane.getByRole("button", { name: "Copy YAML" }).click();
  await app.getByText("Copied YAML.", { exact: true }).waitFor();
  assert.equal(
    await app
      .locator("body")
      .evaluate((body) => body.ownerDocument.defaultView.copiedYaml),
    scalarDraftSource,
  );
  const scalarCalls = await githubToolCalls();
  assert.equal(scalarCalls.length, 1);
  const [scalarCall] = scalarCalls;
  assert.equal(scalarCall.name, "apply_workflow_edit");
  assert.equal(scalarCall.arguments.expectedRevision, 0);
  assert.deepEqual(scalarCall.arguments.commands, [
    { type: "yaml.setScalar", path: ["env", "BUILD_LABEL"], value: "reviewed" },
  ]);

  await page.goto(`${url}/?mode=fullscreen&draft`);
  const details = app.getByRole("complementary", { name: "Job details" });
  await app.getByRole("group", { name: "Inspect Build job" }).click();
  assert.equal(await app.locator("html").getAttribute("data-theme"), "light");
  await details.getByRole("button", { name: "Edit job" }).click();
  await details.getByLabel("Runner label").fill("macos-latest");
  await details.getByRole("button", { name: "Set runner" }).click();
  await diff.click();
  const draftReview = app.getByRole("region", { name: "Review draft" });
  await draftReview.getByText("Base revision 0 · Draft revision 1").waitFor();
  assert.match(
    await draftReview.getByLabel("Unified workflow diff").innerText(),
    /[+].*macos-latest/,
  );
  const discard = draftReview.getByRole("button", {
    name: "Discard all draft changes",
    exact: true,
  });
  await discard.press("Enter");
  await discard.press("Tab");
  const cancelDiscard = draftReview.getByRole("button", {
    name: "Cancel",
    exact: true,
  });
  assert.equal(
    await cancelDiscard.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
    true,
  );
  await cancelDiscard.press("Enter");
  assert.equal(
    await discard.evaluate((node) => node === node.ownerDocument.activeElement),
    true,
  );
  await expandDiagnostics();
  await diagnostics
    .getByRole("button", { name: /STEP_UNRECOGNIZED.*YAML line/ })
    .press("Enter");
  const sourceAnchor = app
    .getByLabel("Workflow YAML")
    .locator(".source-anchor");
  assert.match(
    await sourceAnchor.locator("xpath=..").innerText(),
    /- name: Check formatting/,
  );
  assert.ok(
    (await sourceAnchor
      .locator("xpath=..")
      .locator(".tok-propertyName")
      .count()) > 0,
  );
  assert.equal(
    await sourceAnchor.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
    true,
  );
  await diff.click();

  const accept = draftReview.getByRole("button", { name: "Accept draft" });
  await page.evaluate(() => window.rejectNextDraftReview());
  const warning = page.waitForEvent(
    "console",
    (message) =>
      message.type() === "warning" &&
      message.text().startsWith("Daggler draft review bridge rejected"),
  );
  await accept.press("Enter");
  const bridgeError = app
    .getByRole("alert")
    .filter({ hasText: "Refresh the Daggler connection" });
  await bridgeError.waitFor();
  const traceId = await page.evaluate(
    () =>
      window.requests.find(
        ({ method, params }) =>
          method === "tools/call" && params.name === "review_workflow_draft",
      )?.params._meta?.["daggler/reviewTrace"],
  );
  assert.match(traceId, /^[0-9a-f-]{36}$/);
  const warningMessage = await warning;
  assert.equal(warningMessage.args().length, 1);
  assert.equal(
    warningMessage.text(),
    `Daggler draft review bridge rejected. Review reference ${traceId}. RPC code -32601.`,
  );
  assert.ok((await bridgeError.innerText()).includes(traceId));
  assert.ok(
    !(await bridgeError.innerText()).includes("Internal host diagnostic"),
  );

  await page.evaluate(() => window.applyChatDraftEdit());
  await accept.press("Enter");
  await app
    .getByRole("alert")
    .filter({ hasText: "The draft changed during review" })
    .waitFor();
  assert.equal(await accept.isEnabled(), false);
  await draftReview.getByRole("button", { name: "Refresh diff" }).click();
  await draftReview.getByText("Base revision 0 · Draft revision 2").waitFor();
  assert.match(
    await draftReview.getByLabel("Unified workflow diff").innerText(),
    /[+].*Chat edit/,
  );
  await accept.press("Enter");
  await draftReview.getByText("Accepted", { exact: true }).waitFor();
  await graph.click();
  await details.getByRole("heading", { name: "Build", exact: true }).waitFor();
  const reviews = await page.evaluate(() =>
    window.requests
      .filter(
        ({ method, params }) =>
          method === "tools/call" && params.name === "review_workflow_draft",
      )
      .map(({ params }) => params.arguments),
  );
  assert.deepEqual(
    reviews,
    [1, 1, 2].map((expectedRevision) => ({
      draftId,
      expectedRevision,
      decision: "accept",
    })),
  );

  const chatWorkspace = app.locator("main.viewer");
  // Cross every fullscreen response with every composer capability. The
  // rotating viewport, input, and theme choices cover all pairs of those
  // factors and all their pairs with each fullscreen/composer outcome.
  const displayOutcomes = [
    "accepted",
    "inlineOnly",
    "rejectFullscreen",
    "noFullscreen",
  ];
  const composerOutcomes = [
    "extended",
    "baseMessage",
    "noMessage",
    "rejectMessage",
  ];
  const priorViewport = page.viewportSize();
  for (const [displayIndex, display] of displayOutcomes.entries()) {
    for (const [composerIndex, composer] of composerOutcomes.entries()) {
      const presentation = (displayIndex + composerIndex) % 4;
      const narrow = presentation === 0 || presentation === 1;
      const keyboard = presentation === 0 || presentation === 2;
      const theme = presentation === 0 || presentation === 3 ? "light" : "dark";
      const activate = (control) =>
        keyboard ? control.press("Enter") : control.click();
      await page.setViewportSize({ width: narrow ? 390 : 1160, height: 740 });
      await page.goto(
        `${url}/?chatDraft=blank&${display}&${composer}&theme=${theme}`,
      );
      await activate(
        card.getByRole("button", { name: "Open draft", exact: true }),
      );
      await chatWorkspace
        .getByRole("heading", { name: "Blank workflow" })
        .waitFor();
      assert.equal(await app.locator("html").getAttribute("data-theme"), theme);
      await activate(
        chatWorkspace.getByRole("button", {
          name: "Edit in ChatGPT",
          exact: true,
        }),
      );
      if (composer === "extended") {
        await chatWorkspace
          .getByText("Follow-up added to your composer.")
          .waitFor();
      } else {
        const copy = chatWorkspace.getByRole("textbox", {
          name: "Prompt to copy",
        });
        await copy.waitFor();
        assert.match(await copy.inputValue(), new RegExp(draftId));
        assert.equal(
          await chatWorkspace
            .getByRole("button", {
              name: "Open editable prompt in new chat",
            })
            .count(),
          Number(composer === "rejectMessage"),
        );
      }
      const hostCalls = await page.evaluate(() => window.requests);
      assert.equal(
        hostCalls.some(({ method }) => method === "ui/request-display-mode"),
        display !== "noFullscreen",
      );
      const messages = hostCalls.filter(
        ({ method }) => method === "ui/message",
      );
      assert.equal(
        messages.length,
        Number(composer === "extended" || composer === "rejectMessage"),
      );
      for (const { params } of messages) {
        assert.deepEqual(params._meta["openai/message"], {
          target: "active",
          send: false,
        });
        assert.match(params.content[0].text, /\.github\/workflows\/ci\.yml/);
        assert.match(
          params.content[0].text,
          new RegExp(`${draftId} at revision 0`),
        );
      }
    }
  }
  await page.setViewportSize(priorViewport);

  for (const rejectBoth of [false, true]) {
    const rejection = rejectBoth ? "rejectMessage" : "rejectActiveMessage";
    await page.goto(`${url}/?mode=fullscreen&chatDraft=blank&${rejection}`);
    await chatWorkspace
      .getByRole("button", { name: "Edit in ChatGPT", exact: true })
      .click();
    const openNew = chatWorkspace.getByRole("button", {
      name: "Open editable prompt in new chat",
    });
    await openNew.waitFor();
    const composerMessages = () =>
      page.evaluate(() =>
        window.requests
          .filter(({ method }) => method === "ui/message")
          .map(({ params }) => params),
      );
    const beforeRetry = await composerMessages();
    assert.equal(beforeRetry.length, 1);
    await openNew.click();
    if (rejectBoth) {
      const copy = chatWorkspace.getByRole("textbox", {
        name: "Prompt to copy",
      });
      await chatWorkspace
        .getByText("ChatGPT couldn’t open a new chat. Copy the prompt below.")
        .waitFor();
      assert.equal(await copy.inputValue(), beforeRetry[0].content[0].text);
      await openNew.waitFor({ state: "hidden" });
    } else {
      await chatWorkspace
        .getByText("Editable prompt opened in a new chat.")
        .waitFor();
    }
    const [activeMessage, newMessage] = await composerMessages();
    assert.deepEqual(activeMessage._meta["openai/message"], {
      target: "active",
      send: false,
    });
    assert.deepEqual(newMessage._meta["openai/message"], {
      target: "new",
      send: false,
    });
    assert.deepEqual(newMessage.content, activeMessage.content);
    assert.match(
      newMessage.content[0].text,
      new RegExp(`${draftId} at revision 0`),
    );
  }

  await page.goto(
    `${url}/?mode=fullscreen&chatDraft=template&rejectActiveMessage`,
  );
  const askSelectedJob = chatWorkspace.getByRole("button", {
    name: "Ask about this job",
  });
  const copiedSelection = chatWorkspace.getByRole("textbox", {
    name: "Prompt to copy",
  });
  await chatWorkspace.getByRole("group", { name: "Inspect Build job" }).click();
  await askSelectedJob.click();
  await copiedSelection.waitFor();
  assert.match(await copiedSelection.inputValue(), /Selected job ID: build/);
  await chatWorkspace.getByRole("group", { name: "Inspect Test job" }).click();
  await copiedSelection.waitFor({ state: "hidden" });
  await askSelectedJob.click();
  await copiedSelection.waitFor();
  assert.match(await copiedSelection.inputValue(), /Selected job ID: test/);

  await page.goto(`${url}/?mode=fullscreen&chatDraft=blank&selectionContext`);
  await chatWorkspace
    .getByRole("heading", { name: "Blank workflow" })
    .waitFor();
  assert.equal(
    await chatWorkspace
      .getByRole("button", { name: "Add job", exact: true })
      .count(),
    1,
  );
  await chatWorkspace
    .getByRole("button", { name: "Add job", exact: true })
    .click();
  await chatWorkspace.getByLabel("Job ID").waitFor();
  const sendResult = (result) =>
    page.evaluate((value) => window.deliverChatResult(value), result);
  await page.evaluate((draft) => {
    window.setChatDraft(draft);
    window.deliverChatResult(draft);
  }, templateDraft);
  await chatWorkspace.getByRole("group", { name: "Inspect Build job" }).click();
  const lastMessage = () =>
    page.evaluate(
      () =>
        window.requests.findLast(({ method }) => method === "ui/message")
          ?.params,
    );
  await chatWorkspace
    .getByRole("button", { name: "Ask about this job" })
    .click();
  await chatWorkspace.getByText("Follow-up added to your composer.").waitFor();
  assert.match(
    (await lastMessage()).content[0].text,
    new RegExp(`${templateDraftId} at revision 0.*job ID: build`),
  );
  await page.waitForFunction(() =>
    window.contextAttachment[0]?.text.includes("job ID: build"),
  );
  await page.evaluate(() => window.rejectNextModelContext());
  await chatWorkspace
    .getByRole("group", { name: "Inspect Test job" })
    .press("Enter");
  await page.waitForFunction(() => window.contextAttachment.length === 0);
  await chatWorkspace
    .getByRole("button", { name: /^Ask about step \d+:/ })
    .last()
    .click();
  await page.waitForFunction(
    () =>
      window.requests.filter(({ method }) => method === "ui/message").length ===
      2,
  );
  assert.match(
    (await lastMessage()).content[0].text,
    new RegExp(
      `${templateDraftId} at revision 0.*job ID: test.*Selected step 1 \\(index 0`,
    ),
  );
  await yaml.click();
  const draftYaml = chatWorkspace.locator(".yaml-source code");
  // Include the newline after the last selected line, but not the next line.
  const selectedYaml =
    draftBase
      .slice(draftBase.indexOf("runs-on: ubuntu-latest"))
      .split("\n")
      .slice(0, 2)
      .join("\n") + "\n";
  const selectedLine = draftBase
    .slice(0, draftBase.indexOf(selectedYaml))
    .split("\n").length;
  await draftYaml.evaluate((code, value) => {
    const doc = code.ownerDocument;
    const selection = doc.getSelection();
    const walker = doc.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      nodes.push(node);
    const from = code.textContent.indexOf(value);
    if (from < 0) throw new Error("Fixture selection missing");
    const offset = (position) => {
      for (const node of nodes) {
        if (position <= node.length) return [node, position];
        position -= node.length;
      }
      throw new Error("Fixture selection out of range");
    };
    const range = doc.createRange();
    range.setStart(...offset(from));
    range.setEnd(...offset(from + value.length));
    selection.removeAllRanges();
    selection.addRange(range);
  }, selectedYaml);
  await page.waitForFunction(
    (title) =>
      window.contextAttachment[0]?._meta["openai/group"]?.title === title,
    `ci.yml · L${selectedLine}–${selectedLine + 1}`,
  );
  const askYaml = chatWorkspace.getByRole("button", {
    name: "Ask about selection",
  });
  await askYaml.click();
  await page.waitForFunction(
    () =>
      window.requests.filter(({ method }) => method === "ui/message").length ===
      3,
  );
  assert.match(
    (await lastMessage()).content[0].text,
    new RegExp(
      `${templateDraftId} at revision 0.*\\.github/workflows/ci\\.yml`,
    ),
  );
  assert.ok(
    (await lastMessage()).content[0].text.includes(
      JSON.stringify(selectedYaml),
    ),
  );
  assert.match(
    (await lastMessage()).content[0].text,
    /column \d+ through line \d+, column \d+ \(exclusive\)/,
  );
  await draftYaml.evaluate((code) =>
    code.ownerDocument.getSelection().removeAllRanges(),
  );
  await askYaml.waitFor({ state: "hidden" });
  await page.waitForFunction(() => {
    const last = window.requests.findLast(
      ({ method }) => method === "ui/update-model-context",
    );
    return last?.params.content[0]?._meta["openai/title"] === "ci.yml · r0";
  });

  const [wholeDraft] = await readSelection();
  assert.equal(wholeDraft._meta["openai/group"].title, "ci.yml · r0");
  assert.equal(
    wholeDraft._meta["openai/description"],
    "Private draft · Revision 0",
  );
  assert.ok(!JSON.stringify(wholeDraft._meta).includes(templateDraftId));
  assert.ok(wholeDraft.text.includes(templateDraftId));
  const editedTemplate = {
    ...draftResults[2],
    structuredContent: {
      ...draftResults[2].structuredContent,
      draftId: templateDraftId,
      resultingRevision: 2,
    },
  };
  // Duplicate creation and edit broadcasts for A must leave the visible draft B alone.
  await sendResult(blankDraft);
  await sendResult({
    ...draftResults[2],
    structuredContent: {
      ...draftResults[2].structuredContent,
      resultingRevision: 2,
    },
  });
  await chatWorkspace.getByText(/Draft revision 0/).waitFor();
  assert.equal(
    await chatWorkspace.getByText("Blank workflow", { exact: true }).count(),
    0,
  );
  // Simulate a separate chat tool invocation with no result pushed into this iframe.
  await page.evaluate((draft) => window.setChatDraft(draft), editedTemplate);
  await diff.click();
  await chatWorkspace.getByText("Base revision 0 · Draft revision 2").waitFor();
  assert.match(
    await chatWorkspace.getByLabel("Unified workflow diff").innerText(),
    /Chat edit/,
  );

  await sendResult(templateDraft);
  await sendResult(editedTemplate);
  await page.evaluate(() => window.returnUnconfirmedReview());
  await chatWorkspace
    .getByRole("button", { name: "Accept draft", exact: true })
    .click();
  await chatWorkspace
    .getByRole("alert")
    .filter({ hasText: "did not confirm this review" })
    .waitFor();
  assert.equal(
    await chatWorkspace.getByText("Accepted", { exact: true }).count(),
    0,
  );
  await page.evaluate(() => window.reloadWidget());
  await chatWorkspace
    .getByText(/Draft revision 2/)
    .first()
    .waitFor();
  await diff.click();
  assert.match(
    await chatWorkspace.getByLabel("Unified workflow diff").innerText(),
    /Chat edit/,
  );
  await chatWorkspace
    .getByRole("button", { name: "Discard all draft changes", exact: true })
    .click();
  await chatWorkspace
    .getByText(/Restore the original YAML and discard all changes/)
    .waitFor();
  await chatWorkspace
    .getByRole("button", { name: "Restore original YAML", exact: true })
    .click();
  await chatWorkspace.getByText("Base revision 0 · Draft revision 3").waitFor();
  assert.equal(
    await chatWorkspace.getByLabel("Unified workflow diff").count(),
    0,
  );
  const discardArgs = await page.evaluate(
    () =>
      window.requests.findLast(
        ({ method, params }) =>
          method === "tools/call" && params.name === "review_workflow_draft",
      ).params.arguments,
  );
  assert.deepEqual(discardArgs, {
    draftId: templateDraftId,
    expectedRevision: 2,
    decision: "discard",
  });

  for (const changedStep of [0, 1]) {
    await page.goto(url + "/?mode=fullscreen&draft&selectionContext");
    await chatWorkspace.getByText(/Draft revision 0/).waitFor();
    const source = [
      "name: CI",
      "on: push",
      "jobs:",
      "  verify:",
      "    name: Verify",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: First",
      "        run: echo first",
      "      - name: Second",
      "        run: echo second",
      "",
    ].join("\n");
    const originalDraft = {
      ...templateDraft,
      structuredContent: {
        ...draftResults[0].structuredContent,
        draftId: templateDraftId,
        revision: 10,
      },
      _meta: { source, diff: "" },
    };
    const remoteSource = source.replace(
      changedStep === 0 ? "echo first" : "echo second",
      "echo remote",
    );
    const remoteDraft = {
      ...originalDraft,
      structuredContent: {
        ...originalDraft.structuredContent,
        revision: 11,
        resultingRevision: 11,
      },
      _meta: {
        source: remoteSource,
        diff: createWorkflowDiff(source, remoteSource, example.path),
      },
    };
    await page.evaluate((draft) => {
      window.setChatDraft(draft);
      window.deliverChatResult(draft);
    }, originalDraft);
    await chatWorkspace.getByText(/Draft revision 10/).waitFor();
    await chatWorkspace
      .getByRole("group", { name: "Inspect Verify job" })
      .click();
    await chatWorkspace
      .getByRole("button", { name: "Edit step 1: First" })
      .click();
    const commandEditor = chatWorkspace.getByRole("textbox", {
      name: "Command",
      exact: true,
    });
    await commandEditor.fill("echo unfinished");
    await page.waitForFunction(
      () =>
        window.contextAttachment[0]?._meta["openai/title"] ===
        "ci.yml · Unsaved step",
    );
    assert.doesNotMatch(
      await page.evaluate(() => window.contextAttachment[0].text),
      /echo unfinished/,
    );
    await page.evaluate((draft) => window.setChatDraft(draft), remoteDraft);
    if (changedStep === 0) await sendResult(remoteDraft);
    await chatWorkspace
      .getByRole("alert")
      .filter({ hasText: "Draft revision 11 is available" })
      .waitFor();
    assert.equal(await commandEditor.inputValue(), "echo unfinished");
    assert.equal(
      await chatWorkspace
        .getByRole("button", { name: "Save step", exact: true })
        .isDisabled(),
      true,
    );
    await chatWorkspace.getByText(/Draft revision 10/).waitFor();
    await chatWorkspace
      .getByRole("button", {
        name: "Discard edit and show latest",
        exact: true,
      })
      .click();
    await chatWorkspace.getByText(/Draft revision 11/).waitFor();
    await chatWorkspace
      .getByRole("button", { name: "Edit step 1: First" })
      .click();
    assert.equal(
      await commandEditor.inputValue(),
      changedStep === 0 ? "echo remote" : "echo first",
    );
  }

  const openAddJobAfterBuild = async () => {
    await app.getByRole("group", { name: "Inspect Build job" }).click();
    await app
      .getByRole("button", { name: "Add job after Build", exact: true })
      .click();
  };
  await page.goto(`${url}/?mode=fullscreen&draft`);
  await openAddJobAfterBuild();
  const pendingForm = app.getByRole("complementary", { name: "Job details" });
  const jobIdInput = pendingForm.getByLabel("Job ID");
  const commandInput = pendingForm.getByRole("textbox", {
    name: "Command",
    exact: true,
  });
  const submitJob = pendingForm.getByRole("button", {
    name: "Add job",
    exact: true,
  });
  const pendingStatus = pendingForm
    .getByRole("status")
    .filter({ hasText: "Adding job…" });
  await jobIdInput.fill(addJobCommand.jobId);
  await pendingForm.getByLabel("Display name").fill(addJobCommand.name);
  assert.equal(
    await pendingForm.getByLabel("Runner", { exact: true }).inputValue(),
    "",
  );
  await pendingForm
    .getByLabel("Runner", { exact: true })
    .selectOption(addJobCommand.runsOn);
  await pendingForm
    .getByRole("button", { name: "Add step", exact: true })
    .click();
  await commandInput.fill(addJobCommand.steps[0].run);
  await submitJob.press("Enter");
  await pendingStatus.waitFor();
  await page.waitForFunction(() => typeof window.completeAddJob === "function");
  assert.equal(await commandInput.isDisabled(), true);
  assert.equal(await jobIdInput.isDisabled(), true);
  assert.equal(await pendingForm.getByLabel("Job template").isDisabled(), true);
  assert.equal(
    await pendingForm
      .getByRole("button", { name: "Add step", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await pendingForm
      .getByRole("button", { name: "Cancel", exact: true })
      .isDisabled(),
    true,
  );
  await commandInput.evaluate((input) => input.focus());
  await page.keyboard.type("do not save this");
  assert.equal(await commandInput.inputValue(), addJobCommand.steps[0].run);

  await page.evaluate(() => {
    window.applyChatDraftEdit();
    window.completeAddJob();
    delete window.completeAddJob;
  });
  await app
    .getByRole("alert")
    .filter({
      hasText:
        "The workflow changed before this edit. Refresh it and try again.",
    })
    .waitFor();
  assert.equal(await commandInput.isEnabled(), true);
  assert.equal(await commandInput.inputValue(), addJobCommand.steps[0].run);
  assert.equal(await jobIdInput.inputValue(), addJobCommand.jobId);
  await app
    .getByRole("button", { name: "Refresh revision", exact: true })
    .click();
  await app.getByText("Draft revision 2", { exact: false }).waitFor();
  assert.equal(await commandInput.inputValue(), addJobCommand.steps[0].run);
  await submitJob.press("Enter");
  await pendingStatus.waitFor();
  await page.waitForFunction(() => typeof window.completeAddJob === "function");
  await page.evaluate(() => window.completeAddJob());
  await app
    .getByRole("group", { name: "Inspect Deferred build job", exact: true })
    .waitFor();
  const addJobRequests = await page.evaluate(() =>
    window.requests
      .filter(
        ({ method, params }) =>
          method === "tools/call" && params.name === "apply_workflow_edit",
      )
      .map(({ params }) => params.arguments),
  );
  assert.deepEqual(
    addJobRequests.map(({ expectedRevision }) => expectedRevision),
    [0, 2],
  );
  for (const { commands } of addJobRequests)
    assert.deepEqual(commands, [addJobCommand]);
  await yaml.click();
  assert.equal(await yamlSource.textContent(), addedJobDraft._meta.source);

  await page.goto(`${url}/?mode=fullscreen`);
  await openAddJobAfterBuild();
  const templateForm = app.getByRole("complementary", { name: "Job details" });
  await templateForm.getByLabel("Job ID").fill("node_checks");
  await templateForm
    .getByLabel("Runner", { exact: true })
    .selectOption("ubuntu-latest");
  await templateForm.getByLabel("Job template").selectOption("node-checks");
  await page.setViewportSize({ width: 1_200, height: 640 });
  assert.equal(
    await templateForm
      .locator(".job-template-controls")
      .evaluate((node) => getComputedStyle(node).display),
    "grid",
  );
  await page.setViewportSize({ width: 390, height: 640 });
  await templateForm
    .getByRole("button", { name: "Insert template steps" })
    .press("Enter");
  assert.equal(
    await templateForm
      .getByRole("group", { name: "Step 1", exact: true })
      .getByLabel("Action reference")
      .evaluate((node) => node === node.ownerDocument.activeElement),
    true,
  );
  const setup = templateForm.getByRole("group", {
    name: "Step 2",
    exact: true,
  });
  assert.equal(
    await setup.getByLabel("Action reference").inputValue(),
    "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
  );
  await setup.getByLabel("Input value", { exact: true }).first().fill("22");
  const addActionInput = setup.getByRole("button", {
    name: "Add action input",
  });
  await addActionInput.press("Enter");
  const extraName = setup.getByLabel("Input name", { exact: true }).last();
  const extraValue = setup.getByLabel("Input value", { exact: true }).last();
  assert.equal(
    await extraName.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
    true,
  );
  await setup
    .getByRole("button", { name: "Remove action input 3" })
    .press("Enter");
  assert.equal(
    await extraName.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
    true,
  );
  await addActionInput.press("Enter");
  await extraName.fill("__proto__");
  await extraValue.fill("23");
  const addTemplatedJob = templateForm.getByRole("button", {
    name: "Add job",
    exact: true,
  });
  await addTemplatedJob.click();
  await templateForm
    .getByRole("alert")
    .getByText("Use a different action input name in step 2.")
    .waitFor();
  await extraName.fill("NODE-VERSION");
  await addTemplatedJob.click();
  await templateForm
    .getByRole("alert")
    .getByText("Use each action input name once in step 2.")
    .waitFor();
  await extraName.fill("registry-url");
  await extraValue.fill("https://registry.npmjs.org");
  await templateForm.getByText("Preview job YAML", { exact: true }).click();
  const jobPreview = await templateForm
    .getByLabel("Generated job YAML")
    .innerText();
  assert.match(jobPreview, /node_checks:[\s\S]*needs:[\s\S]*build/);
  assert.match(jobPreview, /registry-url: https:\/\/registry.npmjs.org/);
  await addTemplatedJob.click();
  const addedTitle = details.getByRole("heading", {
    name: "node_checks",
    exact: true,
  });
  await addedTitle.waitFor();
  assert.ok(
    await addedTitle.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
  );
  const simulate = app.getByRole("button", { name: /^Simulate/ });
  await app.getByRole("button", { name: "Run", exact: true }).click();
  await simulate.click();
  const simulation = app.getByRole("region", { name: "Event simulation" });
  await simulation.getByText("Event matched", { exact: true }).waitFor();
  await simulation.getByLabel("Assume job failure").selectOption("test");
  await simulation.getByText("Prerequisite test did not succeed.").waitFor();
  await simulation
    .getByRole("button", { name: "Inspect node_checks in graph" })
    .click();
  await addedTitle.waitFor();
  assert.ok(
    await addedTitle.evaluate(
      (node) => node === node.ownerDocument.activeElement,
    ),
  );
  await app.getByRole("button", { name: "Run", exact: true }).click();
  await simulate.click();
  assert.equal(
    await simulation.getByLabel("Assume job failure").inputValue(),
    "test",
  );
  await diff.click();
  const templateDiff = await app
    .getByLabel("Unified workflow diff")
    .innerText();
  assert.match(templateDiff, /node_checks:[\s\S]*needs:[\s\S]*build/);
  assert.match(
    templateDiff,
    /uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/,
  );
  assert.match(templateDiff, /persist-credentials: false/);
  assert.match(
    templateDiff,
    /uses: actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/,
  );
  assert.match(templateDiff, /node-version: ["']?22["']?/);
  assert.match(templateDiff, /registry-url: https:\/\/registry.npmjs.org/);
  assert.match(templateDiff, /run: npm ci[^\n]*\n[+].*run: npm test/);

  await page.goto(`${url}/?approval`);
  const approvalReview = app.getByRole("region", {
    name: "Review GitHub Actions rerun",
  });
  await approvalReview
    .getByRole("heading", { name: "Rerun GitHub Actions workflow" })
    .waitFor();
  await approvalReview.getByText("89 · attempt 2").waitFor();
  await approvalReview
    .getByText(rerunTarget.headSha, { exact: true })
    .waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(
    await app.getByRole("button", { name: "Ask ChatGPT" }).count(),
    0,
  );
  assert.ok(!(await approvalReview.textContent()).includes(approvalToken));

  const toolCalls = () =>
    page.evaluate(() =>
      window.requests
        .filter(({ method }) => method === "tools/call")
        .map(({ params }) => ({
          name: params.name,
          arguments: params.arguments,
        })),
    );
  assert.deepEqual(await toolCalls(), []);
  await approvalReview
    .getByRole("button", { name: "Confirm rerun" })
    .press("Enter");
  await app
    .getByRole("region", { name: "GitHub Actions receipt" })
    .getByRole("status")
    .getByText("GitHub accepted the rerun.")
    .waitFor();
  assert.deepEqual(await toolCalls(), [
    { name: "confirm_run_action", arguments: { approvalToken } },
  ]);
  assert.equal(await card.count(), 0);
  await page.goto(`${url}/?publish`);
  const publication = app.getByRole("region", {
    name: "Sandbox workflow publication",
  });
  await publication
    .getByRole("heading", { name: "Review sandbox publication" })
    .waitFor();
  await publication
    .getByLabel("Unified workflow diff")
    .getByText("runs-on: macos-latest", { exact: false })
    .waitFor();
  assert.deepEqual(await toolCalls(), []);
  await publication
    .getByRole("button", { name: "Confirm publication" })
    .press("Enter");
  await publication
    .getByRole("status")
    .getByText("GitHub confirmed the new sandbox branch.")
    .waitFor();
  assert.deepEqual(await toolCalls(), [
    { name: "confirm_workflow_publish", arguments: { approvalToken } },
  ]);
  const comparison = publication.getByRole("region", {
    name: "Published workflow outcomes",
  });
  await comparison.getByRole("button", { name: "Find GitHub runs" }).click();
  await comparison
    .getByRole("status")
    .getByText("Awaiting a matching GitHub run at the published commit.")
    .waitFor();
  await page.evaluate(() => window.revealPublishedRun());
  await comparison.getByRole("button", { name: "Refresh GitHub runs" }).click();
  await comparison
    .getByRole("group", { name: "Baseline at reviewed commit" })
    .getByLabel("GitHub run")
    .selectOption("101");
  await comparison
    .getByRole("group", { name: "Run at published commit" })
    .getByLabel("GitHub run")
    .selectOption("202");
  await comparison.getByRole("button", { name: "Compare attempts" }).click();
  await comparison
    .getByRole("region", { name: "Baseline attempt" })
    .getByText("Baseline lint · failure")
    .waitFor();
  const publishedAttempt = comparison.getByRole("region", {
    name: "Published-commit attempt",
  });
  const firstCheck = publishedAttempt.getByRole("button", {
    name: /Provider checks.*Check #5/,
  });
  const secondCheck = publishedAttempt.getByRole("button", {
    name: /Provider checks.*Check #6/,
  });
  await firstCheck.waitFor();
  await secondCheck.waitFor();
  assert.equal(
    await firstCheck.locator("time").getAttribute("datetime"),
    "2026-12-14T23:31:25Z",
  );
  assert.equal(await secondCheck.locator("time").count(), 0);
  assert.deepEqual((await toolCalls()).at(-1), {
    name: "compare_published_workflow_runs",
    arguments: {
      owner: comparisonTarget.owner,
      repo: comparisonTarget.repo,
      repositoryId: comparisonTarget.repositoryId,
      path: comparisonTarget.path,
      baseSha: comparisonTarget.baseSha,
      commitSha: comparisonTarget.commitSha,
      baseline: { runId: 101, attempt: 2 },
      changed: { runId: 202, attempt: 1 },
    },
  });
  await publication
    .getByRole("button", { name: "Run published workflow…" })
    .click();
  await publication.getByRole("button", { name: "Review dispatch" }).click();
  const dispatchReview = app.getByRole("region", {
    name: "Approve sandbox action",
  });
  await dispatchReview
    .getByRole("heading", { name: "Dispatch published sandbox workflow" })
    .waitFor();
  await dispatchReview
    .getByText(comparisonTarget.commitSha, { exact: true })
    .waitFor();
  assert(
    !(await toolCalls()).some(({ name }) => name === "confirm_run_action"),
  );
  assert.deepEqual((await toolCalls()).at(-1), {
    name: "prepare_run_action",
    arguments: {
      owner: comparisonTarget.owner,
      repo: comparisonTarget.repo,
      action: "dispatch",
      workflowId: comparisonTarget.workflowId,
      ref: publishTarget.branch,
      publicationApprovalId: approvalId,
      inputs: { suite: "smoke" },
    },
  });
  await dispatchReview
    .getByRole("button", { name: "Confirm dispatch" })
    .click();
  const verified = app.getByRole("region", { name: "GitHub Actions receipt" });
  await verified.getByText("202 · attempt 1", { exact: true }).waitFor();
  await verified
    .getByText(
      "GitHub verified the dispatched run and attempt at the published commit.",
    )
    .waitFor();
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await publication
    .getByRole("region", { name: "Published workflow outcomes" })
    .waitFor();

  const builderViewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(url + "/?mode=fullscreen");
  await app.getByRole("button", { name: "New workflow", exact: true }).click();
  const builder = app.getByRole("dialog", { name: "New workflow" });
  await builder.getByLabel("Workflow filename").fill("composer-layout.yml");
  const frameBox = await page
    .locator('iframe[title="Daggler widget"]')
    .boundingBox();
  const initialDialog = await builder.boundingBox();
  const cover = { x: 240, y: 110, width: 600, height: 600 };
  assert.ok(initialDialog.x < frameBox.x + cover.x + cover.width);
  assert.ok(initialDialog.x + initialDialog.width > frameBox.x + cover.x);
  await page.evaluate((rect) => window.setComposerRectangle(rect), cover);
  await app.locator("html[data-composer-dialog-region]").waitFor();
  assert.ok(
    (await builder.boundingBox()).x >= frameBox.x + cover.x + cover.width,
  );

  const movedCover = { x: 400, y: 110, width: 750, height: 600 };
  await page.evaluate((rect) => window.setComposerRectangle(rect), movedCover);
  await app.locator('html[style*="--composer-dialog-left: 8px"]').waitFor();
  const movedDialog = await builder.boundingBox();
  assert.ok(movedDialog.x + movedDialog.width <= frameBox.x + movedCover.x);
  await page.evaluate(() => window.setComposerRectangle(null));
  await app.locator("html:not([data-composer-dialog-region])").waitFor();
  assert.ok(Math.abs((await builder.boundingBox()).x - initialDialog.x) <= 1);
  await page.evaluate((rect) => window.setComposerRectangle(rect), movedCover);
  await app.locator("html[data-composer-dialog-region]").waitFor();
  await builder.getByRole("button", { name: "Review workflow" }).click();
  await app.getByRole("heading", { name: "composer-layout.yml" }).waitFor();
  for (const width of [1280, 760]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(url + "/?mode=fullscreen&chatDraft=blank");
    const toolbar = app.getByRole("group", { name: "Workflow actions" });
    const addJob = toolbar.getByRole("button", {
      name: "Add job",
      exact: true,
    });
    await addJob.waitFor();
    const frame = await page
      .locator('iframe[title="Daggler widget"]')
      .boundingBox();
    const initial = await addJob.boundingBox();
    const center = initial.x - frame.x + initial.width / 2;
    const covered = {
      x: center < frame.width / 2 ? 0 : 320,
      y: 48,
      width: frame.width - 320,
      height: 650,
    };
    assert.ok(
      center > covered.x && center < covered.x + covered.width,
      "The host overlay would intercept the original button.",
    );
    await page.evaluate((rect) => window.setComposerRectangle(rect), covered);
    await app.locator("html[data-composer-dialog-region]").waitFor();
    assert.equal(
      await app.locator(".viewer-toolbar .composer-space-hint").isVisible(),
      false,
      "An editor with a clear region does not need a minimize hint.",
    );
    const repositioned = await addJob.boundingBox();
    assert.ok(
      repositioned.x + repositioned.width <= frame.x + covered.x ||
        repositioned.x >= frame.x + covered.x + covered.width,
      "The Add job button's full width must clear the overlay.",
    );
    await addJob.click();
    const form = app.getByRole("complementary", { name: "Job details" });
    await form.getByRole("textbox", { name: "Job ID" }).fill("fixture-job");
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await addJob.press("Enter");
    await form.getByRole("textbox", { name: "Job ID" }).waitFor();
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.evaluate(() => window.setComposerRectangle(null));
    await addJob.click();
    await form.getByRole("textbox", { name: "Job ID" }).waitFor();
  }
  // Work can report host-sized occlusion rectangles for a scaled private pane.
  await page.setViewportSize({ width: 418, height: 667 });
  for (const scale of ["", "&scaledComposer"]) {
    await page.goto(url + "/?mode=fullscreen&chatDraft=blank" + scale);
    const narrowToolbar = app.getByRole("group", { name: "Workflow actions" });
    await narrowToolbar
      .getByRole("button", { name: "Add job", exact: true })
      .click();
    const narrowInspector = app.getByRole("complementary", {
      name: "Job details",
    });
    const pendingJobId = narrowInspector.getByRole("textbox", {
      name: "Job ID",
    });
    await pendingJobId.fill("narrow-recovery-job");
    const narrowFrameBounds = await page
      .locator('iframe[title="Daggler widget"]')
      .boundingBox();
    if (scale) {
      assert.equal(narrowFrameBounds.width, 418);
      assert.equal(
        await app.locator("html").evaluate((root) => root.clientWidth),
        836,
      );
    }
    const narrowCover = { x: -272, y: 53, width: 572, height: 596 };
    const narrowHint = app.locator(".viewer-toolbar .composer-space-hint span");
    await page.evaluate(
      (rect) => window.setComposerRectangle(rect),
      narrowCover,
    );
    await narrowHint.waitFor();
    assert.equal(
      await narrowHint.innerText(),
      "Minimize chat to keep editing.",
    );
    const hintBounds = await narrowHint.boundingBox();
    assert.ok(
      hintBounds.y + hintBounds.height <= narrowFrameBounds.y + narrowCover.y,
      JSON.stringify({
        hintBounds,
        narrowFrameBounds,
        narrowCover,
        root: await app.locator("html").getAttribute("style"),
      }),
    );
    assert.equal(await pendingJobId.inputValue(), "narrow-recovery-job");
    await page.evaluate(() => window.setComposerRectangle(null));
    await narrowHint.waitFor({ state: "hidden" });
    assert.equal(await pendingJobId.inputValue(), "narrow-recovery-job");
    await narrowInspector
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    await app
      .getByRole("button", { name: "New workflow", exact: true })
      .click();
    await builder.getByLabel("Workflow filename").fill("narrow-recovery.yml");
    await page.evaluate(
      (rect) => window.setComposerRectangle(rect),
      narrowCover,
    );
    const builderHint = builder.getByText("Minimize chat to keep editing.", {
      exact: true,
    });
    await builderHint.waitFor();
    const builderHintBounds = await builderHint.boundingBox();
    assert.ok(
      builderHintBounds.y + builderHintBounds.height <=
        narrowFrameBounds.y + narrowCover.y,
    );
    assert.equal(
      await builder.getByLabel("Workflow filename").inputValue(),
      "narrow-recovery.yml",
    );
    await page.evaluate(() => window.setComposerRectangle(null));
    await builderHint.waitFor({ state: "hidden" });
    await builder.getByRole("button", { name: "Review workflow" }).click();
    await app.getByRole("heading", { name: "narrow-recovery.yml" }).waitFor();
  }

  // The left starter pane can receive an occlusion extending past its right edge.
  await page.setViewportSize({ width: 404, height: 684 });
  await page.goto(url + "/?mode=fullscreen&scaledComposer=starter");
  await app.getByRole("button", { name: "New workflow", exact: true }).click();
  await builder.getByLabel("Workflow filename").fill("starter-left-pane.yml");
  const leftPane = await page
    .locator('iframe[title="Daggler widget"]')
    .boundingBox();
  assert.equal(leftPane.width, 388);
  const leftPaneCover = { x: 117, y: 54, width: 572, height: 596 };
  const compactCover = { ...leftPaneCover, y: 458, height: 192 };
  await page.evaluate(
    (rect) => window.setComposerRectangle(rect),
    compactCover,
  );
  await app.locator("html[data-composer-dialog-region]").waitFor();
  const compactDialog = await builder.boundingBox();
  assert.ok(
    compactDialog.y + compactDialog.height <= leftPane.y + compactCover.y,
  );
  await page.evaluate(
    (rect) => window.setComposerRectangle(rect),
    leftPaneCover,
  );
  const leftPaneHint = builder.getByText("Minimize chat to keep editing.", {
    exact: true,
  });
  await leftPaneHint.waitFor({ timeout: 3500 });
  const leftPaneHintBounds = await leftPaneHint.boundingBox();
  assert.ok(
    leftPaneHintBounds.y + leftPaneHintBounds.height <=
      leftPane.y + leftPaneCover.y,
  );
  await page.evaluate(() => window.setComposerRectangle(null));
  await leftPaneHint.waitFor({ state: "hidden" });
  assert.equal(
    await builder.getByLabel("Workflow filename").inputValue(),
    "starter-left-pane.yml",
  );
  await builder.getByRole("button", { name: "Review workflow" }).click();
  await app.getByRole("heading", { name: "starter-left-pane.yml" }).waitFor();

  await page.setViewportSize(builderViewport);

  await page.goto(url + "/?mode=fullscreen&remoteLint");
  await app.getByRole("button", { name: "New workflow", exact: true }).click();
  const blankStarter = app.getByRole("dialog", { name: "New workflow" });
  await blankStarter.getByRole("radio", { name: /Blank workflow/ }).check();
  assert.equal(await blankStarter.getByLabel("Runner").count(), 0);
  assert.equal(await blankStarter.getByLabel("Test command").count(), 0);
  await blankStarter.getByLabel("Workflow filename").fill("blank-fixture.yml");
  assert.match(
    await blankStarter.getByLabel("Generated workflow YAML").innerText(),
    /jobs: \{\}/,
  );
  await blankStarter.getByRole("button", { name: "Review workflow" }).click();
  await app.getByRole("heading", { name: "blank-fixture.yml" }).waitFor();
  await app
    .getByRole("heading", { name: "Blank workflow", exact: true })
    .waitFor();
  assert.equal(
    await app.getByRole("button", { name: "Create file", exact: true }).count(),
    0,
  );
  await app.getByRole("button", { name: "Add job", exact: true }).click();
  await app.getByLabel("Job ID").fill("first");
  await app.getByLabel("Display name").fill("First check");
  await app.getByLabel("Runner", { exact: true }).selectOption("ubuntu-latest");
  await app.getByRole("button", { name: "Add step", exact: true }).click();
  await app.getByLabel("Command", { exact: true }).fill("echo first");
  await app
    .getByRole("button", { name: "Add job", exact: true })
    .last()
    .click();
  await app.getByRole("group", { name: "Inspect First check job" }).waitFor();
  const lintScope = app.getByRole("button", { name: "Lint", exact: true });
  await lintScope.getByText("Built-in checks clear").waitFor();
  await lintScope.press("Enter");
  const lintResult = app.getByRole("region", { name: "Lint results" });
  await lintResult.getByText("No built-in lint issues").waitFor();
  await app
    .getByRole("button", { name: "Run actionlint", exact: true })
    .click();
  await lintResult.getByText("No lint issues", { exact: true }).waitFor();
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await app
    .getByRole("textbox", { name: "Workflow YAML" })
    .fill(
      "name: Changed\non: push\njobs:\n  first:\n    runs-on: ubuntu-latest\n    steps: [{run: echo changed}]\n",
    );
  await lintScope.getByText("Built-in checks clear").waitFor();

  await page.goto(url + "/?mode=fullscreen");
  await app.getByRole("button", { name: "New workflow", exact: true }).click();
  const newWorkflow = app.getByRole("dialog", { name: "New workflow" });
  await newWorkflow.getByLabel("Workflow name").fill("Frontend checks");
  await newWorkflow.getByRole("radio", { name: /Parallel checks/ }).check();
  await newWorkflow.getByLabel("Trigger").selectOption("pull_request");
  await newWorkflow.getByLabel("Runner").selectOption("windows-latest");
  await newWorkflow.getByLabel("Test command").fill("npm run test:ci");
  await newWorkflow.getByLabel("Lint command").fill("npm run lint:ci");
  const starterYaml = await newWorkflow
    .getByLabel("Generated workflow YAML")
    .innerText();
  assert.match(starterYaml, /on: pull_request/);
  assert.match(starterYaml, /lint:[\s\S]*test:/);
  assert.match(starterYaml, /runs-on: windows-latest/);
  assert.match(starterYaml, /run: npm run test:ci/);
  assert.match(starterYaml, /run: npm run lint:ci/);
  await newWorkflow
    .getByRole("button", { name: "Review workflow" })
    .press("Enter");
  await app.getByRole("heading", { name: "frontend-checks.yml" }).waitFor();
  await app.getByRole("group", { name: "Inspect Test job" }).click();
  await app
    .getByRole("complementary", { name: "Job details" })
    .getByText("windows-latest", { exact: true })
    .waitFor();
  await app.getByRole("button", { name: "Add step block" }).click();
  const newBlock = app.getByRole("form", { name: "Add step block" });
  await newBlock.getByLabel("Step name").fill("Summarize");
  await newBlock
    .getByRole("textbox", { name: "Shell command", exact: true })
    .fill('echo "checks complete"');
  await newBlock.getByText("Preview step YAML", { exact: true }).click();
  assert.match(await newBlock.locator("pre").innerText(), /name: Summarize/);
  await newBlock.getByRole("button", { name: "Insert step" }).click();
  await app
    .getByRole("complementary", { name: "Job details" })
    .getByText("Summarize", { exact: true })
    .waitFor();
  await app.getByRole("button", { name: "Diff", exact: true }).click();
  assert.match(
    await app.getByLabel("Unified workflow diff").innerText(),
    /checks complete/,
  );
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  assert.deepEqual(await toolCalls(), []);

  await page.goto(`${url}/?inlineDiagnostics`);
  const inlineDiagnostics = app.locator("details.inline-diagnostics");
  const inlineCounts = inlineDiagnostics.locator("summary");
  await inlineCounts.getByText("1 error", { exact: true }).waitFor();
  await inlineCounts.getByText("1 warning", { exact: true }).waitFor();
  await inlineCounts.getByText("1 info", { exact: true }).waitFor();
  await inlineCounts.press("Enter");
  await inlineDiagnostics.getByText(/info · ACT001 · Line 8/).waitFor();
  await inlineDiagnostics.getByText(/add with.cache/i).waitFor();

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${url}/widget?example`);
  const repositoryPicker = page.getByRole("button", {
    name: "Repos",
  });
  await repositoryPicker.waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.ok(
    await page
      .locator(".graph")
      .evaluate(
        (element) =>
          Math.abs(
            element.getBoundingClientRect().bottom - window.innerHeight,
          ) <= 2,
      ),
  );
  const lintButton = page.getByRole("button", { name: "Lint", exact: true });
  assert.equal(
    await page
      .locator(".workspace-view-controls")
      .getByRole("button", { name: "Lint", exact: true })
      .count(),
    1,
  );
  await lintButton.hover();
  const lintResults = page.getByRole("region", { name: "Lint results" });
  await lintResults.waitFor();
  const lintBounds = await lintButton.boundingBox();
  const lintPanelBounds = await page.locator(".lint-popover").boundingBox();
  assert.ok(Math.abs(lintPanelBounds.y - lintBounds.y - lintBounds.height) < 2);
  await page.mouse.move(
    lintBounds.x + lintBounds.width / 2,
    lintPanelBounds.y + 16,
  );
  assert.ok(await lintResults.isVisible());
  assert.ok(await page.locator(".graph").isVisible());
  await page.mouse.move(2, 2);
  await page
    .getByRole("region", { name: "Lint results" })
    .waitFor({ state: "hidden" });
  assert.equal(
    await page.getByRole("button", { name: "Switch to light mode" }).count(),
    0,
  );
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  const jobsPopover = page.getByRole("group", { name: "Workflow run history" });
  await jobsPopover.getByText("No recorded runs for this workflow.").waitFor();
  assert.equal(await jobsPopover.getByRole("button").count(), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("group", { name: "Inspect Lint job" }).click();
  const focusedJob = page.getByRole("complementary", { name: "Job details" });
  await focusedJob
    .getByRole("heading", { name: "Lint", exact: true })
    .waitFor();
  await focusedJob.getByRole("button", { name: "Close job details" }).click();
  await page
    .getByRole("group", { name: "Inspect Lint job" })
    .and(page.locator(":focus"))
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Re-run jobs", exact: true })
      .count(),
    0,
  );
  const branchButton = page.getByRole("button", {
    name: "Branch",
    exact: true,
  });
  const workflowTitle = page.getByRole("button", {
    name: "ci.yml",
    exact: true,
  });
  const backButton = page.getByRole("button", { name: "Back", exact: true });
  assert.equal(await backButton.count(), 0);
  const titleBefore = await workflowTitle.boundingBox();
  const branchBefore = await branchButton.boundingBox();
  const headerBefore = await page.locator(".viewer-header").boundingBox();
  assert.ok(branchBefore.height <= 22);
  assert.ok(Math.abs(branchBefore.x - titleBefore.x) < 1);
  assert.ok(branchBefore.y - titleBefore.y - titleBefore.height >= 4);
  assert.ok(
    await workflowTitle.evaluate((button) => {
      const text = button.querySelector("span").getBoundingClientRect();
      return [...button.querySelectorAll("svg")].every((element) => {
        const icon = element.getBoundingClientRect();
        return (
          Math.abs(icon.y + icon.height / 2 - (text.y + text.height / 2)) < 1
        );
      });
    }),
  );
  await branchButton.click();
  const branchPicker = page.getByRole("region", {
    name: "Switch branches or tags",
  });
  await branchPicker
    .getByRole("button", { name: "main default", pressed: true })
    .waitFor();
  await branchPicker.getByRole("button", { name: "Tags", exact: true }).click();
  await branchPicker
    .getByRole("button", { name: "v1.1.0", exact: true })
    .click();
  assert.match(await branchButton.innerText(), /v1\.1\.0/);
  await page
    .locator(".workflow-identity")
    .getByRole("button", { name: "Back", exact: true })
    .waitFor();
  assert.equal(await backButton.count(), 1);
  assert.deepEqual(await workflowTitle.boundingBox(), titleBefore);
  assert.deepEqual(
    await page.locator(".viewer-header").boundingBox(),
    headerBefore,
  );
  await branchButton.click();
  await branchPicker
    .getByRole("button", { name: "Branches", exact: true })
    .click();
  const branchSearch = branchPicker.getByRole("searchbox", {
    name: "Find a branch",
  });
  await branchSearch.fill("dev");
  assert.equal(await branchPicker.getByRole("listitem").count(), 1);
  await branchSearch.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.match(await branchButton.innerText(), /develop/);
  await page.getByRole("button", { name: "ci.yml", exact: true }).click();
  assert.equal(
    await page
      .getByRole("group", { name: "Workflow files" })
      .locator("svg")
      .count(),
    0,
  );
  await page
    .getByRole("button", { name: ".github/workflows/lint.yml", exact: true })
    .click();
  await page.getByRole("heading", { name: "lint.yml", exact: true }).waitFor();
  assert.match(await branchButton.innerText(), /develop/);

  await page.setViewportSize({ width: 425, height: 820 });
  await repositoryPicker.click();
  const repoDialog = page.getByRole("dialog", { name: "Choose a repository" });
  const repositorySearch = repoDialog.getByRole("searchbox", {
    name: "Repository name",
  });
  await repositorySearch.fill("__no_match__");
  const emptyRepositories = repoDialog
    .getByRole("status")
    .filter({ hasText: "No repositories match your search." });
  await emptyRepositories.waitFor();
  assert.ok(
    await emptyRepositories.evaluate((card) => {
      const { textAlign, paddingInlineStart, paddingInlineEnd } =
        getComputedStyle(card);
      const dialog = card.closest("dialog").getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      return (
        textAlign === "center" &&
        parseFloat(paddingInlineStart) >= 16 &&
        paddingInlineStart === paddingInlineEnd &&
        Math.abs(bounds.left - dialog.left - (dialog.right - bounds.right)) < 2
      );
    }),
  );
  assert.equal(
    await repoDialog.getByRole("button", { name: "Open YAML" }).count(),
    0,
  );
  const dialogBounds = await repoDialog.boundingBox();
  await page.mouse.click(dialogBounds.x + 8, dialogBounds.y + 32);
  assert.ok(await repoDialog.isVisible());
  await page.mouse.click(4, 4);
  await repoDialog.waitFor({ state: "hidden" });
  await repositoryPicker.click();
  await repositorySearch.fill("release");
  assert.equal(await repoDialog.getByRole("listitem").count(), 1);
  await repoDialog
    .getByRole("button", { name: "Open release-playground" })
    .click();
  await page.getByRole("heading", { name: "ci.yml", exact: true }).waitFor();
  await page.getByRole("button", { name: "ci.yml", exact: true }).click();
  const chooserPromise = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "Open local file…", exact: true })
    .click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "release.yml",
    mimeType: "text/yaml",
    buffer: Buffer.from(
      example.source.replace("Pull request checks", "Release checks"),
    ),
  });
  const title = page.getByRole("heading", {
    name: "release.yml",
    exact: true,
  });
  await title.waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "release.yml", exact: true })
      .count(),
    0,
  );
  const importedYaml = page.getByRole("textbox", { name: "Workflow YAML" });
  await importedYaml.getByText("Release checks").waitFor();
  await importedYaml.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    example.source.replace("BUILD_LABEL: fixture", "BUILD_LABEL: unsaved"),
  );
  await page.getByRole("button", { name: "Diff", exact: true }).click();
  await page
    .getByLabel("Unified workflow diff")
    .getByText(/BUILD_LABEL: unsaved/)
    .waitFor();
  await page.getByRole("button", { name: "YAML", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "too-large.yml",
    mimeType: "text/yaml",
    buffer: Buffer.alloc(256 * 1024 + 1, "x"),
  });
  await page.getByRole("alert").filter({ hasText: "256 KiB" }).waitFor();
  await title.waitFor();
  assert.match(
    await page.getByRole("textbox", { name: "Workflow YAML" }).innerText(),
    /BUILD_LABEL: unsaved/,
  );
  assert.ok(
    await title.evaluate((node) => node.clientWidth >= node.scrollWidth),
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    425,
  );
  await page.getByRole("button", { name: "YAML", exact: true }).click();
  await page.getByRole("textbox", { name: "Workflow YAML" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: /^(Download|Copy) YAML$/ }).count(),
    0,
  );
  const runMenuButton = page.getByRole("button", { name: "Run", exact: true });
  await runMenuButton.press("Enter");
  const runMenu = page.getByRole("group", { name: "Run destination" });
  assert.ok(
    await runMenu.evaluate((menu) => {
      const { left, right } = menu.getBoundingClientRect();
      return left >= 0 && right <= document.documentElement.clientWidth;
    }),
  );
  assert.equal(
    await runMenu.getByRole("button", { name: /^Run locally/ }).count(),
    0,
  );
  assert.equal(
    await runMenu
      .getByRole("button", { name: /^Run on GitHub Actions/ })
      .count(),
    0,
  );
  await page.keyboard.press("Tab");
  await runMenu
    .getByRole("button", { name: /^Simulate/ })
    .and(page.locator("button:focus"))
    .waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("region", { name: "Event simulation" }).waitFor();

  assert.deepEqual(errors, []);
  console.log(
    "Verified native entrypoints, composer-aware workflow starter, YAML outline and editor, guarded file saves, stale draft review, and sandbox approval and receipt.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
