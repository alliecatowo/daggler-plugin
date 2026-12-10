"use strict";
const $ = (id) => document.getElementById(id);
const h = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const paths = {
  check: "m4 12 5 5L20 6",
  failed: "m6 6 12 12m0-12L6 18",
  skip: "M5 12h14",
  block: "m12 2 9 5v10l-9 5-9-5V7zm-9 5 9 5 9-5m-9 5v10",
  branch: "M6 5v13m0-6c8 0 12-1 12-7M4 4h4v3H4zm12-1h4v3h-4z",
  play: "m7 4 13 8-13 8z",
  edit: "m4 16-1 5 5-1L20 8l-4-4z",
  plus: "M12 4v16M4 12h16",
  clock: "M12 7v5l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  terminal: "m4 6 6 6-6 6m9 0h7",
  layers: "m2 7 10-5 10 5-10 5zm0 5 10 5 10-5m-20 5 10 5 10-5",
  file: "M5 2h9l5 5v15H5zM14 2v6h5",
};
const icon = (name) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name] ?? paths.block}"/></svg>`;
const signal = (state) =>
  `<span class="signal ${state}" aria-label="${state}">${icon({ failed: "failed", passed: "check", skipped: "skip" }[state] || "block")}</span>`;
const btn = (action, label, symbol, primary = false) =>
  `<button class="control ${primary ? "dark" : ""}" data-action="${action}">${symbol ? icon(symbol) : ""}${h(label)}</button>`;
const steps = [
  { name: "Check out source", uses: "actions/checkout@v4", seconds: 2 },
  {
    name: "Set up Node",
    uses: "actions/setup-node@v4",
    with: { "node-version": "22" },
    seconds: 3,
  },
  { name: "Install dependencies", run: "npm ci", seconds: 8 },
];
const original = {
  name: "Pull request checks",
  trigger: "pull_request",
  jobs: [
    {
      id: "prepare",
      name: "Prepare",
      needs: [],
      steps: [
        steps[0],
        {
          name: "Verify lockfile",
          run: "test -f package-lock.json",
          seconds: 1,
        },
      ],
      status: "passed",
      time: "4s",
    },
    {
      id: "types",
      name: "Typecheck",
      needs: ["prepare"],
      steps: [
        ...steps,
        { name: "Check types", run: "npm run typecheck", seconds: 5 },
      ],
      status: "failed",
      time: "18s",
    },
    {
      id: "test",
      name: "Unit tests",
      needs: ["prepare"],
      steps: [...steps, { name: "Test", run: "npm test", seconds: 18 }],
      status: "passed",
      time: "31s",
    },
    {
      id: "package",
      name: "Package",
      needs: ["types", "test"],
      steps: [...steps, { name: "Build", run: "npm run build", seconds: 0 }],
      status: "skipped",
      time: "—",
    },
  ],
};
const blocks = [
  { name: "Run command", tag: "Shell", run: "npm test" },
  { name: "Check out repository", tag: "Action", uses: "actions/checkout@v4" },
  {
    name: "Set up Node",
    tag: "Runtime",
    uses: "actions/setup-node@v4",
    with: { "node-version": "22" },
  },
  { name: "Install dependencies", tag: "Packages", run: "npm ci" },
];
let draft = null,
  mode = "run",
  selected = "types",
  stepIndex = 3,
  revision = 0,
  currentBlock = 0,
  editIndex = null,
  lastFocus = null;
const data = () => (mode === "draft" ? draft : original);
const current = () => data().jobs.find((j) => j.id === selected);
const key = "daggler-workbench-study/v1";
try {
  const saved = JSON.parse(localStorage.getItem(key));
  if (
    saved?.workflow?.jobs?.every(
      (j) => Array.isArray(j.steps) && Array.isArray(j.needs),
    )
  ) {
    draft = saved.workflow;
    revision = Number(saved.revision) || 0;
  }
} catch {}
function persist() {
  revision++;
  try {
    localStorage.setItem(key, JSON.stringify({ workflow: draft, revision }));
  } catch {}
}
function yamlStep(s) {
  let yaml = "      - name: " + JSON.stringify(s.name);
  if (s.uses) yaml += "\n        uses: " + JSON.stringify(s.uses);
  else yaml += "\n        run: " + JSON.stringify(s.run || "");
  if (s.with) {
    yaml += "\n        with:";
    for (const [k, v] of Object.entries(s.with))
      yaml += "\n          " + k + ": " + JSON.stringify(v);
  }
  return yaml;
}
function yaml(w) {
  return [
    "name: " + JSON.stringify(w.name),
    "on: " + w.trigger,
    "jobs:",
    ...w.jobs.flatMap((j) => [
      "  " + j.id + ":",
      "    name: " + JSON.stringify(j.name),
      ...(j.needs.length ? ["    needs: " + JSON.stringify(j.needs)] : []),
      "    runs-on: ubuntu-latest",
      "    steps:",
      ...j.steps.map(yamlStep),
    ]),
  ].join("\n");
}
function levels(w) {
  let done = new Set(),
    waves = [];
  while (done.size < w.jobs.length) {
    const wave = w.jobs.filter(
      (j) => !done.has(j.id) && j.needs.every((n) => done.has(n)),
    );
    if (!wave.length) break;
    waves.push(wave);
    wave.forEach((j) => done.add(j.id));
  }
  return waves;
}
function check(w) {
  const ids = new Set(w.jobs.map((j) => j.id)),
    errors = [];
  if (!w.jobs.length) errors.push("Add a job before running this workflow.");
  for (const j of w.jobs) {
    if (!j.steps.length) errors.push(j.name + " needs at least one step.");
    for (const n of j.needs)
      if (!ids.has(n)) errors.push(j.name + " references a missing job.");
    for (const s of j.steps)
      if (!s.uses && !s.run?.trim())
        errors.push(j.name + " has an empty step.");
  }
  if (levels(w).flat().length !== w.jobs.length)
    errors.push("Dependencies must resolve without cycles.");
  return errors;
}
function graph() {
  const w = data(),
    waves = levels(w),
    small = innerWidth <= 600,
    width = small ? 145 : 166,
    dx = small ? 173 : 240,
    dy = 85,
    height = Math.max(114, ...waves.map((v) => v.length * dy + 10)),
    points = new Map();
  waves.forEach((wave, x) =>
    wave.forEach((j, y) =>
      points.set(j.id, {
        x: x * dx + 4,
        y: (height - (wave.length - 1) * dy - 68) / 2 + y * dy,
      }),
    ),
  );
  const size = Math.max(1, (waves.length - 1) * dx + width + 8);
  const el = $("diagram");
  el.style.width = size + "px";
  el.style.height = height + "px";
  const paths = [],
    nodes = [];
  for (const j of w.jobs) {
    const p = points.get(j.id);
    if (!p) continue;
    for (const n of j.needs) {
      const a = points.get(n);
      if (!a) continue;
      const x = a.x + width,
        y = a.y + 34,
        end = p.y + 34,
        mid = (x + p.x) / 2;
      paths.push(
        `<path d="M${x} ${y} C${mid} ${y},${mid} ${end},${p.x} ${end}"/>`,
      );
    }
    const s = mode === "draft" ? "draft" : j.status;
    nodes.push(
      `<button class="node" data-id="${h(j.id)}" data-state="${s}" aria-pressed="${j.id === selected}" style="left:${p.x}px;top:${p.y}px"><span class="node-title">${signal(s)}<span class="label">${h(j.name)}</span></span><span class="node-meta">${mode === "run" ? h(j.time) + " · " : ""}${j.steps.length} steps</span></button>`,
    );
  }
  el.innerHTML = `<svg class="wires" width="${size}" height="${height}" aria-hidden="true">${paths.join("")}</svg>${nodes.join("")}`;
  $("graph-label").textContent =
    mode === "draft" ? "Workflow dependencies" : "Run topology";
  $("counts").textContent =
    w.jobs.length +
    " jobs · " +
    w.jobs.reduce((n, j) => n + j.steps.length, 0) +
    " steps";
  $("legend").textContent =
    mode === "draft"
      ? "Select a job to edit its steps"
      : "2 passed  ·  1 failed  ·  1 skipped";
}
function inspect() {
  const j = current(),
    el = $("inspector");
  if (!j) {
    el.innerHTML = "";
    return;
  }
  if (mode === "draft") {
    el.innerHTML = `<div class="inspector-head"><div><h2>${h(j.name)}</h2><p>${h(j.id)} &nbsp;·&nbsp; ubuntu-latest</p></div>${btn("add-block", "Add step", "plus")}</div>${j.steps.map((s, i) => `<div class="step-edit"><small>${String(i + 1).padStart(2, "0")}</small><strong>${h(s.name)}</strong><code>${h(s.run || s.uses)}</code><button class="textbtn" data-edit="${i}" aria-label="Edit ${h(s.name)}">Edit</button></div>`).join("") || '<p class="empty">Add a step to give this job something to do.</p>'}`;
    return;
  }
  const s = j.steps[stepIndex] || j.steps[0],
    failed = j.status === "failed" && stepIndex === 3,
    lines = failed
      ? [
          "$ npm run typecheck",
          "> tsc --noEmit",
          "src/config.ts(18,7): error TS2322:",
          "Type 'string' is not assignable to type 'number'.",
          "Process completed with exit code 2.",
        ]
      : [s.run ? "$ " + s.run : s.uses, "Process completed successfully."];
  el.innerHTML = `<div class="inspector-head"><div><h2>${h(j.name)}</h2><p>Run #218 · Attempt 2 · ubuntu-latest</p></div><span class="status" style="color:${j.status === "failed" ? "var(--red)" : "var(--secondary)"}">${signal(j.status)}${h(j.status[0].toUpperCase() + j.status.slice(1))}</span></div>${j.status === "skipped" ? '<p class="empty">Package was skipped after Typecheck failed. This job produced no logs.</p>' : `<div class="evidence"><div class="step-list">${j.steps.map((s, i) => `<button class="step" data-step="${i}" aria-pressed="${i === stepIndex}">${signal(j.status === "failed" && i === 3 ? "failed" : "passed")}${h(s.name)}<time>${s.seconds}s</time></button>`).join("")}</div><div class="terminal"><div class="log-head"><strong>${h(s.name)}</strong><span>Redacted log</span></div><div class="log-lines">${lines.map((t, i) => `<div class="log-line ${failed && (i === 2 || i === 3) ? "error" : ""}"><em>${failed ? 40 + i : 1 + i}</em><span>${h(t)}</span></div>`).join("")}</div><div class="log-bottom">${failed ? "exit 2" : "exit 0"} · step ${stepIndex + 1} of ${j.steps.length}</div></div></div>`}`;
}
function render() {
  const w = data(),
    isDraft = mode === "draft";
  $("name").textContent = w.name;
  $("identity").innerHTML =
    icon(isDraft ? "edit" : "branch") +
    (isDraft ? "Workflow draft" : "GitHub Actions");
  $("metadata").innerHTML = isDraft
    ? `Draft revision ${revision} · <code>${h(w.trigger)}</code>`
    : "Run #218 · Attempt 2 <span>·</span> <code>main</code><code>e49a7b2</code>";
  $("actions").innerHTML = isDraft
    ? [
        btn("menu", "Workflow", "layers"),
        btn("validate", "Validate", "check"),
        btn("simulate", "Simulate", "play"),
        btn("add-job", "Add job", "plus", true),
      ].join("")
    : [
        btn("menu", "Workflow", "layers"),
        btn("run", "Review rerun", "play"),
        btn("edit", "Edit workflow", "edit", true),
      ].join("");
  graph();
  inspect();
  $("footer-scope").textContent = isDraft
    ? "Private browser draft"
    : "Recorded fixture · GitHub Actions";
}
function modal(title, sub, content, foot = "") {
  const e = $("modal");
  if (!e.open) lastFocus = document.activeElement;
  $("dialog-content").innerHTML =
    `<div class="dialoghead"><div><h2 id="dlg-title">${h(title)}</h2><p>${h(sub)}</p></div><button class="icon-only" data-action="close" aria-label="Close">×</button></div><div class="dialogbody">${content}</div>${foot ? '<div class="dialog-foot">' + foot + "</div>" : ""}`;
  e.setAttribute("aria-labelledby", "dlg-title");
  if (!e.open) e.showModal();
}
function toast(s) {
  $("toast").textContent = s;
  $("toast").style.display = "block";
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("toast").style.display = "none"), 2200);
}
function chooseJob(id) {
  selected = id;
  const j = current();
  stepIndex = j.status === "failed" ? j.steps.length - 1 : 0;
  render();
}
function menu() {
  modal(
    "Workflow",
    "Choose a starting point.",
    `<div class="catalog"><button data-action="observe">${icon("branch")}Inspect run #218<small>Attempt 2</small></button>${draft ? `<button data-action="edit">${icon("edit")}Resume draft<small>Revision ${revision}</small></button>` : ""}<button data-action="new">${icon("plus")}Create workflow<small>From an empty job</small></button></div>`,
  );
}
function newFlow() {
  modal(
    "Create workflow",
    "Start with a trigger and a first job.",
    '<label>Workflow name<input id="new-name" maxlength="80" value="Release checks"></label><label>Trigger<select id="trigger"><option value="pull_request">Pull request</option><option value="push">Push</option><option value="workflow_dispatch">Manual dispatch</option></select></label><label>First job<input id="first-job" value="Build" maxlength="50"></label>' +
      (draft
        ? "<p>Creating a workflow replaces the prototype draft saved in this browser.</p>"
        : ""),
    btn("create", "Create draft", "plus", true),
  );
}
function addJob() {
  modal(
    "Add job",
    "Choose where this job starts.",
    `<label>Job name<input id="job-name" maxlength="50" placeholder="Integration tests"></label><label>Prerequisite<select id="needs"><option value="">Start independently</option>${draft.jobs.map((j) => `<option value="${h(j.id)}" ${j.id === selected ? "selected" : ""}>After ${h(j.name)}</option>`).join("")}</select></label>`,
    btn("save-job", "Add job", "plus", true),
  );
}
function blockForm(s) {
  return `<label>Step name<input id="step-name" maxlength="80" value="${h(s.name)}"></label><label>${s.uses ? "Action reference" : "Shell command"}<input id="step-value" value="${h(s.uses || s.run || "")}"></label><label>YAML preview<pre class="preview" id="step-preview"></pre></label>`;
}
function chooseBlock(i) {
  currentBlock = i;
  const s = editIndex === null ? blocks[i] : current().steps[editIndex];
  modal(
    editIndex === null ? "Add step" : "Edit step",
    `${current().name} · ${data().name}`,
    (editIndex === null
      ? `<div class="catalog" style="margin-bottom:18px">${blocks.map((b, k) => `<button data-block="${k}" aria-pressed="${k === i}">${icon(b.uses ? "block" : "terminal")}${b.name}<small>${b.tag}</small></button>`).join("")}</div>`
      : "") + blockForm(s),
    btn(
      "save-step",
      editIndex === null ? "Insert step" : "Save step",
      "check",
      true,
    ),
  );
  preview();
}
function readStep() {
  const base =
    editIndex === null ? blocks[currentBlock] : current().steps[editIndex];
  return {
    name: $("step-name").value.trim(),
    ...(base.uses
      ? { uses: $("step-value").value.trim() }
      : { run: $("step-value").value.trim() }),
    ...(base.with ? { with: base.with } : {}),
  };
}
function preview() {
  $("step-preview").textContent = yamlStep(readStep())
    .split("\n")
    .map((l) => l.slice(6))
    .join("\n");
}
function validate() {
  const w = data(),
    errors = check(w);
  modal(
    "Validation",
    "Static checks · revision " + revision,
    `<div class="hero-result">${signal(errors.length ? "failed" : "passed")}${errors.length ? errors.length + " issue" + (errors.length === 1 ? "" : "s") : "Checks passed"}</div>${errors.length ? errors.map((e) => `<p>${h(e)}</p>`).join("") : '<div class="single-line">Job dependencies<span>Resolved</span></div><div class="single-line">Execution order<span>Acyclic</span></div><div class="single-line">Step definitions<span>Populated</span></div>'}`,
    btn(
      errors.length ? "close" : "simulate",
      errors.length ? "Return to draft" : "Simulate order",
      errors.length ? "edit" : "play",
      true,
    ),
  );
}
function simulate() {
  const w = data(),
    errors = check(w);
  if (errors.length) {
    validate();
    return;
  }
  modal(
    "Execution plan",
    "Dependency simulation · revision " + revision,
    `<p>Each wave can begin when the preceding dependencies finish. Commands, conditions, matrices and runner availability are outside this structural simulation.</p>${levels(
      w,
    )
      .map(
        (v, i) =>
          `<div class="wave"><small>Wave ${i + 1}</small><strong>${v.map((j) => h(j.name)).join(" + ")}</strong></div>`,
      )
      .join("")}`,
    btn("close", "Return to draft", "edit", true),
  );
}
function review() {
  modal(
    "Review sandbox rerun",
    "Recorded target · prototype",
    `<div class="single-line">Repository<span>sandbox/actions-lab</span></div><div class="single-line">Workflow<span>Pull request checks</span></div><div class="single-line">Run / attempt<span>#218 / 2</span></div><div class="single-line">Commit<span class="mono">e49a7b24cf33c9189ba1053bf4e1dc6c10ab7783</span></div><p>The prototype previews confirmation and a receipt locally. GitHub receives no request.</p>`,
    btn("receipt", "Preview receipt", "play", true),
  );
}
function idFor(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "job"
  ).replace(/^([0-9])/, "job_$1");
}
function act(a) {
  if (a === "close") {
    $("modal").close();
    return;
  }
  if (a === "menu") return menu();
  if (a === "observe") {
    mode = "run";
    $("modal").close();
    chooseJob("types");
    return;
  }
  if (a === "edit") {
    if (!draft) {
      draft = structuredClone(original);
      persist();
    }
    mode = "draft";
    $("modal").close();
    chooseJob(
      draft.jobs.find((j) => j.id === selected)?.id || draft.jobs[0].id,
    );
    return;
  }
  if (a === "new") return newFlow();
  if (a === "create") {
    const name = $("new-name").value.trim(),
      job = $("first-job").value.trim();
    if (!name || !job) return toast("Enter a workflow name and a first job.");
    draft = {
      name,
      trigger: $("trigger").value,
      jobs: [{ id: idFor(job), name: job, steps: [], needs: [] }],
    };
    revision = 0;
    persist();
    mode = "draft";
    $("modal").close();
    chooseJob(draft.jobs[0].id);
    return;
  }
  if (a === "add-job") return addJob();
  if (a === "save-job") {
    const name = $("job-name").value.trim();
    if (!name) return toast("Enter a job name.");
    const id = idFor(name);
    if (draft.jobs.some((j) => j.id === id))
      return toast("That job ID already exists.");
    const dep = $("needs").value;
    draft.jobs.push({ id, name, steps: [], needs: dep ? [dep] : [] });
    persist();
    $("modal").close();
    chooseJob(id);
    return;
  }
  if (a === "add-block") {
    editIndex = null;
    return chooseBlock(0);
  }
  if (a === "save-step") {
    const s = readStep();
    if (!s.name || !(s.run || s.uses))
      return toast("Enter a name and a step definition.");
    if (editIndex === null) current().steps.push(s);
    else current().steps[editIndex] = s;
    persist();
    $("modal").close();
    render();
    return;
  }
  if (a === "source")
    return modal(
      "Workflow YAML",
      data().name,
      '<pre class="preview source">' + h(yaml(data())) + "</pre>",
      btn("close", "Done", null, true),
    );
  if (a === "validate") return validate();
  if (a === "simulate") return simulate();
  if (a === "run") return review();
  if (a === "receipt")
    return modal(
      "Rerun receipt",
      "Local preview",
      '<div class="hero-result">' +
        signal("passed") +
        "Confirmation preview complete</div><p>The approved target is run #218 at commit e49a7b2. In the connected product, the provider receipt supplies the accepted run or its delivery status.</p>",
      btn("observe", "Return to run", "branch", true),
    );
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  const d = t.dataset;
  if (d.id !== undefined) chooseJob(d.id);
  else if (d.step !== undefined) {
    stepIndex = Number(d.step);
    inspect();
  } else if (d.edit !== undefined) {
    editIndex = Number(d.edit);
    chooseBlock(0);
  } else if (d.block !== undefined) chooseBlock(Number(d.block));
  else if (d.action) act(d.action);
});
document.addEventListener("input", (e) => {
  if (e.target.id === "step-name" || e.target.id === "step-value") preview();
});
$("modal").addEventListener("close", () => {
  if (lastFocus?.isConnected) lastFocus.focus();
});
window.addEventListener("resize", graph);
render();
