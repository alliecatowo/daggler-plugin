import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export function parseRemoteArgs(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      anonymous: { type: "boolean", default: false },
      events: { type: "boolean", default: false },
    },
  });
  assert.equal(positionals.length, 1, "Supply one HTTPS deployment origin.");
  const origin = new URL(positionals[0]);
  assert.equal(origin.protocol, "https:", "The deployment must use HTTPS.");
  assert.equal(
    origin.href,
    `${origin.origin}/`,
    "Supply an origin, without credentials, path, fragment, or query.",
  );
  assert.ok(
    !(values.anonymous && values.events),
    "Event verification requires OAuth.",
  );
  return { origin, anonymous: values.anonymous, events: values.events };
}

async function getJson(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok)
    throw new Error(`GET ${url} returned HTTP ${response.status}.`);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^application\/json\b/,
  );
  return response.json();
}

async function verifyOAuth(origin, endpoint, client, tools, options) {
  const metadataUrl = new URL(
    `/.well-known/oauth-protected-resource${endpoint.pathname}`,
    origin,
  );
  const resource = await getJson(metadataUrl);
  assert.equal(resource.resource, endpoint.href);
  assert.ok(
    resource.scopes_supported?.includes("ci:read"),
    "Protected resource must advertise ci:read",
  );
  assert.deepEqual(resource.authorization_servers, [origin.href]);

  const discovery = await getJson(
    new URL("/.well-known/oauth-authorization-server", origin),
  );
  assert.equal(
    discovery.issuer,
    origin.href,
    "Authorization issuer must match protected-resource metadata",
  );
  assert.equal(discovery.authorization_response_iss_parameter_supported, true);
  assert.ok(discovery.response_types_supported?.includes("code"));
  assert.ok(discovery.code_challenge_methods_supported?.includes("S256"));
  assert.ok(discovery.grant_types_supported?.includes("authorization_code"));
  assert.ok(discovery.grant_types_supported?.includes("refresh_token"));
  assert.ok(discovery.token_endpoint_auth_methods_supported?.includes("none"));
  assert.equal(
    discovery.authorization_endpoint,
    new URL("/authorize", origin).href,
  );
  assert.equal(discovery.token_endpoint, new URL("/token", origin).href);
  assert.equal(
    discovery.registration_endpoint,
    new URL("/register", origin).href,
  );

  const protectedTool = tools.find(({ name }) => name === "list_repositories");
  assert.ok(protectedTool, "The GitHub repository tool is missing");
  assert.ok(
    protectedTool._meta?.securitySchemes?.some(
      ({ type, scopes }) => type === "oauth2" && scopes?.includes("ci:read"),
    ),
    "The GitHub repository tool must advertise its OAuth scope",
  );
  const result = await client.callTool(
    { name: protectedTool.name, arguments: {} },
    undefined,
    options,
  );
  assert.equal(
    result.isError,
    true,
    "An unauthenticated GitHub repository read must be rejected",
  );
  assert.equal(
    result.structuredContent,
    undefined,
    "The auth challenge must contain no repository data",
  );
  const challenges = result._meta?.["mcp/www_authenticate"];
  assert.ok(
    Array.isArray(challenges),
    "The tool did not return a host OAuth challenge",
  );
  assert.ok(
    challenges.some(
      (value) =>
        typeof value === "string" &&
        /^Bearer /i.test(value) &&
        value.includes(`resource_metadata="${metadataUrl.href}"`),
    ),
    "The tool challenge must reference the verified protected-resource metadata",
  );

  return {
    type: "mixed",
    authorizationUrl: discovery.authorization_endpoint,
    tokenUrl: discovery.token_endpoint,
    registrationUrl: discovery.registration_endpoint,
    authorizationServerBase: discovery.issuer,
    resource: resource.resource,
    defaultScopes: ["ci:read"],
    client: { mode: "dcr" },
  };
}

async function verifyEvents(endpoint) {
  const callEventMethod = (method) =>
    fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
    });
  const discovery = await callEventMethod("events/list");
  assert.equal(discovery.status, 200, "Event discovery must be public");
  const { result } = await discovery.json();
  const events = result?.events;
  assert.ok(
    Array.isArray(events),
    "Event discovery did not return an event list",
  );
  for (const name of [
    "ci.run.started",
    "ci.run.completed",
    "ci.job.completed",
  ]) {
    const event = events.find((candidate) => candidate.name === name);
    assert.ok(
      event?.delivery?.includes("webhook"),
      `Missing webhook event: ${name}`,
    );
  }
  const completed = events.find(({ name }) => name === "ci.run.completed");
  for (const filter of ["pullRequestNumber", "conclusion"]) {
    assert.ok(
      completed.inputSchema?.properties?.[filter],
      `Missing completed-run filter: ${filter}`,
    );
  }

  const metadataUrl = new URL(
    `/.well-known/oauth-protected-resource${endpoint.pathname}`,
    endpoint,
  );
  for (const method of ["events/subscribe", "events/unsubscribe"]) {
    const response = await callEventMethod(method);
    const challenge = response.headers.get("www-authenticate") ?? "";
    await response.body?.cancel();
    assert.equal(
      response.status,
      401,
      `${method} must challenge unauthenticated requests`,
    );
    assert.match(challenge, /^Bearer /i);
    assert.ok(challenge.includes(`resource_metadata="${metadataUrl.href}"`));
    assert.ok(challenge.includes('scope="ci:read"'));
  }
  console.log(
    "Verified CI event discovery, scoped completion filters, and subscription OAuth challenges.",
  );
}

export async function verifyRemotePlugin({ origin, anonymous, events }) {
  const health = await getJson(new URL("/healthz", origin));
  assert.equal(health.status, "ok", "Daggler health must be ok");
  const endpoint = new URL("/mcp", origin);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { redirect: "error" },
  });
  const client = new Client({ name: "daggler-remote-smoke", version: "0.1.0" });
  const options = { timeout: 60_000 };
  try {
    await client.connect(transport, options);
    const { tools } = await client.listTools({}, options);
    const workspace = tools.find(
      ({ name }) => name === "open_github_actions_workflow_home",
    );
    assert.ok(workspace, "The public workspace tool is missing");
    assert.equal(workspace.annotations?.readOnlyHint, true);
    assert.ok(!tools.some(({ name }) => name === "open_daggler_workspace"));
    if (!anonymous) {
      const edit = tools.find(({ name }) => name === "apply_workflow_edit");
      assert.equal(
        edit?.annotations?.destructiveHint,
        true,
        "Private draft edits must advertise destructiveHint: true",
      );
    }
    const uri = workspace._meta?.ui?.resourceUri;
    assert.equal(typeof uri, "string", "The workspace tool has no UI resource");

    const { resources } = await client.listResources({}, options);
    assert.ok(
      resources.some(({ uri: resource }) => uri === resource),
      "The workspace UI is not registered",
    );
    const { contents } = await client.readResource({ uri }, options);
    assert.equal(contents[0]?.mimeType, "text/html;profile=mcp-app");
    assert.match(contents[0]?.text, /<html[ >]/);

    const result = await client.callTool(
      { name: workspace.name, arguments: {} },
      undefined,
      options,
    );
    assert.equal(result.isError, undefined, "The workspace did not open");
    assert.deepEqual(result.structuredContent, { kind: "workspace-home" });

    const validation = await client.callTool(
      {
        name: "validate_workflow",
        arguments: {
          source:
            "name: Smoke\non: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ready\n",
        },
      },
      undefined,
      options,
    );
    assert.equal(validation.isError, undefined);
    assert.equal(validation.structuredContent?.evidence, "static");
    assert.equal(validation.structuredContent?.jobs?.[0]?.id, "check");

    console.log(
      `Verified the public workspace, static inspection, and MCP Apps resource at ${endpoint.href}`,
    );
    if (anonymous) {
      assert.ok(
        tools.every(
          (tool) =>
            !tool._meta?.securitySchemes?.some(({ type }) => type === "oauth2"),
        ),
        "This deployment advertises OAuth tools. Run the mixed-auth verification instead.",
      );
    }
    const auth = anonymous
      ? { type: "none" }
      : await verifyOAuth(origin, endpoint, client, tools, options);
    if (!anonymous)
      console.log(
        "Verified OAuth discovery, DCR and PKCE advertisement, and the protected-tool sign-in challenge.",
      );
    if (events) await verifyEvents(endpoint);
    return { endpoint: endpoint.href, auth };
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  await verifyRemotePlugin(parseRemoteArgs(process.argv.slice(2)));
}
