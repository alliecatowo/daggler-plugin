# Hosting Evaluation: Render vs. Cloudflare (Issue #101)

> **Status: HOLD.** This document records a technical evaluation of moving `apps/mcp-server` from Render to Cloudflare. No migration work is authorized on this branch; keep the production Render deployment unchanged until explicitly approved.

## Current Production Footprint (Render)

- Fixed cost: ~$8/month for a single instance with a persistent disk backing local SQLite files.
- Single-instance architecture matches `node:sqlite` (`DatabaseSync` with WAL mode) and in-process background timers.
- Runs the Linux `actionlint` 1.7.12 binary downloaded and checksum-verified during build (`apps/mcp-server/scripts/install-hosted-actionlint.mjs`).

## Cloudflare Option & Trade-offs

Cloudflare Workers Paid ($5/month baseline) includes 10M requests/month, D1, SQLite-backed Durable Objects (with hibernation), $0 egress, global edge routing, and zero-downtime deploys.

However, `apps/mcp-server` is currently tightly coupled to Node.js runtime primitives that do **not** drop directly into standard Cloudflare Workers:

| Blocker in `apps/mcp-server` | Current implementation                                                                                                 | Migration requirement on Cloudflare                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **SQLite stores (6 stores)** | `node:sqlite` `DatabaseSync` + WAL via shared `openDatabase()` (`auth`, `drafts`, `events`, `approvals`, `local` etc.) | Abstract behind async repository interfaces targeting D1 or DO SQLite     |
| **`actionlint` execution**   | `execFile("actionlint")` on Linux binary                                                                               | Compile to WASM, run in a Cloudflare Container, or call a sidecar service |
| **HTTP framework**           | Express 5 (`http.ts`)                                                                                                  | Replace or wrap with Web Standards `fetch` / Hono                         |
| **Event delivery queue**     | `setInterval` polling loop inside the server process                                                                   | Move to Cloudflare Queues or Durable Object alarms                        |
| **Webhook DNS pinning**      | `node:dns` IP pinning before outbound webhook delivery                                                                 | Rely on Workers egress controls or dedicated SSRF-safe fetch proxy        |

## Benefits Summary

| Dimension          | Render (current)                             | Cloudflare Workers / DO                                   |
| ------------------ | -------------------------------------------- | --------------------------------------------------------- |
| **Baseline cost**  | ~$8/mo fixed (disk + single web service)     | $5/mo base + usage-based scaling ($0 egress)              |
| **Availability**   | Single region, disk-locked single instance   | Global edge, zero-downtime deploys, horizontal DO scaling |
| **Ops complexity** | Low — Node 24 matches local dev & stdio mode | Medium-High — storage/queue/`actionlint` re-architecture  |
| **Cold starts**    | Predictable warm process (or paid always-on) | Near-zero for Workers; Containers add startup latency     |

## Recommended Phased Path (If Unblocked Later)

1. **Stay on Render** while hosted user load and multi-host adoption (ChatGPT, Codex, Claude) stabilize.
2. **Introduce async storage interfaces** inside `apps/mcp-server` only when multi-instance scaling or cost justifies it.
3. **Evaluate `actionlint` portability** (Cloudflare Containers vs. WASM vs. keeping pure JS `@daggler/workflow` checks on the edge with an isolated lint worker).
4. **Revisit Issue #101** once billing/usage telemetry from the hosted tiers clarifies real request volume and webhook throughput.
