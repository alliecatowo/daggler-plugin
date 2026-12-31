import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, open, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    "actions-write": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
const [deployment, credentialPath, appName = "Daggler CI"] = positionals;
const actionsWrite = values["actions-write"];
if (!deployment || values.help) {
  console.log(
    "Usage: node scripts/register-github-app.mjs <https-origin> [credentials-json] [app-name] [--actions-write]",
  );
  process.exit(values.help ? 0 : 1);
}
let origin;
try {
  origin = new URL(deployment);
} catch {
  throw new Error(
    "Supply a valid HTTPS origin for the deployed Daggler server.",
  );
}
if (
  origin.protocol !== "https:" ||
  origin.pathname !== "/" ||
  origin.search ||
  origin.hash ||
  origin.username ||
  origin.password
) {
  throw new Error("Supply the HTTPS origin for the deployed Daggler server.");
}

const configRoot = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
const requestedPath = resolve(
  credentialPath ?? join(configRoot, "daggler", "github-app.json"),
);
const repository = await realpath(
  fileURLToPath(new URL("..", import.meta.url)),
);
const preCheckRel = relative(repository, requestedPath);
if (
  !isAbsolute(preCheckRel) &&
  !preCheckRel.startsWith(`..${sep}`) &&
  preCheckRel !== ".."
) {
  throw new Error("Choose a credentials file outside the workspace.");
}
await mkdir(dirname(requestedPath), { recursive: true, mode: 0o700 });
const output = join(
  await realpath(dirname(requestedPath)),
  basename(requestedPath),
);
const pathFromRepo = relative(repository, output);
if (
  !isAbsolute(pathFromRepo) &&
  !pathFromRepo.startsWith(`..${sep}`) &&
  pathFromRepo !== ".."
) {
  throw new Error("Choose a credentials file outside the workspace.");
}

const file = await open(output, "wx", 0o600);
const state = randomBytes(24).toString("base64url");
const browserNonce = randomBytes(24).toString("base64url");
let committed = false;
let exchanging = false;
let localOrigin;

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (
    !localOrigin ||
    request.headers.host !== new URL(localOrigin).host ||
    request.method !== "GET"
  ) {
    response.writeHead(403).end("Forbidden.");
    return;
  }

  const url = new URL(request.url, localOrigin);
  if (url.pathname === "/") {
    response.setHeader(
      "Set-Cookie",
      `daggler_manifest=${browserNonce}; Path=/; HttpOnly; SameSite=Lax`,
    );
    const actionPermission = actionsWrite ? "write" : "read";
    const actionPermissionNote = actionsWrite
      ? "This requests Actions write so Daggler can offer separately approved reruns and manual runs. GitHub will ask the app owner to approve this permission."
      : "Actions is read only. To request separately approved reruns and manual runs, pass --actions-write and review GitHub’s permission prompt.";
    const manifest = {
      name: appName,
      url: origin.href,
      description: "Inspect GitHub Actions workflows and runs with Daggler.",
      hook_attributes: {
        url: new URL("/webhooks/github", origin).href,
        active: true,
      },
      redirect_url: new URL("/github-app-registered", localOrigin).href,
      callback_urls: [new URL("/oauth/github/callback", origin).href],
      public: false,
      request_oauth_on_install: false,
      // GitHub automatically sends installation and installation_repositories events.
      default_events: ["workflow_run", "workflow_job"],
      default_permissions: {
        actions: actionPermission,
        metadata: "read",
        contents: "read",
        checks: "read",
        pull_requests: "read",
      },
    };
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; form-action https://github.com; frame-ancestors 'none'; base-uri 'none'",
    });
    response.end(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Register Daggler on GitHub</title>
<h1>Register Daggler on GitHub</h1>
<p>GitHub will show a private app with Actions ${actionsWrite ? "write" : "read"} permission, plus read access to contents, metadata, checks, and pull requests. ${escapeHtml(actionPermissionNote)} Review the registration there and install the app only on repositories that should use these capabilities.</p>
<form action="https://github.com/settings/apps/new?state=${state}" method="post">
<textarea name="manifest" hidden>${escapeHtml(JSON.stringify(manifest))}</textarea>
<button type="submit">Review on GitHub</button>
</form></html>`);
    return;
  }

  if (url.pathname !== "/github-app-registered") {
    response.writeHead(404).end("Not found.");
    return;
  }
  const receivedState = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const expectedCookie = `daggler_manifest=${browserNonce}`;
  const cookies = (request.headers.cookie ?? "").split(/; */);
  const cookieMatched = cookies.some((entry) => {
    const a = Buffer.from(entry);
    const b = Buffer.from(expectedCookie);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (
    exchanging ||
    !receivedState ||
    !/^[A-Za-z0-9_-]{32}$/.test(receivedState) ||
    !timingSafeEqual(Buffer.from(receivedState), Buffer.from(state)) ||
    !cookieMatched ||
    !code ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(code)
  ) {
    response
      .writeHead(400)
      .end("The GitHub registration callback could not be verified.");
    return;
  }

  exchanging = true;
  try {
    const exchange = await fetch(
      `https://api.github.com/app-manifests/${code}/conversions`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "Daggler",
        },
      },
    );
    if (!exchange.ok)
      throw new Error(
        `GitHub refused the registration conversion (HTTP ${exchange.status}).`,
      );
    const { id, slug, client_id, client_secret, webhook_secret, pem } =
      await exchange.json();
    if (
      !Number.isSafeInteger(id) ||
      ![slug, client_id, client_secret, webhook_secret, pem].every(
        (value) => typeof value === "string" && value.length > 0,
      )
    ) {
      throw new Error("GitHub did not return the expected app credentials.");
    }

    await file.writeFile(
      JSON.stringify(
        {
          DAGGLER_GITHUB_APP_ID: id,
          DAGGLER_GITHUB_APP_SLUG: slug,
          DAGGLER_GITHUB_CLIENT_ID: client_id,
          DAGGLER_GITHUB_CLIENT_SECRET: client_secret,
          DAGGLER_GITHUB_WEBHOOK_SECRET: webhook_secret,
          DAGGLER_GITHUB_PRIVATE_KEY: pem,
        },
        null,
        2,
      ) + "\n",
    );
    await file.sync();
    committed = true;
    response
      .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
      .end(
        "GitHub App registered. The credentials were saved to a private local file. You can close this page.",
      );
    console.log(`GitHub App registered. Credentials saved to ${output}`);
    stop();
  } catch {
    response
      .writeHead(502)
      .end(
        "GitHub App credentials could not be saved. See the terminal for status.",
      );
    // Do not log exception messages from network or filesystem operations.
    console.error(
      "Registration conversion failed. Check GitHub Apps settings before creating another app.",
    );
    process.exitCode = 1;
    stop();
  }
});

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stop(exitCode) {
  if (exitCode !== undefined && !committed) process.exitCode = exitCode;
  clearTimeout(timeout);
  server.closeAllConnections?.();
  server.close();
}

const timeout = setTimeout(() => stop(1), 20 * 60_000);
process.once("SIGINT", () => stop(1));
process.once("SIGTERM", () => stop(1));
server.once("close", async () => {
  await file.close();
  if (!committed) await rm(output, { force: true });
});
server.listen(0, "127.0.0.1", () => {
  localOrigin = `http://127.0.0.1:${server.address().port}`;
  console.log(
    `Open ${localOrigin} in a browser signed in to the GitHub account that should own Daggler.`,
  );
});
