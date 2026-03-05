# Eshaan OS Hub

## Repository Layout

- `src/`: React app source (UI, features, services, policy, auth)
- `apps/hub-api/`: Hub API sidecar service (`hub-api.mjs`) deploy assets
- `apps/hub-collab/`: Dedicated Yjs/Lexical collaboration WebSocket service
- `scripts/`: validation and compliance checks
- `docs/`: architecture contracts and runbooks
- `working files/`: local-only sensitive context and secrets (git-ignored)

## Styling System

This project uses **Tailwind v4** with the Vite plugin (`@tailwindcss/vite`) and a CSS-first token setup.

- Tailwind is imported in `tokens.css` via `@import "tailwindcss"`.
- Tailwind config is explicitly present in `tailwind.config.js`.
- `tokens.css` is wired to that config via `@config "./tailwind.config.js";`.
- Theme tokens/utilities are defined in `tokens.css` with `@theme` and `@utility`.

## Root Files (intentional)

Core app/config files remain at root:

- `package.json`
- `vite.config.ts`
- `tailwind.config.js`
- `tsconfig*.json`
- `globals.css`, `tokens.css`
- `index.html`

Generated files (`dist`, `node_modules`, `tsconfig.app.tsbuildinfo`) are build/runtime artifacts.

## Authentication (Keycloak)

- The hub uses Keycloak OIDC with PKCE through `keycloak-js`.
- Production build settings are read from `.env.production`:
  - `VITE_KEYCLOAK_URL=https://auth.eshaansood.org`
  - `VITE_KEYCLOAK_REALM=eshaan-os`
  - `VITE_KEYCLOAK_CLIENT_ID=eshaan-os-hub`
- After login, the UI loads session capabilities from server source-of-truth at `/api/hub/me`.

### Create an account

Access is invite-only at the hub policy layer.

1. Owner creates an invite for your email from the hub owner panel.
2. Sign in at `https://eshaansood.org` with your Keycloak account.
3. Pending invites are consumed by the hub policy service to grant project membership.

### Owner Invariant

- Hub authorization is owner-email anchored: set `HUB_OWNER_EMAIL` in the sidecar env.
- The owner role is derived only from that canonical email, not Keycloak realm roles.
- If `HUB_OWNER_EMAIL` is missing, authenticated hub policy endpoints fail closed with `503`.

## Security + Governance Endpoints

- Edge gate grant flow (owner only): `POST /api/hub/edge/grants`
- Notes (project-scoped, async): `GET/POST /api/hub/projects/:projectId/notes`, `PATCH /api/hub/projects/:projectId/notes/:noteId`
- Notes collaboration session mint (project-scoped): `POST /api/hub/projects/:projectId/notes/:noteId/collab/session`
- Governance trail (owner): `GET /api/hub/audit`
- Snapshot registry (owner): `GET/POST /api/hub/snapshots`
- Recovery workflows (owner): `POST /api/hub/recovery/restore-snapshot`, `POST /api/hub/recovery/revert-window`, `GET /api/hub/recovery/jobs`

## Collaboration Socket (Yjs/Lexical)

- Canonical public WS endpoint: `wss://collab.eshaansood.org`
- Hub sidecar mints short-lived scoped tokens with room scope (`noteId`) for this endpoint.
- Dedicated collab deploy assets:
  - `apps/hub-collab`
  - `docs/collab-socket-contract.md`

### Deploy commands

- Hub API sidecar deploy: `npm run deploy:hub-api`
- Collab service deploy: `npm run deploy:collab`
- Full deploy: `npm run deploy`

### Live verification

- Hub policy checks: `npm run check:hub-policy-live`
- Collaboration preflight parity checks: `npm run check:collab-preflight`
- Collaboration WS checks: `npm run check:collab-live`

### Contract smoke token workflow

- Create local-only user credential file (gitignored): `.env.contract-smoke.users.local`
- Required keys:
  - `HUB_SMOKE_USER_A_USERNAME`
  - `HUB_SMOKE_USER_A_PASSWORD`
  - `HUB_SMOKE_USER_B_USERNAME`
  - `HUB_SMOKE_USER_B_PASSWORD`
- Optional Keycloak defaults:
  - `KEYCLOAK_URL` (default `https://auth.eshaansood.org`)
  - `KEYCLOAK_REALM` (default `eshaan-os`)
  - `KEYCLOAK_CLIENT_ID` (default `eshaan-os-hub`)
  - `KEYCLOAK_REDIRECT_URI` (default `https://eshaansood.org/`)
- Ensure users exist (one-time/persistent):
  - Set `KEYCLOAK_ADMIN_USERNAME` + `KEYCLOAK_ADMIN_PASSWORD` (or place in `.env.contract-smoke.admin.local`)
  - Run: `npm run smoke:ensure-users`
- Mint fresh tokens before each smoke run:
  - Run: `npm run smoke:mint-tokens`
  - This writes `.env.contract-smoke.tokens.local` with `TOKEN_A` and `TOKEN_B`.

## Playwright E2E Regression Suite

- Install browsers once:
  - `npx playwright install`
- Test command:
  - `npm run test:e2e`
- Required environment variables:
  - `TEST_EMAIL_A`
  - `TEST_PASSWORD_A`
  - `TEST_EMAIL_B`
  - `TEST_PASSWORD_B`
- Credential linking (auto-resolved by E2E helper):
  - If `TEST_*` variables are not set, tests fall back to `HUB_SMOKE_USER_A_*` / `HUB_SMOKE_USER_B_*`.
  - If those are not set, tests also read `.env.contract-smoke.users.local` (same source used by `smoke:mint-tokens`).
- Optional environment variables:
  - `BASE_URL` (defaults to `HUB_BASE_URL` when present, else `http://localhost:5173`)
  - `PROJECT_ID`
  - `PANE_ID`
  - `PANE_ID_PRIVATE`
  - `RECORD_ID`
- Auth for E2E is minted at runtime via `scripts/mint-contract-smoke-tokens.mjs`; credentials/tokens are not committed.
- If you want to run against a local dev server instead of the default base URL:
  - terminal A: `npm run dev`
  - terminal B: `BASE_URL=http://localhost:5173 npm run test:e2e`

## Workflow E2E Suite (Playwright)

- Dedicated workflow suite location: `e2e/workflow/`
- Run command: `npm run test:e2e:workflow`
- This suite is separate from regression checks and focuses on end-to-end workflow reality checks:
  - project calendar event creation + cross-user visibility
  - module creation/persistence + cross-user visibility or permission boundary handling
  - optional invite flow validation

### How to run

1. Start the app in one terminal:
   - `npm run dev -- --host 127.0.0.1 --port 5173`
2. In another terminal, run:
   - `BASE_URL=http://127.0.0.1:5173 npm run test:e2e:workflow`

### Required env vars

- `TEST_EMAIL_A`
- `TEST_PASSWORD_A`
- `TEST_EMAIL_B`
- `TEST_PASSWORD_B`

The suite mints JWTs by invoking the existing script `scripts/mint-contract-smoke-tokens.mjs` under the hood.

### Optional env vars

- `BASE_URL` (default: `http://127.0.0.1:5173`)
- `PROJECT_ID` (preferred for deterministic targeting)
- `PANE_ID` (preferred for deterministic pane targeting)
- `PRIVATE_PANE_ID` (optional; used for permission-boundary path in collaboration test)

### Feature gates

- `WORKFLOW_CALENDAR_MODE=project|hub|both` (default: `project`)
- `WORKFLOW_MODULES=true|false` (default: `true`)
- `WORKFLOW_INVITES=true|false` (default: `false`)

### Skip behavior

- Test 1 skips with:
  - `Project calendar creation UI not implemented in this build`
  when create-event controls are unavailable.
- Test 2 skips automatically when Test 1 is skipped.
- Module tests skip only when:
  - `WORKFLOW_MODULES=false`
  and otherwise assert real pane/module affordances (`New pane name`/`Create pane` and ModuleGrid `Add module` controls).
- Invite test skips with:
  - `Invite UI not present/stable; enable WORKFLOW_INVITES only when implemented`
  when invite controls are absent or unstable.

## Change Log Policy

- For any task that touches more than one file, add a short summary entry to `working files/change-log.md`.
- Minimum entry fields: UTC timestamp, one-line scope summary, and key files changed.
