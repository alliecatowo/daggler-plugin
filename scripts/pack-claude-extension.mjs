import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.argv[2] ? resolve(process.argv[2]) : join(root, "dist");
if (
  process.argv.length > 3 ||
  (process.argv[2] && (await readdir(output)).length > 0)
) {
  throw new Error("An alternate package output must be an empty directory.");
}

const staging = join(output, "daggler-claude");
const archive = join(output, "daggler-claude.mcpb");
const serverEntry = join(root, "apps/mcp-server/dist/claude-stdio.js");
const serverBundle = join(staging, "server/claude-stdio.mjs");
const uiSource = join(root, "apps/claude-ui/dist/index.html");
const uiTarget = join(staging, "ui/index.html");

await rm(staging, { force: true, recursive: true });
await rm(archive, { force: true });

await mkdir(dirname(serverBundle), { recursive: true });
await build({
  entryPoints: [serverEntry],
  outfile: serverBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  legalComments: "inline",
});

for (const [src, dest] of [
  [join(root, "claude/manifest.json"), join(staging, "manifest.json")],
  [uiSource, uiTarget],
  [
    join(root, "skills/claude-setup/SKILL.md"),
    join(staging, "skills/claude-setup/SKILL.md"),
  ],
]) {
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
}

execFileSync("zip", ["-q", "-r", archive, "."], {
  cwd: staging,
  stdio: "inherit",
});
console.log(`Packaged ${archive}`);
