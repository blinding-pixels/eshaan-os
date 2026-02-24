# Change Log

## Snapshot Before Plan Execution (2026-02-23, pre-hardening baseline)
- Owner decision path in hub sidecar allowed multiple sources (`HUB_OWNER_EMAIL` and Keycloak realm roles), not a single deterministic owner invariant.
- Hub policy DB existed for `users/projects/memberships/invites`, but no hub-native notes store, no audit event store, no snapshot registry, and no recovery jobs table.
- Project Notes UI was a placeholder (disabled), with no hub-native create/save/archive flow.
- No owner edge-grant token flow for direct-service access control to `cloud.*` and `projects.*`.
- No scripted Keycloak closure actions in repo for turning off registration and verifying it.

## Seven-Phase Plan Execution Log (2026-02-23)
1. Phase 1 — Owner invariant enforcement
- Implemented email-only owner resolution in sidecar (`HUB_OWNER_EMAIL` as canonical anchor).
- Added fail-closed behavior (`503`) when owner anchor is missing.
- Added demotion of non-canonical owner rows to enforce single-owner invariant.

2. Phase 2 — Owner/non-owner behavior verification
- Added repeatable live policy verification script for positive and negative paths:
  - owner can hit owner endpoints
  - collaborator cannot use owner endpoints
  - optional edge-gate check.

3. Phase 3 — Keycloak closure tooling
- Added scripted admin operations to disable public registration and verify closure state.
- Added optional verification that hub policy still denies non-invited users.

4. Phase 4 — Direct-service bypass prevention
- Added owner edge-grant APIs in sidecar:
  - mint short-lived grant
  - set owner edge cookie
  - authorize edge requests for gated services.
- Added forward-auth middleware label templates for Nextcloud/OpenProject in backup compose artifacts.

5. Phase 5 — Auditability + rollback controls
- Added persistence + APIs for:
  - `audit_events`
  - `snapshots`
  - `recovery_jobs`.
- Added owner panel controls to register snapshots and trigger restore/revert actions.

6. Phase 6 — Hub-native notes (Lexical, async-first)
- Added hub-side notes storage/indexing + APIs for list/create/update/archive at project scope.
- Replaced project Notes placeholder with a hub-native async editor/list workflow.

7. Phase 7 — Validation + docs/runbook completion
- Ran local validation successfully (`npm run validate`).
- Added security hardening runbook and updated README with owner invariant + change-log policy.

## Snapshot After Plan Execution (2026-02-23 21:57:27 UTC)
- Hub is policy-authoritative for owner role with deterministic email anchor.
- Owner-only operations (invites, project provisioning, edge grants, governance/recovery controls) are wired through hub policy APIs.
- Notes are hub-native and project-scoped, with async create/save/archive and hub-side indexing.
- Keycloak closure and hub negative-path verification scripts are present for repeatable hardening checks.
- Local validation is green after implementation.

## Key Files Touched For This Plan
- `working files/deploy/postmark-api/postmark-api.mjs`
- `working files/deploy/postmark-api/.env.example`
- `working files/server_backup_bundle/coolify/extracted/data/coolify/services/w8480scsg0swg4gcko00wsww/docker-compose.yml`
- `working files/server_backup_bundle/coolify/extracted/data/coolify/services/ygs8ccgk40gwgok88oc8ck4c/docker-compose.yml`
- `working files/ops/phase-security-hardening-runbook.md`
- `src/features/ProjectCorePanel.tsx`
- `src/pages/ProjectPage.tsx`
- `src/services/projectsService.ts`
- `src/types/domain.ts`
- `scripts/check-hub-policy-live.mjs`
- `scripts/keycloak-close-club.mjs`
- `scripts/keycloak-verify-closed.mjs`
- `README.md`
- `package.json`

## Project Rule — Multi-File Task Logging
- If a task modifies more than one file, add a short entry to this file before closing the task.
- Entry minimum:
  - UTC timestamp
  - one-line scope summary
  - key files changed (short list)
- Keep entries concise and operational, optimized for quick rollback/audit context.

## Change Entry (2026-02-23 22:57:26 UTC)
- Scope: Implemented Lexical + Yjs collaboration foundation for project notes with hub-gated room session tokens, autosave revision snapshots, last-viewed awareness, reconnect fail-closed locking, and tokenized editor branding/accessibility announcements.
- Key files changed:
  - `src/pages/ProjectPage.tsx`
  - `src/features/notes/CollaborativeLexicalEditor.tsx`
  - `src/features/notes/EditorShell.tsx`
  - `src/features/notes/lexicalState.ts`
  - `src/features/notes/lexicalTheme.ts`
  - `src/services/projectsService.ts`
  - `src/types/domain.ts`
  - `src/lib/env.ts`
  - `globals.css`
  - `working files/deploy/postmark-api/postmark-api.mjs`
  - `working files/deploy/postmark-api/.env.example`
  - `.env.example`
  - `.env.production`
  - `package.json`
  - `package-lock.json`

## Change Entry (2026-02-24 01:35:07 UTC)
- Scope: Defined and operationalized Phase 1-5 collaboration socket rollout with a dedicated auth-enforcing Yjs WebSocket service, Traefik/Coolify deployment artifacts, live behavioral verification script, and runbook/docs updates for fail-closed operation.
- Key files changed:
  - `working files/deploy/hub-collab/collab-server.mjs`
  - `working files/deploy/hub-collab/docker-compose.yml`
  - `working files/deploy/hub-collab/.env.example`
  - `working files/deploy/postmark-api/postmark-api.mjs`
  - `working files/deploy/postmark-api/.env.example`
  - `scripts/check-collab-ws-live.mjs`
  - `scripts/deploy-collab.sh`
  - `package.json`
  - `README.md`
  - `working files/ops/phase-security-hardening-runbook.md`

## Change Entry (2026-02-24 02:11:55 UTC)
- Scope: Added Phase-0 collab invariants hardening with explicit token-minted/token-verified logs, a preflight parity checker, and runbook troubleshooting steps for first-failure diagnosis.
- Key files changed:
  - `scripts/check-collab-preflight.mjs`
  - `working files/deploy/postmark-api/postmark-api.mjs`
  - `working files/deploy/hub-collab/collab-server.mjs`
  - `working files/ops/phase-security-hardening-runbook.md`
  - `README.md`
  - `package.json`

## Change Entry (2026-02-24 02:24:32 UTC)
- Scope: Split deploy/runtime concerns into `apps/hub-api` and `apps/hub-collab`, renamed sidecar runtime to `hub-api.mjs`, updated deploy commands/docs away from tracked `working files` paths, and added a hub-api deploy command alias for clarity.
- Key files changed:
  - `apps/hub-api/hub-api.mjs`
  - `apps/hub-api/Dockerfile`
  - `apps/hub-api/docker-compose.yml`
  - `apps/hub-collab/collab-server.mjs`
  - `apps/hub-collab/docker-compose.yml`
  - `scripts/deploy-hub-api.sh`
  - `scripts/deploy-postmark.sh`
  - `scripts/deploy-collab.sh`
  - `scripts/deploy-root.sh`
  - `docs/security-hardening-runbook.md`
  - `README.md`
  - `package.json`
  - `eslint.config.js`

## Change Entry (2026-02-24 02:34:29 UTC)
- Scope: Executed production collab rollout sequence (env parity, collab-first deploy, hub-api deploy, old postmark container retirement), and fixed compose healthcheck syntax to allow successful hub-collab startup.
- Key files changed:
  - `apps/hub-collab/docker-compose.yml`

## Change Entry (2026-02-24 04:45:06 UTC)
- Scope: Clarified collaboration test scope to member-gated access by switching live collab checks to generic `HUB_ACCESS_TOKEN` semantics and documenting member-token usage in runbook examples.
- Key files changed:
  - `scripts/check-collab-ws-live.mjs`
  - `docs/security-hardening-runbook.md`
