# Hosted Pricing Model — Coming Soon

> **Status: Ideation / Preview.** Billing is **not** implemented or live. This document captures the planned hosted tier structure aligned with the [PolyForm Small Business License 1.0.0](../LICENSE) and the public preview at [alliecatowo.github.io/daggler/plugin/#pricing](https://alliecatowo.github.io/daggler/plugin/#pricing).

## Core Principle

**One account across ChatGPT, Codex, Claude Desktop, and Claude Code.** Users should not pay per host or maintain separate subscriptions for the same GitHub repositories and private workflow drafts.

Local-first tools—the CLI, local Codex plugin, native Claude `.mcpb` / Claude Code plugin, and standalone browser workbench—remain free for qualifying users under PolyForm Small Business 1.0.0 (<100 people and <$1M annual revenue, inflation-adjusted per the license text).

## Planned Tiers

| Tier                        | Target Price                 | Status        | Key Scope                                                                                                                                                                                                                       |
| --------------------------- | ---------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Free** (Local & Starter)  | `$0`                         | Available now | Local Codex plugin, Claude `.mcpb` / Claude Code plugin, CLI & standalone workbench; public static checks (`POL001–010`, `AGENT001–003`, `actionlint`); fixture demo; light personal GitHub run inspection on the hosted server |
| **Pro**                     | Target `$9–$15 / month`      | Coming soon   | Unlimited private repositories & live attempt logs across ChatGPT, Codex & Claude; persistent private workflow drafts & revision diffs; PR-scoped browsing & CI failure watch notifications                                     |
| **Team**                    | Target `$19–$29 / seat / mo` | Coming soon   | Shared organization workspace & centralized GitHub App management; shared draft reviews, revision history & approval audit trail; custom policy packs; higher CI watch/event throughput; priority support                       |
| **Enterprise & Commercial** | Custom                       | Coming soon   | PolyForm Small Business commercial license (100+ people or $1M+ revenue); dedicated deployment or self-hosted Docker & GitHub Enterprise Server; SSO / SAML, custom retention & audit exports; direct engineering support       |

## Unit Economics Notes

- Primary variable cost drivers on hosted Daggler are GitHub API quota management (per-installation tokens), outbound CI watch/event delivery, SQLite/storage growth for draft revisions, and compute for `actionlint`.
- Keeping local `act` execution on the user's machine avoids unbounded runner compute costs on the hosted tier.
- Target pricing and tier limits remain provisional until live usage telemetry and early-access feedback confirm actual margins.

## Pre-Billing Implementation Checklist

Before turning on paid plans:

1. Add account entitlement records & plan-gated quota enforcement inside `apps/mcp-server` (keeping public validation & fixture tools anonymous and unthrottled).
2. Integrate payment processor (e.g., Stripe Checkout + webhook verification + customer portal).
3. Add organization/workspace scoping to `drafts`, `events`, and `approvals` stores for Team tier.
4. Update `privacy.html` and `terms.html` on the plugin site with billing processor, refund/cancellation, and retention disclosures.
5. Publish final confirmed pricing on the plugin site and remove the `Coming soon` / target range labels.

For early access or commercial licensing inquiries, contact `me+daggler@allisons.dev`.
