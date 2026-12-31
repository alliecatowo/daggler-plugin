# Daggler Master Audit Inventory & Execution Tracker

Audited from synced `main` at commit `29fa8e2ab91ce7daac8eaa527deea49f529831a9` (December 29, 2026) on local branch `codex/deep-audit-and-claude-extension`.

> **Tracking rules:** Local implementation items are checked off (`[x]`) with exact verification and commit SHAs. Live installed-host QA checks (`ChatGPT Work`, `Codex Desktop`, `Dot`, `Claude Desktop`, `Claude Code`) remain explicitly marked **BLOCKED (requires live host/auth)** until verified on those real hosts. Cloudflare migration evaluation (Issue #101) remains **HOLD** until marketplace verification completes. No pushes, PR mutations, deployments, or live GitHub Actions writes are performed from this branch.

---

## Status Summary

| Track                            | Scope                                                                                                                                                               | Items                        | Status                     | Commit(s)                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------- | ------------------------------- |
| **CI / Review Harness**          | Sync `main`, PR #68 hardening, publisher security fixes & tests                                                                                                     | `CI-01..06`                  | Done (local)               | `5b4efc8`                       |
| **Contracts & Workflow Engine**  | `packages/ci-contracts`, `packages/workflow`, POL010, AGENT001–003, Pwn Request, `edits.ts`, `simulation.ts`                                                        | `WFL-01..24`                 | Done (local)               | `b291f6c`, `8470e95`            |
| **MCP Server & Local Security**  | `apps/mcp-server` auth, OAuth, events, publish, run-actions, GitHub, local, PR #110 live buffer, Claude mode                                                        | `SRV-01..32`                 | Done (local)               | `35e8818`                       |
| **OpenAI / ChatGPT UI & CSS**    | `apps/chatgpt-ui` bugs, races, A11y, CSS consolidation, `@lezer/highlight` renderer, live buffer sync                                                               | `UI-01..14`, `CSS-01..10`    | Done (local)               | `0d49ba4`, `8470e95`            |
| **Claude Rich MCP UI Extension** | `apps/claude-ui` (pure `@modelcontextprotocol/ext-apps`, zero `@openai/*`), `.mcpb` bundle, Claude Code plugin, tests, Round 2 MCP protocol parity & full workspace | `CLAUDE-01..08`, `R2-CLAUDE` | Done (local)               | `479fcef`, `51e6e90`, `81944b4` |
| **Scripts & Harness Hardening**  | `scripts/lib/design-harness.mjs`, security fixes across scripts, unit tests, `engines.node`, Round 2 hardening & graph evidence unit tests                          | `SCR-01..07`, `R2-SCR`       | Done (local)               | `a7dad39`, `c4bda19`, `d2e6a30` |
| **Round 2 Cleanup & Hygiene**    | Removed dead `pairing` const, 10 dead CSS classes, dead `parseWorkflowDocument`, 15 unused intra-file exports; extracted `workflow-graph-evidence.test.ts`          | `R2-CLEAN`                   | Done (local)               | `c4bda19`, `d2e6a30`            |
| **Published Launch & Site Docs** | Published-status `README.md`, `docs/hosting-evaluation.md` (`#101` HOLD), `docs/pricing-plan.md`, sibling site `/Users/allie/Develop/daggler` (`3e15cb6`)           | `SITE-01..04`                | Done (local, no push)      | docs commit + `3e15cb6`         |
| **Static Re-Audit & Full CI**    | Zero `TODO`/`FIXME`/explicit `any`/`dangerouslySetInnerHTML`/`hljs`, zero OpenAI refs in Claude, zero dead CSS/unused exports, full `mise run ci`                   | `AUDIT-01..03`               | Done (local)               | `d2e6a30` + final CI run (pass) |
| **External / Live Host Gates**   | Issues `#1, #7, #8, #9, #10, #34, #36, #39–#45, #57, #61, #74, #101`                                                                                                | `HOST-01..10`                | Tracked (live host / hold) | —                               |

---

## Latest Verification Snapshot

Command: `mise run format:check && mise run ci` — **exit code 0 (48.36s)** on branch `codex/deep-audit-and-claude-extension` at `d2e6a30` (with updated `README.md`, `docs/hosting-evaluation.md`, and `docs/pricing-plan.md` verified clean by Prettier).

- `mise run format:check`: **PASS**
- `mise run build`: **PASS** (`packages/workflow`, `apps/chatgpt-ui` `1,934.12 kB`, `apps/claude-ui` `1,422.37 kB` / gzip `423.12 kB`, `apps/mcp-server`)
- `mise run typecheck`: **PASS** (0 errors across all 4 packages)
- `mise run test`: **PASS — 186/186 tests**
  - `@daggler/workflow`: **85/85**
  - `@daggler/mcp-server`: **78/78**
  - `@daggler/chatgpt-ui`: **2/2** (`test/workflow-graph-evidence.test.ts`, extracted from `scripts/verify-graph-authoring.mjs`)
  - `scripts/*.test.mjs`: **21/21** (`publish-claude-review`, `design-draft-bridge`, `refresh-local-plugin`, `verify-remote-plugin`)
- `mise run plugin:smoke`: **PASS** (packaged OpenAI stdio plugin + `dist/daggler.zip`)
- `mise run claude:smoke`: **PASS** (manifest v0.3, `dist/daggler-claude.mcpb`, stdio MCP Apps server, `ui://daggler/claude/workflow.html`, `text/html;profile=mcp-app`, `validate_workflow`, `sync_open_workflow`, zero OpenAI/ChatGPT references)
- `mise run browser:smoke`: **PASS** (`smoke-reviewer.mjs` with pageerror/console checks & independent cleanup + full `smoke-widget.mjs` against simulated host in Chromium)
- `mise run claude:browser-smoke`: **PASS** (`smoke-claude-widget.mjs` end-to-end against pure standard MCP Apps simulated host in Chromium: authoring, outline, live `actionlint`, typed fields w/ secret guard, local save & `act` runner, draft review, run approval, Back history, Ask Claude, dark/light themes, zero `window.openai`, zero console/page errors)
- `mise run design:smoke`: **PASS** (all 8 scripts migrated onto `scripts/lib/design-harness.mjs`: `smoke-design`, `verify-graph-authoring`, `verify-workflow-fields`, `verify-component-library`, `verify-linked-draft`, `verify-repository-workspace`, `verify-file-actionlint`, `verify-run-monitor`)

Sibling site verification (`/Users/allie/Develop/daggler`, branch `codex/published-site-claude-pricing`, commit `3e15cb6`):

- Fast-forwarded `main` (`937df8c` → `027f620`) and updated `docs/public/plugin/index.html`, `docs/public/plugin/site.css`, `docs/.vitepress/config.ts`, and `docs/.vitepress/theme/DagHome.vue` (legal pages `privacy.html`, `terms.html`, `support.html` untouched).
- VitePress build (`pnpm install --frozen-lockfile && pnpm build` in `docs/`): **PASS (2.03s)**.
- Headless Chromium check serving `docs/.vitepress/dist`: **PASS** at `1280×900` and `390×844` (0 errors, 0 horizontal overflow, 0 local 404s, published copy verified, 3 install cards + 4 pricing cards rendered, walkthrough tabs working, home page links verified).

Static cleanliness scan:

- `TODO`/`FIXME`/`HACK`/`XXX`: **0**
- Explicit `: any` / `as any`: **0**
- `dangerouslySetInnerHTML`: **0**
- `highlight.js` / `hljs` remnants: **0**
- `@openai/*`, `window.openai`, `openai/*` (excluding `@daggler/workflow`'s `AGENT001–003` rule reference to `openai/codex-action`), `ChatGPT` in Claude surfaces: **0**
- Dead CSS classes in `apps/chatgpt-ui/src/{styles,investigation,workflow-checks}.css` (excluding runtime React Flow, Lezer, and CodeMirror classes): **0**
- Unused exports among previously flagged 17 symbols: **0** (`ClaudeAppView` remains exported and imported by `use-claude-app.ts`; `parseWorkflowDocument` removed; 15 intra-file exports made private)
- Runtime circular imports: **0** (remaining 3 static cycles are type-only `import type` references)

> **Evidence boundary:** All checks above ran locally against fixtures and simulated Chromium hosts. No live `ChatGPT Work`, `Codex Desktop`, `Dot`, `Claude Desktop`, or `Claude Code` host session was exercised, and no `git push`, PR/issue edits, deployments, or live GitHub Actions writes were performed in either repository.

---

## Phase 1 · Sync, CI & Review Harness (`5b4efc8`)

- [x] `CI-01` **Sync `main`** — Stashed old accidental `.github/workflows/ci.yml` typo (`pre-sync-ci-yml-typo`), fetched `origin`, fast-forwarded `main` from `fc1e9ba` → `29fa8e2`, branched `codex/deep-audit-and-claude-extension`.
- [x] `CI-02` **[CRITICAL] PR #68 workflow trust isolation** (`.github/workflows/claude-review.yml`).
- [x] `CI-03` **[CRITICAL] `publish-claude-review.mjs` fork/base/repo/env hardening**.
- [x] `CI-04` **[MEDIUM] `publish-claude-review.mjs` finding path, fallback body, pagination & response cleanup**.
- [x] `CI-05` **[MEDIUM] `scripts/publish-claude-review.test.mjs` (13/13) & `mise.toml` wiring**.
- [x] `CI-06` **PR #68 runbook (`docs/pull-request-review.md`) & `AGENTS.md` links**.

---

## Phase 2 · `packages/ci-contracts` & `packages/workflow` (`b291f6c`, `8470e95`)

- [x] `WFL-01..03` `packages/ci-contracts` URL validation, SHA/ref tightening (kept transform-free for Zod v4 JSON Schema), dead exports cleanup.
- [x] `WFL-04..05` Extracted `constants.ts`, `yaml-parse.ts`, `inspect.ts`; pure `index.ts` barrel; prototype-pollution and identifier guards; `uses?: string | null` on `WorkflowJob`.
- [x] `WFL-06..15` `POL001–POL010`, `AGENT001–AGENT003`, Pwn Request (`SEC_PR_TARGET_CHECKOUT`), `SEC_SELF_HOSTED_UNTRUSTED`, `SEC_WORKFLOW_MODIFICATION`, recursive `parallel:` steps, `ACT004`/`ACT005`, `docker://`, non-string key coercion, strict registry password secret check; updated `docs/design/security-parity.md`.
- [x] `WFL-16..24` Circular alias guards, flow multiline `encode()`, `edits.ts` refactors & edge cases, `simulation.ts` `tags-ignore`/`failure()`/`cancelled()`/multi-block `${{ }}`, `dependencyStages` guards, `inspect.ts` & catalog/templates/authoring/triggers/outline hardening, dead export cleanup, `test/audit-regressions.test.ts` (**85/85 passing**).

---

## Phase 3 · `apps/mcp-server` Deep Security, Bug, PR #110 & Dual-Platform Pass (`35e8818`)

- [x] `SRV-01` Shared `db.ts`, `crypto.ts`, `auth/challenges.ts` (`openDatabase`, `safeRollback`, `sealJson`/`unsealJson`, `canonicalJson`, `workflowSourceSchema`, unified RFC 6750 challenges).
- [x] `SRV-02..18` Hardened `run-actions/*`, `events/*` (30s claim lease, `reschedule()`, DNS/IP pinning, `readBody: false`), `auth/*` (cookie/PKCE before `store.take`, RFC 6749 §10.5 replay detection, `scrypt`), `http.ts` & `reviewer.ts` (rate limits, LRU, CSP/HSTS, `/claude/mcp` & `GET /claude`), `approvals/store.ts`, `publish/*`.
- [x] `SRV-19..27` Hardened `local/*` (reject YAML 1.1 `<<`/aliases/`%YAML 1.1`/duplicate keys, `process.ts` settle/abort/stop, `DOCKER_HOST` probing, streaming archive cap, `files.ts`/`workflow-file.ts`/`catalog.ts`/`model-edits.ts`), ported PR #110 `local/open-workflow-buffer.ts` + test, `actionlint.ts`, `drafts/*`.
- [x] `SRV-28..32` Hardened `github/*` (installations pagination, `resolveEventScope`, log VT/PEM/ReDoS/tail fixes, webhook deadline), `native/*`, `workflow-builder.ts`, `server.ts` (`platform: "openai" | "claude"`, safe HTML `<meta>` escaping), `claude-stdio.ts`, `claude-server.test.ts` (**78/78 passing**).

---

## Phase 4 · `apps/chatgpt-ui` Deep Fixes, Safe Highlighting & CSS (`0d49ba4`, `8470e95`)

- [x] `UI-01` Added `github-url.ts`, `error-boundary.tsx`, and safe `@lezer/highlight` `yaml-highlight.tsx` (removed `highlight.js` and `dangerouslySetInnerHTML`; handles single-wrapper & zero-width EOF `.source-anchor` spans).
- [x] `UI-02` **PR #109 `WorkflowBlocks` disposition** — Placed in `apps/claude-ui/src/workflow-blocks.tsx` rather than `apps/chatgpt-ui`, because `scripts/smoke-widget.mjs:869` explicitly asserts no `Blocks` tab exists in the OpenAI widget.
- [x] `UI-03..14` Fixed `run-approval.tsx`, `publish-approval.tsx`, `local-run.tsx`, `workflow-fields.tsx` (focus hoist, local `scalarText` draft, widened search scope when query has no match in current scope), `workflow-yaml-editor.tsx`, `workflow-source-anchor.ts`, `workflow-yaml-workspace.tsx`, `workflow-scalar-fields.tsx`, decomposed `use-workflow-host.ts` (`host/tool-view-parser.ts`, `host/use-document-polling.ts`, PR #110 `sync_open_workflow`, safe `interruptedRead` peek), `github-read-recovery.ts`, `host-workflow-file.ts`, `use-snapshot-run.ts` (`!headSha` guard), `composer-layout.tsx`, `workflow-checks.tsx` (kept `aria-label="Lint"` + `aria-description`), `workflow-viewer.tsx` (extracted `workspace/draft-review-panel.tsx`, `workspace/external-file-conflict.tsx`, kept `role="alert"` on `.edit-feedback`), `workflow-graph.tsx`, `workflow-controls.tsx`, `workflow-authoring.tsx`, `github-viewer.tsx` (`Date.parse <=`), `run-monitor.tsx`, `publish-run-comparison.tsx`, `sandbox-controls.tsx`, `inline-card.tsx`, `chat-follow-up.tsx`, `log-reader.tsx`, `use-anchored-popover.ts`, `branch-picker.tsx`, `run-destinations.tsx`, `local-workspace-selectors.tsx` (kept `<details><summary>` with top-layer popover), `repository-workspace-selectors.tsx` (removed undeclared `pullRequestNumber` from `get_workflow_run`), `workspace-job-selectors.tsx`, `workspace-fixture-selectors.tsx`, `workflow-browser.tsx`, `atlas/run-row.tsx` (kept `aria-label="Inspect"` + `aria-description`), `atlas/job-node.tsx`, `workflow-diagnostics.tsx`, `workflow-diff.tsx`, `workflow-step-order.ts`.
- [x] `CSS-01..10` Replaced `.hljs-*` with `@lezer/highlight` `.tok-*` colors, fixed `.workspace-chat-feedback` positioning, fixed defeated `.graph` mobile media query, enlarged `.yaml-issue-rail button` hit target to `24px`, added token fallbacks & RTL logical properties in `workflow-diff.css`, wrapped `.field-binding`, added `@container` max-height on `.author-source pre`, preserved side-by-side `.yaml-workspace` at 390px per `smoke-widget.mjs`. Updated `.hljs-attr` → `.tok-propertyName` in `scripts/smoke-widget.mjs:2150`.

---

## Phase 5 · Claude Rich MCP UI Extension (`479fcef`, `51e6e90`)

- [x] `CLAUDE-01` Created `apps/claude-ui/` (`@daggler/claude-ui`, single-file HTML `1,378.60 kB` / gzip `410.86 kB`) on pure `@modelcontextprotocol/ext-apps` (`1.7.5`) + `@modelcontextprotocol/sdk` + React 19 + `@xyflow/react` + CodeMirror 6 + `@lezer/highlight`. Zero `@openai/*`, zero `window.openai`, zero `openai/*` protocol keys.
- [x] `CLAUDE-02` Claude-native primitives (`src/ui/primitives.tsx`) & standard MCP Apps host CSS variable theme with warm Claude light/dark fallbacks; removed unused `Dialog` primitive/CSS (`51e6e90`).
- [x] `CLAUDE-03` Pure MCP Apps host bridge (`src/use-claude-app.ts`): `useApp`, `useHostStyles`, `useDocumentTheme`, standalone browser fallback, `sync_open_workflow` (`editorId`, `revision`, `source`, `_meta.replacement`), draft polling, `sessionStorage` read recovery.
- [x] `CLAUDE-04` Full interactive workspace: Graph, Blocks, YAML editor (diagnostics, POL001–010, AGENT001–003, repairs, selection context via `ui/update-model-context`), Fields, Simulate, Diff, Draft review, GitHub views/approvals, Local `act` runner, Ask Claude (`ui/message`).
- [x] `CLAUDE-05` Updated `apps/mcp-server/src/claude-stdio.ts` (`resolveClaudeUiFile()` checks `DAGGLER_CLAUDE_UI_FILE`, bundled `../ui/index.html`, then `apps/claude-ui/dist/index.html`).
- [x] `CLAUDE-06` Added `claude/manifest.json` (`.mcpb` v0.3), `.claude-plugin/plugin.json`, `.claude-plugin/mcp.json`, `skills/claude-setup/SKILL.md`, and `scripts/pack-claude-extension.mjs` → `dist/daggler-claude.mcpb`.
- [x] `CLAUDE-07` Added `scripts/smoke-claude-extension.mjs` and `scripts/smoke-claude-widget.mjs`, wired into `mise.toml` (`dev:claude-ui`, `claude:pack`, `claude:smoke` in `check`, `claude:browser-smoke` in `ci`).
- [x] `CLAUDE-08` Added `docs/claude-extension.md` and Claude section in `README.md`.

---

## Phase 6 · `scripts/*` Hardening, Unified Harness & Unit Tests (`a7dad39`)

- [x] `SCR-01` Created `scripts/lib/design-harness.mjs` (independent cleanup, `closeAllConnections()`, `pageerror` tracking) and migrated all 8 design scripts.
- [x] `SCR-02` Hardened `scripts/design-draft-bridge.mjs` (bound-port `Host` DNS-rebinding check, `413` `Connection: close` + `req.destroy()`, sanitized `callTool`, JSON `500`) and `scripts/preview-design.mjs` (bound-port `Host`, `GET`/`HEAD` guard, `realpath()` symlink check, `charset=utf-8`, `nosniff`, CSP `frame-ancestors 'self'`, port validation, signal shutdown).
- [x] `SCR-03` Hardened `scripts/refresh-local-plugin.mjs` (`command === "node"` & `skills === "./skills/"` checks, symlink rejection in `fingerprint()`, fixed `preserveEnvironment` precedence + `structuredClone`, exported testable helpers).
- [x] `SCR-04` Hardened `scripts/register-github-app.mjs` (pre-`mkdir` containment using `sep`, strict `parseArgs`, `pull_requests: "read"` disclosure, `timingSafeEqual` cookie check, full `escapeHtml`, `localOrigin` & `new URL` guards, `closeAllConnections()` + exit 1 on timeout/signal).
- [x] `SCR-05` Updated root `package.json` `engines.node` to `>=24.2 <25`; hardened `scripts/validate-workflow.mjs` UTF-8 byte-length limit (updated `packages/workflow/test/validate-cli.test.ts`).
- [x] `SCR-06` Migrated `verify-component-library.mjs`, `verify-file-actionlint.mjs`, `verify-graph-authoring.mjs`, `verify-linked-draft.mjs`, `verify-repository-workspace.mjs`, `verify-run-monitor.mjs`, `verify-workflow-fields.mjs`, and `smoke-design.mjs` onto `scripts/lib/design-harness.mjs`.
- [x] `SCR-07` Added `scripts/design-draft-bridge.test.mjs`, `scripts/refresh-local-plugin.test.mjs`, and `scripts/verify-remote-plugin.test.mjs`, wired into `mise.toml` `tasks.test` (**21/21 passing**).

---

## Round 2 · Claude Parity, Cleanup, Hardening & Published Launch (`81944b4`, `c4bda19`, `d2e6a30`, `3e15cb6`)

- [x] `R2-CLAUDE` (`81944b4`) Fixed MCP tool protocol parity in `apps/claude-ui` (`_meta.source`/`_meta.workflowDocument`, `approvalToken`, `get_workflow_draft`, `sync_open_workflow` replacement handling) and shipped full authoring, YAML outline, live `actionlint`, local checkout/runner, and GitHub views. Reordered `scripts/smoke-claude-widget.mjs` to verify `Save file` before job removal and select `container.credentials`.
- [x] `R2-CLEAN` (`c4bda19`) Removed unused `const pairing` in `apps/mcp-server/src/local/tools.ts`, removed 10 dead CSS classes across `apps/chatgpt-ui/src/{styles,investigation,workflow-checks}.css` (preserving React Flow, Lezer, and CodeMirror classes), removed dead `parseWorkflowDocument` (+ unused `LineCounter` import) in `packages/workflow/src/yaml-parse.ts`, and removed `export` from 15 intra-file declarations (kept `ClaudeAppView` exported).
- [x] `R2-SCR` (`c4bda19`, `d2e6a30`) Hardened `scripts/verify-github-account.mjs` (ephemeral port, `timingSafeEqual` state, URL/owner/repo validation, `SIGINT`/`SIGTERM`, `closeAllConnections()`), `scripts/smoke-reviewer.mjs` (`pageerror`/console error checks, independent cleanup), and `apps/mcp-server/scripts/install-hosted-actionlint.mjs` (HTTPS final URL check, `--no-same-owner`, `lstat().isFile()`, `chmod 0o755`). Extracted `apps/chatgpt-ui/test/workflow-graph-evidence.test.ts` (wired into `mise run test`) and kept `file` fixture import in `scripts/verify-graph-authoring.mjs`.
- [x] `SITE-01` Updated `README.md` for published ChatGPT Plugin Directory status, native Claude MCP Apps setup, pricing preview link, and links to `docs/claude-extension.md`, `docs/hosting-evaluation.md`, and `docs/pricing-plan.md`.
- [x] `SITE-02` Added `docs/hosting-evaluation.md` documenting Render vs. Cloudflare Workers trade-offs (Issue `#101` remains **HOLD**).
- [x] `SITE-03` Added `docs/pricing-plan.md` capturing the planned 4-tier "Coming Soon" hosted pricing model aligned with PolyForm Small Business 1.0.0.
- [x] `SITE-04` Updated sibling site repo `/Users/allie/Develop/daggler` at commit `3e15cb6` on `codex/published-site-claude-pricing` (VitePress nav/CTA links, published plugin page, Claude & Codex install cards, Coming Soon pricing cards; legal pages untouched; built and verified in headless Chromium at 1280×900 and 390×844).

---

## External Issues & Preserved Draft PRs (Project Management Cross-Reference)

### Preserved Open Draft PRs on GitHub

| PR     | Branch                           | Disposition in This Branch                                                                        |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `#68`  | `codex/daggler-review-harness`   | **Ported + hardened** (`5b4efc8`)                                                                 |
| `#105` | `codex/skye-pr-35`               | On `main`; `github-read-recovery.ts` hardened (`0d49ba4`)                                         |
| `#106` | `feat/native-cards`              | Superseded on `main`; audited & fixed (`0d49ba4`)                                                 |
| `#107` | `feat/native-settings`           | On `main`; audited & fixed (`35e8818`)                                                            |
| `#108` | `feat/native-mentions`           | On `main`; audited & fixed (`35e8818`)                                                            |
| `#109` | `qa/release-workspace`           | `WorkflowBlocks` shipped in `apps/claude-ui` (`479fcef`); safe `@lezer/highlight` in both UIs     |
| `#110` | `codex/daggler-live-chat-buffer` | `open-workflow-buffer.ts` + test (`35e8818`) + undoable `chatEditRevision` (`0d49ba4`, `479fcef`) |

### Open GitHub Issues Requiring External Host / Authorization

| Issue  | Title                                                                      | Status                                                                                                                                |
| ------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `#1`   | Skye handoff for native workspace and host QA                              | **BLOCKED (live host QA)** — local code/fixtures verified (`mise run ci`); awaiting live host readback                                |
| `#7`   | Verify native onboarding and recover GitHub repository access              | **BLOCKED (live host QA)** — local code fixed; awaiting clean-install Work/Codex run                                                  |
| `#8`   | Extend workflow authoring and patch review                                 | **In review (local)** — authoring/review fixes landed; live host check open                                                           |
| `#9`   | Publish an approved workflow draft and compare the resulting GitHub run    | **BLOCKED (live sandbox write)** — local fixes landed; live sandbox PR/commit requires auth                                           |
| `#10`  | Daggler release tracker · P0 acceptance and P1 follow-through              | **BLOCKED (live host QA)** — umbrella release gate                                                                                    |
| `#34`  | Qualify Validate, Simulate and Run against the same workflow revision      | **In review (local)** — simulation/validation fixes landed; live host check open                                                      |
| `#36`  | P0 · Get from a Codex workflow file to live diagnostics and a reviewed fix | **BLOCKED (live Codex desktop)** — local file/buffer/lint fixes landed                                                                |
| `#39`  | Ship the atlas component library in the expanded workspace                 | **In review (local)** — CSS/A11y/primitive fixes landed; live host check open                                                         |
| `#40`  | Browse workflows and PR-scoped runs from the thread's repository context   | **In review (local)** — picker/filter/pagination fixes landed; live host check open                                                   |
| `#41`  | Bring typed field blocks and YAML fragments to real workflow revisions     | **In review (local)** — `WorkflowFields`/`field-values.ts` fixes landed                                                               |
| `#42`  | Qualify semantic and security rule parity with the original Daggler        | **Done locally (`b291f6c`)** — POL001–POL010, AGENT001–AGENT003, Pwn Request implemented                                              |
| `#43`  | Finish attempt-bound logs and inline check evidence across run states      | **In review (local)** — log reader/redaction/fallback fixes landed; live attempt QA open                                              |
| `#44`  | Qualify the optional local runner and execution evidence                   | **In review (local)** — YAML 1.1 `<<`, `runCommand`, `appendLog`, `DOCKER_HOST` fixes landed; live paired Codex QA open               |
| `#45`  | Prioritize remaining policy, inventory and team capabilities               | **Backlog** — scoped independently of core loop                                                                                       |
| `#57`  | Verify Daggler selection and unsaved lint in the native Codex composer     | **BLOCKED (live Codex desktop)** — simulated host verified; native retest open                                                        |
| `#61`  | Audit and repair all Daggler extension flows, starting with chat-to-draft  | **In review (local)** — audit fixes + PR #110 live buffer landed; live ChatGPT Work readback open                                     |
| `#74`  | Keep builder and Add job accessible around the floating Work chat          | **In review (local)** — `composer-layout.tsx` occlusion/DPR/hint fixes landed; live 1280×720 Work retest open                         |
| `#101` | Evaluate moving Daggler hosting from Render to Cloudflare                  | **HOLD** — tracking only; do not migrate before marketplace verification & go-ahead                                                   |
| —      | Live installed Claude Desktop (`.mcpb`) & Claude Code plugin QA            | **BLOCKED (live host QA)** — `.mcpb` & simulated MCP Apps host pass (`claude:smoke`, `claude:browser-smoke`); live install check open |
