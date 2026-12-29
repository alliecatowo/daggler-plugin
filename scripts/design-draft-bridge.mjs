import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createMcpServer,
  WORKFLOW_RESOURCE_URI,
} from "../apps/mcp-server/dist/server.js";
import {
  registerDraftTools,
  WorkflowDraftStore,
} from "../apps/mcp-server/dist/drafts/index.js";
import {
  file,
  runOrigin,
  repositoryWorkflowOrigin,
  repositoryWorkflowSource,
} from "../docs/design/live/workflow-fixture.js";

const environmentTools = new Set([
  "get_workflow_environment",
  "lint_workflow_actionlint",
]);
const allowed = new Set([
  "create_run_workflow_draft",
  "create_repository_workflow_draft",
  "get_workflow_draft",
  "apply_workflow_edit",
  "preview_workflow_diff",
  "review_workflow_draft",
  "validate_workflow",
]);

// Each preview process owns an ephemeral database. Each tab has a separate fixture identity.
export function createDraftBridge() {
  const store = new WorkflowDraftStore(":memory:");
  async function withClient(owner, local, run) {
    const server = createMcpServer({ local });
    const client = new Client({
      name: "daggler-design-fixture",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const send = clientTransport.send.bind(clientTransport);
    clientTransport.send = (message) =>
      send(message, {
        authInfo: {
          token: "local-fixture",
          clientId: "daggler-preview",
          scopes: ["ci:read"],
        },
      });
    if (owner)
      registerDraftTools(server, {
        store,
        authorize: async (auth) =>
          auth?.token === "local-fixture" ? owner : undefined,
        resourceMetadataUrl: "http://127.0.0.1/fixture",
        workflowResourceUri: WORKFLOW_RESOURCE_URI,
        githubRepositorySource: async (_auth, origin) => {
          if (
            origin.owner !== repositoryWorkflowOrigin.owner ||
            origin.repo !== repositoryWorkflowOrigin.repo ||
            origin.workflowId !== repositoryWorkflowOrigin.workflowId ||
            origin.ref !== repositoryWorkflowOrigin.ref
          )
            throw new Error(
              "No fixture matches this selected repository workflow.",
            );
          return {
            fileOrigin: repositoryWorkflowOrigin,
            source: repositoryWorkflowSource,
          };
        },
        githubRunSource: async (_auth, origin) => {
          if (
            origin.owner !== runOrigin.owner ||
            origin.repo !== runOrigin.repo ||
            origin.runId !== runOrigin.runId ||
            origin.attempt !== runOrigin.attempt
          )
            throw new Error("No fixture matches this run attempt.");
          return { ...file, origin: runOrigin };
        },
      });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      return await run(client);
    } finally {
      await client.close();
      await server.close();
    }
  }
  return {
    async readLocalWidget() {
      const result = await withClient(undefined, true, (client) =>
        client.readResource({ uri: WORKFLOW_RESOURCE_URI }),
      );
      const text = result.contents[0]?.text;
      if (typeof text !== "string")
        throw new Error("Expected the workflow widget HTML.");
      return text;
    },
    async handle(req, res, local) {
      const owner = req.headers["x-daggler-fixture"];
      const origin = req.headers.origin;
      const host = req.headers.host;
      const localPort = req.socket.localPort;
      const allowedHosts =
        localPort !== undefined
          ? new Set([`127.0.0.1:${localPort}`, `[::1]:${localPort}`])
          : new Set();
      const contentType = req.headers["content-type"] ?? "";
      const isJson = /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        contentType,
      );
      if (
        req.method !== "POST" ||
        typeof owner !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          owner,
        ) ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
          req.socket.remoteAddress,
        ) ||
        typeof host !== "string" ||
        !allowedHosts.has(host) ||
        origin !== "http://" + host ||
        !isJson
      ) {
        res.writeHead(403).end();
        return;
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 512 * 1024) {
          res.writeHead(413, { connection: "close" }).end();
          req.destroy();
          return;
        }
        chunks.push(chunk);
      }
      let params;
      try {
        params = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (
        !params ||
        typeof params !== "object" ||
        (!allowed.has(params.name) &&
          !(local && environmentTools.has(params.name)))
      ) {
        res.writeHead(404).end();
        return;
      }
      const safeArgs =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? params.arguments
          : {};
      try {
        const result = await withClient(owner, local, (client) =>
          client.callTool({ name: params.name, arguments: safeArgs }),
        );
        res
          .writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          })
          .end(JSON.stringify(result));
      } catch {
        res
          .writeHead(500, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(JSON.stringify({ error: "Internal error" }));
      }
    },
    close: () => store.close(),
  };
}
