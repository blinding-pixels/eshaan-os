/**
 * @deprecated Import directly from 'src/services/hub/*' instead.
 * This file is a migration shim and will be removed in a future release.
 *
 * hubContractApi.ts — migration shim only. Real API functions live in src/services/hub/*.
 * To find where a function lives, grep its name in src/services/hub/:
 *
 *   transport.ts      — hubRequest, auth headers, authorizeHubLive, readEnvelope
 *   types.ts          — all TypeScript interfaces and types
 *   projects.ts       — project CRUD, membership, invites
 *   panes.ts          — pane CRUD, pane members, pane editors
 *   docs.ts           — doc fetch, doc snapshot, collab authorize
 *   collections.ts    — collection and field CRUD
 *   views.ts          — view CRUD, view records, kanban
 *   records.ts        — record CRUD, comments, relations, attachments, mentions, tasks, calendar, timeline, automation
 *   notifications.ts  — notification fetch, mark read
 *   files.ts          — file tracking, asset roots
 *   search.ts         — global search (not yet implemented)
 *
 * For new code, import directly from src/services/hub/* instead of this file.
 */

export * from './hub/index';
