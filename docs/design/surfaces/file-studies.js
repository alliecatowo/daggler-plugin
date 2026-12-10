"use strict";
const fileStudyIds = new Set([
  "codex-source",
  "codex-eligible",
  "work-lint",
  "work-repair",
  "work-conflict",
  "work-readonly",
  "unsupported",
  "malformed",
  "host-support",
]);
function isFileStudy(key) {
  return fileStudyIds.has(key);
}
const validFile =
  "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n";
const brokenNeeds = validFile.replace(
  "    runs-on:",
  "    needs: prep\n    runs-on:",
);
const badYaml = validFile.replace("on: push", "on: [push");
const filePath = ".github/workflows/ci.yml";
function editorState() {
  if (!state.file) {
    const text =
      id === "malformed"
        ? badYaml
        : ["work-lint", "work-repair"].includes(id)
          ? brokenNeeds
          : validFile;
    state.file = {
      base: text,
      buffer: text,
      latest: text,
      version: 4,
      hostVersion: 4,
      readonly: id === "work-readonly",
      undo: [],
      message: "",
      reviewing: false,
      privateCopy: false,
    };
    if (id === "work-conflict") {
      Object.assign(state.file, {
        buffer: validFile.replace("npm test", "npm run test:ci"),
        latest: validFile.replace("ubuntu-latest", "macos-latest"),
        hostVersion: 5,
        conflict: true,
      });
    }
  }
  return state.file;
}
function numbered(source) {
  return el(
    "source-list",
    source
      .trimEnd()
      .split("\n")
      .map((line, i) => `<em>${i + 1}</em>${esc(line)}`)
      .join("\n"),
  );
}
function stateStatus(f) {
  return f.readonly
    ? "Read only"
    : f.privateCopy
      ? "Private copy"
      : f.conflict
        ? "Conflict"
        : f.base !== f.buffer
          ? "Unsaved"
          : "Revision " + f.version;
}
function editorFoot(f) {
  const result = DagglerInspector.inspectWorkflow(f.buffer);
  const errors = result.diagnostics.filter((x) => x.severity === "error"),
    warnings = result.diagnostics.length - errors.length;
  const status = errors.length
    ? errors.length + " error" + (errors.length > 1 ? "s" : "")
    : warnings
      ? warnings + " warning" + (warnings > 1 ? "s" : "")
      : "No issues";
  const list = result.diagnostics
    .slice(0, 4)
    .map(
      (d, i) =>
        el(
          "issue-row",
          `<span class="circle ${d.severity === "error" ? "r" : ""}">!</span><span>${esc(d.message)}</span>${d.line ? `<button data-do="fs:line-${d.line}" title="Go to line ${d.line}">L${d.line}</button>` : ""}`,
        ) +
        (d.repair && !f.readonly
          ? actions(btn("fs:fix-" + i, "Remove " + esc(d.repair.need), true))
          : ""),
    )
    .join("");
  let controls = "";
  if (f.readonly)
    controls = actions(btn("fs:copy", "Create editable copy", true));
  else {
    const button = (action, label, off, primary = false) =>
      `<button class="btn ${primary ? "primary" : ""}" data-do="fs:${action}" ${off ? "disabled" : ""}>${label}</button>`;
    controls = el(
      "action-row editor-tools",
      button("undo", "Undo", !f.undo.length) +
        button(
          "review",
          f.privateCopy ? "Review draft" : "Review save",
          f.base === f.buffer || f.conflict,
          true,
        ),
    );
  }
  return (
    el(
      "with-tag",
      pill(errors.length ? "fail" : warnings ? "live" : "pass", status) +
        sub(stateStatus(f)),
    ) +
    list +
    controls +
    (f.reviewing ? reviewFile(f) : "") +
    (f.message ? el("info", esc(f.message)) : "")
  );
}
function reviewFile(f) {
  const diff = DagglerInspector.createWorkflowDiff(f.base, f.buffer, filePath);
  return el(
    "info",
    `<strong>${f.privateCopy ? "Review draft" : "Review file change"}</strong>` +
      code(esc(diff)) +
      actions(
        btn(
          "fs:save",
          f.privateCopy ? "Keep draft" : "Save revision " + (f.version + 1),
          true,
        ),
        btn("fs:cancel", "Cancel"),
      ),
  );
}
function editor(f) {
  return (
    el(
      "tab-strip",
      `<span class="filetab">⑂ &nbsp; ci.yml</span>` +
        sub(f.privateCopy ? "Private draft" : "Thread file"),
    ) +
    el(
      "workbody",
      el(
        "with-tag",
        mono(filePath) +
          `<span class="badge-read">${f.readonly ? "Read only" : "Daggler"}</span>`,
      ) +
        `<div class="filebox"><pre id="line-count" aria-hidden="true">${f.buffer
          .split("\n")
          .map((_, i) => i + 1)
          .join(
            "\n",
          )}</pre><textarea id="yaml-buffer" aria-label="Workflow YAML" data-field="buffer" maxlength="262145" autocomplete="off" autocapitalize="off" spellcheck="false" ${f.readonly ? "readonly" : ""}>${esc(f.buffer)}</textarea></div><div class="issues" id="edit-results" aria-live="polite">${editorFoot(f)}</div>`,
    )
  );
}
function hostMatrix() {
  const target = val("platform", "ChatGPT Work"),
    work = target === "ChatGPT Work";
  const info = work
    ? [
        [
          "Inline + expand",
          "Observed",
          "An exact GitHub-source draft opened from chat.",
        ],
        [
          "Failed step",
          "Observed",
          "A hosted Work session displayed exact run evidence.",
        ],
        [
          "File open + save",
          "Host QA open",
          "Declared YAML handler; local host tests cover guarded saves.",
        ],
        [
          "Composer mention",
          "Host QA open",
          "Provider implemented. Live suggestion selection needs evidence.",
        ],
        [
          "CI watch",
          "Observed",
          "A matching signed delivery resumed a personal task.",
        ],
      ]
    : [
        [
          "Local stdio",
          "Tested locally",
          "Packaged plugin served the workflow example.",
        ],
        [
          "Source link",
          "Illustrated",
          "Host decides which source viewer opens.",
        ],
        [
          "YAML handler",
          "Host QA open",
          "Test an eligible installation, open choice and granted resource URI.",
        ],
        [
          "File writes",
          "Host QA open",
          "Check writable capability and a stale-revision rejection.",
        ],
        [
          "ChatGPT surfaces",
          "Unverified here",
          "ChatGPT-specific settings, mentions and panels need separate host evidence.",
        ],
      ];
  return el(
    "body",
    el(
      "fs-choice",
      btn("fs:platform-work", "ChatGPT Work", work) +
        btn("fs:platform-codex", "Codex", !work),
    ) +
      `<table class="cap-table"><thead><tr><th>Surface</th><th>Evidence</th><th>Scope</th></tr></thead><tbody>${info.map(([s, e, d]) => `<tr><th>${s}</th><td>${e}</td><td>${d}</td></tr>`).join("")}</tbody></table><p class="footlinks"><a href="https://github.com/alliecatowo/daggler-plugin/blob/main/docs/platform-capabilities.md">Host evidence ↗</a><a href="https://developers.openai.com/plugins/build/extensions">Plugin extensions ↗</a></p>`,
  );
}
function fileStudy(key) {
  switch (key) {
    case "codex-source":
      return host(
        "Codex",
        "Source view",
        el("tab-strip", `<span class="filetab">ci.yml</span>`) +
          el(
            "workbody",
            sub(filePath) +
              numbered(validFile) +
              actions(toggle("chooser", "Open with…")) +
              (state.chooser
                ? menu(
                    item(
                      "go:codex-eligible",
                      glyph + " &nbsp; Daggler",
                      "Eligible installation",
                    ),
                    item("fs:source-only", "Source viewer", "Current"),
                  )
                : "") +
              el(
                "fs-note",
                "File links open in the viewer selected by the host.",
              ),
          ),
      );
    case "codex-eligible":
      return host(
        "Codex",
        "Eligible file handler",
        el(
          "body panel",
          header("Open with", "ci.yml", "YAML") +
            menu(
              item("go:codex-source", "Source viewer", "Built-in"),
              item(
                "fs:handler",
                glyph + " &nbsp; Daggler",
                "Installed",
                !!state.handler,
              ),
            ) +
            (state.handler
              ? sub(
                  "Daggler can inspect this file through the host resource URI.",
                ) + actions(jump("codex-file", "Open in Daggler", true))
              : ""),
        ),
      );
    case "host-support":
      return host("Host support", "Evidence inventory", hostMatrix());
    case "unsupported": {
      const markdown = val("kind", "yaml") === "markdown",
        name = markdown ? "README.md" : "compose.yml",
        source = markdown
          ? "# Example\n\nBuild and test this project."
          : "services:\n  web:\n    image: nginx\n";
      const message = markdown
        ? "The Daggler file handler accepts .yml and .yaml."
        : DagglerInspector.inspectWorkflow(source).diagnostics[0].message;
      return host(
        "ChatGPT Work",
        "File viewer",
        el(
          "body",
          el(
            "fs-choice",
            btn("fs:unsupported-yaml", "compose.yml", !markdown) +
              btn("fs:unsupported-md", "README.md", markdown),
          ) +
            header(
              markdown ? "Text viewer" : "YAML viewer",
              name,
              markdown ? "Markdown" : "Other YAML",
            ) +
            numbered(source) +
            el("info", esc(message)) +
            actions(jump("codex-source", "View workflow example")),
        ),
      );
    }
    case "work-conflict": {
      const f = editorState();
      if (!f.conflict) return host("ChatGPT Work", "File editor", editor(f));
      return host(
        "ChatGPT Work",
        "File changed",
        el(
          "body",
          header("ci.yml", "A newer revision exists", "Conflict", "fail") +
            sub(
              "Your draft started at revision 4. The host is now at revision 5.",
            ) +
            el(
              "compare-files",
              el(
                "",
                el("overline", "Your draft") +
                  code("runs-on: ubuntu-latest\nrun: npm run test:ci"),
              ) +
                el(
                  "",
                  el("overline", "Host revision 5") +
                    code("runs-on: macos-latest\nrun: npm test"),
                ),
            ) +
            actions(
              btn("fs:keep-copy", "Keep private copy", true),
              btn("fs:discard", "Discard draft and reload"),
            ) +
            el("fs-note", "The host file retains revision 5."),
        ),
      );
    }
    default:
      return host("ChatGPT Work", "File editor", editor(editorState()));
  }
}
function fileTyped(value) {
  const f = editorState();
  if (f.readonly || value === f.buffer) return;
  f.undo.push(f.buffer);
  if (f.undo.length > 80) f.undo.shift();
  f.buffer = value;
  f.reviewing = false;
  f.message = "";
  $("edit-results").innerHTML = editorFoot(f);
  $("line-count").textContent = value
    .split("\n")
    .map((_, i) => i + 1)
    .join("\n");
}
function fileAction(a) {
  if (a === "platform-work" || a === "platform-codex") {
    state.platform = a === "platform-work" ? "ChatGPT Work" : "Codex";
    draw();
    return;
  }
  if (a === "source-only") {
    state.chooser = false;
    draw();
    return;
  }
  if (a === "handler") {
    state.handler = true;
    draw();
    return;
  }
  if (a.startsWith("unsupported-")) {
    state.kind = a.endsWith("-md") ? "markdown" : "yaml";
    draw();
    return;
  }
  const f = editorState();
  if (a.startsWith("line-")) {
    const line = Number(a.slice(5)),
      source = $("yaml-buffer"),
      range = source.value.split("\n"),
      start = range.slice(0, line - 1).reduce((s, v) => s + v.length + 1, 0);
    source.focus();
    source.setSelectionRange(start, start + (range[line - 1] || "").length);
    source.scrollTop = Math.max(0, (line - 3) * 20);
    return;
  }
  if (a.startsWith("fix-") && !f.readonly) {
    const i = Number(a.slice(4)),
      diagnostic = DagglerInspector.inspectWorkflow(f.buffer).diagnostics[i];
    if (!diagnostic?.repair) return;
    const result = DagglerInspector.applyWorkflowEdit(
      { source: f.buffer, path: filePath, revision: f.version },
      { expectedRevision: f.version, commands: [diagnostic.repair] },
    );
    if (!result.ok) {
      f.message = result.message;
      draw();
      return;
    }
    f.undo.push(f.buffer);
    f.buffer = result.source;
    f.message = "Removed the unknown prerequisite.";
    f.reviewing = false;
  } else if (a === "undo" && !f.readonly && f.undo.length) {
    f.buffer = f.undo.pop();
    f.reviewing = false;
    f.message = "Change undone.";
  } else if (
    a === "review" &&
    !f.readonly &&
    f.base !== f.buffer &&
    !f.conflict
  ) {
    f.reviewing = true;
    f.message = "";
  } else if (a === "copy" || a === "keep-copy") {
    f.readonly = false;
    f.privateCopy = true;
    f.conflict = false;
    f.reviewing = false;
    f.message = "Private copy created. The host file is unchanged.";
  } else if (a === "discard") {
    f.base = f.latest;
    f.buffer = f.latest;
    f.version = f.hostVersion;
    f.conflict = false;
    f.undo = [];
    f.message = "Opened host revision " + f.version + ".";
  } else if (a === "cancel") {
    f.reviewing = false;
  } else if (a === "save" && f.reviewing && !f.readonly) {
    if (!f.privateCopy && f.version !== f.hostVersion) {
      f.conflict = true;
      f.reviewing = false;
    } else {
      f.base = f.buffer;
      f.version++;
      if (!f.privateCopy) {
        f.hostVersion = f.version;
        f.latest = f.buffer;
      }
      f.reviewing = false;
      f.message = f.privateCopy
        ? "Private draft saved."
        : "Saved fixture revision " + f.version + ".";
    }
  }
  draw();
  $("yaml-buffer")?.focus();
}
