"use strict";
const catalog = [
  [
    "hello",
    "Conversation",
    "First use",
    "Try a workflow before connecting a repository.",
    "Implemented · example and onboarding skill",
  ],
  [
    "failure",
    "Conversation",
    "Failed run",
    "Find the failed command, then open its job and attempt.",
    "Implemented · inline run and redacted logs",
  ],
  [
    "success",
    "Conversation",
    "Successful run",
    "Confirm the result and inspect the job breakdown only when needed.",
    "Implemented · inline run result",
  ],
  [
    "check",
    "Conversation",
    "Workflow validation",
    "Correct a missing prerequisite and check the proposed change.",
    "Implemented · validation and private draft edits",
  ],
  [
    "mention",
    "Conversation",
    "Composer mention",
    "Search accessible repositories and attach an exact run to the question.",
    "Implemented · native mention provider",
  ],
  [
    "attachment",
    "Conversation",
    "Attached reference",
    "Inspect which run a composer chip refers to before sending.",
    "Illustrated host presentation · reference implemented",
  ],
  [
    "carousel",
    "Conversation",
    "Run comparison",
    "Compare consecutive attempts and inspect the chosen result.",
    "Proposed · comparison carousel",
  ],
  [
    "global",
    "Workspace",
    "Global sidebar",
    "Launch the extension independently and choose a workflow.",
    "Implemented · global entrypoint",
  ],
  [
    "thread",
    "Workspace",
    "Thread extension",
    "Open the selected conversation’s workflow without losing the question.",
    "Implemented · thread entrypoint",
  ],
  [
    "expanded",
    "Workspace",
    "Expanded investigation",
    "Move from the failed node to its step evidence and rerun target.",
    "Implemented · fullscreen viewer and log reader",
  ],
  [
    "build",
    "Workspace",
    "Expanded builder",
    "Add a step to a job, inspect YAML, validate and simulate.",
    "Implemented locally · workflow authoring and structural simulation",
  ],
  [
    "link",
    "Workspace",
    "Deep link",
    "Resolve a saved run reference to the exact repository, run and attempt.",
    "Implemented · deep-link resolver",
  ],
  [
    "codex-file",
    "Files",
    "Codex file extension",
    "Open a workspace YAML file in the editor and save the reviewed change.",
    "Implemented · file handler; illustrated desktop picker",
  ],
  [
    "work-file",
    "Files",
    "Work file extension",
    "Open a shared YAML attachment, review the delta and handle a newer revision.",
    "Implemented · resource read and conditional save",
  ],
  [
    "codex-source",
    "Files",
    "Codex source view",
    "Read the linked file. Try the optional handoff on an eligible host.",
    "Default source view illustrated · plugin interception unverified",
  ],
  [
    "codex-eligible",
    "Files",
    "Eligible YAML handler",
    "Choose Daggler when the host offers registered file handlers.",
    "File entrypoint declared · Codex picker unverified",
  ],
  [
    "work-lint",
    "Files",
    "Live YAML diagnostics",
    "Edit the buffer and inspect diagnostics at the affected line.",
    "Production Daggler inspector · illustrated Work editor",
  ],
  [
    "work-repair",
    "Files",
    "Fix and undo",
    "Remove an unknown prerequisite, inspect the change, then undo.",
    "Typed dependency repair implemented · illustrated controls",
  ],
  [
    "work-conflict",
    "Files",
    "Stale file revision",
    "Compare the newer host revision with your unsaved draft.",
    "Guarded writes implemented · conflict recovery study",
  ],
  [
    "work-readonly",
    "Files",
    "Read-only file",
    "Inspect the source or create a private editable copy.",
    "Illustrated read-only capability and private draft",
  ],
  [
    "unsupported",
    "Files",
    "Other file types",
    "Compare a non-workflow YAML document with an unhandled file extension.",
    "YAML-only entrypoint · unsupported workflow inspection implemented",
  ],
  [
    "malformed",
    "Files",
    "Malformed YAML",
    "Keep editing source while the workflow graph is unavailable.",
    "Production parser · illustrated error recovery",
  ],
  [
    "host-support",
    "Files",
    "Host support",
    "Check which surfaces have host evidence and which need verification.",
    "Evidence inventory · documentation and repository",
  ],
  [
    "greeting",
    "Controls",
    "Workspace greeting",
    "Choose whether to start from a new workflow, a file or a repository.",
    "Proposed · workspace start screen",
  ],
  [
    "settings",
    "Controls",
    "Plugin settings",
    "Choose the repository Daggler opens by default.",
    "Implemented · repository preference",
  ],
  [
    "form",
    "Controls",
    "Structured form",
    "Describe a reusable job block and inspect its generated YAML.",
    "Proposed · host form; local authoring implemented",
  ],
  [
    "permissions",
    "Controls",
    "GitHub connection",
    "Choose read access for a repository before entering its run history.",
    "Implemented · OAuth; consent chrome illustrated",
  ],
  [
    "approval",
    "Controls",
    "Execution approval",
    "Confirm the exact sandbox target and inspect the resulting receipt.",
    "Implemented · reviewed sandbox execution",
  ],
  [
    "pip",
    "Monitoring",
    "Picture-in-picture",
    "Keep one active run in view while continuing another conversation.",
    "Proposed · ongoing-run monitor",
  ],
  [
    "task",
    "Monitoring",
    "Work task",
    "Choose the branch and conclusion a personal CI watch should match.",
    "Implemented · scoped personal watch",
  ],
  [
    "dot",
    "Monitoring",
    "Dot continuation",
    "Inspect a matched failure, then review a private repair draft.",
    "Verified capability · illustrative Dot activity",
  ],
  [
    "event",
    "Monitoring",
    "Event delivery",
    "Inspect which incoming CI completion matched the subscription.",
    "Verified capability · proposed delivery inspector",
  ],
];
const cases = Object.fromEntries(catalog.map((c) => [c[0], c]));
const groups = [...new Set(catalog.map((c) => c[1]))];
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const baseSrc = "../workbench/index.html";
let state = {},
  id = "failure";
const val = (k, f) => state[k] ?? f;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const btn = (a, l, primary = false) =>
  `<button type="button" class="btn ${primary ? "primary" : ""}" data-do="${a}">${l}</button>`;
const jump = (key, l, p = false) => btn("go:" + key, l, p);
const toggle = (key, l, p = false) => btn("toggle:" + key, l, p);
const el = (cls, c) => `<div class="${cls}">${c}</div>`;
const actions = (...a) => el("action-row", a.join(""));
const menu = (...a) => el("menu", a.join(""));
const item = (a, l, sub = "", on = false) =>
  `<button class="item ${on ? "chosen" : ""}" data-do="${a}">${l}<small>${sub}</small></button>`;
const sub = (t) => el("sub", t);
const mono = (t) => `<span class="mono">${t}</span>`;
const glyph = '<span class="glyph" aria-hidden="true">D</span>';
const app = () => el("appname", glyph + "Daggler");
const pill = (s, t) => `<span class="pill ${s}">${t}</span>`;
const row = (icon, name, info = "", klass = "") =>
  el(
    "row",
    `<span class="circle ${klass}">${icon}</span><strong>${name}</strong><small>${info}</small>`,
  );
const host = (name, type, body) =>
  `<div class="window"><div class="hostbar"><span class="hostname"><span class="window-dots" aria-hidden="true"><i></i><i></i><i></i></span>${name}</span><span>${type}</span></div>${body}</div>`;
const chat = (ask, content, reply = "") =>
  host(
    "ChatGPT",
    "Conversation",
    el(
      "body chatbody",
      el("ask", ask) + app() + content + (reply ? el("response", reply) : ""),
    ),
  );
const header = (k, title, s = "", type = "") =>
  el(
    "slot-head",
    el("", el("overline", k) + `<h2>${title}</h2>`) + pill(type, s),
  );
const card = (c) => el("widget", c);
const code = (t) => `<pre class="code">${t}</pre>`;
const field = (key, label, value) =>
  `<label class="field">${label}<input data-field="${key}" value="${esc(val(key, value))}"></label>`;
const sel = (key, label, opts, def) =>
  `<label class="field">${label}<select data-field="${key}">${opts.map((v) => `<option ${v === val(key, def) ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`;
const fileName = "ci.yml",
  repo = "sandbox/actions-lab";
const failedLines = () =>
  el(
    "terminal",
    `40  $ npm run typecheck\n41  tsc --noEmit\n<span class="err">42  src/config.ts(18,7): error TS2322\n43  Type 'string' is not assignable to type 'number'.</span>`,
  );
const userRef = () =>
  `<span class="chip">⑂ &nbsp; ci.yml #218 · attempt 2</span>`;
const graph = (pick = "Typecheck") =>
  el(
    "map",
    ["Prepare", "Typecheck", "Package"]
      .map(
        (n, i) =>
          `${i ? "<small>→</small>" : ""}<button class="node ${pick === n ? "on" : ""}" data-do="pick:${n}">${n === "Typecheck" ? "<span>×</span> " : ""}${n}</button>`,
      )
      .join(""),
  );
const viewer = (compact = false) =>
  el(
    "workspace",
    el(
      "ws-head",
      header("GitHub Actions", "ci.yml", "Failed", "fail") +
        sub("Run #218 · Attempt 2"),
    ) +
      graph(val("pick", "Typecheck")) +
      (compact
        ? ""
        : el(
            "ws-head",
            sub(val("pick", "Typecheck") + " · ubuntu-latest") +
              (val("pick", "Typecheck") === "Typecheck"
                ? failedLines()
                : row(
                    "•",
                    val("pick", "Typecheck") === "Prepare"
                      ? "Verify lockfile"
                      : "Skipped",
                    "",
                  )) +
              actions(
                jump("approval", "Review rerun"),
                jump("build", "Edit workflow", true),
              ),
          )),
  );
function approval() {
  if (state.confirm)
    return card(
      header("Execution receipt", "Sandbox rerun", "Fixture", "pass") +
        sub("Confirmation recorded locally.") +
        row("↗", "ci.yml #218", "New attempt") +
        actions(jump("expanded", "Inspect run", true)),
    );
  return card(
    header("Sandbox action", "Rerun workflow", "Review") +
      row("⑂", "Repository", repo) +
      row("#", "Run / attempt", "#218 / 2") +
      row("⌁", "Commit", "e49a7b24cf33") +
      row("↪", "Ref", "main") +
      actions(btn("confirm", "Confirm fixture rerun", true)),
  );
}
function mention() {
  const needle = String(val("query", "")).toLowerCase();
  const items = ["ci.yml #218 · attempt 2", "ci.yml #217 · attempt 1", repo];
  const matches = items.filter((n) =>
    (n + " " + repo).toLowerCase().includes(needle),
  );
  return el(
    "composer",
    state.choice
      ? el("chip", "⑂ " + esc(state.choice)) +
          field("querynote", "Question", "What happened here?") +
          actions(
            btn("send-mention", "Preview question", true),
            btn("clear", "Remove reference"),
          ) +
          (state.sent
            ? el(
                "response",
                esc(val("querynote", "What happened here?")) +
                  " · " +
                  esc(state.choice),
              )
            : "")
      : field("query", "Find a run or repository", val("query", "")) +
          menu(
            ...matches.map((n) =>
              item("attach:" + n, n, n === repo ? "Repository" : "Run"),
            ),
            ...(matches.length ? [] : [sub("No matching references.")]),
          ),
  );
}
function fileEditor(isCodex) {
  const revision = val("revision", 4),
    opened = !!state.openFile,
    changed = !!state.changed,
    conflict = !!state.conflict;
  const source = isCodex ? "Workspace files" : "Thread files";
  const side = el(
    "hostrail",
    el("overline", source) +
      item("open-file", "▤ &nbsp; ci.yml", "", opened) +
      item("other-file", "▤ &nbsp; release.yml", "", state.otherFile),
  );
  const name = state.otherFile ? "release.yml" : fileName;
  if (!opened)
    return (
      side +
      el(
        "workbody",
        el("overline", "Open with") +
          `<h2 class="title-2">${name}</h2>` +
          menu(
            item("open-file", glyph + " &nbsp; Daggler", "YAML workspace"),
            item("plain-file", "Text preview", ""),
          ) +
          (state.plain
            ? code("name: ci.yml\\non: pull_request".replace("\\n", "\n"))
            : ""),
      )
    );
  let content =
    el(
      "tab-strip",
      `<span class="filetab">⑂ &nbsp; ${name}${changed ? " &nbsp; ●" : ""}</span>`,
    ) +
    el(
      "workbody",
      sub(source + " · revision " + revision) +
        `<h2 class="title-2">${name}</h2>` +
        sel(
          "runner",
          "Runner",
          ["ubuntu-latest", "macos-latest", "windows-latest"],
          "ubuntu-latest",
        ) +
        code(
          "jobs:\n  build:\n    runs-on: " +
            esc(val("runner", "ubuntu-latest")),
        ) +
        (conflict
          ? el(
              "info",
              "The host file changed. Reload its revision before editing again.",
            ) + actions(btn("reload-file", "Reload revision", true))
          : changed
            ? actions(
                btn("save-file", "Review save", true),
                ...(!isCodex ? [btn("conflict", "Preview conflict")] : []),
              )
            : sub(
                state.saved
                  ? "Saved to the fixture file."
                  : "File is up to date.",
              )) +
        (state.reviewSave
          ? card(
              header("File change", "Save runner change", "Review") +
                code(
                  "− runs-on: " +
                    esc(val("savedRunner", "ubuntu-latest")) +
                    "\n+ runs-on: " +
                    esc(val("runner", "ubuntu-latest")),
                ) +
                actions(
                  btn("commit-file", "Confirm save", true),
                  btn("cancel-save", "Cancel"),
                ),
            )
          : ""),
    );
  return side + el("", content);
}
function slot(k) {
  if (isFileStudy(k)) return fileStudy(k);
  switch (k) {
    case "hello":
      return chat(
        "What can Daggler show me?",
        card(
          header("Workflow example", "ci.yml", "4 jobs") +
            sub("Typecheck failed on step 4.") +
            actions(
              jump("expanded", "Open example", true),
              jump("permissions", "Connect GitHub"),
            ),
        ),
      );
    case "failure":
      return chat(
        "Why did run #218 fail?",
        card(
          header(
            "GitHub Actions · attempt 2",
            "Typecheck failed",
            "Failed",
            "fail",
          ) +
            sub(repo + " / ci.yml") +
            row("×", "Check types", "Step 4 of 4", "r") +
            (state.logs ? failedLines() : "") +
            actions(
              toggle(
                "logs",
                state.logs ? "Hide excerpt" : "Show failed step",
                true,
              ),
              jump("expanded", "Open workspace"),
            ),
        ),
        "config.ts:18 expects a number.",
      );
    case "success":
      return chat(
        "Did the fix pass?",
        card(
          header("ci.yml · attempt 3", "4 jobs passed", "Passed", "pass") +
            sub(repo + " · main · 48s") +
            (state.jobs
              ? ["Prepare", "Typecheck", "Unit tests", "Package"]
                  .map((n, i) =>
                    row("✓", n, ["4s", "17s", "29s", "12s"][i], "g"),
                  )
                  .join("")
              : "") +
            actions(
              toggle(
                "jobs",
                state.jobs ? "Collapse jobs" : "Inspect jobs",
                true,
              ),
            ),
        ),
      );
    case "check":
      return chat(
        "Validate ci.yml.",
        card(
          header(
            "Workflow validation",
            "ci.yml",
            state.fixed ? "Passed" : "1 error",
            state.fixed ? "pass" : "fail",
          ) +
            row(
              state.fixed ? "✓" : "×",
              state.fixed ? "Dependencies resolve" : "Unknown prerequisite",
              state.fixed ? "Revision 2" : "ci.yml · line 21",
              state.fixed ? "g" : "r",
            ) +
            code(state.fixed ? "needs: [prepare]" : "needs: [prep]") +
            (state.fixed
              ? actions(jump("build", "Open draft", true))
              : actions(btn("fix", "Replace prep with prepare", true))),
        ),
      );
    case "mention":
      return host(
        "ChatGPT",
        "Composer",
        el(
          "body chatbody",
          el("response", "Which CI run should we investigate?") + mention(),
        ),
      );
    case "attachment":
      return host(
        "ChatGPT",
        "Composer",
        el(
          "body chatbody",
          el(
            "composer",
            userRef() +
              field("question", "Question", "What failed in this attempt?") +
              actions(
                toggle("ref", "Reference details"),
                btn("submit-question", "Preview message", true),
              ),
          ) +
            (state.ref
              ? card(
                  header("Attached run", "ci.yml", "#218") +
                    row("⑂", "Repository", repo) +
                    row("↪", "Attempt", "2"),
                )
              : "") +
            (state.sent
              ? el(
                  "response",
                  "Question queued locally: " +
                    esc(val("question", "What failed in this attempt?")),
                )
              : ""),
        ),
      );
    case "carousel":
      return chat(
        "Compare the last two attempts.",
        el(
          "carousel",
          ["2", "3"]
            .map((n, i) =>
              card(
                header(
                  "Run #218",
                  "Attempt " + n,
                  i ? "Passed" : "Failed",
                  i ? "pass" : "fail",
                ) +
                  sub(i ? "4 jobs passed" : "Typecheck failed") +
                  actions(
                    jump(i ? "success" : "failure", "Inspect attempt", true),
                  ),
              ),
            )
            .join(""),
        ),
      );
    case "global":
      return host(
        "ChatGPT",
        "Global apps",
        el(
          "host-grid",
          el(
            "hostrail",
            el("overline", "Workspace") +
              item("browse", "▦ &nbsp; Apps", "", !state.browse) +
              el("overline", "Installed") +
              item("browse", glyph + " &nbsp; Daggler", "", !!state.browse),
          ) +
            el(
              "workbody",
              state.browse
                ? header("Daggler", "Workflow library", "") +
                    menu(
                      item("go:expanded", "ci.yml", "#218"),
                      item("go:build", "Release checks", "Draft"),
                    )
                : header("Apps", "Your workspace", "") +
                    actions(btn("browse", "Open Daggler", true)),
            ),
        ),
      );
    case "thread":
      return host(
        "ChatGPT",
        "Thread extension",
        el(
          "thread-grid",
          el(
            "workbody",
            el("overline", "Conversation") +
              el("ask", "Can you inspect the PR workflow?") +
              el("response", "The failing step belongs to Typecheck."),
          ) +
            el(
              "thread-aside",
              app() +
                header("Attached to thread", "ci.yml", "") +
                sub("Attempt 2 · PR #24") +
                row("×", "Typecheck", "Failed", "r") +
                actions(jump("expanded", "Expand", true)),
            ),
        ),
      );
    case "expanded":
      return host("ChatGPT", "Expanded extension", el("body", viewer()));
    case "build":
      return host(
        "ChatGPT",
        "Expanded workflow builder",
        el(
          "body",
          header(
            "Workflow draft · revision " + val("rev", 1),
            "Release checks",
            "Draft",
          ) +
            el(
              "map",
              `<div class="node">Build</div><small>→</small><div class="node on">Test</div>`,
            ) +
            row("1", "Check out repository", "actions/checkout@v4") +
            row("2", "Install dependencies", "npm ci") +
            (state.added
              ? row(
                  "3",
                  esc(val("stepName", "Run tests")),
                  esc(val("command", "npm test")),
                )
              : "") +
            (state.edit
              ? field("stepName", "Step name", "Run tests") +
                field("command", "Shell command", "npm test") +
                actions(
                  btn(
                    "insert",
                    state.added ? "Save step" : "Insert step",
                    true,
                  ),
                )
              : actions(
                  btn(
                    "open-block",
                    state.added ? "Edit step" : "Add step",
                    true,
                  ),
                  toggle("yaml", "YAML"),
                  btn("validate", "Validate"),
                  btn("plan", "Simulate"),
                )) +
            (state.yaml
              ? code(
                  "steps:\n  - uses: actions/checkout@v4\n  - run: npm ci" +
                    (state.added
                      ? "\n  - run: " + esc(val("command", "npm test"))
                      : ""),
                )
              : "") +
            (state.checked
              ? el(
                  "info",
                  "✓ &nbsp; Job dependencies and step definitions pass this fixture check.",
                )
              : "") +
            (state.plan
              ? el(
                  "info",
                  "Wave 1 &nbsp; Build &nbsp; → &nbsp; Wave 2 &nbsp; Test. Commands are not executed.",
                )
              : "") +
            actions(
              `<a class="link" href="${baseSrc}">Open full interactive workbench ↗</a>`,
            ),
        ),
      );
    case "link":
      return host(
        "ChatGPT",
        "Linked run",
        el(
          "body chatbody",
          el("overline", "Shared reference") +
            card(
              header("Daggler run reference", "ci.yml #218", "Attempt 2") +
                sub(repo + " · main · e49a7b2") +
                actions(jump("expanded", "Open linked attempt", true)),
            ),
        ),
      );
    case "codex-file":
      return host("Codex", "Local project", el("host-grid", fileEditor(true)));
    case "work-file":
      return host(
        "ChatGPT Work",
        "Project attachment",
        el("host-grid", fileEditor(false)),
      );
    case "greeting":
      return host(
        "ChatGPT",
        "Extension home",
        el(
          "body panel",
          app() +
            header("Workspace", "Open a workflow", "") +
            menu(
              item("go:build", "＋ &nbsp; Create workflow", "Draft"),
              item("go:work-file", "▤ &nbsp; Open YAML", "File"),
              item("go:permissions", "⑂ &nbsp; Browse repository", "GitHub"),
            ),
        ),
      );
    case "settings":
      return host(
        "ChatGPT",
        "Plugin settings",
        el(
          "body panel",
          app() +
            header("Connection settings", "Default repository", "") +
            field("repo", "Repository", "sandbox/actions-lab") +
            sub("Leave blank to browse all connected repositories.") +
            actions(btn("save-setting", "Save preference", true)) +
            (state.saved
              ? el(
                  "authed",
                  "Preference saved · " +
                    esc(val("repo", repo) || "All repositories"),
                )
              : ""),
        ),
      );
    case "form":
      return host(
        "ChatGPT",
        "Structured form",
        el(
          "body panel",
          header("New job block", "Configure job", "Draft") +
            field("job", "Job name", "Lint") +
            sel(
              "runner",
              "Runner",
              ["ubuntu-latest", "macos-latest"],
              "ubuntu-latest",
            ) +
            field("command", "Command", "npm run lint") +
            actions(btn("preview-block", "Preview YAML", true)) +
            (state.preview
              ? code(
                  "jobs:\n  " +
                    esc(
                      val("job", "Lint")
                        .toLowerCase()
                        .replace(/[^a-z0-9_]/g, "_"),
                    ) +
                    ":\n    runs-on: " +
                    esc(val("runner", "ubuntu-latest")) +
                    "\n    steps:\n      - run: " +
                    esc(JSON.stringify(val("command", "npm run lint"))),
                )
              : ""),
        ),
      );
    case "permissions":
      return host(
        "ChatGPT",
        "Account connection",
        el(
          "body panel",
          app() +
            header(
              "GitHub connection",
              state.allowed
                ? "Repository connected"
                : "Choose repository access",
              "",
            ) +
            sub("Read workflow runs, jobs and redacted log excerpts.") +
            sel("grantRepo", "Repository", [repo, "sandbox/website"], repo) +
            (state.allowed
              ? el("authed", "Read access granted in the fixture.") +
                actions(toggle("runs", "Inspect runs", true)) +
                (state.runs
                  ? row("↪", esc(val("grantRepo", repo)) + " / ci.yml", "#218")
                  : "")
              : actions(
                  btn("allow", "Allow read access", true),
                  btn("decline", "Use example"),
                )),
        ),
      );
    case "approval":
      return host("ChatGPT", "Action review", el("body panel", approval()));
    case "pip":
      return host(
        "ChatGPT",
        "Picture-in-picture study",
        el(
          "body",
          el(
            "queue",
            el("ask", "Keep an eye on the release checks.") +
              el(
                "response",
                "I’ll keep the active run visible while we review the draft.",
              ) +
              el(
                "composer",
                field(
                  "note",
                  "Draft message",
                  "What changed in the release workflow?",
                ),
              ),
          ) +
            (state.dismissed
              ? actions(btn("restore", "Restore run monitor"))
              : el(
                  "pip",
                  el(
                    "watch-head",
                    "<strong>ci.yml</strong>" + pill("live", "Running"),
                  ) +
                    sub("Run #219 · attempt 1") +
                    row("↻", "Unit tests", "Job 3 of 4") +
                    (state.pipDetail
                      ? sub("main · 3ac91bd · 22s elapsed")
                      : "") +
                    actions(
                      toggle(
                        "pipDetail",
                        state.pipDetail ? "Hide details" : "Show details",
                      ),
                      btn("dismiss", "Dismiss"),
                    ),
                )),
        ),
      );
    case "task":
      return host(
        "ChatGPT Work",
        "Personal task",
        el(
          "body panel",
          header(
            "CI watch",
            "ci.yml",
            state.paused ? "Paused" : state.active ? "Watching" : "Draft",
            state.active && !state.paused ? "pass" : "",
          ) +
            sel("branch", "Target", ["PR #24", "PR #25", "main"], "PR #24") +
            sel(
              "filter",
              "Notify on",
              ["Failure", "Completion", "Cancellation"],
              "Failure",
            ) +
            actions(
              state.active
                ? btn(
                    "pause",
                    state.paused ? "Resume watch" : "Pause watch",
                    true,
                  )
                : btn("watch", "Start fixture watch", true),
              jump("event", "View deliveries"),
            ) +
            (state.active
              ? sub(
                  (state.paused ? "Paused" : "Watching") +
                    " · " +
                    esc(val("branch", "PR #24")) +
                    " · " +
                    esc(val("filter", "Failure")),
                )
              : ""),
        ),
      );
    case "dot":
      return host(
        "ChatGPT Work",
        "Dot activity",
        el(
          "body watch",
          header("Dot · CI triage", "A watched run failed", "Activity") +
            el(
              "task-log",
              el(
                "event",
                "Matched PR #24 · ci.yml<time>10:42:03 · run #218, attempt 2</time>",
              ) +
                el(
                  "event",
                  "Read failed step and bounded logs<time>10:42:05 · Typecheck</time>",
                ) +
                el(
                  "event",
                  "Prepared a private draft<time>10:42:08 · revision 1</time>",
                ),
            ) +
            actions(
              jump("failure", "Inspect evidence"),
              toggle("diff", "Review draft", true),
            ) +
            (state.diff
              ? code("− needs: [prep]\n+ needs: [prepare]") +
                sub("Private draft · no GitHub write")
              : ""),
        ),
      );
    case "event":
      return host(
        "ChatGPT Work",
        "Event inspection study",
        el(
          "body",
          header("Subscription delivery", "CI completion events", "PR #24") +
            menu(
              item(
                "event:1",
                "10:42:03 · Run #218",
                "Matched",
                val("event", "1") === "1",
              ),
              item(
                "event:2",
                "10:39:56 · Run #217",
                "Filtered",
                val("event", "1") === "2",
              ),
            ) +
            (val("event", "1") === "1"
              ? row("✓", "Pull request #24 · failure", "Delivered", "g") +
                actions(jump("dot", "Open continuation", true))
              : row("−", "Pull request #23 · success", "Outside scope")),
        ),
      );
  }
}
function go(k) {
  if (!cases[k]) k = "failure";
  id = k;
  state = {};
  history.replaceState(null, "", "#" + id);
  draw();
  $("case-list").value = id;
  updateNav();
  document
    .querySelector("article")
    .scrollIntoView({ block: "start", behavior: "instant" });
}
function updateNav() {
  document
    .querySelectorAll("#nav button")
    .forEach((b) =>
      b.setAttribute("aria-current", b.dataset.key === id ? "page" : "false"),
    );
}
function draw() {
  const c = cases[id];
  $("scope").textContent = c[1];
  $("individual").href = "captures/" + id + ".png";
  $("case-title").textContent = c[2];
  $("intent").textContent = c[3];
  $("position").textContent = catalog.indexOf(c) + 1 + " / " + catalog.length;
  $("availability").textContent = c[4];
  $("stage").innerHTML = slot(id);
  $("prev").disabled = catalog.indexOf(c) === 0;
  $("next").disabled = catalog.indexOf(c) === catalog.length - 1;
}
function tell(s) {
  $("announcement").textContent = s;
  clearTimeout(tell.timer);
  tell.timer = setTimeout(() => ($("announcement").textContent = ""), 2000);
}
function action(a) {
  if (a.startsWith("fs:")) return fileAction(a.slice(3));
  const [kind, ...rest] = a.split(":"),
    key = rest.join(":");
  if (kind === "go") return go(key);
  if (kind === "toggle") state[key] = !state[key];
  else if (kind === "attach") {
    state.choice = key;
    state.query = "";
  } else if (kind === "pick" || kind === "event") state[kind] = key;
  else
    switch (kind) {
      case "confirm":
        state.confirm = true;
        break;
      case "send-mention":
        if (!val("querynote", "What happened here?").trim())
          return tell("Enter a question.");
        state.sent = true;
        break;
      case "clear":
        state.choice = "";
        state.sent = false;
        break;
      case "fix":
        state.fixed = true;
        break;
      case "browse":
        state.browse = true;
        break;
      case "submit-question":
        if (!val("question", "What failed in this attempt?").trim())
          return tell("Enter a question.");
        state.sent = true;
        break;
      case "open-file":
        state.openFile = true;
        state.otherFile = false;
        break;
      case "other-file":
        state.openFile = true;
        state.otherFile = true;
        break;
      case "plain-file":
        state.plain = true;
        break;
      case "save-file":
        state.reviewSave = true;
        break;
      case "cancel-save":
        state.reviewSave = false;
        break;
      case "commit-file":
        state.reviewSave = false;
        state.changed = false;
        state.saved = true;
        state.savedRunner = val("runner", "ubuntu-latest");
        state.revision = val("revision", 4) + 1;
        break;
      case "conflict":
        state.conflict = true;
        state.reviewSave = false;
        break;
      case "reload-file":
        state.conflict = false;
        state.changed = false;
        state.runner = val("savedRunner", "ubuntu-latest");
        state.revision = val("revision", 4) + 1;
        break;
      case "open-block":
        state.edit = true;
        break;
      case "insert":
        if (
          !val("stepName", "Run tests").trim() ||
          !val("command", "npm test").trim()
        )
          return tell("Enter a step name and command.");
        state.edit = false;
        state.added = true;
        state.rev = val("rev", 1) + 1;
        state.checked = false;
        state.plan = false;
        break;
      case "validate":
        state.checked = true;
        break;
      case "plan":
        state.plan = true;
        break;
      case "save-setting":
        if (!/^(?:[a-z\d.-]+\/[a-z\d_.-]+)?$/i.test(val("repo", repo)))
          return tell("Enter owner/repository or leave the field empty.");
        state.saved = true;
        break;
      case "preview-block":
        if (
          !val("job", "Lint").trim() ||
          !val("command", "npm run lint").trim()
        )
          return tell("Enter a job and command.");
        state.preview = true;
        break;
      case "allow":
        state.allowed = true;
        break;
      case "decline":
        return go("hello");
      case "dismiss":
        state.dismissed = true;
        break;
      case "restore":
        state.dismissed = false;
        break;
      case "watch":
        state.active = true;
        break;
      case "pause":
        state.paused = !state.paused;
        break;
    }
  draw();
}
function setup() {
  const nav = $("nav"),
    select = $("case-list");
  for (const group of groups) {
    const head = document.createElement("div");
    head.className = "nav-head";
    head.textContent = group;
    nav.append(head);
    const opt = document.createElement("optgroup");
    opt.label = group;
    select.append(opt);
    for (const c of catalog.filter((c) => c[1] === group)) {
      const b = document.createElement("button");
      b.textContent = c[2];
      b.dataset.key = c[0];
      b.onclick = () => go(c[0]);
      nav.append(b);
      opt.append(new Option(c[2], c[0]));
    }
  }
  select.onchange = () => go(select.value);
  $("prev").onclick = () => go(catalog[catalog.indexOf(cases[id]) - 1][0]);
  $("next").onclick = () => go(catalog[catalog.indexOf(cases[id]) + 1][0]);
  $("stage").addEventListener("click", (e) => {
    const b = e.target.closest("[data-do]");
    if (!b) return;
    const before = id;
    action(b.dataset.do);
    if (document.activeElement !== document.body) return;
    if (before !== id) {
      $("case-title").focus({ preventScroll: true });
      return;
    }
    const replacement =
      [...$("stage").querySelectorAll("button:not(:disabled)")].find(
        (button) => button.dataset.do === b.dataset.do,
      ) ||
      $("stage").querySelector("button:not(:disabled),input,select,textarea");
    replacement?.focus({ preventScroll: true });
  });
  $("stage").addEventListener("input", (e) => {
    const k = e.target.dataset.field;
    if (!k) return;
    if (k === "buffer") {
      fileTyped(e.target.value);
      return;
    }
    state[k] = e.target.value;
    if (k === "query") {
      const i = e.target.selectionStart;
      draw();
      const input = $("stage").querySelector('[data-field="query"]');
      input.focus();
      input.setSelectionRange(i, i);
    }
    if (k === "runner" && (id === "work-file" || id === "codex-file")) {
      state.changed = state.runner !== val("savedRunner", "ubuntu-latest");
      state.saved = false;
      state.reviewSave = false;
      draw();
    }
    if (k === "repo") state.saved = false;
  });
  $("stage").addEventListener(
    "scroll",
    (event) => {
      if (event.target.id === "yaml-buffer")
        $("line-count").scrollTop = event.target.scrollTop;
    },
    true,
  );
  $("stage").addEventListener("keydown", (event) => {
    if (
      event.target.id !== "yaml-buffer" ||
      (!event.ctrlKey && !event.metaKey) ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const command = event.key.toLowerCase();
    if (command === "z" || command === "s") {
      event.preventDefault();
      fileAction(command === "z" ? "undo" : "review");
    }
  });
  window.addEventListener("hashchange", () => go(location.hash.slice(1)));
  id = cases[location.hash.slice(1)] ? location.hash.slice(1) : "failure";
  draw();
  select.value = id;
  updateNav();
}
setup();
