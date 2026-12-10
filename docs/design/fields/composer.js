/* Local draft state. Source edits and field inserts both read the same YAML document. */
let draftSource = [
  "name: Project checks",
  "on: workflow_dispatch",
  "permissions:",
  "  contents: read",
  "jobs:",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  '      - run: echo "Ready"',
  "",
].join("\n");
const draftHistory = [];
let targetJob = "test",
  targetStep = 0;
let editorSnapshot, feedbackTimer;
function snapshot(source) {
  if (draftHistory.at(-1) !== source) draftHistory.push(source);
  if (draftHistory.length > 30) draftHistory.shift();
}
function inspectSource() {
  if (draftSource.length > 262144)
    throw Error("Keep this draft under 256 KiB.");
  const doc = DagglerInspector.parseDocument(draftSource, {
    prettyErrors: false,
  });
  if (doc.errors.length)
    throw Error(
      "Correct the YAML syntax in Workflow draft before adding fields.",
    );
  const model = doc.toJS({ maxAliasCount: 100 });
  if (
    !model ||
    typeof model !== "object" ||
    !model.jobs ||
    typeof model.jobs !== "object" ||
    Array.isArray(model.jobs)
  )
    throw Error("Add a jobs mapping in Workflow draft before placing fields.");
  return { doc, model };
}
function parseOptions(container, label, entries, current, change) {
  container.replaceChildren();
  if (!entries.length) return;
  const field = el("label", label);
  const control = el("select");
  for (const [key, title] of entries)
    control.add(new Option(title, String(key)));
  control.value = String(current);
  control.addEventListener("change", () => change(control.value));
  field.append(control);
  container.append(field);
}
function placementPath() {
  const path = selected.path.split(".").map((key) => (key === "0" ? 0 : key));
  if (path[0] === "jobs") {
    path[1] = targetJob;
    if (path[2] === "steps") path[3] = Number(targetStep);
  }
  return path;
}
function refreshPlacement() {
  const field = selected,
    jobScope = field.path.startsWith("jobs."),
    stepScope = field.scope === "Step";
  const jobHost = $("target-job"),
    stepHost = $("target-step");
  jobHost.replaceChildren();
  stepHost.replaceChildren();
  const apply = $("apply-field");
  apply.disabled = false;
  try {
    const { model } = inspectSource();
    if (jobScope) {
      const caller = field.scope === "Workflow call";
      const candidates = Object.entries(model.jobs).filter(
        ([, j]) => j && typeof j === "object" && Boolean(j.uses) === caller,
      );
      const jobs = candidates.map(([key, j]) => [
        key,
        j.name ? key + " · " + j.name : key,
      ]);
      if (caller) {
        let available = "release";
        let i = 2;
        while (Object.hasOwn(model.jobs, available))
          available = "release_" + i++;
        jobs.push([available, "New call · " + available]);
      }
      if (!jobs.length)
        throw Error(
          "Add a runner job in Workflow draft before placing this field.",
        );
      if (!jobs.some(([k]) => k === targetJob)) targetJob = jobs[0][0];
      parseOptions(jobHost, "Target job", jobs, targetJob, (key) => {
        targetJob = key;
        targetStep = 0;
        pick(field);
      });
      if (stepScope) {
        const steps = model.jobs[targetJob]?.steps || [];
        const names = steps.map((step, i) => [
          i,
          i +
            1 +
            ". " +
            (step?.name || step?.uses || step?.run || "Step")
              .split("\n")[0]
              .slice(0, 56),
        ]);
        names.push([steps.length, "Append a new step"]);
        if (targetStep < 0 || targetStep > steps.length) targetStep = 0;
        parseOptions(stepHost, "Target step", names, targetStep, (key) => {
          targetStep = Number(key);
          pick(field);
        });
      }
    }
    const path = placementPath(),
      node = path.reduce((v, key) => v?.[key], model);
    apply.textContent =
      node === undefined ? "Add to draft" : "Update draft field";
  } catch (err) {
    apply.disabled = true;
    $("apply-note").textContent = err.message;
  }
  $("path").textContent = placementPath().join(".");
}
function ensureFieldParents(doc, model, path) {
  const [root, target, group, index, key] = path;
  if (root === "on" && path.length > 1) {
    if (typeof model.on === "string" || Array.isArray(model.on))
      doc.set(
        "on",
        Object.fromEntries([model.on].flat().map((name) => [name, null])),
      );
    if (doc.getIn(path.slice(0, 2)) === null && path.length > 2)
      doc.setIn(path.slice(0, 2), {});
    if (path[2] === "inputs" && doc.getIn(path.slice(0, 4)) == null)
      doc.setIn(path.slice(0, 4), {
        type: key === "options" ? "choice" : "string",
      });
    if (
      key === "options" &&
      doc.getIn([...path.slice(0, 4), "type"]) !== "choice"
    )
      throw Error("Set this input’s type to choice before adding options.");
  }
  if (root !== "jobs") return;
  if (
    selected.scope === "Workflow call" &&
    !Object.hasOwn(model.jobs, target)
  ) {
    if (group !== "uses")
      throw Error(
        "Add a reusable workflow reference before binding inputs or secrets.",
      );
    doc.setIn(["jobs", target], {});
  }
  if (group === "steps") {
    const existing = model.jobs[target].steps?.[index];
    if (existing && (typeof existing !== "object" || Array.isArray(existing)))
      throw Error("Correct this step’s YAML before adding a field.");
    const exclusive = ["run", "uses", "wait", "wait-all", "cancel", "parallel"];
    if (
      existing &&
      exclusive.includes(key) &&
      exclusive.some((other) => key !== other && Object.hasOwn(existing, other))
    )
      throw Error(
        "Choose Append a new step or replace the existing step body in YAML.",
      );
    if (
      (key === "run" && existing?.with) ||
      (key === "with" && existing?.run) ||
      ((key === "shell" || key === "working-directory") && existing?.uses)
    )
      throw Error("Choose a compatible step or append a new one.");
    if (!existing && !exclusive.includes(key))
      throw Error(
        "Start the new step with a command, action reference or control directive.",
      );
  }
  if (
    group === "services" &&
    !model.jobs[target].services?.[index] &&
    key !== "image"
  )
    throw Error("Add the service image first, then configure its container.");
  if (
    group === "container" &&
    !model.jobs[target].container &&
    index !== "image"
  )
    throw Error("Add the container image before its settings.");
}
function acceptSource(next) {
  if (next !== draftSource) {
    snapshot(draftSource);
    draftSource = next;
  }
  $("draft-source").value = next;
  editorSnapshot = undefined;
}
function addField() {
  try {
    const { doc, model } = inspectSource(),
      path = placementPath(),
      value = valueFor(selected);
    if (selected.type === "reference" && !value.trim())
      throw Error("Enter a reference before adding this field.");
    if (
      selected.path.endsWith(".needs") &&
      value.some((job) => job === targetJob || !Object.hasOwn(model.jobs, job))
    )
      throw Error(
        "Choose existing prerequisites other than the target job, or add those jobs in Workflow draft.",
      );
    ensureFieldParents(doc, model, path);
    if (path[0] === "on" && path.length === 1 && Array.isArray(value)) {
      if (!value.length) throw Error("Choose at least one trigger event.");
      const old =
        model.on && typeof model.on === "object" && !Array.isArray(model.on)
          ? model.on
          : {};
      doc.set("on", Object.fromEntries(value.map((k) => [k, old[k] ?? null])));
    } else doc.setIn(path, value);
    const next = doc.toString({ lineWidth: 0 }),
      inspection = DagglerInspector.inspectWorkflow(next);
    const error = inspection.diagnostics.find(
      (item) => item.severity === "error",
    );
    if (error) throw Error(error.message);
    acceptSource(next);
    refreshPlacement();
    $("apply-note").replaceChildren(
      document.createTextNode("Applied " + path.join(".") + ". "),
      button("View draft", showDraft),
    );
  } catch (err) {
    $("apply-note").textContent = err.message;
  }
}
function draftDiagnostics() {
  const result = DagglerInspector.inspectWorkflow(draftSource),
    errors = result.diagnostics.filter((d) => d.severity === "error");
  $("draft-name").textContent = result.name || "Untitled workflow";
  const panel = $("draft-diagnostics");
  panel.replaceChildren();
  if (!result.diagnostics.length && result.kind === "workflow")
    panel.textContent =
      "Structural check passed · " +
      result.jobs.length +
      " " +
      (result.jobs.length === 1 ? "job" : "jobs");
  else {
    panel.append(
      el(
        "strong",
        errors.length +
          " errors · " +
          (result.diagnostics.length - errors.length) +
          " warnings",
      ),
    );
    for (const d of result.diagnostics.slice(0, 6))
      panel.append(
        el("div", (d.line ? "Line " + d.line + " · " : "") + d.message),
      );
  }
  $("undo").disabled = draftHistory.length === 0;
  const list = $("draft-jobs");
  list.replaceChildren();
  for (const job of result.jobs) {
    const b = button(job.id, () => {
      targetJob = job.id;
      targetStep = 0;
      scope = "Job";
      $("scope").value = scope;
      $("search").value = "";
      selected = fields.find((f) => f.scope === "Job");
      mode(false);
    });
    b.append(el("small", job.steps.length + " steps"));
    list.append(b);
  }
}
function showDraft() {
  $("draft").hidden = false;
  $("explorer").hidden = true;
  $("sheet").hidden = true;
  for (const tab of ["exploreTab", "sheetTab", "draftTab"])
    $(tab).setAttribute("aria-pressed", String(tab === "draftTab"));
  $("draft-source").value = draftSource;
  draftDiagnostics();
}
function createJob(e) {
  e.preventDefault();
  const id = $("new-job-id").value.trim();
  try {
    const { doc, model } = inspectSource();
    if (Object.hasOwn(model.jobs, id))
      throw Error("A job with this ID already exists.");
    doc.setIn(["jobs", id], {
      "runs-on": "ubuntu-latest",
      steps: [{ run: 'echo "Ready"' }],
    });
    acceptSource(doc.toString({ lineWidth: 0 }));
    targetJob = id;
    targetStep = 0;
    $("new-job-id").value = "";
    draftDiagnostics();
    $("draft-note").textContent = "Added job " + id + ".";
  } catch (err) {
    $("draft-note").textContent = err.message;
  }
}
function initComposer() {
  $("draftTab").onclick = showDraft;
  $("apply-field").onclick = addField;
  $("new-job").onsubmit = createJob;
  $("browse-fields").onclick = () => mode(false);
  $("undo").onclick = () => {
    if (!draftHistory.length) return;
    draftSource = draftHistory.pop();
    editorSnapshot = undefined;
    showDraft();
    $("draft-note").textContent = "Restored previous YAML.";
  };
  const editor = $("draft-source");
  editor.onfocus = () => (editorSnapshot = draftSource);
  editor.oninput = () => {
    if (editorSnapshot !== undefined) {
      snapshot(editorSnapshot);
      editorSnapshot = undefined;
    }
    draftSource = editor.value;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(draftDiagnostics, 120);
  };
  $("copy-draft").onclick = async () => {
    try {
      await navigator.clipboard.writeText(draftSource);
      $("draft-note").textContent = "Copied workflow YAML.";
    } catch {
      editor.focus();
      editor.select();
      $("draft-note").textContent = "YAML selected. Use your copy shortcut.";
    }
  };
  $("download-draft").onclick = () => {
    const name =
      ($("draft-name").textContent || "workflow")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "workflow";
    const a = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([draftSource], { type: "text/yaml" }),
    );
    a.href = url;
    a.download = name + ".yml";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("draft-note").textContent =
      "Exported " + name + ".yml for .github/workflows/.";
  };
}
