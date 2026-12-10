"use strict";
const specimens = [
  {
    id: "field",
    title: "Field panel",
    file: "fields.tsx",
    purpose: "Put the control beside its exact YAML path and proposed value.",
    check:
      "Target Test and enter 26 in the Node matrix. The proposed chips and fragment update before Apply writes the value to the source buffer.",
    scene: "file",
    view: "Fields",
  },
  {
    id: "fragment",
    title: "YAML fragment",
    file: "fields.tsx",
    purpose: "Inspect what a field change would add to the workflow.",
    check:
      "Adding a matrix token updates the rendered fragment before the draft changes. Open YAML after applying to inspect the written value.",
    scene: "file",
    view: "Fields",
  },
  {
    id: "node",
    title: "Job node",
    file: "job-node.tsx",
    purpose:
      "Select the job by name, then use its source path and steps to identify the edit target.",
    check:
      "Select Build. The graph marks jobs.build as selected and the inspector names Build. The outgoing stem opens a dependent job form.",
    scene: "file",
    view: "Graph",
  },
  {
    id: "stem",
    title: "Dependency stem",
    file: "job-node.tsx",
    purpose: "Choose where a new job sits in an existing dependency.",
    check:
      "Focus the edge between build and test to reveal its insertion button. The node outlet offers a different operation: adding a dependent job.",
    scene: "file",
    view: "Graph",
  },
  {
    id: "runs",
    title: "Run and attempt row",
    file: "run-row.tsx",
    purpose:
      "Open the recorded attempt with its branch, commit and outcome attached.",
    check:
      "The fixture returns one failed run and one successful run. Opening #89 carries attempt 2 into Run details.",
    scene: "history",
    view: "Explore runs",
  },
  {
    id: "diagnostic",
    title: "Diagnostic row",
    file: "diagnostic-row.tsx",
    purpose: "Jump from a lint finding to the line it describes.",
    check:
      "The permission warning exposes its rule and severity in text. Activate the source link and read the corresponding permissions line.",
    scene: "file",
    view: "Lint",
  },
  {
    id: "inline",
    title: "Inline result",
    file: "inline-card.tsx",
    purpose:
      "Go straight from the failed check to its first useful log excerpt.",
    check:
      "Read failed step opens the redacted log reader for Check types. The error excerpt contains TS2322 in both themes.",
    scene: "failure",
  },
  {
    id: "execution",
    title: "Run outcome canvas",
    file: "workflow-graph.tsx",
    purpose: "Trace job and step outcomes to the selected GitHub attempt.",
    check:
      "Run 89, attempt 2 marks Typecheck and Check types as failed. The Typecheck corner opens job rerun review. The canvas toolbar opens workflow rerun review.",
    scene: "failure",
    view: ["Read failed step", "Workflow at this commit", "Graph"],
  },
  {
    id: "file",
    title: "YAML file editor",
    file: "workflow-yaml-editor.tsx",
    purpose: "Review and edit the current workflow source buffer.",
    check:
      "The editor opens at ci.yml and links the current lint finding to its source line.",
    scene: "file",
    view: "YAML",
  },
  {
    id: "canvas",
    title: "Expanded canvas",
    file: "workflow-graph.tsx",
    purpose:
      "Inspect the selected job in context with the remainder of the dependency graph.",
    check:
      "Build is selected. Source lint and unrun step markers are visible on the dependency map.",
    scene: "file",
    view: "Graph",
  },
];
const qs = new URLSearchParams(location.search);
const byId = new Map(specimens.map((s) => [s.id, s]));
const $ = (id) => document.getElementById(id);
let id = byId.has(qs.get("component")) ? qs.get("component") : "field";
let layout = qs.get("layout") === "narrow" ? "narrow" : "wide";
let theme = qs.get("theme") === "dark" ? "dark" : "light";
let live = false,
  version = 0;
const captureUrl = (item) =>
  "captures/" + layout + "-" + theme + "-" + item + ".png";
const delay = (time) => new Promise((resolve) => setTimeout(resolve, time));

async function openFixture(selected, token) {
  const frame = $("live"),
    status = $("live-status");
  if (location.protocol === "file:") {
    status.textContent =
      "Run mise run design:preview and open /components/ on the printed local server to use the working widget.";
    return;
  }
  const fixture = new URL("../live/", location.href);
  fixture.search = new URLSearchParams({
    scene: selected.scene,
    theme,
    load: String(token),
  });
  frame.src = fixture.href;
  const views = [selected.view].flat().filter(Boolean);
  let nextView = 0;
  for (let i = 0; i < 100; i++) {
    if (token !== version) return;
    if (frame.contentDocument?.URL !== fixture.href) {
      await delay(80);
      continue;
    }
    const inner = frame.contentDocument?.querySelector("iframe");
    const doc = inner?.contentDocument;
    if (!doc || !doc.querySelector(".viewer,.inline-card")) {
      await delay(80);
      continue;
    }
    if (nextView < views.length) {
      const button = Array.from(doc.querySelectorAll("button")).find(
        (el) => !el.hidden && el.textContent.trim() === views[nextView],
      );
      if (!button) {
        await delay(80);
        continue;
      }
      button.click();
      nextView++;
      await delay(80);
      continue;
    }
    if (["node", "canvas", "stem"].includes(selected.id)) {
      const node = doc.querySelector('[aria-label="Inspect Build job"]');
      if (!node) {
        await delay(80);
        continue;
      }
      node.click();
      if (selected.id === "stem")
        doc
          .querySelector('[aria-label="Dependency from build to test"]')
          ?.focus({ preventScroll: true });
    }
    status.textContent = "Interactive widget · fixture data";
    return;
  }
  status.textContent =
    "The fixture is open. Use its toolbar to select " +
    (views.at(-1) || "the result") +
    ".";
}
function render() {
  const selected = byId.get(id),
    token = ++version;
  $("title").textContent = selected.title;
  $("purpose").textContent = selected.purpose;
  $("interaction").textContent = selected.check;
  $("capture").src = captureUrl(id);
  $("capture").alt =
    selected.title + " in the " + theme + " " + layout + " widget";
  const showFrame = live && location.protocol !== "file:";
  $("capture").hidden = showFrame;
  $("live").hidden = !showFrame;
  $("live-status").hidden = !live;
  $("stage").dataset.live = String(live);
  $("stage").dataset.layout = layout;
  $("stage").dataset.appearance = theme;
  $("open-png").href = captureUrl(id);
  $("size").textContent =
    (layout === "wide" ? "1160px · pointer and keyboard" : "390px · touch") +
    " · " +
    theme;
  $("mobile-index").value = id;
  for (const button of document.querySelectorAll("[data-theme]"))
    button.setAttribute("aria-pressed", String(button.dataset.theme === theme));
  for (const button of document.querySelectorAll("button[data-layout]"))
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.layout === layout),
    );
  for (const button of $("index").querySelectorAll("button"))
    button.setAttribute(
      "aria-current",
      button.dataset.id === id ? "page" : "false",
    );
  $("live-button").setAttribute("aria-pressed", String(live));
  $("live-button").textContent = live ? "View capture" : "Try in widget ↗";
  const link = new URL(location.href);
  link.searchParams.set("component", id);
  link.searchParams.set("theme", theme);
  link.searchParams.set("layout", layout);
  history.replaceState(null, "", link);
  if (live) {
    $("live-status").textContent = "Opening widget…";
    openFixture(selected, token);
  } else $("live").removeAttribute("src");
}
function createLibrary() {
  for (const s of specimens) {
    const button = document.createElement("button");
    button.textContent = s.title;
    button.dataset.id = s.id;
    button.onclick = () => {
      id = s.id;
      render();
    };
    $("index").append(button);
    $("mobile-index").append(new Option(s.title, s.id));
  }
  $("mobile-index").onchange = (event) => {
    id = event.target.value;
    render();
  };
  for (const button of document.querySelectorAll("button[data-theme]"))
    button.onclick = () => {
      theme = button.dataset.theme;
      render();
    };
  for (const button of document.querySelectorAll("button[data-layout]"))
    button.onclick = () => {
      layout = button.dataset.layout;
      render();
    };
  $("live-button").onclick = () => {
    live = !live;
    render();
  };
  render();
}
function sheet() {
  document.body.replaceChildren();
  const root = document.createElement("div");
  root.className = "print-sheet";
  const title = document.createElement("h1");
  title.textContent = "Production component sheet";
  const legend = document.createElement("p");
  legend.textContent =
    "Daggler · " +
    theme +
    " · " +
    (layout === "wide" ? "1160px" : "390px") +
    " fixture";
  const samples = document.createElement("div");
  samples.className = "samples";
  root.append(title, legend, samples);
  document.body.append(root);
  for (const s of specimens.slice(0, 6)) {
    const card = document.createElement("section");
    card.className = "sample";
    const label = document.createElement("h2");
    label.textContent = s.title;
    const img = document.createElement("img");
    img.src = captureUrl(s.id);
    img.alt = s.title;
    const source = document.createElement("small");
    source.textContent = s.file;
    card.append(label, img, source);
    samples.append(card);
  }
}
if (qs.has("sheet")) sheet();
else createLibrary();
