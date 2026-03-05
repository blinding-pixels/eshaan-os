# Hub OS Contract Compliance Audit Report

## Scope
- Canonical contracts:
  - `docs/contracts/Hub OS — Unified Contracts (V1).md`
  - `docs/contracts/Project Space UI Contracts — v1 (Code).md`
- This update locks and implements two explicit V1 decisions:
  1. Doc comments are Lexical node-key anchored and orphan-aware.
  2. Nextcloud is source-of-truth hard drive storage for uploads and attachments.

## Repo Map
- API: `apps/hub-api/hub-api.mjs`
- Collab server: `apps/hub-collab/collab-server.mjs`
- Shared JWT verifier: `apps/shared/jwksVerifier.mjs`
- Contract API client: `src/services/hubContractApi.ts`
- Project Space UI: `src/pages/ProjectSpacePage.tsx`
- Lexical collab editor: `src/features/notes/CollaborativeLexicalEditor.tsx`
- Smoke tests: `scripts/contract_smoke_test.mjs`

## Decision Lock Applied

### V1 decision lock: doc comments use node anchors
- `POST /api/hub/comments/doc-anchor` now requires `anchor_payload.kind="node"` and `anchor_payload.nodeKey`.
- DB trigger enforcement added on `comment_anchors`:
  - payload must be node anchor
  - `nodeKey` must be present
- `GET /api/hub/comments?project_id=...&doc_id=...` now returns:
  - `comments` (non-orphaned)
  - `orphaned_comments` (node key no longer present in current doc node set)
- Orphan logic source:
  - doc node keys are derived from `doc_storage.snapshot_payload` (`node_keys` and/or lexical state scan)
- Access boundary retained:
  - doc comment create/list/resolve require doc access (`project_members` + `pane_members`)

### V1 decision lock: Nextcloud is project hard drive source-of-truth
- `POST /api/hub/files/upload` now uploads directly to Nextcloud under project `asset_root` (default `Uploads` subfolder).
- No dry-run behavior for upload/list/delete/proxy when Nextcloud credentials are missing:
  - returns envelope error (`nextcloud_unavailable`) instead.
- `asset_roots` is authoritative for path resolution.
- Project bootstrap now creates a default Nextcloud root row.
- Added binary proxy endpoint:
  - `GET /api/hub/projects/:project_id/assets/proxy?asset_root_id=...&path=...`

## Data/Endpoint Shape Changes (contract-first)

### Schema safety
- API startup now requires explicit `HUB_API_ALLOW_SCHEMA_RESET=true` before destructive schema recreation.
- Without this flag, schema mismatch causes a fast startup failure instead of implicit table drops.

### Files + attachments
- `files` table now stores Nextcloud reference metadata (`asset_root_id`, `provider`, `provider_path`, `metadata_json`).
- `entity_attachments` now stores asset reference fields directly:
  - `provider`, `asset_root_id`, `asset_path`, `name`, `mime_type`, `size_bytes`, `metadata_json`
- `POST /api/hub/files/upload` response shape now returns:
  - `file: { file_id, project_id, asset_root_id, provider, asset_path, name, mime_type, size_bytes, proxy_url }`
- `POST /api/hub/attachments` now consumes/stores asset reference payloads (no blob/file-id ownership semantics).

### Doc comments
- `POST /api/hub/comments/doc-anchor` summary now tracks node key in timeline summary.
- `GET /api/hub/comments` (doc mode) includes orphan classification fields.

## JWT Verification and Auth Claims Enforced
Cryptographic verification is active in API and collab server (JWKS-based):
- Signature verified (RS256)
- `exp` required and validated
- `iss` required and exact-match validated
- `aud` validated when configured via `KEYCLOAK_AUDIENCE`
- `sub` required
- `nbf` is validated when present
- Any decoded-but-unverified path remains removed.

## Access Boundary Enforcement Status
- Pane membership gates:
  - doc read/write
  - doc presence
  - doc comments and anchors
  - collab websocket join for `doc_id`
- Records remain project-scoped only (no pane membership gate).

## UI Wiring Changes
- Doc comment composer in Project Space is now selected-node based (`nodeKey`) and no longer offset-range based.
- Doc comments UI includes an explicit **Orphaned comments** section.
- Lexical editor now reports selected node key and supports minimal asset reference embed insertion.
- Doc editor changes persist lexical node-key metadata to `doc_storage` so orphan detection is deterministic.
- Record attachment flow uploads to Nextcloud and then attaches asset references.

## Contract Compliance Smoke Test

### Script
- `scripts/contract_smoke_test.mjs`

### Environment
- Required:
  - `HUB_API_BASE_URL`
  - `HUB_COLLAB_WS_URL`
  - `TOKEN_A`
  - `TOKEN_B`
- Script exits non-zero on any failed case.

### How to obtain `TOKEN_A` and `TOKEN_B`
Use two different Keycloak users in the same realm.

Option 1 (fastest, from browser session):
1. Log in as user A in the Hub UI.
2. Open browser DevTools -> Network.
3. Inspect any authenticated call (for example `/api/hub/me`) and copy the `Authorization: Bearer <token>` value into `TOKEN_A`.
4. Repeat in a separate browser profile/private window for user B and set `TOKEN_B`.

Option 2 (OIDC token endpoint, if your client supports direct grant):
1. Use the realm token endpoint: `${KEYCLOAK_ISSUER}/protocol/openid-connect/token`.
2. Request an access token for user A and user B (same audience expected by Hub).
3. Paste returned access tokens into `TOKEN_A` and `TOKEN_B`.

### Run
- `node scripts/contract_smoke_test.mjs`

## Smoke Results (latest run)
Executed via local harness with JWKS issuer + API + collab + mock Nextcloud WebDAV:
- PASS `1. JWT verification rejects tampered token`
- PASS `2. Project member can create project`
- PASS `3. Project member can create pane`
- PASS `4. Non-pane-member cannot access doc snapshot`
- PASS `5. Non-pane-member cannot join collab room`
- PASS `6. Non-pane-member CAN access project records`
- PASS `7. Calendar relevant/all semantics`
- PASS `8. Envelope correctness`
- PASS `9. Node-anchored comment survives node move`
- PASS `10. Orphaned behavior after node delete`
- PASS `11. Nextcloud upload -> attachment reference persists on record`

## Remaining Known Gaps
- No functional blockers for these V1 decisions after this pass.
- Build still reports a non-blocking bundle-size warning in Vite output.
