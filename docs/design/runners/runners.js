const icons = {
  simulate:
    '<path d="M4 7h5l3 5h8M4 17h5l3-5"/><circle cx="4" cy="7" r="1.5"/><circle cx="4" cy="17" r="1.5"/><circle cx="20" cy="12" r="1.5"/>',
  local:
    '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4M7 8l3 2-3 2m5 0h4"/>',
  cloud:
    '<path d="M7 18a5 5 0 0 1-.6-10A6.5 6.5 0 0 1 19 9a4.5 4.5 0 0 1-1 9z"/>',
  lint: '<path d="M5 12l4 4 10-10"/>',
};
const destinations = {
  simulate: ["Simulate", "Preview which jobs the event would start."],
  local: ["Run locally", "Pair a local runner and read its output."],
  cloud: ["Run on GitHub", "Review a sandbox dispatch before sending."],
};
const $ = (id) => document.getElementById(id);
const glyph = (key) =>
  '<span class="glyph"><svg aria-hidden="true" viewBox="0 0 24 24">' +
  icons[key] +
  "</svg></span>";
const action = (id, label) =>
  '<div class="preview-action"><button class="primary" data-action="' +
  id +
  '">' +
  label +
  "</button></div>";
const row = (left, right, kind = "") =>
  '<div class="row"><span>' +
  left +
  '</span><span class="state ' +
  kind +
  '">' +
  right +
  "</span></div>";
const facts = (items) =>
  '<dl class="fields">' +
  items
    .map(
      ([key, value]) => "<div><dt>" + key + "</dt><dd>" + value + "</dd></div>",
    )
    .join("") +
  "</dl>";
let paired = false;
let active = "";
let selectedEvent = "pull_request";
let failJob = "";
let scenario = "";
function showMenu(open) {
  $("chooser").hidden = !open;
  $("choose").setAttribute("aria-expanded", String(open));
  $("panel").hidden = open;
  if (open) $("destinations").querySelector("button").focus();
}
function heading(key, title, subtitle) {
  return (
    '<div class="section-head">' +
    glyph(key) +
    "<div><h2>" +
    title +
    "</h2><p>" +
    subtitle +
    "</p></div></div>"
  );
}
function render() {
  const panel = $("panel");
  if (!active) {
    panel.innerHTML =
      '<div class="panel-body"><div class="job-summary"><h2>Workflow jobs</h2><small>3 jobs</small></div>' +
      row("Build", "ubuntu-latest") +
      row("Typecheck", "Needs Build") +
      row("Test", "Needs Build") +
      "</div>";
    return;
  }
  let title, subtitle, content;
  if (active === "lint") {
    title = "No lint issues";
    subtitle = "3 jobs · 2 dependencies";
    content =
      row("Workflow YAML", "Passed") +
      row("Job and step definitions", "Passed") +
      row("Dependency references", "Passed");
  } else if (active === "simulate") {
    title = "Simulated run";
    subtitle = "Event and job eligibility";
    const matched = selectedEvent === "pull_request";
    const outcome = !matched
      ? "Skipped"
      : failJob
        ? "Assumed failure"
        : "Eligible";
    content =
      '<div class="parameters"><label>Event<select id="event"><option value="pull_request">Pull request opened</option><option value="push">Branch push</option></select></label><label>Assume failure<select id="failed"><option value="">None</option><option value="build">Build</option></select></label></div><div class="rows">' +
      row("Build", outcome, matched && failJob ? "failed" : "") +
      row("Typecheck", matched && !failJob ? "Eligible" : "Skipped") +
      row("Test", matched && !failJob ? "Eligible" : "Skipped") +
      '</div><p class="hint">' +
      (matched
        ? "On pull_request · main"
        : "This workflow listens for pull_request and workflow_dispatch.") +
      "</p>";
  } else if (active === "local") {
    title = scenario === "log" ? "Local run failed" : "Local runner";
    subtitle = "Mock local runner · Docker / act";
    if (scenario === "log") {
      content =
        '<div class="terminal"><span class="dim">Build</span>       exit 0\n<span class="dim">Typecheck</span>   pnpm tsc --noEmit\n<span class="bad">src/config.ts:18  TS2322\nType string is not assignable to type number.</span>\n<span class="dim">Process exited 2</span></div>' +
        action("local-retry", "Review local run");
    } else if (scenario === "pair") {
      content =
        '<p>Pair this study’s sample runner.</p><p class="pair-code">DEMO 204</p><p class="hint">Demo pairing code · No connection to your machine</p>' +
        action("paired", "Pair demo runner");
    } else if (paired) {
      content =
        facts([
          ["Runner", "dev-mac · Demo"],
          ["Workflow", ".github/workflows/ci.yml"],
          ["Ref", "main @ 9c4f1b2"],
          ["Event", "pull_request"],
        ]) + action("local-run", "Start demo run");
    } else {
      content =
        '<div class="notice">Pair a runner to preview a local execution.</div>' +
        action("pair", "Pair demo runner");
    }
  } else {
    title =
      scenario === "receipt" ? "Dispatch receipt" : "Review GitHub dispatch";
    subtitle = "Mock GitHub sandbox";
    content =
      scenario === "receipt"
        ? '<div class="notice">Sample dispatch accepted.</div>' +
          facts([
            ["Repository", "acme/web"],
            ["Run", "#218 · attempt 1"],
            ["Workflow", "ci.yml"],
            ["Target", "main @ 9c4f1b2"],
          ]) +
          action("cloud-log", "Inspect run")
        : scenario === "cloud-log"
          ? '<div class="terminal"><span class="dim">#218 · attempt 1</span>\nBuild           completed\nTypecheck       completed\nTest            completed</div>'
          : facts([
              ["Repository", "acme/web"],
              ["Workflow", ".github/workflows/ci.yml"],
              ["Ref", "main"],
              ["Commit", "9c4f1b2"],
              ["Dispatch inputs", "None"],
            ]) + action("dispatch", "Confirm demo dispatch");
    if (scenario === "cloud-log") title = "Cloud run log";
  }
  panel.innerHTML =
    '<div class="panel-body">' +
    heading(active, title, subtitle) +
    '<div class="body-content">' +
    content +
    "</div></div>";
  if (active === "simulate") {
    $("event").value = selectedEvent;
    $("failed").value = failJob;
  }
}
function navigate(key) {
  active = key;
  scenario = "";
  showMenu(false);
  render();
  const h = $("panel").querySelector("h2");
  h.tabIndex = -1;
  h.focus({ preventScroll: true });
}
$("destinations").innerHTML = Object.entries(destinations)
  .map(
    ([key, [label, detail]]) =>
      '<button class="choice" data-destination="' +
      key +
      '">' +
      glyph(key) +
      "<span><strong>" +
      label +
      "</strong><small>" +
      detail +
      '</small></span><span class="chev" aria-hidden="true">›</span></button>',
  )
  .join("");
$("choose").addEventListener("click", () => showMenu($("chooser").hidden));
$("lint").addEventListener("click", () => navigate("lint"));
$("destinations").addEventListener("click", (e) => {
  const choice = e.target.closest("[data-destination]");
  if (choice) navigate(choice.dataset.destination);
});
$("panel").addEventListener("change", (e) => {
  if (e.target.id === "event") selectedEvent = e.target.value;
  if (e.target.id === "failed") failJob = e.target.value;
  const id = e.target.id;
  render();
  $(id)?.focus();
});
$("panel").addEventListener("click", (e) => {
  const key = e.target.closest("[data-action]")?.dataset.action;
  if (!key) return;
  if (key === "paired") paired = true;
  scenario = {
    pair: "pair",
    paired: "",
    "local-run": "log",
    "local-retry": "",
    dispatch: "receipt",
    "cloud-log": "cloud-log",
  }[key];
  render();
  const h = $("panel").querySelector("h2");
  h.tabIndex = -1;
  h.focus({ preventScroll: true });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("chooser").hidden) {
    showMenu(false);
    $("choose").focus();
  }
});
function theme(value) {
  document.documentElement.dataset.theme = value;
  $("theme").textContent = value === "dark" ? "Light theme" : "Dark theme";
}
theme(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
$("theme").addEventListener("click", () =>
  theme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"),
);
render();
showMenu(true);
