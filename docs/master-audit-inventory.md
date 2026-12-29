# Daggler Master Audit Inventory & Execution Tracker

Audited from synced `main` at commit `29fa8e2ab91ce7daac8eaa527deea49f529831a9` (December 29, 2026) on local branch `codex/deep-audit-and-claude-extension`.

> **Tracking rules:** Local implementation items are checked off (`[x]`) with exact verification as phases land. Live installed-host QA checks (`ChatGPT Work`, `Codex Desktop`, `Dot`, `Claude Desktop`) remain explicitly marked **BLOCKED (requires live host/auth)** until verified on those real hosts. Cloudflare migration evaluation (Issue #101) remains **HOLD** until marketplace verification completes. No pushes, PR mutations, deployments, or live GitHub Actions writes are performed from this branch.

---

## Status Summary

| Track                            | Scope                                                                                                                 | Items                     | Status                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------- |
| **CI / Review Harness**          | Sync `main`, PR #68 hardening, publisher security fixes & tests                                                       | `CI-01..06`               | Completed (Phase 1)        |
| **Contracts & Workflow Engine**  | `packages/ci-contracts`, `packages/workflow`, POL010, AGENT001–003, Pwn Request, `edits.ts`, `simulation.ts`          | `WFL-01..28`              | Pending (Phase 2)          |
| **MCP Server & Local Security**  | `apps/mcp-server` auth, OAuth, events, publish, run-actions, GitHub, local, PR #110 live buffer, Claude mode          | `SRV-01..36`              | Pending (Phase 3)          |
| **OpenAI / ChatGPT UI & CSS**    | `apps/chatgpt-ui` bugs, races, A11y, CSS consolidation, PR #109 `WorkflowBlocks`, dead code, refactors                | `UI-01..32`, `CSS-01..10` | Pending (Phase 4)          |
| **Claude Rich MCP UI Extension** | `apps/claude-ui` (pure `@modelcontextprotocol/ext-apps`, zero `@openai/*`), `.mcpb` bundle, Claude Code plugin, tests | `CLAUDE-01..09`           | Pending (Phase 5)          |
| **Scripts & Harness Hardening**  | `scripts/lib/design-harness.mjs`, security fixes across all scripts, unit tests                                       | `SCR-01..15`              | Pending (Phase 6)          |
| **External / Live Host Gates**   | Issues `#1, #7, #8, #9, #10, #34, #36, #39–#45, #57, #61, #74, #101`                                                  | `HOST-01..10`             | Tracked (live host / hold) |

---

## Phase 1 · Sync, CI & Review Harness (`CI-*`)

- [x] `CI-01` **Sync `main`** — Stashed old accidental `.github/workflows/ci.yml` typo (`pre-sync-ci-yml-typo`), fetched `origin`, fast-forwarded `main` from `fc1e9ba` → `29fa8e2`, branched `codex/deep-audit-and-claude-extension`. Baseline `mise run bootstrap && mise run check` passed.
- [x] `CI-02` **[CRITICAL] PR #68 workflow trust isolation** (`.github/workflows/claude-review.yml`) — Restricted `review` to same-repo PRs, `allow_fork_prs: "false"`, removed wildcard `allowed_non_write_users`/`allowed_bots`, pinned `ref: base.sha` in both jobs, blocked auto-review on `.github`, `mise.toml`, `mise.lock`, `scripts/publish-claude-review.*`, passed `BASE_SHA` to `publish`.
- [x] `CI-03` **[CRITICAL] `publish-claude-review.mjs` fork/base/repo/env hardening** — Ported PR #68 `isCurrentPull` + `publishReview` export + paginated same-head dedup + second `isCurrent` check; added `https:` `GITHUB_API_URL` check, `GITHUB_REPOSITORY` regex, `redirect: "error"`, `User-Agent: "Daggler"`, omitted `Content-Type` on `GET`.
- [x] `CI-04` **[MEDIUM] `publish-claude-review.mjs` finding path, fallback body, pagination & response cleanup** — Rejected leading `/`, `..`, backticks, backslashes, control chars in `path`; capped findings at 50 and fallback body under 65,000 chars; retained `(${side})` in 422 fallback; cancelled response bodies before retry/throw; capped pagination at 50 pages; guarded `url ?? "(no URL returned)"`; separated `JSON.parse(rawVerdict)` `try/catch`.
- [x] `CI-05` **[MEDIUM] `scripts/publish-claude-review.test.mjs` & `mise.toml`** — Ported PR #68's 10 tests + added tests for path traversal/backtick breakout, oversized fallback truncation, pagination cap, and insecure `GITHUB_API_URL` rejection; wired into `mise run test`.
- [x] `CI-06` **PR #68 runbook & `AGENTS.md` links** — Added `docs/pull-request-review.md` and linked both it and this master inventory from `AGENTS.md`.

---

## Phase 2 · `packages/ci-contracts` & `packages/workflow` (`WFL-*`)

- [ ] `WFL-01` **[HIGH] `ci-contracts` URL validation** (`packages/ci-contracts/src/index.ts:129,146,366,473,510`) — Replace bare `z.url()`/`z.string()` with `githubHttpsUrl` / `httpsUrl` (blocks `javascript:`, `data:`, `file:`).
- [ ] `WFL-02` **[MEDIUM] `ci-contracts` SHA normalization & schema tightening** — Canonical `gitCommitSha`, strict `githubOwner`, `repositoryWorkflowRef` control-char/`@` rejection, `runActionRefName` leading-dot/`.lock` checks, `publishTargetSchema` branch-match refine, `publicationComparisonTarget` `.strict()`, `dispatch.choices` key cap `<= 25`, `preferredLogErrorIndex` negative exit codes, reuse `repositoryWorkflowPath`.
- [ ] `WFL-03` **[LOW] `ci-contracts` dead exports cleanup** — Remove `export` from unused `githubOwner`, `githubRepository`, `liveStepSchema`, `liveJobSchema`, `liveLogSchema`.
- [ ] `WFL-04` **[MEDIUM] Break circular imports & unify YAML parser** (`packages/workflow/src/`) — Extract `constants.ts`, `yaml-parse.ts` (`MAX_WORKFLOW_SOURCE_LENGTH`, `maxAliasCount: 32`, `detectYamlCompatibilityIssues` for `%YAML 1.1`/aliases/`<<`/duplicate keys), and `inspect.ts` so `index.ts` is a pure barrel.
- [ ] `WFL-05` **[MEDIUM] Prototype pollution & identifier guards** — Add `isSafeIdentifier` blocking `__proto__`, `constructor`, `prototype` across `schema.ts`, `field-values.ts`, `edits.ts`, `inspect.ts`; enforce `<= 100` job ID length; add `uses?: string | null` / `reusable?: boolean` on `WorkflowJob`; cap `stepSchema.with` at 128 keys; avoid `Object.assign` on plain objects from YAML.
- [ ] `WFL-06` **[HIGH] `SEC_RUN_EVENT_TEXT` (POL008) bypasses** (`inspection-rules.ts:104-151,368-379`) — Scan all token indices (not just bare expr), support `[0]`/`.*` in `staticPath`, expand `untrustedText` (commits, pages, release, client_payload, check_run/suite, label, milestone, ref, bare `github.event`), inspect `actions/github-script` `with.script`.
- [ ] `WFL-07` **[HIGH] Non-string YAML mapping keys bypass POL004 & expressions** (`inspection-rules.ts:239-244,443-452`, `action-advisories.ts:138-142`) — Coerce scalar keys via `String(key)` instead of skipping non-string keys.
- [ ] `WFL-08` **[HIGH] `SEC_SECRET_UNTRUSTED_EVENT` (POL004) bypasses** (`inspection-rules.ts:153-202,246,283-300`) — Flag bare `secrets` (`toJSON(secrets)`) & dynamic `secrets[...]`; inspect `job.with/if/outputs/container/services/strategy/name`, `step.name/working-directory/parallel`; add `pull_request_review`, `pull_request_review_comment`, `gollum` to `privilegedEvents`.
- [ ] `WFL-09` **[HIGH] `expressionBodies()` drops `if:` containing `'${{'`** (`inspection-rules.ts:67-83`) — Handle bare condition expressions cleanly without scanning inside quotes; emit diagnostic on unclosed `${{`.
- [ ] `WFL-10` **[HIGH] `docker://`, whitespace `uses`, `./..` traversal & reusable-workflow validation** (`inspection-rules.ts:13-64`, `inspect.ts`) — Flag unpinned `docker://`, malformed/padded `uses`, `./` `..` traversal, and validate job-level reusable workflow `uses:` + illegal caller keys; fix subpath matching in `SEC_CLOUD_ENVIRONMENT`/`SEC_OIDC_UNRECOGNIZED`.
- [ ] `WFL-11` **[HIGH] `SEC_MUTABLE_REF` / `ACT005` / `action-advisories.ts`** — Remove `path[2] === "outputs"` gate on `ACT005`, report non-map `with:`, catch dot/space typos in `ACT004`, add `actions/checkout` metadata, support subpath/prerelease refs, check `setup-node` version for `package-manager-cache`, unify reviewed SHA pins.
- [ ] `WFL-12` **[HIGH] `SEC_PERMISSION_DEFAULT` (POL001) `permissions: null` bypass** — Require `"read-all"`, `"write-all"`, or `Map` to count as explicit.
- [ ] `WFL-13` **[HIGH] Implement missing security rules & update `docs/design/security-parity.md`** — `SEC_PR_TARGET_CHECKOUT` (Pwn Request), `SEC_SELF_HOSTED_UNTRUSTED`, `SEC_WORKFLOW_MODIFICATION` (POL010), `SEC_AGENT_UNTRUSTED_INPUT` (AGENT001), `SEC_AGENT_EXCESSIVE_PERMISSIONS` (AGENT002), `SEC_AGENT_OUTPUT_EXEC` (AGENT003).
- [ ] `WFL-14` **[HIGH] Inspect `parallel:` steps recursively & directive step exclusivity** (`inspect.ts`, `inspection-rules.ts`, `edits.ts:701-719`) — Recognize `wait`/`wait-all`/`cancel`/`parallel` step kinds, inspect nested `parallel` steps, enforce mutual exclusivity across all 6 directive keys.
- [ ] `WFL-15` **[HIGH] `field-values.ts` registry password secret check** (`field-values.ts:86-93,204-217`) — Strict anchored single-quote-only `isRegistrySecretReference` on `credentials.password` too; strict anchored `${{ ... }}` on workflow-call `secrets`.
- [ ] `WFL-16` **[HIGH] `edits.ts` circular alias crash** (`edits.ts:791-794,1574-1575`) — Wrap `doc.toJS` in `try/catch` + cycle-safe `deepEqual`.
- [ ] `WFL-17` **[HIGH] `edits.ts` flow-encoded multiline string breakage** (`edits.ts:214-223`) — Recursively detect newlines in `encode(value, true)`.
- [ ] `WFL-18` **[MEDIUM] `edits.ts` editing edge cases & refactor** — Extract `removeFlowCollectionItem`, `padEmptyScalar`, `nestField`; fix `containsJobReference` (expression-only + RegExp escape), quoted keys in `replaceYamlScalar`, multiline flow trailing comma, generalized null-map expansion + string shorthands, `workflow_dispatch` default `type: "string"`, `firstNewError` location identity, `job.remove` in `removalOnly`, `yaml.removeJobKey` valid-key guard, leading `_` repair schema, CRLF-safe `BLANK_WORKFLOW`, remove redundant `inspectWorkflow`, align `stepIndex` cap `9999`, bound `createWorkflowDiff`/`readWorkflowStep`.
- [ ] `WFL-19` **[HIGH] `simulation.ts` `tags-ignore` inverted logic & conflicting tags** (`simulation.ts:121-130`).
- [ ] `WFL-20` **[HIGH] `simulation.ts` `failure()`, `cancelled()`, `success() && ...`, case-insensitive booleans & multi-block `${{ }}`** (`simulation.ts:198-320`).
- [ ] `WFL-21` **[HIGH] `dependencyStages` & `createWorkflowSimulation` crash guards** (`dependency-stages.ts`, `simulation.ts:222-276`) — Guard missing endpoints, duplicate job IDs, `MAX_WORKFLOW_SOURCE_LENGTH`, YAML parse errors.
- [ ] `WFL-22` **[MEDIUM] `inspect.ts` static check gaps** — Validate `on:` keys, case-insensitive duplicate job/step IDs, `runs-on` `labels` with `group`, incremental step `byId` + reject `steps.*` in `job.if`, `strategy.matrix` for `hasMatrix`, remaining expression-capable fields, `JOB_ID`/`NEEDS_CYCLE` anchors/messages, skip `step.pinAction` with `run`+`uses`, duplicate `needs`, detailed YAML error codes.
- [ ] `WFL-23` **[MEDIUM] `field-catalog.ts`, `field-values.ts`, `templates.ts`, `authoring.ts`, `triggers.ts`, `yaml-outline.ts`** — Add `on.push.*` filters & array `runs-on.labels`; fix `jobTemplates[0]` empty `run: ""`; guard `readFieldValues` non-object root & `valueAtPath` array `"length"`; validate `multi`/`objects`/`cron`/`scalar`; omit empty `with: {}` & keep `blockQuote: false` in `authoring.ts`; harden `triggers.ts` (case-insensitive branch, `daggler/publish/` prefix, size cap); catch `RangeError` in `yaml-outline.ts`.
- [ ] `WFL-24` **[LOW] Dead exports cleanup in `packages/workflow`** — Remove unused `WorkflowStep`, `WorkflowEdge`, `workflowEditCommandSchema`, `WorkflowEditResult`, `TriggerDecision`, `FieldControl`.

---

## Phase 3 · `apps/mcp-server` Deep Security, Bug, PR #110 & Dual-Platform Pass (`SRV-*`)

- [ ] `SRV-01` **Shared `db.ts`, `crypto.ts`, `auth/challenges.ts`** — Single `openDatabase()` (`mkdir 0o700`, `timeout: 5000`, `busy_timeout`, `foreign_keys = ON`, `WAL`, `chmod 0o600`), `safeRollback`, `sealJson`/`unsealJson`, `sha256Hex`/`sha256Base64Url`, `safeEqualString`, `canonicalJson`, `workflowSourceSchema` (UTF-8 byte length), `parsePublicOrigin`, unified RFC 6750 challenge builder.
- [ ] `SRV-02` **[HIGH] `run-actions` connection binding (`githubRunGrant`)** (`run-actions/index.ts`, `auth/provider.ts`).
- [ ] `SRV-03` **[HIGH] `run-actions` mid-flight `reauthorize()` before GitHub mutation**.
- [ ] `SRV-04` **[HIGH] `run-actions` enforce `SandboxRunPolicy.rerun` on allowlisted repos**.
- [ ] `SRV-05` **[MEDIUM] `run-actions` full target comparison, qualified refs, `200` status consistency, `controlsForWorkflow` early return, `dispatch.ts` YAML defaults, `policy.ts` errors & repo ID consistency, `store.ts` index**.
- [ ] `SRV-06` **[HIGH] `events/store.ts` claim lease (30s) & post-failure exponential backoff `reschedule()`** (fixes retry storm & duplicate deliveries).
- [ ] `SRV-07` **[HIGH] Transient GitHub OAuth refresh errors & refresh-token preservation** (`auth/provider.ts`, `events/index.ts`).
- [ ] `SRV-08` **[HIGH] Always pass `headSha` in `sendEvent()`** (prevents transient 404 deleting repo subscriptions).
- [ ] `SRV-09` **[MEDIUM] `events/store.ts` quota bypass (`EXISTS ... AND expires > ?`), indexes, 60s `prune()`, cascade delete on revoke, explicit `attempt` in `recordCallbackStatus`**.
- [ ] `SRV-10` **[MEDIUM] `events/callback.ts` AbortSignal DNS race, dual-stack all-IP pinning, `readBody: false` for event deliveries (>2KB 200 OK fix)**.
- [ ] `SRV-11` **[MEDIUM] `events/http-auth.ts` 413 `Connection: close`, fatal UTF-8 decoder, `Buffer.byteLength`**.
- [ ] `SRV-12` **[MEDIUM] `events/index.ts` `subscribe()` ordering, cache key w/ `id` + LRU, expired `oldKey`, revoked callback host, per-delivery error isolation, `get_event_receipt` `scope="ci:read"` + 401 challenge**.
- [ ] `SRV-13` **[HIGH] `auth/provider.ts` atomic `take("pending", state)`, `scrypt` reviewer password support, RFC 6749 §10.5 `usedCode` + strict PKCE**.
- [ ] `SRV-14` **[MEDIUM] `auth/provider.ts` TTL cap to connection expiry, `onRevoke` cascade, `state` cap, `Refresh` on `Cancel`, scope split normalization, canonical policy fingerprints, sanitized error log**.
- [ ] `SRV-15` **[MEDIUM] `auth/index.ts` & `auth/github-oauth.ts`** — Rate limit `/oauth/consent` & `/oauth/github/callback`, final error handler w/ CSP, `405` + `Allow`, relative `res.location` fix, `url.href` redirect norm, `DAGGLER_TRUST_PROXY_HOPS` validation, cancel error body, `response_type=code`.
- [ ] `SRV-16` **[HIGH] `http.ts` & `reviewer.ts` DoS hardening** — `authenticateEventRequest` before `createMcpServer`, method check (405 on GET `/mcp`), IP rate limits, `ReviewerSessions` cap (64 LRU) + `delete()` + closed guard, `reviewerFetch` `Request`/`URIError` fixes, prod origin gating, `[::1]`, HSTS/X-Frame-Options/Cache-Control, `SIGTERM` grace + `Promise.allSettled`, **add `/claude/mcp` & `GET /claude` routes**.
- [ ] `SRV-17` **[MEDIUM] `approvals/store.ts` indexes, 31d retention check in `readReceipt()`, `saveReceipt()` guards**.
- [ ] `SRV-18` **[MEDIUM] `publish/*` pre-reauth before `stageSandboxWorkflow()`, existing branch check in `prepare()`, `fileOrigin` + `expectedRepositoryId` + case-insensitive SHA, tool annotations, omit `dispatch: undefined`**.
- [ ] `SRV-19` **[CRITICAL] `local/workflow.ts` reject YAML 1.1 `<<` merge keys / aliases / `%YAML 1.1` / duplicate keys**.
- [ ] `SRV-20` **[HIGH] `local/process.ts` `spawn` error settle guard, pre-abort check, idempotent `stop()`, Docker container cleanup, `stdio.ts` graceful shutdown**.
- [ ] `SRV-21` **[HIGH] `local/tools.ts` `appendLog` UTF-8 boundary slice fix, local `DOCKER_HOST` probing (macOS Desktop/Colima/OrbStack/rootless), streaming `git archive` size cap, remove `.tar` early, pin `workspaceRoot`, remove unsafe `workflowBytes` export**.
- [ ] `SRV-22` **[MEDIUM] `local/logs.ts` share sanitization/redaction + `continue-on-error` `"no-jobs"` fix**.
- [ ] `SRV-23` **[MEDIUM] `local/files.ts` & `workflow-file.ts` case-insensitive lock key, Windows flag guards, shared `pinCheckout` & byte-length, `fsync` + `EPERM` fallback**.
- [ ] `SRV-24` **[HIGH] `local/catalog.ts` & `local/model-edits.ts`** — Clean `git` env, `resolve()` `--show-toplevel`, `show-ref --verify`, non-recursive `ls-tree`, `content` + `outputSchema` on `open_local_workflow`, pre-check 256 KiB overflow in `model-edits.ts`.
- [ ] `SRV-25` **Port PR #110 (`local/open-workflow-buffer.ts` + test)** — Live chat edits to open stdio YAML editor buffer.
- [ ] `SRV-26` **[MEDIUM] `actionlint.ts` minimal `env`, empty `-config-file`, `.catch()` on `rm`, remove dead exports**.
- [ ] `SRV-27` **[HIGH] `drafts/*` `PRAGMA foreign_keys = ON`, `safeRollback`, quotas, `idempotentHint: false`, full origin check, 401 OAuth challenge, `console.error`, host-neutral copy in Claude mode**.
- [ ] `SRV-28` **[HIGH] `github/client.ts` repo search shared page counter + paginate installations, `resolveEventScope` (`headSha` w/o `attempt`, case-insensitive, `repo.id`, PR check), 3xx guard, UTF-8 `GitHubToolError` + `ignoreBOM`, concurrent `getBlob`, propagate 401/403/429 in `createSandboxPublicationBranch`, `verifyRerunJob` `run_attempt` + case-insensitive SHAs, step-log 404 fallback, unified ref check, `getRunSummary()`, `limit <= 0`/lowercase search, remove dead `getFailedJobLog`, `AbortSignal.any`**.
- [ ] `SRV-29` **[HIGH] `github/logs.ts` strip VT before PEM check, redact only `[start, end)`, fix ReDoS, expand redaction, tail window on >2 MiB, single-line & exact-2MiB fix, strict `checkedLogUrl` regex**.
- [ ] `SRV-30` **[MEDIUM] `github/tools.ts`, `github/webhooks.ts`, `native/*`, `workflow-builder.ts`** — Canonical `sandboxControls` target, `outputSchema` on `compare_published_workflow_runs`, `runDetailsInputSchema` on `get_commit_checks`, 10s webhook body deadline, fix `readReference` `-32024` masking, handle `DAGGLER_OPENAI_PLUGIN_ID=""`, `"myorg/"`/`"owner/repo #"` search, `workflow-builder.ts` elicitation `filename` & capability check.
- [ ] `SRV-31` **[MEDIUM] `server.ts` safe `<meta>` HTML escaping, reviewer mode fixes, `ResourceTemplate` for legacy widget versions, `platform: "openai" | "claude"` clean separation (zero `openai/*` in Claude mode!)**.
- [ ] `SRV-32` **Server regression tests** — Add tests for all security/bug fixes, PR #110 `open-workflow-buffer.test.ts`, and `claude-server.test.ts`.

---

## Phase 4 · `apps/chatgpt-ui` Deep Fixes, PR #109 `WorkflowBlocks`, A11y & CSS (`UI-*`, `CSS-*`)

- [ ] `UI-01` **Shared `github-url.ts` (`parseGitHubUrl`) + `error-boundary.tsx` + `yaml-highlight.tsx` (replace `highlight.js` + `dangerouslySetInnerHTML`)**.
- [ ] `UI-02` **Port PR #109 `workflow-blocks.tsx`** — Accessible Blocks view alongside Graph/YAML/Diff.
- [ ] `UI-03` **[HIGH] `run-approval.tsx` & `publish-approval.tsx`** — Render boolean inputs (`String(value)`), double-submit guard, `expiresAt` validation & expiry disable, safe URL check.
- [ ] `UI-04` **[HIGH] `local-run.tsx`** — Zod validation on `_meta`/`target`, apply `cancel()` receipt, clear `error` on poll success, `requestSeq` guard, `expiresAt`, `Array.isArray(content)`, `useImperativeHandle` deps.
- [ ] `UI-05` **[HIGH] `workflow-fields.tsx`** — Hoist `FieldPlacementBar` outside keyed `<FieldDraft>` (focus fix!), local `"scalar"` draft string, remove `.credentials.password` flip, `MapControl` fixes, preserve `scope` in search, `type="button"` & `aria-hidden`.
- [ ] `UI-06` **[HIGH] `workflow-yaml-editor.tsx` & `workflow-source-anchor.ts`** — Clamp `line`/`column >= 1`, verify byte length in `applyRepair`, `changedSpan` sync (+ PR #110 undoable `chatEditRevision`), sticky-scope refresh + `scrollMargins`, avoid full-file `matchAll` on selection drag.
- [ ] `UI-07` **[HIGH] `workflow-yaml-workspace.tsx` & `workflow-scalar-fields.tsx`** — Toggle Edit + `key={node.id:revision}` stale-lock fix, `try/finally` on `commit`, custom runner input, `invalidExpression` fix, `Escape`, local file copy.
- [ ] `UI-08` **[HIGH] `use-workflow-host.ts` (decomposed w/ `src/host/tool-view-parser.ts` & `src/host/use-document-polling.ts`)** — Safe capped `pushHistory`, functional `setState` + `maxWorkflowBytes` + `sourceKind`, guard `addUpdateHandler` on own saves, `saveNewFile` metadata, `saveHostFile` conflict-read fallback, `largeFileMessage` in `toolView`, visibility-aware polling, `hostReady`, initial `/` recovery, PR #110 `sync_open_workflow`, `openWorkspace()` boolean return, `exportYaml` Windows `\` split.
- [ ] `UI-09` **[HIGH] `github-read-recovery.ts`, `host-workflow-file.ts`, `use-snapshot-run.ts`, `composer-layout.tsx`** — Merge `widgetState` + catch rejection + `sessionStorage` fallback + `runWorkflowSourceInputSchema`; base64 whitespace strip & decode error guard; primitive deps + backoff + visibility polling; `devicePixelRatio`, non-union occlusion rects, always-reachable hint + reactive `role="status"`.
- [ ] `UI-10` **[HIGH] `workflow-checks.tsx` & `workflow-viewer.tsx` (split `job-inspector`, `draft-review-panel`, `external-file-conflict`)** — `LintStatus` `onBlur` + outside-click + remove `aria-label="Lint"` + `aria-controls`; sanitize `failedJob`; `.file-conflict` on all views; `effectiveView`; `cancelled` controls; `Save`/`Create` pending guards; `diagnosed` in Simulation; advisory `diagnostic`; `addingJob` target check; `publish` `<h1>`; remove `aria-live` from inspector; `role="status"` vs `"alert"`; fix dead `local={!fixture}`; check `applyRepair` return value.
- [ ] `UI-11` **[HIGH] `workflow-graph.tsx`** — Reset `measurements`/`dragging` on orientation flip, handle node deselection, cycle check in `isValidConnection`, memoize nodes/edges, match `markerEnd.color`.
- [ ] `UI-12` **[HIGH] `workflow-controls.tsx` & `workflow-authoring.tsx`** — `EditJob` saving guard + controlled `need` + reusable check; `EditStep` validation + `Escape` + focus restore; `AddJob` focus restore + blank hint + lazy preview; `NewWorkflow` `useLayoutEffect` `showModal()` + `"1 step"`; `AddStepBlock` `Escape` + hints.
- [ ] `UI-13` **[HIGH] `github-viewer.tsx`, `run-monitor.tsx`, `publish-run-comparison.tsx`, `sandbox-controls.tsx`, `inline-card.tsx`, `chat-follow-up.tsx`, `log-reader.tsx`** — `Date.parse` strictly newer, controlled search input, user `<details>` toggle map, `expectedRepositoryId`, focus-restore dep, unique labels; `RunMonitor` race/completed/compact bar/backoff; `PublishRunComparison` case-insensitive SHA + `busy`/`requestSeq` + keys; `SandboxDispatchControl` index clamp + key + pending; `InlineCard` pending guards + ARIA + labels; `AskChatGPTAction` `catch` + copy fallback + prompt validation + context fixes; `LogReader` `useEffect` scroll-jump + `useMemo`.
- [ ] `UI-14` **[HIGH] Popovers, Pickers, `atlas/*`, `workflow-diagnostics.tsx`, `workflow-diff.tsx`, `workflow-step-order.ts`** — `useAnchoredPopover` flip-above + passive rAF scroll; `BranchPicker` arrow nav + capture `pointerdown` + document `Escape` + page-scoped copy; `RunDestinations` `aria-controls` + capture dismiss + focus entry; `LocalWorkspaceSelectors` top-layer popover + ref label; `RepositoryWorkspaceSelectors` close guard + remove undeclared `pullRequestNumber` + key + `defaultBranch` + Escape/close; `WorkspaceJobSelectors` scope reset + `activeMenu`; `Fixture*` fixes; `WorkflowBrowser` fixes; `RunRow` full accessible name + unified status tones; `JobNodeCard` `uses`; `PresetField`/`TokenField` fixes; remove dead `workflow-diagnostics.tsx` props; `WorkflowDiff` `\r` & headerless diffs; `useStepOrder` Safari `dragleave`.
- [ ] `CSS-01..10` **Full CSS audit cleanup** — `.workspace-chat-feedback` off-screen fix, `.yaml-workspace` mobile stack, clipped popover migrations, `workflow-diff.css` token fallbacks + RTL logical props, consolidate stacked `styles.css` passes, fix defeated `.graph` media query, remove 15+ dead CSS classes, fix `.diagnostics` sticky inside popover, add explicit component CSS imports, enlarge `.yaml-issue-rail button` (>=24px), fix 340px card font & coarse pointer outlet target, `.field-binding` wrap, `@container` `.author-source pre`.

---

## Phase 5 · Claude Rich MCP UI Extension (`CLAUDE-*`)

- [ ] `CLAUDE-01` **`apps/claude-ui` (`@daggler/claude-ui`)** — Pure `@modelcontextprotocol/ext-apps` (`1.7.5`) + `@modelcontextprotocol/ext-apps/react` (`useApp`, `useHostStyleVariables`, `useHostFonts`, `useDocumentTheme`) + React 19 + `@xyflow/react` + CodeMirror 6 + `@lezer/highlight`. **Zero `@openai/*` packages, zero `window.openai`, zero `openai/*` metadata.**
- [ ] `CLAUDE-02` **Claude-native UI primitives (`src/ui/`)** — Accessible `<Button>`, `<Badge>`, `<Input>`, `<Select>`, `<Textarea>`, `<Checkbox>`, `<Tooltip>`, `<Card>`, `<Dialog>`, `<AnchoredPopover>` & inline SVG icons themed via standard MCP Apps CSS variables with Claude light/dark fallbacks.
- [ ] `CLAUDE-03` **Pure MCP Apps host bridge (`src/use-claude-app.ts`)** — Full `ontoolinput`, `ontoolresult`, `ontoolcancelled`, `onhostcontextchanged`, `onteardown`, `callServerTool`, `sendMessage`, `updateModelContext`, `openLink`, `requestDisplayMode`, `downloadFile`, standalone browser mode, live chat buffer sync, draft/file polling, sessionStorage read recovery.
- [ ] `CLAUDE-04` **Full rich interactive workspace** — Graph canvas (drag, `+` dependent, connect/disconnect w/ cycle check, run overlays), Blocks view, YAML editor (diagnostics + POL001–010 + AGENT001–003 + `actionlint` + repairs + undo + selection context), Job/Step authoring & Workflow Fields, Simulation, Diff review, GitHub browser/runs/logs/checks/monitor/approvals/publish comparison, Local `act` runner.
- [ ] `CLAUDE-05` **Claude MCP stdio entrypoint (`apps/mcp-server/src/claude-stdio.ts`) & HTTP `/claude/mcp` endpoint** — Pure `platform: "claude"` server (`ui://daggler/claude/workflow.html`, `text/html;profile=mcp-app`, optional CSP/domain).
- [ ] `CLAUDE-06` **`.mcpb` Desktop Extension & Claude Code plugin** — `claude/manifest.json`, `.claude-plugin/plugin.json`, `.claude-plugin/mcp.json`, `skills/claude-setup/SKILL.md`, `scripts/pack-claude-extension.mjs` → `dist/daggler-claude.mcpb`.
- [ ] `CLAUDE-07` **Automated Claude tests & browser smoke** — `scripts/smoke-claude-extension.mjs` (validates `.mcpb` & manifest, asserts zero OpenAI metadata/strings in server & built HTML, exercises tools), `scripts/smoke-claude-widget.mjs` (pure standard MCP Apps simulated Claude host in Chromium, no `window.openai`), wired into `mise.toml`.
- [ ] `CLAUDE-08` **Docs** — `docs/claude-extension.md` and `README.md` Claude installation section.

---

## Phase 6 · `scripts/*` Hardening, Harness & Tests (`SCR-*`)

- [ ] `SCR-01` **`scripts/lib/design-harness.mjs`** — Unified server/Chromium lifecycle with independent cleanup, `closeAllConnections()`, mandatory `pageerror` tracking, `import.meta.url` paths; migrate all 8 design scripts.
- [ ] `SCR-02` **[HIGH] `design-draft-bridge.mjs` & `preview-design.mjs`** — Fix DNS rebinding (`Host` check against bound port), sanitize `callTool`, `413` socket close, 500 JSON error handling, `forward options`, symlink `realpath()` check, `GET`/`HEAD` guard, CSP `frame-ancestors 'self'`, `charset=utf-8`, `DAGGLER_DESIGN_PORT` validation, `SIGINT`/`SIGTERM`.
- [ ] `SCR-03` **[HIGH] `refresh-local-plugin.mjs`** — Validate `server?.command === "node"` & `skills`, fix `preserveEnvironment` precedence + `structuredClone`, harden rollback state machine + `SIGINT`/`SIGTERM`, reject symlinks/extra files in `fingerprint()`, canonical `realpath`, child timeouts.
- [ ] `SCR-04` **[HIGH] `register-github-app.mjs`** — Check workspace containment before `mkdir` (cross-platform `sep`), `parseArgs({ strict: true })`, `closeAllConnections()` + error/timeout exit 1, disclose `pull_requests: "read"`, `timingSafeEqual` cookie, full `escapeHtml`, guard `localOrigin`/`new URL`.
- [ ] `SCR-05` **`pack-plugin.mjs`, `pack-remote-plugin.mjs`, `smoke-plugin.mjs`, `validate-workflow.mjs`, `smoke-reviewer.mjs`, `verify-github-account.mjs`, `verify-remote-plugin.mjs`, `verify-local-run.mjs`, `install-hosted-actionlint.mjs`, `package.json` `engines.node >=24.2 <25`**.
- [ ] `SCR-06` **Individual design script fixes** — `verify-component-library.mjs`, `verify-file-actionlint.mjs`, `verify-graph-authoring.mjs` (extract `apps/chatgpt-ui/test/workflow-graph-evidence.test.ts`), `verify-linked-draft.mjs`, `verify-workflow-fields.mjs`, `smoke-design.mjs`.
- [ ] `SCR-07` **Missing script unit tests** — `scripts/refresh-local-plugin.test.mjs`, `scripts/design-draft-bridge.test.mjs`, `scripts/verify-remote-plugin.test.mjs`, wired into `mise run test`.

---

## Phase 7 · Re-Audit Loop & Full Verification

- [ ] Run static cleanliness scan (unused exports, unused CSS, `TODO`/`FIXME`/`any`, circular imports, zero OpenAI references in `apps/claude-ui` / Claude mode).
- [ ] Run `mise run format && mise run ci` (all tests, typechecks, format checks, OpenAI plugin & Chromium smokes, Claude `.mcpb` & Chromium smokes, all 8 design smokes).
- [ ] Update this inventory with exact commit SHAs and test counts.

---

## External Issues & Preserved Draft PRs (Project Management Cross-Reference)

### Preserved Open Draft PRs on GitHub

| PR     | Branch                           | Disposition in This Branch                                                                                                              |
| ------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `#68`  | `codex/daggler-review-harness`   | **Ported + hardened** in Phase 1 (`CI-02..06`)                                                                                          |
| `#105` | `codex/skye-pr-35`               | Already largely on `main`; `github-read-recovery.ts` hardened in `UI-09`                                                                |
| `#106` | `feat/native-cards`              | Already superseded on `main` (`inline-card.tsx`, `chat-follow-up.tsx`, `workflow-diagnostics.tsx`); audited & fixed in `UI-10`, `UI-13` |
| `#107` | `feat/native-settings`           | Already on `main` (`native/repository-settings.ts`); audited & fixed in `SRV-30`                                                        |
| `#108` | `feat/native-mentions`           | Already on `main` (`native/index.ts`); audited & fixed in `SRV-30`                                                                      |
| `#109` | `qa/release-workspace`           | **`workflow-blocks.tsx` ported** in `UI-02` (using safe `@lezer/highlight` instead of `highlight.js`)                                   |
| `#110` | `codex/daggler-live-chat-buffer` | **`open-workflow-buffer.ts` + test + undoable `chatEditRevision` ported** in `SRV-25` & `UI-06`/`UI-08`                                 |

### Open GitHub Issues Requiring External Host / Authorization

| Issue  | Title                                                                      | Status                                                                                                                             |
| ------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `#1`   | Skye handoff for native workspace and host QA                              | **BLOCKED (live host QA)** — local code/fixtures verified; awaiting live host readback                                             |
| `#7`   | Verify native onboarding and recover GitHub repository access              | **BLOCKED (live host QA)** — local code fixed; awaiting clean-install Work/Codex run                                               |
| `#8`   | Extend workflow authoring and patch review                                 | **In progress (local)** — authoring/review fixes landed in Phases 2–4; live host check open                                        |
| `#9`   | Publish an approved workflow draft and compare the resulting GitHub run    | **BLOCKED (live sandbox write)** — local fixes landed; live sandbox PR/commit requires auth                                        |
| `#10`  | Daggler release tracker · P0 acceptance and P1 follow-through              | **BLOCKED (live host QA)** — umbrella release gate                                                                                 |
| `#34`  | Qualify Validate, Simulate and Run against the same workflow revision      | **In progress (local)** — simulation/validation fixes landed; live host check open                                                 |
| `#36`  | P0 · Get from a Codex workflow file to live diagnostics and a reviewed fix | **BLOCKED (live Codex desktop)** — local file/buffer/lint fixes landed                                                             |
| `#39`  | Ship the atlas component library in the expanded workspace                 | **In progress (local)** — CSS/A11y/primitive fixes landed; live host check open                                                    |
| `#40`  | Browse workflows and PR-scoped runs from the thread's repository context   | **In progress (local)** — picker/filter/pagination fixes landed; live host check open                                              |
| `#41`  | Bring typed field blocks and YAML fragments to real workflow revisions     | **In progress (local)** — `WorkflowFields`/`field-values.ts` fixes landed                                                          |
| `#42`  | Qualify semantic and security rule parity with the original Daggler        | **Done locally (Phase 2)** — POL001–POL010, AGENT001–AGENT003, Pwn Request implemented                                             |
| `#43`  | Finish attempt-bound logs and inline check evidence across run states      | **In progress (local)** — log reader/redaction/fallback fixes landed; live attempt QA open                                         |
| `#44`  | Qualify the optional local runner and execution evidence                   | **In progress (local)** — critical YAML 1.1 `<<`, `runCommand`, `appendLog`, `DOCKER_HOST` fixes landed; live paired Codex QA open |
| `#45`  | Prioritize remaining policy, inventory and team capabilities               | **Backlog** — scoped independently of core loop                                                                                    |
| `#57`  | Verify Daggler selection and unsaved lint in the native Codex composer     | **BLOCKED (live Codex desktop)** — simulated host verified; native retest open                                                     |
| `#61`  | Audit and repair all Daggler extension flows, starting with chat-to-draft  | **In progress (local)** — comprehensive audit fixes + PR #110 live buffer landed; live ChatGPT Work readback open                  |
| `#74`  | Keep builder and Add job accessible around the floating Work chat          | **In progress (local)** — `composer-layout.tsx` occlusion/DPR/hint fixes landed; live 1280×720 Work retest open                    |
| `#101` | Evaluate moving Daggler hosting from Render to Cloudflare                  | **HOLD** — tracking only; do not migrate before marketplace verification & go-ahead                                                |
