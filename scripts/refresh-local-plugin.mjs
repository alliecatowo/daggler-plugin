import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const marketplace = "daggler-dev";
const plugin = "daggler";
const pluginId = plugin + "@" + marketplace;
const packageVersion = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const repository = "https://github.com/alliecatowo/daggler-plugin";
const sourcePath = "./dist/daggler";
const manifestPaths = ["plugin.json", ".codex-plugin/plugin.json"];
const configPaths = ["mcp.json", ".mcp.json"];
const contentPaths = [
  ...manifestPaths,
  ...configPaths,
  "apps/mcp-server/dist/stdio.mjs",
  "apps/chatgpt-ui/dist/index.html",
  "skills/setup/SKILL.md",
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export async function inspectPackage(path, expectedVersion) {
  const manifests = await Promise.all(
    manifestPaths.map((file) => readJson(join(path, file))),
  );
  const version = manifests[0].version;
  assert(
    typeof version === "string" &&
      packageVersion.test(version) &&
      (expectedVersion === undefined || version === expectedVersion) &&
      manifests.every(
        (item) =>
          item.name === plugin &&
          item.repository === repository &&
          item.version === version,
      ) &&
      manifests[1].mcpServers === "./.mcp.json" &&
      manifests[1].skills === "./skills/",
    "The selected package does not match Daggler's name, origin and version.",
  );
  const configs = await Promise.all(
    configPaths.map((file) => readJson(join(path, file))),
  );
  for (const config of configs) {
    const server = config.mcpServers?.[plugin];
    assert(
      Object.keys(config.mcpServers ?? {}).length === 1 &&
        server?.command === "node" &&
        server?.cwd === "${PLUGIN_ROOT}" &&
        server.args?.length === 1 &&
        server.args[0] === "${PLUGIN_ROOT}/apps/mcp-server/dist/stdio.mjs",
      "The package does not contain the expected local Daggler MCP server.",
    );
  }
  return { version, configs };
}

async function installedPath(cache, version) {
  assert(
    typeof version === "string" && packageVersion.test(version),
    "Unexpected installed plugin version.",
  );
  for (const folder of [version, "local"]) {
    const path = join(cache, folder);
    const entry = await lstat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (entry?.isDirectory() && (await realpath(path)) === path) return path;
    if (entry) throw new Error("Unexpected Daggler cache directory.");
  }
  throw new Error(
    "The existing Daggler install did not have a readable cache.",
  );
}

export async function fingerprint(path) {
  const baseReal = await realpath(path);
  const digest = createHash("sha256");
  for (const name of contentPaths) {
    const filePath = join(path, name);
    const stat = await lstat(filePath);
    assert(
      stat.isFile() && !stat.isSymbolicLink(),
      `Unexpected non-regular file in plugin package: ${name}`,
    );
    const resolved = await realpath(filePath);
    assert(
      resolved.startsWith(baseReal + "/"),
      `Package file escapes plugin root: ${name}`,
    );
    digest.update(name);
    digest.update("\0");
    digest.update(await readFile(resolved));
    digest.update("\0");
  }
  return digest.digest("hex");
}

function codexIn(cwd) {
  return (args) => {
    try {
      return JSON.parse(
        execFileSync("codex", args, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 30_000,
        }),
      );
    } catch (error) {
      const outcome = error.code ?? error.status ?? "invalid CLI output";
      throw new Error("codex " + args.join(" ") + " failed (" + outcome + ").");
    }
  };
}

async function selectSource(codex, codexHome) {
  const { marketplaces } = codex(["plugin", "marketplace", "list", "--json"]);
  const matches = marketplaces.filter(({ name }) => name === marketplace);
  const selected = matches[0];
  assert(
    matches.length === 1 &&
      selected.marketplaceSource?.sourceType === "local" &&
      isAbsolute(selected.root) &&
      selected.marketplaceSource.source === selected.root,
    "Expected one explicitly configured local Daggler Development marketplace.",
  );
  const root = await realpath(selected.root);
  const manifest = await readJson(
    join(root, ".agents/plugins/marketplace.json"),
  );
  const entries = manifest.plugins?.filter(({ name }) => name === plugin);
  const reference = entries?.[0]?.source;
  assert(
    manifest.name === marketplace &&
      entries?.length === 1 &&
      reference?.source === "local" &&
      reference.path === sourcePath,
    "The registered marketplace does not point Daggler at ./dist/daggler.",
  );
  const source = resolve(root, sourcePath);
  assert(
    (await realpath(source)) === source,
    "Expected the registered distribution to be a real directory.",
  );
  const listInstalled = () => {
    const matches = codex([
      "plugin",
      "list",
      "--marketplace",
      marketplace,
      "--json",
    ]).installed.filter(({ pluginId: id }) => id === pluginId);
    const entry = matches[0];
    assert(
      matches.length === 1 &&
        entry.installed === true &&
        entry.enabled === true &&
        entry.source?.source === "local" &&
        entry.source.path === source &&
        entry.marketplaceSource?.sourceType === "local" &&
        entry.marketplaceSource.source === selected.root,
      "Expected the existing, enabled " + pluginId + " at " + source + ".",
    );
    return entry;
  };
  const effectiveHome = await realpath(codexHome);
  const cache = join(effectiveHome, "plugins", "cache", marketplace, plugin);
  const installed = await installedPath(cache, listInstalled().version);
  return { source, cache, installed, listInstalled };
}

export async function preserveEnvironment(path, ...packages) {
  const workspaceKey = "DAGGLER_LOCAL_WORKSPACE";
  const workspaces = new Set(
    packages
      .flatMap(({ configs }) =>
        configs.map(({ mcpServers }) => mcpServers[plugin].env?.[workspaceKey]),
      )
      .filter((value) => value !== undefined),
  );
  const sharedWorkspace =
    workspaces.size === 1 ? workspaces.values().next().value : undefined;
  for (const [index, file] of configPaths.entries()) {
    const config = structuredClone(packages[0].configs[index]);
    const server = config.mcpServers[plugin];
    // Apply candidate defaults first so deployed/installed env entries take precedence.
    const old = packages.map(
      ({ configs }) => configs[index].mcpServers[plugin],
    );
    const env = Object.fromEntries(
      old.flatMap((entry) => Object.entries(entry.env ?? {})),
    );
    const envVars = [...new Set(old.flatMap((entry) => entry.env_vars ?? []))];
    if (
      typeof sharedWorkspace === "string" &&
      sharedWorkspace &&
      !Object.hasOwn(env, workspaceKey) &&
      !envVars.includes(workspaceKey)
    )
      env[workspaceKey] = sharedWorkspace;
    if (Object.keys(env).length) server.env = env;
    if (envVars.length) server.env_vars = envVars;
    await writeFile(join(path, file), JSON.stringify(config, null, 2) + "\n");
  }
}

async function verifyInstall(selection, expectedVersion, expectedHash) {
  const entry = selection.listInstalled();
  assert(
    entry.version === expectedVersion,
    "Codex selected a different version.",
  );
  const cache = await installedPath(selection.cache, entry.version);
  await inspectPackage(cache, expectedVersion);
  assert(
    (await fingerprint(cache)) === expectedHash,
    "Codex did not load the expected package bytes.",
  );
}

export async function refreshLocalPlugin({
  packagePath,
  codex,
  codexHome,
  dryRun,
}) {
  const candidate = await inspectPackage(packagePath);
  const selection = await selectSource(codex, codexHome);
  const { source } = selection;
  const deployed = await inspectPackage(source);
  const installed = await inspectPackage(
    selection.installed,
    selection.listInstalled().version,
  );
  console.log(
    (dryRun ? "Would refresh " : "Refreshing ") +
      pluginId +
      " " +
      installed.version +
      " → " +
      candidate.version +
      " at " +
      source,
  );
  if (dryRun) return;

  const lock = join(dirname(source), ".daggler-refresh");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(
      "A refresh or recovery is already in progress at " + lock + ".",
    );
  }
  const incoming = join(lock, "incoming");
  const previous = join(lock, "previous");
  const rejected = join(lock, "rejected");
  const rollback = join(lock, "installed-before-refresh");
  let movedSource = false;
  let promoted = false;
  let preserveBackup = false;
  let previousHash;
  try {
    await cp(selection.installed, rollback, { recursive: true });
    previousHash = await fingerprint(rollback);
    await cp(packagePath, incoming, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    await preserveEnvironment(incoming, candidate, deployed, installed);
    const freshHash = await fingerprint(incoming);
    await rename(source, previous);
    movedSource = true;
    await rename(incoming, source);
    promoted = true;
    codex(["plugin", "add", pluginId, "--json"]);
    await verifyInstall(selection, candidate.version, freshHash);
    console.log(
      "Verified " +
        pluginId +
        " in the Codex cache. Reopen the app or start a new session.",
    );
  } catch (error) {
    try {
      try {
        if (promoted) {
          await rename(source, rejected);
          await rename(rollback, source);
          try {
            codex(["plugin", "add", pluginId, "--json"]);
            await verifyInstall(selection, installed.version, previousHash);
          } finally {
            await rename(source, rollback);
          }
        }
      } finally {
        if (movedSource) await rename(previous, source);
      }
    } catch (rollbackError) {
      preserveBackup = true;
      throw new Error(
        "Refresh failed (" +
          error.message +
          "). Recovery also failed (" +
          rollbackError.message +
          "). Recovery files were kept at " +
          lock +
          ".",
      );
    }
    throw error;
  } finally {
    if (!preserveBackup) await rm(lock, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  assert(
    args.length === 0 || (args.length === 1 && args[0] === "--dry-run"),
    "Usage: mise run plugin:refresh -- [--dry-run]",
  );
  const temporary = await mkdtemp(join(tmpdir(), "daggler-refresh-build-"));
  try {
    const pack = fileURLToPath(new URL("./pack-plugin.mjs", import.meta.url));
    const smoke = fileURLToPath(new URL("./smoke-plugin.mjs", import.meta.url));
    const path = join(temporary, "daggler");
    execFileSync(process.execPath, [pack, temporary], { stdio: "inherit" });
    execFileSync(process.execPath, [smoke, path], { stdio: "inherit" });
    await refreshLocalPlugin({
      packagePath: path,
      codex: codexIn(temporary),
      codexHome: process.env.CODEX_HOME || join(homedir(), ".codex"),
      dryRun: args.length > 0,
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main)
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
