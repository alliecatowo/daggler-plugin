import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = process.argv[2] ? resolve(process.argv[2]) : join(root, "dist");
if (
  process.argv.length > 3 ||
  (process.argv[2] && (await readdir(output)).length > 0)
)
  throw new Error("An alternate package output must be an empty directory.");
const staging = join(output, "daggler");

const serverSource = "apps/mcp-server/dist/stdio.js";
const serverBundle = "apps/mcp-server/dist/stdio.mjs";
const uiBundle = "apps/chatgpt-ui/dist/index.html";
const archive = join(output, "daggler.zip");

await rm(staging, { force: true, recursive: true });
await rm(archive, { force: true });

await build({
  entryPoints: [join(root, serverSource)],
  outfile: join(staging, serverBundle),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  legalComments: "inline",
});

for (const file of [
  "plugin.json",
  "mcp.json",
  "skills/setup/SKILL.md",
  uiBundle,
]) {
  const target = join(staging, file);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(root, file), target);
}

const manifest = JSON.parse(
  await readFile(join(staging, "plugin.json"), "utf8"),
);
const { onboardingSkill, interface: metadata } =
  manifest.extensions["com.openai"];
await mkdir(join(staging, ".codex-plugin"));
await writeJson(join(staging, ".codex-plugin", "plugin.json"), {
  name: manifest.name,
  version: manifest.version,
  description: manifest.description,
  author: manifest.author,
  repository: manifest.repository,
  skills: "./skills/",
  mcpServers: "./.mcp.json",
  onboardingSkill,
  interface: metadata,
});

const config = JSON.parse(await readFile(join(staging, "mcp.json"), "utf8"));
const { command, args, cwd } = config.mcpServers.daggler;
await writeJson(join(staging, ".mcp.json"), {
  mcpServers: { daggler: { command, args, cwd } },
});

execFileSync("zip", ["-q", "-r", archive, "daggler"], {
  cwd: dirname(staging),
  stdio: "inherit",
});
console.log(`Packaged ${archive}`);

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}
