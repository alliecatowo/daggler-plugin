const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const values = new Map();
const valueFor = (field) =>
  values.has(field) ? values.get(field) : clone(field.value);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text, click) => {
  const b = el("button", text);
  b.type = "button";
  b.addEventListener("click", click);
  return b;
};
function input(value, label, onInput, type = "text") {
  const node = el("input");
  node.type = type;
  node.value = value;
  node.setAttribute("aria-label", label);
  if (onInput) node.oninput = () => onInput(node.value);
  return node;
}
function select(options, value, label, change) {
  const node = el("select");
  node.setAttribute("aria-label", label);
  for (const item of options) node.add(new Option(item, item));
  node.value = value;
  node.onchange = () => change(node.value);
  return node;
}
const typeNames = {
  tokens: "Open list",
  multi: "Multiple choice",
  typedList: "Typed axis",
  choice: "Fixed choices",
  suggest: "Presets or custom value",
  toggle: "Boolean",
  map: "Key and value",
  permissions: "Scope and access",
  objects: "Structured list",
  expression: "Expression",
  script: "Multiline script",
  reference: "Reference",
  integer: "Whole number",
  scalar: "Typed scalar",
  text: "Text",
  marker: "Valueless directive",
};
let scope = "Matrix",
  selected = fields.find((f) => f.scope === scope),
  serial = 0;
function yamlScalar(value) {
  if (typeof value !== "string") return JSON.stringify(value);
  if (
    !value ||
    /^[-?:,\[\]{}#&*!|>'"%@\x60\s]/.test(value) ||
    /[\n\r]|:\s|\s#|\s$/.test(value) ||
    /^(true|false|null|~|[+-]?[\d.]+)$/i.test(value)
  )
    return JSON.stringify(value);
  return value;
}
function fromScalar(text) {
  try {
    const v = JSON.parse(text);
    return typeof v === "object" ? text : v;
  } catch {
    return text;
  }
}
function yamlField(key, value) {
  if (value === null) return key + ":";
  if (
    typeof value === "object" ||
    (typeof value === "string" && value.includes("\n"))
  ) {
    if (typeof value === "string")
      return (
        key +
        ": |-\n" +
        value
          .split("\n")
          .map((s) => "  " + s)
          .join("\n")
      );
    if (Array.isArray(value)) return key + ": " + JSON.stringify(value);
    if (!Object.keys(value).length) return key + ": {}";
    return (
      key +
      ":\n" +
      Object.entries(value)
        .map(
          ([k, v]) =>
            "  " + yamlField(yamlScalar(k), v).replaceAll("\n", "\n  "),
        )
        .join("\n")
    );
  }
  return key + ": " + yamlScalar(value);
}
function snippet(f, v) {
  const keys = f.path.split(".");
  let out = yamlField(keys.pop(), v);
  for (const key of keys.reverse())
    out =
      key === "0"
        ? "- " + out.replaceAll("\n", "\n  ")
        : key + ":\n  " + out.replaceAll("\n", "\n  ");
  return out;
}
function renderControl(host, f, onChange) {
  host.replaceChildren();
  let val = valueFor(f);
  const save = (v) => {
    val = v;
    values.set(f, v);
    onChange(v);
  };
  const refresh = (v) => {
    save(v);
    renderControl(host, f, onChange);
  };
  host.append(el("div", typeNames[f.type], "fieldhead"));
  const allowed = (b, state) => b.setAttribute("aria-pressed", String(state));
  if (f.type === "marker") {
    host.append(el("code", "wait-all:"));
    return;
  }
  if (f.type === "choice" || f.type === "multi") {
    const row = el("div", null, "choice-row");
    for (const opt of f.options) {
      const b = button(opt, () => {
        const v =
          f.type === "choice"
            ? opt
            : val.includes(opt)
              ? val.filter((x) => x !== opt)
              : [...val, opt];
        save(v);
        for (const option of row.children)
          allowed(
            option,
            f.type === "choice"
              ? option.textContent === v
              : v.includes(option.textContent),
          );
      });
      allowed(b, f.type === "choice" ? val === opt : val.includes(opt));
      row.append(b);
    }
    host.append(row);
    return;
  }
  if (f.type === "toggle") {
    const label = el("label", null, "checkbox");
    const box = el("input");
    box.type = "checkbox";
    box.checked = val;
    const state = el("span", val ? "Enabled" : "Disabled");
    box.onchange = () => {
      save(box.checked);
      state.textContent = box.checked ? "Enabled" : "Disabled";
    };
    label.append(box, state);
    host.append(label);
    return;
  }
  if (f.type === "tokens" || f.type === "typedList") {
    const row = el("div", null, "token-list");
    for (const [i, item] of val.entries()) {
      const chip = el("span", null, "token");
      const remove = button("×", () =>
        refresh(val.filter((_, index) => index !== i)),
      );
      remove.setAttribute("aria-label", "Remove " + item);
      chip.append(document.createTextNode(String(item)), remove);
      row.append(chip);
    }
    const addRow = el("form", null, "add-row");
    const next = input("", "New list value");
    next.placeholder = f.type === "typedList" ? "Add version" : "Add value";
    const add = el("button", "Add");
    add.type = "submit";
    addRow.onsubmit = (e) => {
      e.preventDefault();
      const raw = next.value.trim();
      if (!raw) return;
      const v = f.type === "typedList" ? fromScalar(raw) : raw;
      if (!val.includes(v)) refresh([...val, v]);
    };
    addRow.append(next, add);
    host.append(row, addRow);
    return;
  }
  if (f.type === "permissions" || f.type === "map") {
    const table = el("div", null, "object-table");
    const pairs = Object.entries(val);
    const warning = el("span", "", "error");
    const publish = () => {
      const keys = pairs.map(([key]) => key.trim());
      if (keys.some((k) => !k) || new Set(keys).size !== keys.length) {
        warning.textContent = "Use a unique name for each row.";
        return;
      }
      warning.textContent = "";
      save(Object.fromEntries(pairs.map(([k, v]) => [k.trim(), v])));
    };
    const scopes = [
      "contents",
      "checks",
      "actions",
      "issues",
      "packages",
      "statuses",
      "pull-requests",
      "id-token",
      "models",
    ];
    const levels = (key) =>
      key === "id-token"
        ? ["none", "write"]
        : key === "models"
          ? ["none", "read"]
          : ["none", "read", "write"];
    for (const [idx, [key, old]] of pairs.entries()) {
      const row = el("div", null, "object-row");
      const keyControl =
        f.type === "permissions"
          ? select(scopes, key, "Permission scope", (v) => {
              pairs[idx][0] = v;
              if (!levels(v).includes(pairs[idx][1])) pairs[idx][1] = "none";
              publish();
              if (!warning.textContent) refresh(val);
            })
          : input(key, "Key", (v) => {
              pairs[idx][0] = v;
              publish();
            });
      const valControl =
        f.type === "permissions"
          ? select(levels(key), old, "Access level", (v) => {
              pairs[idx][1] = v;
              publish();
            })
          : input(
              typeof old === "string" ? old : JSON.stringify(old),
              "Value",
              (v) => {
                pairs[idx][1] = fromScalar(v);
                publish();
              },
            );
      const remove = button("×", () => {
        pairs.splice(idx, 1);
        refresh(Object.fromEntries(pairs));
      });
      remove.setAttribute("aria-label", "Remove " + key);
      row.append(keyControl, valControl, remove);
      table.append(row);
    }
    table.append(
      button("Add row", () => {
        let next = 1;
        while (Object.hasOwn(val, "KEY_" + next)) next++;
        const available =
          f.type === "permissions"
            ? scopes.find((k) => !Object.hasOwn(val, k))
            : "KEY_" + next;
        if (available && !Object.hasOwn(val, available))
          refresh({
            ...val,
            [available]: f.type === "permissions" ? "none" : "",
          });
      }),
      warning,
    );
    host.append(table);
    return;
  }
  if (f.type === "objects" || f.type === "script") {
    const editor = el("textarea");
    editor.setAttribute("aria-label", f.label);
    editor.rows = f.type === "objects" ? 5 : 3;
    editor.value = f.type === "objects" ? JSON.stringify(val, null, 2) : val;
    const warning = el("span", "", "error");
    editor.oninput = () => {
      if (f.type === "script") {
        save(editor.value);
        return;
      }
      try {
        const updated = JSON.parse(editor.value);
        if (
          !Array.isArray(updated) ||
          !updated.every((x) => x && typeof x === "object" && !Array.isArray(x))
        )
          throw Error();
        warning.textContent = "";
        save(updated);
      } catch {
        warning.textContent =
          "Enter a JSON list of objects to update the YAML.";
      }
    };
    host.append(editor, warning);
    return;
  }
  const control = input(
    val,
    f.label,
    (raw) => {
      if (f.type === "integer") {
        if (!Number.isSafeInteger(+raw) || +raw < 1) return;
        save(+raw);
      } else save(f.type === "scalar" ? fromScalar(raw) : raw);
    },
    f.type === "integer" ? "number" : "text",
  );
  if (f.type === "integer") {
    control.min = 1;
    control.step = 1;
  }
  if (f.type === "suggest") {
    const list = el("datalist");
    list.id = "options-" + ++serial;
    f.options.forEach((v) => list.append(new Option(v, v)));
    control.setAttribute("list", list.id);
    host.append(list);
  }
  host.append(control);
}
function nodeFor(f) {
  if (f.scope === "Workflow") return ["Workflow", "workflow", "Workflow"];
  if (["Events", "Dispatch inputs", "Reusable interface"].includes(f.scope)) {
    const event = f.path.split(".")[1] || "push";
    return [event, "trigger:" + event, "Events"];
  }
  if (f.scope === "Workflow call")
    return ["Release", "job:release", "Workflow call"];
  if (f.scope === "Step") return ["Test frontend", "step:test#0", "Step"];
  return ["Test", "job:test", f.scope];
}
function projectedValues(f, value) {
  if (f.path.endsWith("matrix.node") || f.path.endsWith("matrix.os")) {
    return {
      relation: "Expands into",
      items: value.map((item) => "Test · " + item),
    };
  }
  if (f.path.endsWith(".needs")) return { relation: "Requires", items: value };
  if (f.type === "permissions")
    return {
      relation: "Token grants",
      items: Object.entries(value).map(
        ([name, access]) => name + " · " + access,
      ),
    };
  if (f.label === "Job outputs")
    return { relation: "Exports", items: Object.keys(value) };
  if (f.scope === "Services")
    return {
      relation: "Service container",
      items: [
        "db",
        f.label +
          " · " +
          (typeof value === "object" ? JSON.stringify(value) : value),
      ],
    };
  if (f.scope === "Workflow call" && f.label === "Reusable workflow")
    return { relation: "Calls", items: [value] };
  if (f.label === "Job condition" || f.label === "Step condition")
    return { relation: "Guarded by", items: [value] };
  if (f.scope === "Events" && Array.isArray(value))
    return { relation: f.label, items: value };
  return null;
}
function renderMap(f, value) {
  const map = $("map");
  map.replaceChildren(el("span", "Field location", "map-type"));
  const focus = nodeFor(f);
  const list = [["Frontend checks", "workflow", "Workflow"]];
  if (f.scope !== "Workflow")
    list.push(["Pull request", "trigger:pull_request", "Events"]);
  if (
    !["Workflow", "Events", "Dispatch inputs", "Reusable interface"].includes(
      f.scope,
    )
  )
    list.push(["Test", "job:test", "Job"]);
  if (f.scope === "Step") list.push(focus);
  else list[list.length - 1] = focus;
  for (const [i, [title, path, target]] of list.entries()) {
    if (i) map.append(el("span", null, "wire"));
    const b = button("", () => {
      scope = target;
      $("scope").value = scope;
      $("search").value = "";
      pick(fields.find((x) => x.scope === target));
    });
    b.className = "node" + (i === list.length - 1 ? " active" : "");
    const name = el("span", null, "nodehead");
    name.append(
      el("i", i === 0 ? "▤" : i === 1 ? "↳" : "◇"),
      el("span", title),
    );
    b.append(name, el("div", path, "nodepath"));
    map.append(b);
  }
  const projection = projectedValues(f, value);
  if (projection) {
    const cluster = el("div", null, "projection");
    cluster.append(el("span", projection.relation, "relation"));
    for (const item of projection.items.slice(0, 5))
      cluster.append(el("span", item, "child-node"));
    if (projection.items.length > 5)
      cluster.append(
        el("span", "+" + (projection.items.length - 5), "child-node"),
      );
    map.append(el("span", null, "wire dashed"), cluster);
  }
}
function pick(f) {
  if (!f) return;
  selected = f;
  renderList();

  $("apply-note").textContent = "";
  refreshPlacement();
  $("fieldName").textContent = f.label;
  $("hint").textContent = f.hint;
  const yaml = (v) => {
    $("yaml").textContent = snippet(
      { ...f, path: placementPath().join(".") },
      v,
    );
    renderMap(f, v);
  };
  renderControl($("control"), f, yaml);
  yaml(valueFor(f));
}
function filtered() {
  const term = $("search").value.trim().toLowerCase();
  return fields.filter(
    (f) =>
      (scope === "All scopes" || f.scope === scope) &&
      [f.label, f.path, f.scope, f.type].join(" ").toLowerCase().includes(term),
  );
}
function renderList() {
  const matches = filtered();
  $("results").replaceChildren();
  $("count").textContent = matches.length + " fields";
  for (const f of matches) {
    const b = button(f.label, () => pick(f));
    b.setAttribute("aria-current", String(selected === f));
    b.append(el("small", f.path));
    $("results").append(b);
  }
  if (!matches.length) $("results").append(el("p", "No matching fields."));
}
function filterChanged() {
  const found = filtered();
  if (found.length) pick(found.includes(selected) ? selected : found[0]);
  else renderList();
}
for (const name of ["All scopes", ...groups])
  $("scope").add(new Option(name, name));
$("scope").value = scope;
$("scope").onchange = () => {
  scope = $("scope").value;
  filterChanged();
};
$("search").oninput = () => {
  if ($("search").value) {
    scope = "All scopes";
    $("scope").value = scope;
  }
  filterChanged();
};
$("reset").onclick = () => {
  values.delete(selected);
  pick(selected);
};
const sheetFields = [
  "Node versions",
  "Runner label",
  "Token permissions",
  "Prerequisites",
  "Job condition",
  "Parallel limit",
  "Shell command",
  "Action reference",
  "Fail fast",
  "Deployment environment",
  "Job outputs",
  "Include combinations",
];
function sheet() {
  const host = $("cards");
  host.replaceChildren();
  for (const name of sheetFields) {
    const f = fields.find((x) => x.label === name);
    const card = el("div", null, "specimen");
    const control = el("div");
    const preview = el("pre");
    const update = (v) =>
      (preview.textContent = yamlField(f.path.split(".").at(-1), v));
    renderControl(control, f, update);
    update(valueFor(f));
    card.append(
      el("div", f.scope + " / " + f.path.split(".").at(-1), "card-path"),
      el("h3", name),
      control,
      preview,
    );
    host.append(card);
  }
}
function mode(showSheet) {
  $("draft").hidden = true;
  $("draftTab").setAttribute("aria-pressed", "false");
  $("sheet").hidden = !showSheet;
  $("explorer").hidden = showSheet;
  $("exploreTab").setAttribute("aria-pressed", String(!showSheet));
  $("sheetTab").setAttribute("aria-pressed", String(showSheet));
  if (showSheet) sheet();
  else pick(selected);
}
$("exploreTab").onclick = () => mode(false);
$("sheetTab").onclick = () => mode(true);
initComposer();
mode(location.hash === "#sheet");
if (location.hash === "#draft") showDraft();
