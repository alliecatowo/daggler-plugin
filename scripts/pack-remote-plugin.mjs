import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseRemoteArgs,
  verifyRemotePlugin,
} from "./verify-remote-plugin.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const flags = parseRemoteArgs(process.argv.slice(2));
const { endpoint, auth } = await verifyRemotePlugin(flags);
const variant = flags.anonymous ? "preview" : "release";
const archiveName = flags.anonymous
  ? "daggler-remote-anonymous.zip"
  : "daggler-remote.zip";
const staging = join(root, "dist", "remote", variant, "daggler");
const archive = join(root, "dist", archiveName);

await rm(staging, { recursive: true, force: true });
for (const file of ["plugin.json", "skills/setup/SKILL.md"]) {
  const target = join(staging, file);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(root, file), target);
}

const { $schema } = JSON.parse(await readFile(join(root, "mcp.json"), "utf8"));
const mcp = {
  $schema,
  mcpServers: {
    daggler: {
      type: "streamable-http",
      url: endpoint,
      extensions: { "com.openai": { auth } },
    },
  },
};
await writeFile(join(staging, "mcp.json"), `${JSON.stringify(mcp, null, 2)}\n`);

await rm(archive, { force: true });
execFileSync("zip", ["-q", "-r", archive, "daggler"], {
  cwd: dirname(staging),
  stdio: "inherit",
});
console.log(`Packaged ${archive}`);
