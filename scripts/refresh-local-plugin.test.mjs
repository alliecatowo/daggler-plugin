import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  fingerprint,
  inspectPackage,
  preserveEnvironment,
} from "./refresh-local-plugin.mjs";

const files = [
  "plugin.json",
  ".codex-plugin/plugin.json",
  "mcp.json",
  ".mcp.json",
  "apps/mcp-server/dist/stdio.mjs",
  "apps/chatgpt-ui/dist/index.html",
  "skills/setup/SKILL.md",
];

async function writePkg(
  root,
  { command = "node", skills = "./skills/", env } = {},
) {
  for (const rel of files) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, "ok");
  }
  const manifest = {
    name: "daggler",
    version: "0.1.0",
    repository: "https://github.com/alliecatowo/daggler-plugin",
    mcpServers: "./.mcp.json",
    skills,
  };
  await writeFile(join(root, "plugin.json"), JSON.stringify(manifest));
  await writeFile(
    join(root, ".codex-plugin/plugin.json"),
    JSON.stringify(manifest),
  );
  const config = {
    mcpServers: {
      daggler: {
        command,
        args: ["${PLUGIN_ROOT}/apps/mcp-server/dist/stdio.mjs"],
        cwd: "${PLUGIN_ROOT}",
        ...(env ? { env } : {}),
      },
    },
  };
  await writeFile(join(root, "mcp.json"), JSON.stringify(config));
  await writeFile(join(root, ".mcp.json"), JSON.stringify(config));
}

test("inspectPackage validates command === node and skills === ./skills/", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daggler-pkg-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writePkg(dir);
  const ok = await inspectPackage(dir, "0.1.0");
  assert.equal(ok.version, "0.1.0");

  await writePkg(dir, { command: "sh" });
  await assert.rejects(
    () => inspectPackage(dir),
    /expected local Daggler MCP server/,
  );

  await writePkg(dir, { skills: "../evil/" });
  await assert.rejects(() => inspectPackage(dir), /name, origin and version/);
});

test("fingerprint rejects symlinks inside a package directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daggler-fp-test-"));
  const target = await mkdtemp(join(tmpdir(), "daggler-fp-ext-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  });

  await writePkg(dir);
  const hash = await fingerprint(dir);
  assert.match(hash, /^[a-f0-9]{64}$/);

  const extFile = join(target, "secret.txt");
  await writeFile(extFile, "secret");
  const skillPath = join(dir, "skills/setup/SKILL.md");
  await rm(skillPath);
  await symlink(extFile, skillPath);
  await assert.rejects(() => fingerprint(dir), /non-regular file/);
});

test("preserveEnvironment retains deployed/installed env without mutating candidate configs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daggler-env-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writePkg(dir, { env: { EXTRA: "from-candidate", SHARED: "cand" } });
  const candidate = await inspectPackage(dir);
  await writePkg(dir, {
    env: { SHARED: "installed", DAGGLER_LOCAL_WORKSPACE: "/repo" },
  });
  const installed = await inspectPackage(dir);

  await preserveEnvironment(dir, candidate, installed);
  const merged = JSON.parse(
    await (
      await import("node:fs/promises")
    ).readFile(join(dir, "mcp.json"), "utf8"),
  );
  assert.equal(merged.mcpServers.daggler.env.EXTRA, "from-candidate");
  assert.equal(merged.mcpServers.daggler.env.SHARED, "installed");
  assert.equal(merged.mcpServers.daggler.env.DAGGLER_LOCAL_WORKSPACE, "/repo");
  assert.equal(
    candidate.configs[0].mcpServers.daggler.env.DAGGLER_LOCAL_WORKSPACE,
    undefined,
  );
});
