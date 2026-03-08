import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { URL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createJwksVerifier } from '../shared/jwksVerifier.mjs';

const PORT = Number(process.env.PORT || '3001');
const HUB_DB_PATH = process.env.HUB_DB_PATH || '/data/hub.sqlite';
const ALLOWED_ORIGIN = process.env.POSTMARK_ALLOWED_ORIGIN || '*';
const KEYCLOAK_ISSUER = (process.env.KEYCLOAK_ISSUER || '').trim();
const KEYCLOAK_AUDIENCE = (process.env.KEYCLOAK_AUDIENCE || '').trim();
const KEYCLOAK_JWKS_CACHE_MAX_AGE_MS = Number(process.env.KEYCLOAK_JWKS_CACHE_MAX_AGE_MS || '600000');
const NEXTCLOUD_BASE_URL = (process.env.NEXTCLOUD_BASE_URL || '').trim();
const NEXTCLOUD_USER = (process.env.NEXTCLOUD_USER || '').trim();
const NEXTCLOUD_APP_PASSWORD = (process.env.NEXTCLOUD_APP_PASSWORD || '').trim();
const HUB_API_ALLOW_SCHEMA_RESET = (process.env.HUB_API_ALLOW_SCHEMA_RESET || '').trim().toLowerCase() === 'true';
const HUB_COLLAB_TICKET_TTL_MS_RAW = Number.parseInt(String(process.env.HUB_COLLAB_TICKET_TTL_MS || '120000'), 10);
const HUB_COLLAB_TICKET_TTL_MS = Number.isInteger(HUB_COLLAB_TICKET_TTL_MS_RAW)
  ? Math.min(900_000, Math.max(10_000, HUB_COLLAB_TICKET_TTL_MS_RAW))
  : 120_000;
const HUB_LIVE_TICKET_TTL_MS_RAW = Number.parseInt(String(process.env.HUB_LIVE_TICKET_TTL_MS || '120000'), 10);
const HUB_LIVE_TICKET_TTL_MS = Number.isInteger(HUB_LIVE_TICKET_TTL_MS_RAW)
  ? Math.min(900_000, Math.max(10_000, HUB_LIVE_TICKET_TTL_MS_RAW))
  : 120_000;
const NEXTCLOUD_UPSTREAM_TIMEOUT_MS = Number.parseInt(String(process.env.NEXTCLOUD_UPSTREAM_TIMEOUT_MS || '15000'), 10) > 0
  ? Number.parseInt(String(process.env.NEXTCLOUD_UPSTREAM_TIMEOUT_MS || '15000'), 10)
  : 15_000;

const nowIso = () => new Date().toISOString();
const asText = (value) => (typeof value === 'string' ? value.trim() : '');
const asNullableText = (value) => {
  const normalized = asText(value);
  return normalized || null;
};

const asInteger = (value, fallback, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
};

const asBoolean = (value, fallback = false) => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) {
      return true;
    }
    if (['false', '0', 'no', 'off'].includes(normalized)) {
      return false;
    }
  }
  return fallback;
};

const parseJson = (value, fallback = null) => {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  if (typeof value === 'object') {
    return value;
  }
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
};

const parseJsonObject = (value, fallback = {}) => {
  const parsed = parseJson(value, fallback);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed;
  }
  return fallback;
};

const relationTargetCollectionIdFromField = (field) => {
  const config = parseJsonObject(field?.config, {});
  const direct = asText(config.target_collection_id || config.targetCollectionId);
  if (direct) {
    return direct;
  }
  const nestedTarget = config.target;
  if (nestedTarget && typeof nestedTarget === 'object' && !Array.isArray(nestedTarget)) {
    const nested = asText(nestedTarget.collection_id || nestedTarget.collectionId);
    if (nested) {
      return nested;
    }
  }
  return '';
};

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeAssetRelativePath = (value) => {
  const raw = asText(value).replace(/\\/g, '/');
  if (!raw) {
    return '';
  }

  const parts = raw.split('/').map((part) => part.trim()).filter(Boolean);
  const clean = [];
  for (const part of parts) {
    if (part === '.' || part === '..') {
      continue;
    }
    clean.push(part);
  }
  return clean.join('/');
};

const buildAssetRelativePath = (...segments) => normalizeAssetRelativePath(segments.filter(Boolean).join('/'));

const collectLexicalNodeKeys = (candidate, output) => {
  if (!candidate || typeof candidate !== 'object') {
    return;
  }

  if (Array.isArray(candidate)) {
    for (const item of candidate) {
      collectLexicalNodeKeys(item, output);
    }
    return;
  }

  const key = candidate.key;
  if (typeof key === 'string' && key.trim()) {
    output.add(key.trim());
  }

  for (const value of Object.values(candidate)) {
    if (value && typeof value === 'object') {
      collectLexicalNodeKeys(value, output);
    }
  }
};

const extractDocNodeKeyState = (snapshotPayload) => {
  const result = {
    hasSignal: false,
    nodeKeys: new Set(),
  };

  if (!snapshotPayload || typeof snapshotPayload !== 'object' || Array.isArray(snapshotPayload)) {
    return result;
  }

  const payload = snapshotPayload;

  if (Array.isArray(payload.node_keys)) {
    result.hasSignal = true;
    for (const key of payload.node_keys) {
      const normalized = asText(key);
      if (normalized) {
        result.nodeKeys.add(normalized);
      }
    }
  }

  const lexicalCandidates = [];
  if (isPlainObject(payload.lexical_state)) {
    lexicalCandidates.push(payload.lexical_state);
  }
  if (isPlainObject(payload.lexicalState)) {
    lexicalCandidates.push(payload.lexicalState);
  }
  if (isPlainObject(payload.lexical_snapshot)) {
    lexicalCandidates.push(payload.lexical_snapshot);
    if (isPlainObject(payload.lexical_snapshot.lexicalState)) {
      lexicalCandidates.push(payload.lexical_snapshot.lexicalState);
    }
    if (isPlainObject(payload.lexical_snapshot.lexical_state)) {
      lexicalCandidates.push(payload.lexical_snapshot.lexical_state);
    }
  }

  for (const lexicalState of lexicalCandidates) {
    result.hasSignal = true;
    collectLexicalNodeKeys(lexicalState, result.nodeKeys);
  }

  return result;
};

const toJson = (value) => JSON.stringify(value ?? null);

const okEnvelope = (data) => ({ ok: true, data, error: null });
const errorEnvelope = (code, message) => ({
  ok: false,
  data: null,
  error: {
    code,
    message,
  },
});

const jsonResponse = (statusCode, payload, extraHeaders = {}) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    ...extraHeaders,
  },
  body: JSON.stringify(payload),
});

const send = (response, output) => {
  response.writeHead(output.statusCode, output.headers);
  response.end(output.body);
};

const readRequestBuffer = async (request) => {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const parseBody = async (request) => {
  const raw = (await readRequestBuffer(request)).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
};

const fromBase64Url = (value) => {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
};

const parseBearerToken = (request) => {
  const header = asText(request.headers.authorization || '');
  if (!header) {
    return '';
  }
  const [scheme, token] = header.split(/\s+/);
  if (scheme !== 'Bearer' || !token) {
    return '';
  }
  return token;
};

const parseAccessToken = (request) => parseBearerToken(request);

const roleSet = new Set(['owner', 'admin', 'member', 'guest']);
const fieldTypeSet = new Set([
  'text',
  'number',
  'date',
  'checkbox',
  'select',
  'multi_select',
  'person',
  'relation',
  'file',
]);
const viewTypeSet = new Set(['table', 'kanban', 'list', 'calendar', 'timeline', 'gallery']);
const capabilitySet = new Set(['task', 'calendar_event', 'recurring', 'remindable', 'meeting', 'milestone', 'capture']);
const commentStatusSet = new Set(['open', 'resolved']);
const notificationReasonSet = new Set(['mention', 'assignment', 'reminder', 'comment_reply', 'automation']);
const automationRunStatusSet = new Set(['queued', 'running', 'success', 'failed']);

const jwtVerifier = createJwksVerifier({
  issuer: KEYCLOAK_ISSUER,
  audience: KEYCLOAK_AUDIENCE,
  jwksCacheMaxAgeMs: Number.isFinite(KEYCLOAK_JWKS_CACHE_MAX_AGE_MS) && KEYCLOAK_JWKS_CACHE_MAX_AGE_MS > 0
    ? Math.floor(KEYCLOAK_JWKS_CACHE_MAX_AGE_MS)
    : 600_000,
});

const db = new DatabaseSync(HUB_DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const CONTRACT_TABLES = [
  'schema_version',
  'users',
  'projects',
  'project_members',
  'panes',
  'pane_members',
  'docs',
  'doc_storage',
  'doc_presence',
  'collections',
  'collection_fields',
  'records',
  'record_values',
  'record_relations',
  'views',
  'record_capabilities',
  'task_state',
  'assignments',
  'event_state',
  'event_participants',
  'recurrence_rules',
  'reminders',
  'files',
  'file_blobs',
  'entity_attachments',
  'asset_roots',
  'comments',
  'comment_anchors',
  'mentions',
  'timeline_events',
  'notifications',
  'automation_rules',
  'automation_runs',
];

const quoteIdentifier = (identifier) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Unsafe identifier: ${identifier}`);
  }
  return `"${identifier}"`;
};

const resetSchemaToContractV1 = () => {
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('PRAGMA foreign_keys = OFF;');

    const objects = db.prepare(`
      SELECT type, name
      FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%'
        AND type IN ('trigger', 'view', 'table')
      ORDER BY CASE type WHEN 'trigger' THEN 1 WHEN 'view' THEN 2 ELSE 3 END
    `).all();

    for (const object of objects) {
      const escaped = quoteIdentifier(object.name);
      if (object.type === 'trigger') {
        db.exec(`DROP TRIGGER IF EXISTS ${escaped};`);
      } else if (object.type === 'view') {
        db.exec(`DROP VIEW IF EXISTS ${escaped};`);
      } else {
        db.exec(`DROP TABLE IF EXISTS ${escaped};`);
      }
    }

    db.exec(`
      CREATE TABLE schema_version (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL CHECK (version = 1),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE users (
        user_id TEXT PRIMARY KEY,
        kc_sub TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        email TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE projects (
        project_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE project_members (
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT CHECK (role IN ('owner', 'admin', 'member', 'guest')),
        joined_at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        PRIMARY KEY(project_id, user_id),
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE panes (
        pane_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        layout_config TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE pane_members (
        pane_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        PRIMARY KEY(pane_id, user_id),
        FOREIGN KEY(pane_id) REFERENCES panes(pane_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE docs (
        doc_id TEXT PRIMARY KEY,
        pane_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(pane_id) REFERENCES panes(pane_id) ON DELETE CASCADE
      );

      CREATE TABLE doc_storage (
        doc_id TEXT PRIMARY KEY,
        snapshot_version INTEGER NOT NULL DEFAULT 0,
        snapshot_payload TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(doc_id) REFERENCES docs(doc_id) ON DELETE CASCADE
      );

      CREATE TABLE doc_presence (
        doc_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        cursor_payload TEXT,
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY(doc_id, user_id),
        FOREIGN KEY(doc_id) REFERENCES docs(doc_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE collections (
        collection_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        icon TEXT,
        color TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE
      );

      CREATE TABLE collection_fields (
        field_id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        config TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(collection_id) REFERENCES collections(collection_id) ON DELETE CASCADE
      );

      CREATE TABLE records (
        record_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        collection_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(collection_id) REFERENCES collections(collection_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE record_values (
        record_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(record_id, field_id),
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
        FOREIGN KEY(field_id) REFERENCES collection_fields(field_id) ON DELETE CASCADE
      );

      CREATE TABLE record_relations (
        relation_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        from_record_id TEXT NOT NULL,
        to_record_id TEXT NOT NULL,
        via_field_id TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(from_record_id) REFERENCES records(record_id) ON DELETE CASCADE,
        FOREIGN KEY(to_record_id) REFERENCES records(record_id) ON DELETE CASCADE,
        FOREIGN KEY(via_field_id) REFERENCES collection_fields(field_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE views (
        view_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        collection_id TEXT NOT NULL,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        config TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(collection_id) REFERENCES collections(collection_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE record_capabilities (
        record_id TEXT NOT NULL,
        capability_type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(record_id, capability_type),
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE
      );

      CREATE TABLE task_state (
        record_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        priority TEXT,
        completed_at TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE
      );

      CREATE TABLE assignments (
        record_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        assigned_at TEXT NOT NULL,
        PRIMARY KEY(record_id, user_id),
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE event_state (
        record_id TEXT PRIMARY KEY,
        start_dt TEXT NOT NULL,
        end_dt TEXT NOT NULL,
        timezone TEXT NOT NULL,
        location TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE
      );

      CREATE TABLE event_participants (
        record_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT,
        added_at TEXT NOT NULL,
        PRIMARY KEY(record_id, user_id),
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE recurrence_rules (
        record_id TEXT PRIMARY KEY,
        rule_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE
      );

      CREATE TABLE reminders (
        reminder_id TEXT PRIMARY KEY,
        record_id TEXT NOT NULL,
        remind_at TEXT NOT NULL,
        channels TEXT NOT NULL,
        created_at TEXT NOT NULL,
        fired_at TEXT,
        FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE
      );

      CREATE TABLE files (
        file_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        asset_root_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        provider_path TEXT NOT NULL,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        hash TEXT,
        metadata_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(asset_root_id) REFERENCES asset_roots(asset_root_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE file_blobs (
        file_id TEXT PRIMARY KEY,
        storage_pointer TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(file_id) REFERENCES files(file_id) ON DELETE CASCADE
      );

      CREATE TABLE entity_attachments (
        attachment_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        asset_root_id TEXT NOT NULL,
        asset_path TEXT NOT NULL,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        metadata_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(asset_root_id) REFERENCES asset_roots(asset_root_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE asset_roots (
        asset_root_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        root_path TEXT NOT NULL,
        connection_ref TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE
      );

      CREATE TABLE comments (
        comment_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        author_user_id TEXT NOT NULL,
        target_entity_type TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(author_user_id) REFERENCES users(user_id)
      );

      CREATE TABLE comment_anchors (
        comment_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        anchor_payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(comment_id) REFERENCES comments(comment_id) ON DELETE CASCADE,
        FOREIGN KEY(doc_id) REFERENCES docs(doc_id) ON DELETE CASCADE
      );

      CREATE TABLE mentions (
        mention_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        source_entity_type TEXT NOT NULL,
        source_entity_id TEXT NOT NULL,
        target_entity_type TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        context TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE
      );

      CREATE TABLE timeline_events (
        timeline_event_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        primary_entity_type TEXT NOT NULL,
        primary_entity_id TEXT NOT NULL,
        secondary_entities_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(actor_user_id) REFERENCES users(user_id)
      );

      CREATE TABLE notifications (
        notification_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('mention', 'assignment', 'reminder', 'comment_reply', 'automation')),
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        read_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE
      );

      CREATE TABLE automation_rules (
        automation_rule_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        trigger_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(created_by) REFERENCES users(user_id)
      );

      CREATE TABLE automation_runs (
        automation_run_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        automation_rule_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'failed')),
        input_event_json TEXT NOT NULL,
        output_json TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
        FOREIGN KEY(automation_rule_id) REFERENCES automation_rules(automation_rule_id) ON DELETE CASCADE
      );

      CREATE TRIGGER pane_members_must_be_project_members
      BEFORE INSERT ON pane_members
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM panes p
              JOIN project_members pm ON pm.project_id = p.project_id
              WHERE p.pane_id = NEW.pane_id
                AND pm.user_id = NEW.user_id
                AND pm.active = 1
            )
            THEN RAISE(ABORT, 'pane_members must be a subset of project_members')
          END;
      END;

      CREATE TRIGGER records_collection_project_consistency_insert
      BEFORE INSERT ON records
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM collections c
              WHERE c.collection_id = NEW.collection_id
                AND c.project_id = NEW.project_id
            )
            THEN RAISE(ABORT, 'records.project_id must match collections.project_id')
          END;
      END;

      CREATE TRIGGER records_collection_project_consistency_update
      BEFORE UPDATE OF project_id, collection_id ON records
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM collections c
              WHERE c.collection_id = NEW.collection_id
                AND c.project_id = NEW.project_id
            )
            THEN RAISE(ABORT, 'records.project_id must match collections.project_id')
          END;
      END;

      CREATE TRIGGER record_relations_project_consistency_insert
      BEFORE INSERT ON record_relations
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM records rf
              JOIN records rt ON rt.record_id = NEW.to_record_id
              WHERE rf.record_id = NEW.from_record_id
                AND rf.project_id = NEW.project_id
                AND rt.project_id = NEW.project_id
            )
            THEN RAISE(ABORT, 'record_relations records must match relation project_id')
          END;
      END;

      CREATE TRIGGER record_relations_project_consistency_update
      BEFORE UPDATE OF project_id, from_record_id, to_record_id ON record_relations
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM records rf
              JOIN records rt ON rt.record_id = NEW.to_record_id
              WHERE rf.record_id = NEW.from_record_id
                AND rf.project_id = NEW.project_id
                AND rt.project_id = NEW.project_id
            )
            THEN RAISE(ABORT, 'record_relations records must match relation project_id')
          END;
      END;

      CREATE TRIGGER comment_anchor_requires_doc_target
      BEFORE INSERT ON comment_anchors
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN NOT EXISTS (
              SELECT 1
              FROM comments c
              WHERE c.comment_id = NEW.comment_id
                AND c.target_entity_type = 'doc'
                AND c.target_entity_id = NEW.doc_id
            )
            THEN RAISE(ABORT, 'comment_anchors require doc target')
          END;
      END;

      CREATE TRIGGER comment_anchor_requires_node_key_insert
      BEFORE INSERT ON comment_anchors
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN COALESCE(json_extract(NEW.anchor_payload, '$.kind'), '') != 'node'
              OR COALESCE(json_extract(NEW.anchor_payload, '$.nodeKey'), '') = ''
            THEN RAISE(ABORT, 'comment_anchors must be node-key anchors')
          END;
      END;

      CREATE TRIGGER comment_anchor_requires_node_key_update
      BEFORE UPDATE OF anchor_payload ON comment_anchors
      FOR EACH ROW
      BEGIN
        SELECT
          CASE
            WHEN COALESCE(json_extract(NEW.anchor_payload, '$.kind'), '') != 'node'
              OR COALESCE(json_extract(NEW.anchor_payload, '$.nodeKey'), '') = ''
            THEN RAISE(ABORT, 'comment_anchors must be node-key anchors')
          END;
      END;

      CREATE INDEX idx_project_members_user_project ON project_members(user_id, project_id);
      CREATE INDEX idx_pane_members_user_pane ON pane_members(user_id, pane_id);
      CREATE INDEX idx_panes_project_sort ON panes(project_id, sort_order);
      CREATE UNIQUE INDEX idx_docs_pane_unique ON docs(pane_id);
      CREATE INDEX idx_records_project_collection_updated ON records(project_id, collection_id, updated_at DESC);
      CREATE INDEX idx_record_values_field_record ON record_values(field_id, record_id);
      CREATE INDEX idx_record_values_record_field ON record_values(record_id, field_id);
      CREATE INDEX idx_record_relations_project_from ON record_relations(project_id, from_record_id);
      CREATE INDEX idx_record_relations_project_to ON record_relations(project_id, to_record_id);
      CREATE UNIQUE INDEX idx_record_relations_unique_edge ON record_relations(project_id, from_record_id, to_record_id, via_field_id);
      CREATE INDEX idx_views_project_collection_type ON views(project_id, collection_id, type);
      CREATE INDEX idx_event_state_start ON event_state(start_dt);
      CREATE INDEX idx_event_participants_user_record ON event_participants(user_id, record_id);
      CREATE INDEX idx_attachments_entity_lookup ON entity_attachments(project_id, entity_type, entity_id);
      CREATE INDEX idx_attachments_asset_lookup ON entity_attachments(asset_root_id, asset_path);
      CREATE INDEX idx_files_project_asset_path ON files(project_id, asset_root_id, provider_path);
      CREATE INDEX idx_comments_entity_lookup ON comments(project_id, target_entity_type, target_entity_id, created_at DESC);
      CREATE INDEX idx_mentions_target_lookup ON mentions(project_id, target_entity_type, target_entity_id);
      CREATE INDEX idx_timeline_project_created ON timeline_events(project_id, created_at DESC);
      CREATE INDEX idx_timeline_primary_lookup ON timeline_events(project_id, primary_entity_type, primary_entity_id, created_at DESC);
      CREATE INDEX idx_notifications_user_unread_created ON notifications(user_id, read_at, created_at DESC);
      CREATE INDEX idx_automation_runs_rule_started ON automation_runs(automation_rule_id, started_at DESC);
    `);

    db.prepare('INSERT INTO schema_version (id, version, updated_at) VALUES (1, 1, ?)').run(nowIso());

    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
      db.exec('PRAGMA foreign_keys = ON;');
    } catch {
      // no-op
    }
    throw error;
  }
};

const schemaReady = () => {
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row.name),
  );

  for (const name of CONTRACT_TABLES) {
    if (!tables.has(name)) {
      return false;
    }
  }

  const versionRow = db.prepare('SELECT version FROM schema_version WHERE id = 1').get();
  return Number(versionRow?.version) === 1;
};

if (!schemaReady()) {
  if (!HUB_API_ALLOW_SCHEMA_RESET) {
    throw new Error('Contract schema mismatch. Set HUB_API_ALLOW_SCHEMA_RESET=true to recreate schema v1.');
  }
  resetSchemaToContractV1();
}

const ensureRelationUniqueEdgeIndex = () => {
  const indexExists = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_record_relations_unique_edge'")
    .get();
  if (indexExists) {
    return;
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    // Keep the earliest inserted edge and remove duplicate rows before applying unique index.
    db.exec(`
      DELETE FROM record_relations
      WHERE rowid NOT IN (
        SELECT MIN(rowid)
        FROM record_relations
        GROUP BY project_id, from_record_id, to_record_id, via_field_id
      );
    `);
    db.exec(`
      CREATE UNIQUE INDEX idx_record_relations_unique_edge
      ON record_relations(project_id, from_record_id, to_record_id, via_field_id);
    `);
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // no-op
    }
    throw error;
  }
};

ensureRelationUniqueEdgeIndex();

const ensureRecordProvenanceSchema = () => {
  const recordProvenanceTableSql = `
    CREATE TABLE IF NOT EXISTS record_provenance (
      record_id TEXT PRIMARY KEY,
      source_pane_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
      FOREIGN KEY(source_pane_id) REFERENCES panes(pane_id) ON DELETE SET NULL,
      FOREIGN KEY(created_by) REFERENCES users(user_id)
    );
  `;
  const paneDeleteAction = () => {
    try {
      const foreignKeys = db.prepare('PRAGMA foreign_key_list(record_provenance)').all();
      const paneForeignKey = foreignKeys.find(
        (row) => asText(row.from) === 'source_pane_id' && asText(row.table) === 'panes',
      );
      return asText(paneForeignKey?.on_delete).toUpperCase();
    } catch {
      return '';
    }
  };
  const sourcePaneAllowsNull = () => {
    try {
      const columns = db.prepare('PRAGMA table_info(record_provenance)').all();
      const sourcePaneColumn = columns.find((row) => asText(row.name) === 'source_pane_id');
      return Number(sourcePaneColumn?.notnull || 0) === 0;
    } catch {
      return false;
    }
  };

  db.exec(recordProvenanceTableSql);
  if (paneDeleteAction() !== 'SET NULL' || !sourcePaneAllowsNull()) {
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE record_provenance_next (
          record_id TEXT PRIMARY KEY,
          source_pane_id TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
          FOREIGN KEY(source_pane_id) REFERENCES panes(pane_id) ON DELETE SET NULL,
          FOREIGN KEY(created_by) REFERENCES users(user_id)
        );
        INSERT INTO record_provenance_next (record_id, source_pane_id, created_by, created_at)
        SELECT record_id, source_pane_id, created_by, created_at
        FROM record_provenance;
        DROP TABLE record_provenance;
        ALTER TABLE record_provenance_next RENAME TO record_provenance;
      `);
      db.exec('COMMIT;');
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // no-op
      }
      throw error;
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_record_provenance_source_pane ON record_provenance(source_pane_id, record_id);');
};

ensureRecordProvenanceSchema();

const ensureTaskOriginSchema = () => {
  const taskOriginsTableSql = `
    CREATE TABLE IF NOT EXISTS task_origins (
      record_id TEXT PRIMARY KEY,
      origin_kind TEXT NOT NULL CHECK (origin_kind IN ('pane', 'project', 'personal')),
      source_pane_id TEXT,
      source_view_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
      FOREIGN KEY(source_pane_id) REFERENCES panes(pane_id) ON DELETE SET NULL,
      FOREIGN KEY(created_by) REFERENCES users(user_id)
    );
  `;
  const ensureTaskOriginIndexesAndBackfill = () => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_task_origins_source_pane ON task_origins(source_pane_id, record_id);
      CREATE INDEX IF NOT EXISTS idx_task_origins_origin_kind ON task_origins(origin_kind, record_id);
      INSERT OR IGNORE INTO task_origins (record_id, origin_kind, source_pane_id, source_view_id, created_by, created_at)
      SELECT
        ts.record_id,
        CASE WHEN rp.record_id IS NOT NULL THEN 'pane' ELSE 'project' END,
        rp.source_pane_id,
        NULL,
        r.created_by,
        r.created_at
      FROM task_state ts
      JOIN records r ON r.record_id = ts.record_id
      LEFT JOIN record_provenance rp ON rp.record_id = ts.record_id;
    `);
  };
  const paneDeleteAction = () => {
    try {
      const foreignKeys = db.prepare('PRAGMA foreign_key_list(task_origins)').all();
      const paneForeignKey = foreignKeys.find(
        (row) => asText(row.from) === 'source_pane_id' && asText(row.table) === 'panes',
      );
      return asText(paneForeignKey?.on_delete).toUpperCase();
    } catch {
      return '';
    }
  };

  db.exec(taskOriginsTableSql);
  if (paneDeleteAction() !== 'SET NULL') {
    db.exec('BEGIN;');
    try {
      db.exec(`
        CREATE TABLE task_origins_next (
          record_id TEXT PRIMARY KEY,
          origin_kind TEXT NOT NULL CHECK (origin_kind IN ('pane', 'project', 'personal')),
          source_pane_id TEXT,
          source_view_id TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(record_id) REFERENCES records(record_id) ON DELETE CASCADE,
          FOREIGN KEY(source_pane_id) REFERENCES panes(pane_id) ON DELETE SET NULL,
          FOREIGN KEY(created_by) REFERENCES users(user_id)
        );
        INSERT INTO task_origins_next (record_id, origin_kind, source_pane_id, source_view_id, created_by, created_at)
        SELECT record_id, origin_kind, source_pane_id, source_view_id, created_by, created_at
        FROM task_origins;
        DROP TABLE task_origins;
        ALTER TABLE task_origins_next RENAME TO task_origins;
      `);
      db.exec('COMMIT;');
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // no-op
      }
      throw error;
    }
  }
  ensureTaskOriginIndexesAndBackfill();
};

ensureTaskOriginSchema();

const ensurePersonalTaskSpaceSchema = () => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS personal_task_spaces (
      user_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL UNIQUE,
      collection_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(user_id) ON DELETE CASCADE,
      FOREIGN KEY(project_id) REFERENCES projects(project_id) ON DELETE CASCADE,
      FOREIGN KEY(collection_id) REFERENCES collections(collection_id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_personal_task_spaces_project ON personal_task_spaces(project_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_personal_task_spaces_collection ON personal_task_spaces(collection_id);
  `);
};

ensurePersonalTaskSpaceSchema();

const ensureProjectMemberActiveSchema = () => {
  const columns = db.prepare('PRAGMA table_info(project_members)').all();
  if (!columns.some((column) => asText(column.name) === 'active')) {
    db.exec('ALTER TABLE project_members ADD COLUMN active INTEGER NOT NULL DEFAULT 1;');
  }
  db.exec(`
    UPDATE project_members
    SET active = COALESCE(active, 1);
    DROP TRIGGER IF EXISTS pane_members_must_be_project_members;
    CREATE TRIGGER pane_members_must_be_project_members
    BEFORE INSERT ON pane_members
    FOR EACH ROW
    BEGIN
      SELECT
        CASE
          WHEN NOT EXISTS (
            SELECT 1
            FROM panes p
            JOIN project_members pm ON pm.project_id = p.project_id
            WHERE p.pane_id = NEW.pane_id
              AND pm.user_id = NEW.user_id
              AND pm.active = 1
          )
          THEN RAISE(ABORT, 'pane_members must be a subset of project_members')
        END;
    END;
  `);
};

ensureProjectMemberActiveSchema();

const newId = (prefix) => `${prefix}_${randomUUID()}`;

const userByKcSubStmt = db.prepare('SELECT * FROM users WHERE kc_sub = ?');
const userByIdStmt = db.prepare('SELECT * FROM users WHERE user_id = ?');
const insertUserStmt = db.prepare(`
  INSERT INTO users (user_id, kc_sub, display_name, email, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const updateUserStmt = db.prepare(`
  UPDATE users
  SET display_name = ?, email = ?, updated_at = ?
  WHERE user_id = ?
`);

const projectMembershipsByUserStmt = db.prepare(`
  SELECT project_id, role, joined_at
  FROM project_members
  WHERE user_id = ?
    AND active = 1
    AND project_id NOT IN (SELECT project_id FROM personal_task_spaces)
  ORDER BY joined_at ASC
`);

const projectByIdStmt = db.prepare('SELECT * FROM projects WHERE project_id = ?');
const projectForMemberStmt = db.prepare(`
  SELECT p.*, pm.role AS membership_role, pm.joined_at
  FROM projects p
  JOIN project_members pm ON pm.project_id = p.project_id
  WHERE p.project_id = ? AND pm.user_id = ? AND pm.active = 1
`);
const listProjectsForUserStmt = db.prepare(`
  SELECT p.*, pm.role AS membership_role, pm.joined_at
  FROM projects p
  JOIN project_members pm ON pm.project_id = p.project_id
  WHERE pm.user_id = ?
    AND pm.active = 1
    AND p.project_id NOT IN (SELECT project_id FROM personal_task_spaces)
  ORDER BY p.updated_at DESC
`);
const personalTaskSpaceByUserStmt = db.prepare('SELECT * FROM personal_task_spaces WHERE user_id = ?');
const personalTaskSpaceByProjectStmt = db.prepare('SELECT * FROM personal_task_spaces WHERE project_id = ?');
const insertPersonalTaskSpaceStmt = db.prepare(`
  INSERT INTO personal_task_spaces (user_id, project_id, collection_id, created_at)
  VALUES (?, ?, ?, ?)
`);
const projectMembersByProjectStmt = db.prepare(`
  SELECT pm.project_id, pm.user_id, pm.role, pm.joined_at, u.display_name, u.email
  FROM project_members pm
  JOIN users u ON u.user_id = pm.user_id
  WHERE pm.project_id = ?
    AND pm.active = 1
  ORDER BY pm.joined_at ASC
`);
const insertProjectStmt = db.prepare(`
  INSERT INTO projects (project_id, name, created_by, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
`);
const insertProjectMemberStmt = db.prepare(`
  INSERT INTO project_members (project_id, user_id, role, joined_at, active)
  VALUES (?, ?, ?, ?, 1)
  ON CONFLICT(project_id, user_id) DO UPDATE SET
    role = excluded.role,
    joined_at = excluded.joined_at,
    active = 1
`);
const deactivateProjectMemberStmt = db.prepare(`
  UPDATE project_members
  SET active = 0
  WHERE project_id = ? AND user_id = ?
`);

const paneByIdStmt = db.prepare('SELECT * FROM panes WHERE pane_id = ?');
const paneDocByPaneStmt = db.prepare('SELECT * FROM docs WHERE pane_id = ?');
const paneMembersStmt = db.prepare(`
  SELECT pm.user_id, u.display_name
  FROM pane_members pm
  JOIN users u ON u.user_id = pm.user_id
  WHERE pm.pane_id = ?
  ORDER BY pm.joined_at ASC
`);
const paneMembershipExistsStmt = db.prepare('SELECT 1 AS ok FROM pane_members WHERE pane_id = ? AND user_id = ? LIMIT 1');
const projectMembershipExistsStmt = db.prepare(`
  SELECT 1 AS ok
  FROM project_members
  WHERE project_id = ? AND user_id = ? AND active = 1
  LIMIT 1
`);
const projectMembershipRoleStmt = db.prepare(`
  SELECT role
  FROM project_members
  WHERE project_id = ? AND user_id = ? AND active = 1
  LIMIT 1
`);
const activeOwnerCountByProjectStmt = db.prepare(`
  SELECT COUNT(*) AS count
  FROM project_members
  WHERE project_id = ? AND role = 'owner' AND active = 1
`);
const paneListForProjectStmt = db.prepare(`
  SELECT p.*
  FROM panes p
  WHERE p.project_id = ?
  ORDER BY p.sort_order ASC, p.created_at ASC
`);
const paneNextSortStmt = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM panes WHERE project_id = ?');
const insertPaneStmt = db.prepare(`
  INSERT INTO panes (pane_id, project_id, name, sort_order, pinned, layout_config, created_by, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const updatePaneStmt = db.prepare(`
  UPDATE panes
  SET name = ?, sort_order = ?, pinned = ?, layout_config = ?, updated_at = ?
  WHERE pane_id = ?
`);
const deletePaneStmt = db.prepare('DELETE FROM panes WHERE pane_id = ?');
const insertPaneMemberStmt = db.prepare('INSERT OR REPLACE INTO pane_members (pane_id, user_id, joined_at) VALUES (?, ?, ?)');
const deletePaneMemberStmt = db.prepare('DELETE FROM pane_members WHERE pane_id = ? AND user_id = ?');

const insertDocStmt = db.prepare('INSERT INTO docs (doc_id, pane_id, created_at, updated_at) VALUES (?, ?, ?, ?)');
const insertDocStorageStmt = db.prepare('INSERT INTO doc_storage (doc_id, snapshot_version, snapshot_payload, updated_at) VALUES (?, ?, ?, ?)');
const docByIdStmt = db.prepare(`
  SELECT d.doc_id, d.pane_id, d.created_at, d.updated_at, ds.snapshot_version, ds.snapshot_payload, ds.updated_at AS storage_updated_at
  FROM docs d
  LEFT JOIN doc_storage ds ON ds.doc_id = d.doc_id
  WHERE d.doc_id = ?
`);
const paneForDocStmt = db.prepare(`
  SELECT d.doc_id, d.pane_id, p.project_id
  FROM docs d
  JOIN panes p ON p.pane_id = d.pane_id
  WHERE d.doc_id = ?
`);
const updateDocStorageStmt = db.prepare(`
  UPDATE doc_storage
  SET snapshot_version = ?, snapshot_payload = ?, updated_at = ?
  WHERE doc_id = ?
`);
const updateDocTimestampStmt = db.prepare('UPDATE docs SET updated_at = ? WHERE doc_id = ?');
const upsertDocPresenceStmt = db.prepare(`
  INSERT INTO doc_presence (doc_id, user_id, cursor_payload, last_seen_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(doc_id, user_id)
  DO UPDATE SET cursor_payload = excluded.cursor_payload, last_seen_at = excluded.last_seen_at
`);

const collectionsByProjectStmt = db.prepare('SELECT * FROM collections WHERE project_id = ? ORDER BY created_at ASC');
const collectionByIdStmt = db.prepare('SELECT * FROM collections WHERE collection_id = ?');
const collectionByNameStmt = db.prepare('SELECT * FROM collections WHERE project_id = ? AND name = ? LIMIT 1');
const insertCollectionStmt = db.prepare(`
  INSERT INTO collections (collection_id, project_id, name, icon, color, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const fieldsByCollectionStmt = db.prepare('SELECT * FROM collection_fields WHERE collection_id = ? ORDER BY sort_order ASC, created_at ASC');
const fieldByIdStmt = db.prepare('SELECT * FROM collection_fields WHERE field_id = ?');
const nextFieldSortStmt = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_sort FROM collection_fields WHERE collection_id = ?');
const insertFieldStmt = db.prepare(`
  INSERT INTO collection_fields (field_id, collection_id, name, type, config, sort_order, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const recordByIdStmt = db.prepare('SELECT * FROM records WHERE record_id = ?');
const recordsByCollectionStmt = db.prepare(`
  SELECT *
  FROM records
  WHERE project_id = ? AND collection_id = ? AND archived_at IS NULL
  ORDER BY updated_at DESC, record_id DESC
`);
const insertRecordStmt = db.prepare(`
  INSERT INTO records (record_id, project_id, collection_id, title, created_by, created_at, updated_at, archived_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
`);
const insertRecordProvenanceStmt = db.prepare(`
  INSERT OR REPLACE INTO record_provenance (record_id, source_pane_id, created_by, created_at)
  VALUES (?, ?, ?, ?)
`);
const insertTaskOriginStmt = db.prepare(`
  INSERT OR REPLACE INTO task_origins (record_id, origin_kind, source_pane_id, source_view_id, created_by, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const updateRecordStmt = db.prepare(`
  UPDATE records
  SET title = ?, updated_at = ?, archived_at = ?
  WHERE record_id = ?
`);
const upsertRecordValueStmt = db.prepare(`
  INSERT INTO record_values (record_id, field_id, value_json, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(record_id, field_id)
  DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
`);
const valuesByRecordStmt = db.prepare('SELECT * FROM record_values WHERE record_id = ?');

const insertRelationStmt = db.prepare(`
  INSERT INTO record_relations (relation_id, project_id, from_record_id, to_record_id, via_field_id, created_by, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const relationByIdStmt = db.prepare('SELECT * FROM record_relations WHERE relation_id = ?');
const relationByEdgeStmt = db.prepare(`
  SELECT relation_id
  FROM record_relations
  WHERE project_id = ? AND from_record_id = ? AND to_record_id = ? AND via_field_id = ?
  LIMIT 1
`);
const deleteRelationStmt = db.prepare('DELETE FROM record_relations WHERE relation_id = ?');
const outgoingRelationsStmt = db.prepare(`
  SELECT
    rr.*,
    tr.title AS to_record_title,
    tr.collection_id AS to_collection_id,
    tc.name AS to_collection_name
  FROM record_relations rr
  JOIN records tr ON tr.record_id = rr.to_record_id
  LEFT JOIN collections tc ON tc.collection_id = tr.collection_id
  WHERE rr.from_record_id = ?
  ORDER BY rr.created_at DESC
`);
const incomingRelationsStmt = db.prepare(`
  SELECT
    rr.*,
    fr.title AS from_record_title,
    fr.collection_id AS from_collection_id,
    fc.name AS from_collection_name
  FROM record_relations rr
  JOIN records fr ON fr.record_id = rr.from_record_id
  LEFT JOIN collections fc ON fc.collection_id = fr.collection_id
  WHERE rr.to_record_id = ?
  ORDER BY rr.created_at DESC
`);

const viewsByProjectStmt = db.prepare('SELECT * FROM views WHERE project_id = ? ORDER BY created_at ASC');
const viewByIdStmt = db.prepare('SELECT * FROM views WHERE view_id = ?');
const insertViewStmt = db.prepare(`
  INSERT INTO views (view_id, project_id, collection_id, type, name, config, created_by, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const mentionSearchUsersStmt = db.prepare(`
  SELECT u.user_id, u.display_name, u.email
  FROM project_members pm
  JOIN users u ON u.user_id = pm.user_id
  WHERE pm.project_id = ?
    AND pm.active = 1
    AND (
      ? = ''
      OR LOWER(u.display_name) LIKE ?
      OR LOWER(COALESCE(u.email, '')) LIKE ?
    )
  ORDER BY u.display_name COLLATE NOCASE ASC
  LIMIT ?
`);
const mentionSearchRecordsStmt = db.prepare(`
  SELECT r.record_id, r.title, r.collection_id, c.name AS collection_name
  FROM records r
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  WHERE r.project_id = ? AND r.archived_at IS NULL
    AND (
      ? = ''
      OR LOWER(r.title) LIKE ?
    )
  ORDER BY r.updated_at DESC
  LIMIT ?
`);
const relationSearchRecordsStmt = db.prepare(`
  SELECT r.record_id, r.title, r.collection_id, c.name AS collection_name, c.icon AS collection_icon
  FROM records r
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  WHERE r.project_id = ? AND r.archived_at IS NULL
    AND (
      ? = ''
      OR LOWER(r.title) LIKE ?
    )
    AND (
      ? = ''
      OR r.collection_id = ?
    )
    AND (
      ? = ''
      OR r.record_id != ?
    )
  ORDER BY r.updated_at DESC
  LIMIT ?
`);
const taskRowsByProjectStmt = db.prepare(`
  SELECT
    r.*,
    c.name AS collection_name,
    ts.status AS task_status,
    ts.priority AS task_priority,
    ts.completed_at AS task_completed_at,
    ts.updated_at AS task_updated_at
  FROM records r
  JOIN task_state ts ON ts.record_id = r.record_id
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  WHERE r.project_id = ? AND r.archived_at IS NULL
  ORDER BY
    CASE WHEN ts.completed_at IS NULL THEN 0 ELSE 1 END ASC,
    COALESCE(ts.updated_at, r.updated_at) DESC,
    r.record_id DESC
`);
const taskRowsByAssigneeStmt = db.prepare(`
  SELECT
    r.*,
    p.name AS project_name,
    c.name AS collection_name,
    ts.status AS task_status,
    ts.priority AS task_priority,
    ts.completed_at AS task_completed_at,
    ts.updated_at AS task_updated_at,
    a.assigned_at AS assigned_at
  FROM assignments a
  JOIN records r ON r.record_id = a.record_id
  JOIN task_state ts ON ts.record_id = r.record_id
  JOIN project_members pm ON pm.project_id = r.project_id AND pm.user_id = a.user_id AND pm.active = 1
  LEFT JOIN projects p ON p.project_id = r.project_id
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  WHERE a.user_id = ? AND r.archived_at IS NULL
  ORDER BY
    CASE WHEN ts.completed_at IS NULL THEN 0 ELSE 1 END ASC,
    a.assigned_at DESC,
    COALESCE(ts.updated_at, r.updated_at) DESC,
    r.record_id DESC
  LIMIT ?
`);
const eventRowsByParticipantStmt = db.prepare(`
  SELECT
    r.record_id,
    r.project_id,
    r.collection_id,
    r.title,
    r.updated_at,
    p.name AS project_name,
    c.name AS collection_name,
    es.start_dt,
    es.end_dt,
    es.timezone,
    es.location,
    es.updated_at AS event_updated_at
  FROM event_participants ep
  JOIN records r ON r.record_id = ep.record_id
  JOIN event_state es ON es.record_id = r.record_id
  JOIN project_members pm ON pm.project_id = r.project_id AND pm.user_id = ep.user_id AND pm.active = 1
  LEFT JOIN projects p ON p.project_id = r.project_id
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  WHERE ep.user_id = ? AND r.archived_at IS NULL
    AND COALESCE(julianday(es.end_dt), julianday(es.start_dt)) >= julianday(?)
  ORDER BY
    CASE WHEN julianday(es.start_dt) IS NULL THEN 1 ELSE 0 END ASC,
    julianday(es.start_dt) ASC,
    r.record_id ASC
  LIMIT ?
`);

const insertRecordCapabilityStmt = db.prepare('INSERT OR IGNORE INTO record_capabilities (record_id, capability_type, created_at) VALUES (?, ?, ?)');
const capabilitiesByRecordStmt = db.prepare('SELECT capability_type FROM record_capabilities WHERE record_id = ? ORDER BY capability_type ASC');
const upsertTaskStateStmt = db.prepare(`
  INSERT INTO task_state (record_id, status, priority, completed_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(record_id)
  DO UPDATE SET status = excluded.status, priority = excluded.priority, completed_at = excluded.completed_at, updated_at = excluded.updated_at
`);
const taskStateByRecordStmt = db.prepare('SELECT * FROM task_state WHERE record_id = ?');
const taskOriginByRecordStmt = db.prepare(`
  SELECT
    r.record_id,
    COALESCE(tor.origin_kind, CASE WHEN rp.record_id IS NOT NULL THEN 'pane' ELSE 'project' END) AS origin_kind,
    COALESCE(tor.source_pane_id, rp.source_pane_id) AS source_pane_id,
    tor.source_view_id AS source_view_id
  FROM records r
  LEFT JOIN task_origins tor ON tor.record_id = r.record_id
  LEFT JOIN record_provenance rp ON rp.record_id = r.record_id
  WHERE r.record_id = ?
  LIMIT 1
`);
const taskSummaryRowByRecordStmt = db.prepare(`
  SELECT
    r.*,
    p.name AS project_name,
    c.name AS collection_name,
    ts.status AS task_status,
    ts.priority AS task_priority,
    ts.completed_at AS task_completed_at,
    ts.updated_at AS task_updated_at,
    COALESCE(tor.origin_kind, CASE WHEN rp.record_id IS NOT NULL THEN 'pane' ELSE 'project' END) AS task_origin_kind,
    tor.source_view_id AS task_source_view_id
  FROM records r
  JOIN task_state ts ON ts.record_id = r.record_id
  LEFT JOIN projects p ON p.project_id = r.project_id
  LEFT JOIN collections c ON c.collection_id = r.collection_id
  LEFT JOIN task_origins tor ON tor.record_id = r.record_id
  LEFT JOIN record_provenance rp ON rp.record_id = r.record_id
  WHERE r.record_id = ?
  LIMIT 1
`);
const upsertEventStateStmt = db.prepare(`
  INSERT INTO event_state (record_id, start_dt, end_dt, timezone, location, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(record_id)
  DO UPDATE SET start_dt = excluded.start_dt, end_dt = excluded.end_dt, timezone = excluded.timezone, location = excluded.location, updated_at = excluded.updated_at
`);
const eventStateByRecordStmt = db.prepare('SELECT * FROM event_state WHERE record_id = ?');
const clearEventParticipantsStmt = db.prepare('DELETE FROM event_participants WHERE record_id = ?');
const insertEventParticipantStmt = db.prepare(`
  INSERT OR REPLACE INTO event_participants (record_id, user_id, role, added_at)
  VALUES (?, ?, ?, ?)
`);
const participantsByRecordStmt = db.prepare('SELECT * FROM event_participants WHERE record_id = ? ORDER BY added_at ASC');
const clearAssignmentsStmt = db.prepare('DELETE FROM assignments WHERE record_id = ?');
const insertAssignmentStmt = db.prepare('INSERT OR REPLACE INTO assignments (record_id, user_id, assigned_at) VALUES (?, ?, ?)');
const assignmentsByRecordStmt = db.prepare('SELECT * FROM assignments WHERE record_id = ? ORDER BY assigned_at ASC');
const upsertRecurrenceStmt = db.prepare(`
  INSERT INTO recurrence_rules (record_id, rule_json, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(record_id)
  DO UPDATE SET rule_json = excluded.rule_json, updated_at = excluded.updated_at
`);
const recurrenceByRecordStmt = db.prepare('SELECT * FROM recurrence_rules WHERE record_id = ?');
const clearRemindersStmt = db.prepare('DELETE FROM reminders WHERE record_id = ?');
const insertReminderStmt = db.prepare(`
  INSERT INTO reminders (reminder_id, record_id, remind_at, channels, created_at, fired_at)
  VALUES (?, ?, ?, ?, ?, NULL)
`);
const remindersByRecordStmt = db.prepare('SELECT * FROM reminders WHERE record_id = ? ORDER BY remind_at ASC');

const insertFileStmt = db.prepare(`
  INSERT INTO files (file_id, project_id, asset_root_id, provider, provider_path, name, mime_type, size_bytes, hash, metadata_json, created_by, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const insertFileBlobStmt = db.prepare('INSERT INTO file_blobs (file_id, storage_pointer, created_at) VALUES (?, ?, ?)');
const filesByProjectStmt = db.prepare(`
  SELECT *
  FROM files
  WHERE project_id = ?
  ORDER BY created_at DESC, file_id DESC
`);
const projectScopedFilesByProjectStmt = db.prepare(`
  SELECT f.*
  FROM files f
  LEFT JOIN panes p ON p.pane_id = json_extract(f.metadata_json, '$.pane_id')
  WHERE f.project_id = ?
    AND NOT (
      p.pane_id IS NOT NULL
      AND (
        COALESCE(json_extract(f.metadata_json, '$.scope'), '') = 'pane'
        OR (
          COALESCE(json_extract(f.metadata_json, '$.pane_id'), '') != ''
          AND f.provider_path LIKE 'Pane Files/%'
        )
      )
    )
  ORDER BY f.created_at DESC, f.file_id DESC
`);
const paneScopedFilesByProjectStmt = db.prepare(`
  SELECT f.*
  FROM files f
  LEFT JOIN panes p ON p.pane_id = json_extract(f.metadata_json, '$.pane_id')
  WHERE f.project_id = ?
    AND p.pane_id = ?
    AND (
      COALESCE(json_extract(f.metadata_json, '$.scope'), '') = 'pane'
      OR (
        COALESCE(json_extract(f.metadata_json, '$.pane_id'), '') != ''
        AND f.provider_path LIKE 'Pane Files/%'
      )
    )
  ORDER BY f.created_at DESC, f.file_id DESC
`);

const insertAttachmentStmt = db.prepare(`
  INSERT INTO entity_attachments (
    attachment_id,
    project_id,
    entity_type,
    entity_id,
    provider,
    asset_root_id,
    asset_path,
    name,
    mime_type,
    size_bytes,
    metadata_json,
    created_by,
    created_at
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const deleteAttachmentStmt = db.prepare('DELETE FROM entity_attachments WHERE attachment_id = ?');
const attachmentsByEntityStmt = db.prepare(`
  SELECT ea.*
  FROM entity_attachments ea
  WHERE ea.project_id = ? AND ea.entity_type = ? AND ea.entity_id = ?
  ORDER BY ea.created_at DESC
`);
const attachmentsByProjectStmt = db.prepare(`
  SELECT *
  FROM entity_attachments
  WHERE project_id = ?
  ORDER BY created_at DESC, attachment_id DESC
`);
const attachmentByIdStmt = db.prepare('SELECT * FROM entity_attachments WHERE attachment_id = ?');
const updateFileMetadataStmt = db.prepare('UPDATE files SET metadata_json = ? WHERE file_id = ?');
const updateAttachmentMetadataStmt = db.prepare('UPDATE entity_attachments SET metadata_json = ? WHERE attachment_id = ?');
const recordSourcePaneByRecordStmt = db.prepare(`
  SELECT rp.record_id, rp.source_pane_id AS pane_id, p.name AS pane_name, d.doc_id
  FROM record_provenance rp
  JOIN panes p ON p.pane_id = rp.source_pane_id
  LEFT JOIN docs d ON d.pane_id = p.pane_id
  WHERE rp.record_id = ?
  LIMIT 1
`);
const docSourcePaneByDocStmt = db.prepare(`
  SELECT d.doc_id, p.pane_id, p.name AS pane_name
  FROM docs d
  JOIN panes p ON p.pane_id = d.pane_id
  WHERE d.doc_id = ?
  LIMIT 1
`);
const defaultAssetRootByProjectStmt = db.prepare(`
  SELECT *
  FROM asset_roots
  WHERE project_id = ?
  ORDER BY created_at ASC
  LIMIT 1
`);

const insertAssetRootStmt = db.prepare(`
  INSERT INTO asset_roots (asset_root_id, project_id, provider, root_path, connection_ref, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const assetRootsByProjectStmt = db.prepare('SELECT * FROM asset_roots WHERE project_id = ? ORDER BY created_at ASC');
const assetRootByIdStmt = db.prepare('SELECT * FROM asset_roots WHERE asset_root_id = ?');

const insertCommentStmt = db.prepare(`
  INSERT INTO comments (comment_id, project_id, author_user_id, target_entity_type, target_entity_id, body_json, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const commentByIdStmt = db.prepare('SELECT * FROM comments WHERE comment_id = ?');
const commentsByTargetStmt = db.prepare(`
  SELECT *
  FROM comments
  WHERE project_id = ? AND target_entity_type = ? AND target_entity_id = ?
  ORDER BY created_at ASC
`);
const updateCommentStatusStmt = db.prepare('UPDATE comments SET status = ?, updated_at = ? WHERE comment_id = ?');
const insertCommentAnchorStmt = db.prepare(`
  INSERT INTO comment_anchors (comment_id, doc_id, anchor_payload, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
`);
const commentAnchorsByDocStmt = db.prepare(`
  SELECT ca.*, c.body_json, c.status, c.author_user_id, c.created_at AS comment_created_at
  FROM comment_anchors ca
  JOIN comments c ON c.comment_id = ca.comment_id
  WHERE ca.doc_id = ?
  ORDER BY ca.created_at ASC
`);

const insertMentionStmt = db.prepare(`
  INSERT INTO mentions (mention_id, project_id, source_entity_type, source_entity_id, target_entity_type, target_entity_id, context, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
const mentionsBySourceStmt = db.prepare(`
  SELECT * FROM mentions
  WHERE project_id = ? AND source_entity_type = ? AND source_entity_id = ?
  ORDER BY created_at ASC
`);
const deleteMentionByIdStmt = db.prepare('DELETE FROM mentions WHERE mention_id = ?');
const updateMentionContextStmt = db.prepare('UPDATE mentions SET context = ? WHERE mention_id = ?');
const mentionsByTargetStmt = db.prepare(`
  SELECT
    m.*,
    d.pane_id AS source_doc_pane_id,
    p.name AS source_doc_pane_name,
    c.target_entity_type AS source_comment_target_entity_type,
    c.target_entity_id AS source_comment_target_entity_id,
    c.author_user_id AS source_comment_author_user_id,
    cdoc.doc_id AS source_comment_doc_id,
    cp.pane_id AS source_comment_pane_id,
    cp.name AS source_comment_pane_name,
    ca.anchor_payload AS source_comment_anchor_payload
  FROM mentions m
  LEFT JOIN docs d ON m.source_entity_type = 'doc' AND d.doc_id = m.source_entity_id
  LEFT JOIN panes p ON p.pane_id = d.pane_id
  LEFT JOIN comments c ON m.source_entity_type = 'comment' AND c.comment_id = m.source_entity_id
  LEFT JOIN docs cdoc ON c.target_entity_type = 'doc' AND cdoc.doc_id = c.target_entity_id
  LEFT JOIN panes cp ON cp.pane_id = cdoc.pane_id
  LEFT JOIN comment_anchors ca ON ca.comment_id = c.comment_id
  WHERE m.project_id = ? AND m.target_entity_type = ? AND m.target_entity_id = ?
  ORDER BY m.created_at DESC
`);

const insertTimelineStmt = db.prepare(`
  INSERT INTO timeline_events (
    timeline_event_id,
    project_id,
    actor_user_id,
    event_type,
    primary_entity_type,
    primary_entity_id,
    secondary_entities_json,
    summary_json,
    created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const timelineByProjectStmt = db.prepare(`
  SELECT *
  FROM timeline_events
  WHERE project_id = ?
  ORDER BY created_at DESC, timeline_event_id DESC
`);
const timelineByPrimaryEntityStmt = db.prepare(`
  SELECT *
  FROM timeline_events
  WHERE project_id = ? AND primary_entity_type = ? AND primary_entity_id = ?
  ORDER BY created_at DESC
  LIMIT 100
`);

const insertNotificationStmt = db.prepare(`
  INSERT INTO notifications (
    notification_id,
    project_id,
    user_id,
    reason,
    entity_type,
    entity_id,
    payload_json,
    read_at,
    created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
`);
const notificationsByUserStmt = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?');
const unreadNotificationsByUserStmt = db.prepare(
  'SELECT * FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT ?',
);
const notificationByIdStmt = db.prepare('SELECT * FROM notifications WHERE notification_id = ?');
const markNotificationReadStmt = db.prepare('UPDATE notifications SET read_at = ? WHERE notification_id = ? AND user_id = ?');

const insertAutomationRuleStmt = db.prepare(`
  INSERT INTO automation_rules (
    automation_rule_id,
    project_id,
    name,
    enabled,
    trigger_json,
    actions_json,
    created_by,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const automationRulesByProjectStmt = db.prepare('SELECT * FROM automation_rules WHERE project_id = ? ORDER BY created_at DESC');
const automationRuleByIdStmt = db.prepare('SELECT * FROM automation_rules WHERE automation_rule_id = ?');
const updateAutomationRuleStmt = db.prepare(`
  UPDATE automation_rules
  SET name = ?, enabled = ?, trigger_json = ?, actions_json = ?, updated_at = ?
  WHERE automation_rule_id = ?
`);
const deleteAutomationRuleStmt = db.prepare('DELETE FROM automation_rules WHERE automation_rule_id = ?');
const automationRunsByProjectStmt = db.prepare('SELECT * FROM automation_runs WHERE project_id = ? ORDER BY started_at DESC, automation_run_id DESC');

const ensureProjectMembership = (userId, projectId) => {
  const membership = projectMembershipExistsStmt.get(projectId, userId);
  if (!membership?.ok) {
    return { status: 403, code: 'forbidden', message: 'Project membership required.' };
  }
  return null;
};

const ensureProjectAdminMembership = (userId, projectId) => {
  const membershipRole = asText(projectMembershipRoleStmt.get(projectId, userId)?.role);
  if (membershipRole !== 'owner' && membershipRole !== 'admin') {
    return { status: 403, code: 'forbidden', message: 'Project owner or admin access required.' };
  }
  return null;
};

const ensurePaneMembership = (userId, paneId) => {
  const membership = paneMembershipExistsStmt.get(paneId, userId);
  if (!membership?.ok) {
    return { status: 403, code: 'forbidden', message: 'Pane membership required.' };
  }
  return null;
};

const requireProjectMember = (projectId, userId) => {
  const error = ensureProjectMembership(userId, projectId);
  if (error) {
    return { error };
  }
  return { project_id: projectId };
};

const requirePaneMember = (paneId, userId) => {
  const pane = paneByIdStmt.get(paneId);
  if (!pane) {
    return { error: { status: 404, code: 'not_found', message: 'Pane not found.' } };
  }

  const projectGate = requireProjectMember(pane.project_id, userId);
  if (projectGate.error) {
    return projectGate;
  }

  const paneGate = ensurePaneMembership(userId, paneId);
  if (paneGate) {
    return { error: paneGate };
  }

  return {
    pane_id: paneId,
    project_id: pane.project_id,
  };
};

const requirePaneReadable = (paneId, userId) => {
  const pane = paneByIdStmt.get(paneId);
  if (!pane) {
    return { error: { status: 404, code: 'not_found', message: 'Pane not found.' } };
  }

  const projectGate = requireProjectMember(pane.project_id, userId);
  if (projectGate.error) {
    return projectGate;
  }

  return {
    pane_id: paneId,
    project_id: pane.project_id,
    can_edit: !ensurePaneMembership(userId, paneId),
  };
};

const requireDocReadable = (docId, userId) => {
  const doc = paneForDocStmt.get(docId);
  if (!doc) {
    return { error: { status: 404, code: 'not_found', message: 'Doc not found.' } };
  }

  const projectGate = requireProjectMember(doc.project_id, userId);
  if (projectGate.error) {
    return projectGate;
  }

  return {
    doc_id: doc.doc_id,
    pane_id: doc.pane_id,
    project_id: doc.project_id,
    can_edit: !ensurePaneMembership(userId, doc.pane_id),
  };
};

const requireDocEditable = (docId, userId) => {
  const docGate = requireDocReadable(docId, userId);
  if (docGate.error) {
    return docGate;
  }

  const paneGate = ensurePaneMembership(userId, docGate.pane_id);
  if (paneGate) {
    return { error: paneGate };
  }

  return docGate;
};

const requireEditablePaneInProject = (
  projectId,
  paneId,
  userId,
  {
    required = true,
    fieldName = 'pane_id',
    missingMessage = 'Only pane editors can make this change.',
    forbiddenMessage = 'Only pane editors can make this change.',
  } = {},
) => {
  const normalizedPaneId = asText(paneId);
  if (!normalizedPaneId) {
    if (!required) {
      return { pane_id: null, project_id: projectId };
    }
    return {
      error: {
        status: 403,
        code: 'pane_edit_required',
        message: missingMessage,
      },
    };
  }

  const paneGate = requirePaneMember(normalizedPaneId, userId);
  if (paneGate.error) {
    if (paneGate.error.status === 403) {
      return {
        error: {
          status: 403,
          code: 'pane_edit_required',
          message: forbiddenMessage,
        },
      };
    }
    return paneGate;
  }

  if (paneGate.project_id !== projectId) {
    return {
      error: {
        status: 400,
        code: 'invalid_input',
        message: `${fieldName} must belong to the same project.`,
      },
    };
  }

  return paneGate;
};

const mutationContextPaneIdFromPayload = (payload) => asText(payload?.mutation_context_pane_id);

const requirePaneOriginMutationContext = (projectId, sourcePaneId, mutationContextPaneId, userId) => {
  const normalizedSourcePaneId = asText(sourcePaneId);
  if (!normalizedSourcePaneId) {
    return {
      error: {
        status: 409,
        code: 'pane_edit_required',
        message: 'This item no longer has an editable source pane.',
      },
    };
  }

  const normalizedMutationContextPaneId = asText(mutationContextPaneId);
  if (!normalizedMutationContextPaneId) {
    return {
      error: {
        status: 403,
        code: 'pane_edit_required',
        message: 'Open this item from its editable pane to make this change.',
      },
    };
  }

  if (normalizedMutationContextPaneId !== normalizedSourcePaneId) {
    return {
      error: {
        status: 403,
        code: 'pane_edit_required',
        message: 'Open this item from its source pane to make this change.',
      },
    };
  }

  return requireEditablePaneInProject(projectId, normalizedSourcePaneId, userId, {
    fieldName: 'mutation_context_pane_id',
    forbiddenMessage: 'Only editors of this pane can make this change.',
  });
};

const requireRecordMutationContext = (projectId, recordId, mutationContextPaneId, userId) => {
  const origin = taskOriginRecord(recordId);
  if (!origin || origin.origin_kind !== 'pane') {
    return null;
  }
  return requirePaneOriginMutationContext(projectId, origin.source_pane_id, mutationContextPaneId, userId);
};

const parseDateTimeMs = (value) => {
  const normalized = asText(value);
  if (!normalized) {
    return null;
  }
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const isParsableDateTime = (value) => parseDateTimeMs(value) !== null;

const hasChronologicalDateTimeRange = (startValue, endValue) => {
  const startMs = parseDateTimeMs(startValue);
  const endMs = parseDateTimeMs(endValue);
  return startMs !== null && endMs !== null && endMs > startMs;
};

const timelineRecord = (row) => ({
  timeline_event_id: row.timeline_event_id,
  project_id: row.project_id,
  actor_user_id: row.actor_user_id,
  event_type: row.event_type,
  primary_entity_type: row.primary_entity_type,
  primary_entity_id: row.primary_entity_id,
  secondary_entities: parseJson(row.secondary_entities_json, []),
  summary: parseJsonObject(row.summary_json, {}),
  created_at: row.created_at,
});

const notificationRecord = (row) => ({
  notification_id: row.notification_id,
  project_id: isPersonalTaskSpaceProject(row.project_id) ? null : row.project_id,
  user_id: row.user_id,
  reason: row.reason,
  entity_type: row.entity_type,
  entity_id: row.entity_id,
  payload: parseJsonObject(row.payload_json, {}),
  read_at: row.read_at,
  created_at: row.created_at,
});

const emitTimelineEvent = ({ projectId, actorUserId, eventType, primaryEntityType, primaryEntityId, secondaryEntities = [], summary = {} }) => {
  const eventId = newId('tle');
  insertTimelineStmt.run(
    eventId,
    projectId,
    actorUserId,
    eventType,
    primaryEntityType,
    primaryEntityId,
    toJson(secondaryEntities),
    toJson(summary),
    nowIso(),
  );
  return eventId;
};

const createNotification = ({ projectId, userId, reason, entityType, entityId, payload = {} }) => {
  if (!notificationReasonSet.has(reason)) {
    return null;
  }
  const routedPayload = withEntityRoutePayload(entityType, entityId, payload);
  const notificationId = newId('ntf');
  insertNotificationStmt.run(notificationId, projectId, userId, reason, entityType, entityId, toJson(routedPayload), nowIso());
  return {
    notification_id: notificationId,
    user_id: userId,
    project_id: projectId,
    entity_type: entityType,
    entity_id: entityId,
  };
};

const hubLiveSocketsByUserId = new Map();

const sendLiveMessage = (socket, payload) => {
  if (!socket || socket.readyState !== 1) {
    return;
  }
  socket.send(JSON.stringify(payload));
};

const broadcastLiveMessage = (userIds, payload) => {
  for (const userId of new Set((userIds || []).map((value) => asText(value)).filter(Boolean))) {
    const sockets = hubLiveSocketsByUserId.get(userId);
    if (!sockets || sockets.size === 0) {
      continue;
    }
    for (const socket of sockets) {
      sendLiveMessage(socket, payload);
    }
  }
};

const broadcastTaskChanged = (recordId) => {
  const row = taskSummaryRowByRecordStmt.get(recordId);
  if (!row) {
    return;
  }
  const recipientUserIds = projectMembersByProjectStmt.all(row.project_id).map((member) => member.user_id);
  const originKind = asText(row.task_origin_kind) || 'project';
  broadcastLiveMessage(recipientUserIds, {
    type: 'task.changed',
    task: {
      record_id: row.record_id,
      project_id: originKind === 'personal' ? null : row.project_id,
      origin_kind: originKind,
    },
  });
};

const collabTicketStore = new Map();
const liveTicketStore = new Map();

const cleanupExpiredCollabTickets = () => {
  const nowMs = Date.now();
  for (const [ticket, entry] of collabTicketStore.entries()) {
    if (entry.expires_at_ms <= nowMs) {
      collabTicketStore.delete(ticket);
    }
  }
};

const cleanupExpiredLiveTickets = () => {
  const nowMs = Date.now();
  for (const [ticket, entry] of liveTicketStore.entries()) {
    if (entry.expires_at_ms <= nowMs) {
      liveTicketStore.delete(ticket);
    }
  }
};

const issueCollabTicket = ({ docId, paneId, projectId, userId, displayName, accessToken, canEdit }) => {
  cleanupExpiredCollabTickets();
  const ticket = `wst_${randomUUID().replace(/-/g, '')}`;
  const issuedAtMs = Date.now();
  const expiresAtMs = issuedAtMs + HUB_COLLAB_TICKET_TTL_MS;
  collabTicketStore.set(ticket, {
    ticket,
    doc_id: docId,
    pane_id: paneId,
    project_id: projectId,
    user_id: userId,
    display_name: displayName,
    access_token: accessToken,
    can_edit: Boolean(canEdit),
    issued_at_ms: issuedAtMs,
    expires_at_ms: expiresAtMs,
  });
  return {
    ws_ticket: ticket,
    issued_at: new Date(issuedAtMs).toISOString(),
    expires_at: new Date(expiresAtMs).toISOString(),
    expires_in_ms: HUB_COLLAB_TICKET_TTL_MS,
  };
};

const consumeCollabTicket = ({ wsTicket, docId }) => {
  cleanupExpiredCollabTickets();
  const entry = collabTicketStore.get(wsTicket);
  if (!entry) {
    return { error: { status: 401, code: 'unauthorized', message: 'Invalid or expired collaboration ticket.' } };
  }

  collabTicketStore.delete(wsTicket);
  if (entry.expires_at_ms <= Date.now()) {
    return { error: { status: 401, code: 'unauthorized', message: 'Invalid or expired collaboration ticket.' } };
  }
  if (entry.doc_id !== docId) {
    return { error: { status: 403, code: 'forbidden', message: 'Collaboration ticket does not match requested doc.' } };
  }

  return {
    ticket: {
      doc_id: entry.doc_id,
      pane_id: entry.pane_id,
      project_id: entry.project_id,
      user_id: entry.user_id,
      display_name: entry.display_name,
      access_token: entry.access_token,
      can_edit: Boolean(entry.can_edit),
      issued_at: new Date(entry.issued_at_ms).toISOString(),
      expires_at: new Date(entry.expires_at_ms).toISOString(),
    },
  };
};

const issueLiveTicket = ({ userId }) => {
  cleanupExpiredLiveTickets();
  const ticket = `wst_${randomUUID().replace(/-/g, '')}`;
  const issuedAtMs = Date.now();
  const expiresAtMs = issuedAtMs + HUB_LIVE_TICKET_TTL_MS;
  liveTicketStore.set(ticket, {
    ticket,
    user_id: userId,
    issued_at_ms: issuedAtMs,
    expires_at_ms: expiresAtMs,
  });
  return {
    ws_ticket: ticket,
    issued_at: new Date(issuedAtMs).toISOString(),
    expires_at: new Date(expiresAtMs).toISOString(),
    expires_in_ms: HUB_LIVE_TICKET_TTL_MS,
  };
};

const consumeLiveTicket = (wsTicket) => {
  cleanupExpiredLiveTickets();
  const entry = liveTicketStore.get(wsTicket);
  if (!entry) {
    return { error: { status: 401, code: 'unauthorized', message: 'Invalid or expired live ticket.' } };
  }

  liveTicketStore.delete(wsTicket);
  if (entry.expires_at_ms <= Date.now()) {
    return { error: { status: 401, code: 'unauthorized', message: 'Invalid or expired live ticket.' } };
  }

  return {
    ticket: {
      user_id: entry.user_id,
      issued_at: new Date(entry.issued_at_ms).toISOString(),
      expires_at: new Date(entry.expires_at_ms).toISOString(),
    },
  };
};

const ensureUserFromToken = async (token) => {
  if (!token) {
    return { status: 401, code: 'unauthorized', message: 'Missing bearer token.' };
  }

  let verification;
  try {
    verification = await jwtVerifier.verifyToken(token);
  } catch (error) {
    return {
      status: 401,
      code: 'unauthorized',
      message: error instanceof Error ? error.message : 'JWT verification failed.',
    };
  }

  const claims = verification.claims;

  const kcSub = asText(claims.sub);
  if (!kcSub) {
    return { status: 401, code: 'unauthorized', message: 'Bearer token missing sub.' };
  }

  const displayName = asText(claims.name) || asText(claims.preferred_username) || asText(claims.email) || 'Hub User';
  const email = asNullableText(claims.email);
  const existing = userByKcSubStmt.get(kcSub);

  if (!existing) {
    const now = nowIso();
    const userId = newId('usr');
    insertUserStmt.run(userId, kcSub, displayName, email, now, now);
    return {
      status: 200,
      token,
      claims,
      user: userByIdStmt.get(userId),
    };
  }

  updateUserStmt.run(displayName, email, nowIso(), existing.user_id);
  return {
    status: 200,
    token,
    claims,
    user: userByIdStmt.get(existing.user_id),
  };
};

const ensureUserFromRequest = async (request) => ensureUserFromToken(parseAccessToken(request));

const projectRecord = (row) => ({
  project_id: row.project_id,
  name: row.name,
  created_by: row.created_by,
  created_at: row.created_at,
  updated_at: row.updated_at,
  membership_role: row.membership_role || null,
});

const collectionSchema = (collectionId) => {
  const collection = collectionByIdStmt.get(collectionId);
  if (!collection) {
    return null;
  }

  const fields = fieldsByCollectionStmt.all(collectionId).map((field) => ({
    field_id: field.field_id,
    name: field.name,
    type: field.type,
    config: parseJsonObject(field.config, {}),
    sort_order: field.sort_order,
  }));

  return {
    collection_id: collection.collection_id,
    name: collection.name,
    fields,
  };
};

const recordValuesMap = (recordId) => {
  const values = valuesByRecordStmt.all(recordId);
  const map = {};
  for (const value of values) {
    map[value.field_id] = parseJson(value.value_json, null);
  }
  return map;
};

const sourcePaneFromPrefetch = (sourcePaneByRecordId, recordId) => {
  if (sourcePaneByRecordId && sourcePaneByRecordId.has(recordId)) {
    return sourcePaneByRecordId.get(recordId) ?? null;
  }
  return recordSourcePane(recordId);
};

const recordSummary = (record, sourcePaneByRecordId = null) => ({
  record_id: record.record_id,
  collection_id: record.collection_id,
  title: record.title,
  fields: recordValuesMap(record.record_id),
  updated_at: record.updated_at,
  source_pane: sourcePaneFromPrefetch(sourcePaneByRecordId, record.record_id),
});

const recordDetail = (record) => {
  const schema = collectionSchema(record.collection_id);
  const values = recordValuesMap(record.record_id);
  const capabilityRows = capabilitiesByRecordStmt.all(record.record_id);
  const capabilityTypes = new Set(capabilityRows.map((row) => row.capability_type));
  const taskOrigin = taskOriginRecord(record.record_id);
  const task = taskStateByRecordStmt.get(record.record_id);
  const event = eventStateByRecordStmt.get(record.record_id);
  const recurrence = recurrenceByRecordStmt.get(record.record_id);
  const reminders = remindersByRecordStmt.all(record.record_id).map((row) => ({
    reminder_id: row.reminder_id,
    remind_at: row.remind_at,
    channels: parseJson(row.channels, []),
    created_at: row.created_at,
    fired_at: row.fired_at,
  }));
  const participants = participantsByRecordStmt.all(record.record_id).map((row) => ({
    user_id: row.user_id,
    role: row.role,
    added_at: row.added_at,
  }));
  const assignments = assignmentsByRecordStmt.all(record.record_id).map((row) => ({
    user_id: row.user_id,
    assigned_at: row.assigned_at,
  }));

  const outgoing = outgoingRelationsStmt.all(record.record_id).map((row) => ({
    relation_id: row.relation_id,
    to_record_id: row.to_record_id,
    via_field_id: row.via_field_id,
    to_record: {
      record_id: row.to_record_id,
      title: asText(row.to_record_title) || 'Untitled record',
      collection_id: asText(row.to_collection_id) || null,
      collection_name: asText(row.to_collection_name) || null,
    },
  }));
  const incoming = incomingRelationsStmt.all(record.record_id).map((row) => ({
    relation_id: row.relation_id,
    from_record_id: row.from_record_id,
    via_field_id: row.via_field_id,
    from_record: {
      record_id: row.from_record_id,
      title: asText(row.from_record_title) || 'Untitled record',
      collection_id: asText(row.from_collection_id) || null,
      collection_name: asText(row.from_collection_name) || null,
    },
  }));

  const attachments = attachmentsByEntityStmt
    .all(record.project_id, 'record', record.record_id)
    .map((row) => ({
      attachment_id: row.attachment_id,
      provider: row.provider,
      asset_root_id: row.asset_root_id,
      asset_path: row.asset_path,
      name: row.name,
      mime_type: row.mime_type,
      size_bytes: row.size_bytes,
      metadata: parseJsonObject(row.metadata_json, {}),
      proxy_url: buildAssetProxyPath({
        projectId: row.project_id,
        assetRootId: row.asset_root_id,
        assetPath: row.asset_path,
      }),
      created_at: row.created_at,
    }));

  const comments = commentsByTargetStmt
    .all(record.project_id, 'record', record.record_id)
    .map((row) => ({
      comment_id: row.comment_id,
      author_user_id: row.author_user_id,
      body_json: parseJson(row.body_json, {}),
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));

  const activity = timelineByPrimaryEntityStmt
    .all(record.project_id, 'record', record.record_id)
    .map(timelineRecord);

  return {
    record_id: record.record_id,
    project_id: record.project_id,
    collection_id: record.collection_id,
    title: record.title,
    origin_kind: taskOrigin?.origin_kind || null,
    source_view_id: taskOrigin?.source_view_id || null,
    source_pane: recordSourcePane(record.record_id),
    schema,
    values,
    capabilities: {
      capability_types: [...capabilityTypes],
      task_state: task
        ? {
            status: task.status,
            priority: task.priority,
            completed_at: task.completed_at,
            updated_at: task.updated_at,
          }
        : null,
      event_state: event
        ? {
            start_dt: event.start_dt,
            end_dt: event.end_dt,
            timezone: event.timezone,
            location: event.location,
            updated_at: event.updated_at,
          }
        : null,
      recurrence_rule: recurrence ? parseJson(recurrence.rule_json, null) : null,
      reminders,
      participants,
      assignments,
    },
    relations: {
      outgoing,
      incoming,
    },
    attachments,
    comments,
    activity,
    created_at: record.created_at,
    updated_at: record.updated_at,
    archived_at: record.archived_at,
  };
};

const paneSummary = (pane, viewerUserId = null) => {
  const doc = paneDocByPaneStmt.get(pane.pane_id);
  const members = paneMembersStmt.all(pane.pane_id).map((member) => ({
    user_id: member.user_id,
    display_name: member.display_name,
  }));

  return {
    pane_id: pane.pane_id,
    project_id: pane.project_id,
    name: pane.name,
    sort_order: pane.sort_order,
    pinned: pane.pinned === 1,
    layout_config: parseJsonObject(pane.layout_config, {}),
    doc_id: doc?.doc_id || null,
    members,
    can_edit: viewerUserId ? !ensurePaneMembership(viewerUserId, pane.pane_id) : undefined,
  };
};

const findOrCreateEventsCollection = (projectId) => {
  const existing = collectionByNameStmt.get(projectId, 'Events');
  if (existing) {
    return existing;
  }

  const now = nowIso();
  const collectionId = newId('col');
  insertCollectionStmt.run(collectionId, projectId, 'Events', 'calendar', 'sky', now, now);
  return collectionByIdStmt.get(collectionId);
};

const normalizeParticipants = (projectId, participantUserIds) => {
  const input = Array.isArray(participantUserIds) ? participantUserIds : [];
  const unique = [...new Set(input.map((value) => asText(value)).filter(Boolean))];
  const valid = [];
  for (const userId of unique) {
    const membership = projectMembershipExistsStmt.get(projectId, userId);
    if (membership?.ok) {
      valid.push(userId);
    }
  }
  return valid;
};

const normalizeMentionRefs = (projectId, mentionRefs) => {
  const input = Array.isArray(mentionRefs) ? mentionRefs : [];
  const seen = new Set();
  const normalized = [];

  for (const mention of input) {
    const targetEntityType = asText(mention?.target_entity_type || mention?.targetEntityType);
    const targetEntityId = asText(mention?.target_entity_id || mention?.targetEntityId);
    if (!targetEntityType || !targetEntityId) {
      continue;
    }
    if (targetEntityType !== 'user' && targetEntityType !== 'record') {
      continue;
    }

    if (targetEntityType === 'user') {
      const membership = projectMembershipExistsStmt.get(projectId, targetEntityId);
      if (!membership?.ok) {
        continue;
      }
    }

    if (targetEntityType === 'record') {
      const record = recordByIdStmt.get(targetEntityId);
      if (!record || record.project_id !== projectId || record.archived_at) {
        continue;
      }
    }

    const key = `${targetEntityType}:${targetEntityId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    const context = parseJson(mention.context, mention.context || null);
    normalized.push({
      target_entity_type: targetEntityType,
      target_entity_id: targetEntityId,
      context,
    });
  }

  return normalized;
};

const mentionKey = (row) => `${asText(row.target_entity_type)}:${asText(row.target_entity_id)}`;

const mapMentionRowToBacklink = (row) => {
  const context = parseJson(row.context, null);
  const commentAnchor = parseJson(row.source_comment_anchor_payload, null);
  const commentNodeKey = asText(commentAnchor?.nodeKey);
  const commentDocId = asText(row.source_comment_doc_id);
  const docSourcePaneId = asText(row.source_doc_pane_id);
  const docSourcePaneName = asText(row.source_doc_pane_name);
  const commentSourcePaneId = asText(row.source_comment_pane_id);
  const commentSourcePaneName = asText(row.source_comment_pane_name);
  const sourcePaneId = row.source_entity_type === 'doc' ? docSourcePaneId : commentSourcePaneId;
  const sourcePaneName = row.source_entity_type === 'doc' ? docSourcePaneName : commentSourcePaneName;
  const sourceDocId = row.source_entity_type === 'doc' ? asText(row.source_entity_id) : commentDocId;
  const nodeKeyFromContext = asText(context?.nodeKey);
  const sourceNodeKey = nodeKeyFromContext || commentNodeKey || null;

  return {
    mention_id: row.mention_id,
    created_at: row.created_at,
    source_entity_type: row.source_entity_type,
    source_entity_id: row.source_entity_id,
    target_entity_type: row.target_entity_type,
    target_entity_id: row.target_entity_id,
    context,
    source: {
      doc_id: sourceDocId || null,
      pane_id: sourcePaneId || null,
      pane_name: sourcePaneName || null,
      node_key: sourceNodeKey,
      comment_target_entity_type: asText(row.source_comment_target_entity_type) || null,
      comment_target_entity_id: asText(row.source_comment_target_entity_id) || null,
      comment_author_user_id: asText(row.source_comment_author_user_id) || null,
    },
  };
};

const materializeMentions = ({ projectId, sourceEntityType, sourceEntityId, mentions, actorUserId, replaceSource = false }) => {
  const created = [];
  const mentionList = normalizeMentionRefs(projectId, mentions);
  const existingRows = mentionsBySourceStmt.all(projectId, sourceEntityType, sourceEntityId);
  const existingByKey = new Map(existingRows.map((row) => [mentionKey(row), row]));

  if (replaceSource) {
    const nextKeys = new Set(mentionList.map(mentionKey));
    for (const row of existingRows) {
      if (!nextKeys.has(mentionKey(row))) {
        deleteMentionByIdStmt.run(row.mention_id);
      }
    }
  }

  for (const mention of mentionList) {
    const targetEntityType = mention.target_entity_type;
    const targetEntityId = mention.target_entity_id;
    const existing = existingByKey.get(mentionKey(mention));
    const context = mention.context;
    const contextJson = toJson(context);
    if (existing) {
      if ((existing.context || null) !== contextJson) {
        updateMentionContextStmt.run(contextJson, existing.mention_id);
      }
      continue;
    }
    const mentionId = newId('mtn');
    insertMentionStmt.run(
      mentionId,
      projectId,
      sourceEntityType,
      sourceEntityId,
      targetEntityType,
      targetEntityId,
      contextJson,
      nowIso(),
    );

    if (targetEntityType === 'user') {
      createNotification({
        projectId,
        userId: targetEntityId,
        reason: 'mention',
        entityType: sourceEntityType,
        entityId: sourceEntityId,
        payload: {
          mention_id: mentionId,
          source_entity_type: sourceEntityType,
          source_entity_id: sourceEntityId,
          source_node_key: asText(mention.context?.nodeKey) || null,
        },
      });
    }

    created.push({
      mention_id: mentionId,
      project_id: projectId,
      source_entity_type: sourceEntityType,
      source_entity_id: sourceEntityId,
      target_entity_type: targetEntityType,
      target_entity_id: targetEntityId,
      context,
    });
  }

  if (created.length > 0) {
    emitTimelineEvent({
      projectId,
      actorUserId,
      eventType: 'mention.created',
      primaryEntityType: sourceEntityType,
      primaryEntityId: sourceEntityId,
      secondaryEntities: created.map((item) => ({
        entity_type: item.target_entity_type,
        entity_id: item.target_entity_id,
      })),
      summary: {
        message: 'Mentions materialized',
        count: created.length,
      },
    });
  }

  return created;
};

const buildSessionSummary = (user) => {
  const memberships = projectMembershipsByUserStmt.all(user.user_id);
  const projectMemberships = memberships.map((membership) => ({
    projectId: membership.project_id,
    membershipRole: membership.role || 'member',
  }));

  const projectCapabilities = {};
  for (const membership of memberships) {
    projectCapabilities[membership.project_id] = [
      'project.view',
      'project.activity.view',
      'project.notes.view',
      'project.files.view',
      'project.automations.view',
    ];
  }

  return {
    userId: user.user_id,
    name: user.display_name,
    firstName: user.display_name,
    lastName: '',
    email: user.email || '',
    role: 'Owner',
    projectMemberships,
    globalCapabilities: ['hub.view', 'projects.view', 'services.external.view'],
    projectCapabilities,
  };
};

const pathMatch = (pathname, regex) => pathname.match(regex);

const parseCursorOffset = (cursorRaw) => {
  const cursor = asText(cursorRaw);
  if (!cursor) {
    return 0;
  }
  try {
    const payload = JSON.parse(fromBase64Url(cursor));
    const offset = Number(payload?.offset);
    return Number.isInteger(offset) && offset >= 0 ? offset : 0;
  } catch {
    return 0;
  }
};

const encodeCursorOffset = (offset) =>
  Buffer.from(JSON.stringify({ offset }), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const withAuth = async (request) => {
  const identity = await ensureUserFromRequest(request);
  if (identity.status !== 200) {
    return {
      error: jsonResponse(identity.status, errorEnvelope(identity.code, identity.message)),
    };
  }

  return {
    user: identity.user,
    token: identity.token,
    claims: identity.claims,
  };
};

const isPersonalTaskSpaceProject = (projectId) => Boolean(projectId) && Boolean(personalTaskSpaceByProjectStmt.get(projectId));

const ensurePersonalTaskSpace = (userId) => {
  const existing = personalTaskSpaceByUserStmt.get(userId);
  if (existing) {
    return existing;
  }

  const now = nowIso();
  const projectId = newId('prj');
  const collectionId = newId('col');

  db.exec('BEGIN IMMEDIATE');
  try {
    const current = personalTaskSpaceByUserStmt.get(userId);
    if (current) {
      db.exec('COMMIT');
      return current;
    }

    insertProjectStmt.run(projectId, 'Hub', userId, now, now);
    insertProjectMemberStmt.run(projectId, userId, 'owner', now);
    insertCollectionStmt.run(collectionId, projectId, 'Personal Tasks', 'inbox', 'slate', now, now);
    insertPersonalTaskSpaceStmt.run(userId, projectId, collectionId, now);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // no-op
    }
    throw error;
  }

  return personalTaskSpaceByUserStmt.get(userId);
};

const safeNextcloudConfig = () => Boolean(NEXTCLOUD_BASE_URL && NEXTCLOUD_USER && NEXTCLOUD_APP_PASSWORD);

const nextcloudAuthHeader = () =>
  `Basic ${Buffer.from(`${NEXTCLOUD_USER}:${NEXTCLOUD_APP_PASSWORD}`, 'utf8').toString('base64')}`;

const nextcloudUrl = (rootPath, relativePath) => {
  const normalizedRoot = `/${asText(rootPath).replace(/^\/+/, '').replace(/\/+$/, '')}`;
  const normalizedPath = `/${asText(relativePath).replace(/^\/+/, '')}`;
  const combined = `${normalizedRoot}${normalizedPath === '/' ? '' : normalizedPath}`;
  const encoded = combined
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${NEXTCLOUD_BASE_URL.replace(/\/$/, '')}/remote.php/dav/files/${encodeURIComponent(NEXTCLOUD_USER)}${encoded}`;
};

const resolveProjectAssetRoot = (projectId, requestedAssetRootId = '') => {
  const requestedId = asText(requestedAssetRootId);
  if (requestedId) {
    const root = assetRootByIdStmt.get(requestedId);
    if (!root || root.project_id !== projectId) {
      return { error: { status: 404, code: 'not_found', message: 'Asset root not found.' } };
    }
    if (root.provider !== 'nextcloud') {
      return { error: { status: 400, code: 'invalid_input', message: 'Only nextcloud asset roots are supported in V1.' } };
    }
    return { root };
  }

  const root = defaultAssetRootByProjectStmt.get(projectId);
  if (!root) {
    return { error: { status: 400, code: 'asset_root_required', message: 'Create an asset root before uploading files.' } };
  }
  if (root.provider !== 'nextcloud') {
    return { error: { status: 400, code: 'invalid_input', message: 'Only nextcloud asset roots are supported in V1.' } };
  }

  return { root };
};

const normalizeTrackedFileScope = (row, metadata) => {
  const explicitScope = asText(metadata.scope);
  const paneId = asNullableText(metadata.pane_id);
  const paneExists = paneId ? Boolean(paneByIdStmt.get(paneId)) : false;
  if (explicitScope === 'pane') {
    return paneExists ? 'pane' : 'project';
  }
  if (explicitScope === 'project') {
    return 'project';
  }
  const providerPath = asText(row.provider_path);
  if (paneExists && providerPath.startsWith('Pane Files/')) {
    return 'pane';
  }
  return 'project';
};

const projectScopedAssetMetadata = (metadata) => {
  const normalizedMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const { pane_id: _paneId, pane_name: _paneName, ...restMetadata } = normalizedMetadata;
  return {
    ...restMetadata,
    scope: 'project',
  };
};

const trackedFileRecord = (row) => {
  const metadata = parseJsonObject(row.metadata_json, {});
  const scope = normalizeTrackedFileScope(row, metadata);
  return {
    file_id: row.file_id,
    project_id: row.project_id,
    asset_root_id: row.asset_root_id,
    provider: row.provider,
    asset_path: row.provider_path,
    provider_path: row.provider_path,
    name: row.name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    created_by: row.created_by,
    created_at: row.created_at,
    scope,
    pane_id: scope === 'pane' ? asNullableText(metadata.pane_id) : null,
    metadata,
    proxy_url: buildAssetProxyPath({
      projectId: row.project_id,
      assetRootId: row.asset_root_id,
      assetPath: row.provider_path,
    }),
  };
};

const reassignPaneScopedAssetsToProject = (projectId, paneId) => {
  const files = filesByProjectStmt.all(projectId);
  for (const file of files) {
    const metadata = parseJsonObject(file.metadata_json, {});
    if (normalizeTrackedFileScope(file, metadata) !== 'pane' || asNullableText(metadata.pane_id) !== paneId) {
      continue;
    }
    updateFileMetadataStmt.run(toJson(projectScopedAssetMetadata(metadata)), file.file_id);
  }

  const attachments = attachmentsByProjectStmt.all(projectId);
  for (const attachment of attachments) {
    const metadata = parseJsonObject(attachment.metadata_json, {});
    if (asNullableText(metadata.pane_id) !== paneId) {
      continue;
    }
    updateAttachmentMetadataStmt.run(toJson(projectScopedAssetMetadata(metadata)), attachment.attachment_id);
  }
};

const loadAssignmentsByRecordId = (recordIds) => {
  if (!Array.isArray(recordIds) || recordIds.length === 0) {
    return new Map();
  }

  const uniqueRecordIds = [...new Set(recordIds.map((recordId) => asText(recordId)).filter(Boolean))];
  const byRecordId = new Map(uniqueRecordIds.map((recordId) => [recordId, []]));
  const chunkSize = 900;

  for (let index = 0; index < uniqueRecordIds.length; index += chunkSize) {
    const chunk = uniqueRecordIds.slice(index, index + chunkSize);
    if (chunk.length === 0) {
      continue;
    }

    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(`
      SELECT record_id, user_id, assigned_at
      FROM assignments
      WHERE record_id IN (${placeholders})
      ORDER BY assigned_at ASC
    `).all(...chunk);

    for (const row of rows) {
      if (!byRecordId.has(row.record_id)) {
        byRecordId.set(row.record_id, []);
      }
      byRecordId.get(row.record_id).push({
        user_id: row.user_id,
        assigned_at: row.assigned_at,
      });
    }
  }

  return byRecordId;
};

const encodeTaskCursor = (row) =>
  Buffer.from(
    JSON.stringify({
      bucket: Number(row.task_sort_bucket) || 0,
      sort_at: asText(row.task_sort_at),
      record_id: asText(row.record_id),
    }),
  ).toString('base64url');

const decodeTaskCursor = (value) => {
  const encoded = asText(value);
  if (!encoded) {
    return null;
  }
  try {
    const parsed = parseJson(Buffer.from(encoded, 'base64url').toString('utf8'), null);
    const bucket = Number(parsed?.bucket);
    const sortAt = asText(parsed?.sort_at);
    const recordId = asText(parsed?.record_id);
    if (!Number.isFinite(bucket) || (bucket !== 0 && bucket !== 1) || !sortAt || !recordId) {
      return null;
    }
    return {
      bucket,
      sort_at: sortAt,
      record_id: recordId,
    };
  } catch {
    return null;
  }
};

const taskOriginRecord = (recordId) => {
  const row = taskOriginByRecordStmt.get(recordId);
  if (!row) {
    return null;
  }
  return {
    origin_kind: asText(row.origin_kind) || 'project',
    source_pane_id: asNullableText(row.source_pane_id),
    source_view_id: asNullableText(row.source_view_id),
  };
};

const taskSummaryRecord = (row, assignmentsByRecordId = null, sourcePaneByRecordId = null) => {
  const originKind = asText(row.task_origin_kind) || 'project';
  return {
  record_id: row.record_id,
  project_id: originKind === 'personal' ? null : row.project_id,
  project_name: originKind === 'personal' ? null : asNullableText(row.project_name),
  collection_id: row.collection_id,
  collection_name: asNullableText(row.collection_name),
  title: row.title,
  updated_at: row.updated_at,
  task_state: {
    status: row.task_status,
    priority: row.task_priority,
    completed_at: row.task_completed_at,
    updated_at: row.task_updated_at,
  },
  assignments:
    assignmentsByRecordId && assignmentsByRecordId.has(row.record_id)
      ? assignmentsByRecordId.get(row.record_id)
      : assignmentsByRecordStmt.all(row.record_id).map((assignment) => ({
          user_id: assignment.user_id,
          assigned_at: assignment.assigned_at,
        })),
  origin_kind: originKind,
  source_view_id: asNullableText(row.task_source_view_id),
  source_pane: sourcePaneFromPrefetch(sourcePaneByRecordId, row.record_id),
  };
};

const sourcePaneRecord = (row) =>
  row
    ? {
        pane_id: asText(row.pane_id) || null,
        pane_name: asText(row.pane_name) || null,
        doc_id: asText(row.doc_id) || null,
      }
    : null;

const loadSourcePaneByRecordId = (recordIds) => {
  if (!Array.isArray(recordIds) || recordIds.length === 0) {
    return new Map();
  }

  const uniqueRecordIds = [...new Set(recordIds.map((recordId) => asText(recordId)).filter(Boolean))];
  const byRecordId = new Map(uniqueRecordIds.map((recordId) => [recordId, null]));
  const chunkSize = 900;

  for (let index = 0; index < uniqueRecordIds.length; index += chunkSize) {
    const chunk = uniqueRecordIds.slice(index, index + chunkSize);
    if (chunk.length === 0) {
      continue;
    }

    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(`
      SELECT rp.record_id, rp.source_pane_id AS pane_id, p.name AS pane_name, d.doc_id
      FROM record_provenance rp
      JOIN panes p ON p.pane_id = rp.source_pane_id
      LEFT JOIN docs d ON d.pane_id = p.pane_id
      WHERE rp.record_id IN (${placeholders})
    `).all(...chunk);

    for (const row of rows) {
      byRecordId.set(row.record_id, sourcePaneRecord(row));
    }
  }

  return byRecordId;
};

const recordSourcePane = (recordId) => sourcePaneRecord(recordSourcePaneByRecordStmt.get(recordId));

const loadTaskLensPage = ({ projectId = '', assignedUserId = '', sourcePaneId = '', limit = 50, cursor = '' }) => {
  const safeLimit = Math.min(Math.max(asInteger(limit, 50, 1, 100), 1), 100);
  const decodedCursor = decodeTaskCursor(cursor);
  const taskSortBucketSql = `CASE WHEN ts.completed_at IS NULL THEN 0 ELSE 1 END`;
  const taskSortAtSql = `COALESCE(ts.updated_at, r.updated_at)`;
  const params = [];
  const joins = [
    'JOIN task_state ts ON ts.record_id = r.record_id',
    'LEFT JOIN projects p ON p.project_id = r.project_id',
    'LEFT JOIN collections c ON c.collection_id = r.collection_id',
    'LEFT JOIN task_origins tor ON tor.record_id = r.record_id',
    'LEFT JOIN record_provenance rp ON rp.record_id = r.record_id',
  ];
  const conditions = ['r.archived_at IS NULL'];

  if (assignedUserId) {
    joins.push('JOIN assignments a_filter ON a_filter.record_id = r.record_id');
    joins.push('JOIN project_members pm_filter ON pm_filter.project_id = r.project_id AND pm_filter.user_id = a_filter.user_id AND pm_filter.active = 1');
    conditions.push('a_filter.user_id = ?');
    params.push(assignedUserId);
  }

  if (projectId) {
    conditions.push('r.project_id = ?');
    params.push(projectId);
  }

  if (sourcePaneId) {
    conditions.push('COALESCE(tor.source_pane_id, rp.source_pane_id) = ?');
    params.push(sourcePaneId);
  }

  if (decodedCursor) {
    conditions.push(`(
      ${taskSortBucketSql} > ?
      OR (${taskSortBucketSql} = ? AND ${taskSortAtSql} < ?)
      OR (${taskSortBucketSql} = ? AND ${taskSortAtSql} = ? AND r.record_id < ?)
    )`);
    params.push(
      decodedCursor.bucket,
      decodedCursor.bucket,
      decodedCursor.sort_at,
      decodedCursor.bucket,
      decodedCursor.sort_at,
      decodedCursor.record_id,
    );
  }

  const rows = db
    .prepare(`
      SELECT
        r.*,
        p.name AS project_name,
        c.name AS collection_name,
        ts.status AS task_status,
        ts.priority AS task_priority,
        ts.completed_at AS task_completed_at,
        ts.updated_at AS task_updated_at,
        COALESCE(tor.origin_kind, CASE WHEN rp.record_id IS NOT NULL THEN 'pane' ELSE 'project' END) AS task_origin_kind,
        tor.source_view_id AS task_source_view_id,
        ${taskSortBucketSql} AS task_sort_bucket,
        ${taskSortAtSql} AS task_sort_at
      FROM records r
      ${joins.join('\n      ')}
      WHERE ${conditions.join('\n        AND ')}
      ORDER BY
        task_sort_bucket ASC,
        task_sort_at DESC,
        r.record_id DESC
      LIMIT ?
    `)
    .all(...params, safeLimit + 1);

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  return {
    rows: pageRows,
    next_cursor: hasMore ? encodeTaskCursor(pageRows[pageRows.length - 1]) : null,
  };
};

const decodeValidatedBase64 = (value) => {
  const normalized = asText(value).replace(/\s+/g, '');
  if (!normalized || normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return null;
  }
  try {
    const decoded = Buffer.from(normalized, 'base64');
    if (decoded.length === 0 && normalized !== '') {
      return null;
    }
    return decoded.toString('base64') === normalized ? decoded : null;
  } catch {
    return null;
  }
};

const signatureMatches = (buffer, bytes) => bytes.every((byte, index) => buffer[index] === byte);

const detectMimeBySignature = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return null;
  }
  if (buffer.length >= 8 && signatureMatches(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (buffer.length >= 3 && signatureMatches(buffer, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6) {
    const gifHeader = buffer.subarray(0, 6).toString('ascii');
    if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  if (buffer.length >= 4 && (signatureMatches(buffer, [0x50, 0x4b, 0x03, 0x04]) || signatureMatches(buffer, [0x50, 0x4b, 0x05, 0x06]) || signatureMatches(buffer, [0x50, 0x4b, 0x07, 0x08]))) {
    return 'application/zip';
  }
  if (buffer.length >= 2 && signatureMatches(buffer, [0x4d, 0x5a])) {
    return 'application/x-msdownload';
  }
  if (buffer.length >= 4 && signatureMatches(buffer, [0x7f, 0x45, 0x4c, 0x46])) {
    return 'application/x-executable';
  }
  if (
    buffer.length >= 4 &&
    (
      signatureMatches(buffer, [0xfe, 0xed, 0xfa, 0xce]) ||
      signatureMatches(buffer, [0xfe, 0xed, 0xfa, 0xcf]) ||
      signatureMatches(buffer, [0xce, 0xfa, 0xed, 0xfe]) ||
      signatureMatches(buffer, [0xcf, 0xfa, 0xed, 0xfe])
    )
  ) {
    return 'application/x-mach-binary';
  }
  return null;
};

const isMimeCompatibleWithContent = (declaredMimeType, detectedMimeType) => {
  const declared = asText(declaredMimeType).toLowerCase();
  if (!declared || !detectedMimeType) {
    return true;
  }
  if (declared === detectedMimeType) {
    return true;
  }
  if (detectedMimeType === 'application/zip') {
    return [
      'application/zip',
      'application/octet-stream',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/java-archive',
      'application/vnd.android.package-archive',
    ].includes(declared);
  }
  if (
    ['application/x-msdownload', 'application/x-executable', 'application/x-mach-binary'].includes(detectedMimeType)
  ) {
    return declared === detectedMimeType || declared === 'application/octet-stream';
  }
  return false;
};

const safeDownloadFilename = (pathValue) => {
  const rawName = normalizeAssetRelativePath(pathValue).split('/').filter(Boolean).pop() || 'download';
  const fallback = rawName.replace(/[^A-Za-z0-9._-]/g, '_') || 'download';
  return {
    raw: rawName.replace(/["\\\r\n]/g, '_'),
    fallback,
  };
};

const fetchWithTimeout = async (url, init, timeoutMs = NEXTCLOUD_UPSTREAM_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return { response: await fetch(url, { ...init, signal: controller.signal }) };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return {
        error: {
          status: 504,
          code: 'upstream_timeout',
          message: `Nextcloud request timed out after ${timeoutMs}ms.`,
        },
      };
    }
    return {
      error: {
        status: 502,
        code: 'upstream_error',
        message: error instanceof Error ? error.message : 'Nextcloud request failed before a response was received.',
      },
    };
  } finally {
    clearTimeout(timeout);
  }
};

const resolveSourcePaneContextForComment = (commentId) => {
  const comment = commentByIdStmt.get(commentId);
  if (!comment) {
    return null;
  }
  if (comment.target_entity_type === 'doc') {
    return sourcePaneRecord(docSourcePaneByDocStmt.get(comment.target_entity_id));
  }
  if (comment.target_entity_type === 'record') {
    return recordSourcePane(comment.target_entity_id);
  }
  return null;
};

const resolveSourcePaneContextForEntity = (entityType, entityId) => {
  if (entityType === 'record') {
    return recordSourcePane(entityId);
  }
  if (entityType === 'doc') {
    return sourcePaneRecord(docSourcePaneByDocStmt.get(entityId));
  }
  if (entityType === 'comment') {
    return resolveSourcePaneContextForComment(entityId);
  }
  return null;
};

const withSourcePanePayload = (entityType, entityId, payload = {}) => {
  const basePayload = parseJsonObject(payload, {});
  if (basePayload.source_pane_id) {
    return basePayload;
  }

  const sourcePane = resolveSourcePaneContextForEntity(entityType, entityId);
  if (!sourcePane?.pane_id) {
    return basePayload;
  }

  return {
    ...basePayload,
    source_pane_id: sourcePane.pane_id,
    source_pane_name: sourcePane.pane_name,
    source_doc_id: sourcePane.doc_id,
  };
};

const withEntityRoutePayload = (entityType, entityId, payload = {}) => {
  const routedPayload = withSourcePanePayload(entityType, entityId, payload);
  if (entityType !== 'record' || routedPayload.origin_kind) {
    return routedPayload;
  }

  const taskOrigin = taskOriginRecord(entityId);
  if (!taskOrigin) {
    return routedPayload;
  }

  return {
    ...routedPayload,
    origin_kind: taskOrigin.origin_kind,
    source_view_id: taskOrigin.source_view_id,
  };
};

const homeEventRecord = (row, sourcePaneByRecordId = null) => ({
  record_id: row.record_id,
  project_id: row.project_id,
  project_name: asNullableText(row.project_name),
  collection_id: row.collection_id,
  collection_name: asNullableText(row.collection_name),
  title: row.title,
  updated_at: row.updated_at,
  event_state: {
    start_dt: row.start_dt,
    end_dt: row.end_dt,
    timezone: row.timezone,
    location: row.location,
    updated_at: row.event_updated_at,
  },
  participants: participantsByRecordStmt.all(row.record_id).map((participant) => ({
    user_id: participant.user_id,
    role: participant.role,
    added_at: participant.added_at,
  })),
  source_pane: sourcePaneFromPrefetch(sourcePaneByRecordId, row.record_id),
});

const uploadToNextcloud = async ({ rootPath, relativePath, mimeType, content }) => {
  if (!safeNextcloudConfig()) {
    return { error: { status: 503, code: 'nextcloud_unavailable', message: 'Nextcloud runtime credentials are not configured.' } };
  }

  const normalized = normalizeAssetRelativePath(relativePath);
  const fileSegments = normalized.split('/').filter(Boolean);
  const rootSegments = normalizeAssetRelativePath(rootPath).split('/').filter(Boolean);
  const directorySegments = [...rootSegments, ...fileSegments.slice(0, -1)];

  let currentDir = '';
  for (const segment of directorySegments) {
    currentDir = buildAssetRelativePath(currentDir, segment);
    const mkcolUrl = nextcloudUrl('/', currentDir);
    const mkcolResult = await fetchWithTimeout(mkcolUrl, {
      method: 'MKCOL',
      headers: {
        Authorization: nextcloudAuthHeader(),
      },
    });
    if (mkcolResult.error) {
      return { error: mkcolResult.error };
    }
    const mkcolResponse = mkcolResult.response;

    if (![201, 301, 302, 405].includes(mkcolResponse.status)) {
      return {
        error: {
          status: 502,
          code: 'upstream_error',
          message: `Nextcloud folder create failed (${mkcolResponse.status}).`,
        },
      };
    }
  }

  const targetUrl = nextcloudUrl(rootPath, normalized);
  const uploadResult = await fetchWithTimeout(targetUrl, {
    method: 'PUT',
    headers: {
      Authorization: nextcloudAuthHeader(),
      'Content-Type': mimeType || 'application/octet-stream',
    },
    body: content,
  });
  if (uploadResult.error) {
    return { error: uploadResult.error };
  }
  const upstream = uploadResult.response;

  if (![200, 201, 204].includes(upstream.status)) {
    return { error: { status: 502, code: 'upstream_error', message: `Nextcloud upload failed (${upstream.status}).` } };
  }

  return { ok: true };
};

const buildAssetProxyPath = ({ projectId, assetRootId, assetPath }) => {
  const params = new URLSearchParams();
  params.set('asset_root_id', assetRootId);
  params.set('path', assetPath);
  return `/api/hub/projects/${encodeURIComponent(projectId)}/assets/proxy?${params.toString()}`;
};

const server = createServer(async (request, response) => {
  if (!request.url) {
    send(response, jsonResponse(400, errorEnvelope('bad_request', 'Missing request URL.')));
    return;
  }

  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const pathname = requestUrl.pathname;

  if (request.method === 'OPTIONS') {
    send(response, jsonResponse(204, okEnvelope(null)));
    return;
  }

  try {
    if (request.method === 'GET' && pathname === '/api/hub/health') {
      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            schema_version: 1,
            db_path: HUB_DB_PATH,
            nextcloud_configured: safeNextcloudConfig(),
            issuer: jwtVerifier.issuer,
            audience: jwtVerifier.expectedAudiences,
            jwks_url: jwtVerifier.jwksUrl,
          }),
        ),
      );
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/me') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const memberships = projectMembershipsByUserStmt.all(auth.user.user_id).map((row) => ({
        project_id: row.project_id,
        role: row.role,
        joined_at: row.joined_at,
      }));

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            user: {
              user_id: auth.user.user_id,
              kc_sub: auth.user.kc_sub,
              display_name: auth.user.display_name,
              email: auth.user.email,
            },
            memberships,
            sessionSummary: buildSessionSummary(auth.user),
          }),
        ),
      );
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/projects') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projects = listProjectsForUserStmt.all(auth.user.user_id).map(projectRecord);
      send(response, jsonResponse(200, okEnvelope({ projects })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/projects') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name);
      if (!name) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Project name is required.')));
        return;
      }

      const now = nowIso();
      const projectId = asText(body.project_id) || newId('prj');

      if (projectByIdStmt.get(projectId)) {
        send(response, jsonResponse(409, errorEnvelope('conflict', 'Project already exists.')));
        return;
      }

      db.exec('BEGIN');
      try {
        insertProjectStmt.run(projectId, name, auth.user.user_id, now, now);
        insertProjectMemberStmt.run(projectId, auth.user.user_id, 'owner', now);

        const paneId = newId('pan');
        const docId = newId('doc');
        insertPaneStmt.run(
          paneId,
          projectId,
          'Main Work',
          1,
          0,
          toJson({ modules: [], doc_binding_mode: 'owned' }),
          auth.user.user_id,
          now,
          now,
        );
        insertPaneMemberStmt.run(paneId, auth.user.user_id, now);
        insertDocStmt.run(docId, paneId, now, now);
        insertDocStorageStmt.run(docId, 0, toJson({}), now);
        insertAssetRootStmt.run(
          newId('ast'),
          projectId,
          'nextcloud',
          `/HubOS/${projectId}`,
          toJson({ provider: 'nextcloud' }),
          now,
          now,
        );

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'project.created',
        primaryEntityType: 'project',
        primaryEntityId: projectId,
        summary: { message: `Project created: ${name}` },
      });

      const project = projectForMemberStmt.get(projectId, auth.user.user_id);
      send(response, jsonResponse(201, okEnvelope({ project: projectRecord(project) })));
      return;
    }

    const projectItemMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)$/);
    if (request.method === 'GET' && projectItemMatch) {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectItemMatch[1]);
      const project = projectForMemberStmt.get(projectId, auth.user.user_id);
      if (!project) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Project not found.')));
        return;
      }

      send(response, jsonResponse(200, okEnvelope({ project: projectRecord(project) })));
      return;
    }

    const projectMembersMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/members$/);
    if (projectMembersMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectMembersMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const members = projectMembersByProjectStmt.all(projectId).map((member) => ({
        project_id: member.project_id,
        user_id: member.user_id,
        role: member.role || 'member',
        joined_at: member.joined_at,
        display_name: member.display_name,
        email: member.email,
      }));

      send(response, jsonResponse(200, okEnvelope({ members })));
      return;
    }

    if (projectMembersMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectMembersMatch[1]);
      const accessError = ensureProjectAdminMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      let targetUserId = asText(body.user_id);
      const role = roleSet.has(asText(body.role)) ? asText(body.role) : 'member';

      if (!targetUserId) {
        const email = asText(body.email).toLowerCase();
        const displayName = asText(body.display_name) || email || 'Project Member';
        if (!email) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'user_id or email is required.')));
          return;
        }

        const existing = db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(email);
        if (existing) {
          targetUserId = existing.user_id;
        } else {
          targetUserId = newId('usr');
          const now = nowIso();
          insertUserStmt.run(targetUserId, `local:${email}`, displayName, email, now, now);
        }
      }

      const currentRole = asText(projectMembershipRoleStmt.get(projectId, targetUserId)?.role);
      if (currentRole === 'owner' && role !== 'owner' && Number(activeOwnerCountByProjectStmt.get(projectId)?.count || 0) <= 1) {
        send(response, jsonResponse(409, errorEnvelope('last_owner_required', 'Projects must keep at least one active owner.')));
        return;
      }

      insertProjectMemberStmt.run(projectId, targetUserId, role, nowIso());

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            project_id: projectId,
            user_id: targetUserId,
            role,
          }),
        ),
      );
      return;
    }

    const projectMemberItemMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/members\/([^/]+)$/);
    if (projectMemberItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectMemberItemMatch[1]);
      const targetUserId = decodeURIComponent(projectMemberItemMatch[2]);
      const accessError = ensureProjectAdminMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const targetRole = asText(projectMembershipRoleStmt.get(projectId, targetUserId)?.role);
      if (targetRole === 'owner' && Number(activeOwnerCountByProjectStmt.get(projectId)?.count || 0) <= 1) {
        send(response, jsonResponse(409, errorEnvelope('last_owner_required', 'Projects must keep at least one active owner.')));
        return;
      }

      deactivateProjectMemberStmt.run(projectId, targetUserId);
      db.prepare('DELETE FROM pane_members WHERE user_id = ? AND pane_id IN (SELECT pane_id FROM panes WHERE project_id = ?)').run(
        targetUserId,
        projectId,
      );

      send(response, jsonResponse(200, okEnvelope({ removed: true })));
      return;
    }

    const projectPanesMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/panes$/);
    if (projectPanesMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectPanesMatch[1]);
      const projectGate = requireProjectMember(projectId, auth.user.user_id);
      if (projectGate.error) {
        send(
          response,
          jsonResponse(projectGate.error.status, errorEnvelope(projectGate.error.code, projectGate.error.message)),
        );
        return;
      }

      const panes = paneListForProjectStmt.all(projectId).map((pane) => paneSummary(pane, auth.user.user_id));
      send(response, jsonResponse(200, okEnvelope({ panes })));
      return;
    }

    if (projectPanesMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectPanesMatch[1]);
      const projectGate = requireProjectMember(projectId, auth.user.user_id);
      if (projectGate.error) {
        send(
          response,
          jsonResponse(projectGate.error.status, errorEnvelope(projectGate.error.code, projectGate.error.message)),
        );
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name) || 'Untitled Pane';
      const pinned = asBoolean(body.pinned, false);
      const layoutConfig = parseJsonObject(body.layout_config, {});
      const nextSort = asInteger(body.sort_order, Number(paneNextSortStmt.get(projectId)?.max_sort || 0) + 1, 0, 100000);

      const paneId = newId('pan');
      const docId = newId('doc');
      const now = nowIso();

      const requestedMembers = Array.isArray(body.member_user_ids) ? body.member_user_ids.map((value) => asText(value)).filter(Boolean) : [];
      const memberUserIds = [...new Set([auth.user.user_id, ...requestedMembers])];
      for (const userId of memberUserIds) {
        const membership = projectMembershipExistsStmt.get(projectId, userId);
        if (!membership?.ok) {
          send(response, jsonResponse(400, errorEnvelope('invalid_members', `User ${userId} is not a project member.`)));
          return;
        }
      }

      db.exec('BEGIN');
      try {
        insertPaneStmt.run(paneId, projectId, name, nextSort, pinned ? 1 : 0, toJson(layoutConfig), auth.user.user_id, now, now);
        insertDocStmt.run(docId, paneId, now, now);
        insertDocStorageStmt.run(docId, 0, toJson({}), now);

        for (const userId of memberUserIds) {
          insertPaneMemberStmt.run(paneId, userId, now);
        }

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'pane.created',
        primaryEntityType: 'pane',
        primaryEntityId: paneId,
        summary: { message: `Pane created: ${name}` },
      });

      const pane = paneByIdStmt.get(paneId);
      send(response, jsonResponse(201, okEnvelope({ pane: paneSummary(pane, auth.user.user_id) })));
      return;
    }

    const paneItemMatch = pathMatch(pathname, /^\/api\/hub\/panes\/([^/]+)$/);
    if (paneItemMatch && request.method === 'PATCH') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const paneId = decodeURIComponent(paneItemMatch[1]);
      const paneGate = requirePaneMember(paneId, auth.user.user_id);
      if (paneGate.error) {
        send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
        return;
      }
      const pane = paneByIdStmt.get(paneId);

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name) || pane.name;
      const sortOrder = asInteger(body.sort_order, pane.sort_order, 0, 100000);
      const pinned = asBoolean(body.pinned, pane.pinned === 1);
      const layoutConfig = body.layout_config !== undefined ? parseJsonObject(body.layout_config, {}) : parseJsonObject(pane.layout_config, {});

      updatePaneStmt.run(name, sortOrder, pinned ? 1 : 0, toJson(layoutConfig), nowIso(), paneId);
      const updated = paneByIdStmt.get(paneId);

      emitTimelineEvent({
        projectId: pane.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'pane.updated',
        primaryEntityType: 'pane',
        primaryEntityId: paneId,
        summary: { message: `Pane updated: ${name}` },
      });

      send(response, jsonResponse(200, okEnvelope({ pane: paneSummary(updated, auth.user.user_id) })));
      return;
    }

    if (paneItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const paneId = decodeURIComponent(paneItemMatch[1]);
      const paneGate = requirePaneMember(paneId, auth.user.user_id);
      if (paneGate.error) {
        send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
        return;
      }
      const pane = paneByIdStmt.get(paneId);

      reassignPaneScopedAssetsToProject(pane.project_id, paneId);
      deletePaneStmt.run(paneId);

      emitTimelineEvent({
        projectId: pane.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'pane.deleted',
        primaryEntityType: 'pane',
        primaryEntityId: paneId,
        summary: { message: `Pane deleted: ${pane.name}` },
      });

      send(response, jsonResponse(200, okEnvelope({ deleted: true })));
      return;
    }

    const paneMembersMatch = pathMatch(pathname, /^\/api\/hub\/panes\/([^/]+)\/members$/);
    if (paneMembersMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const paneId = decodeURIComponent(paneMembersMatch[1]);
      const paneGate = requirePaneMember(paneId, auth.user.user_id);
      if (paneGate.error) {
        send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
        return;
      }
      const pane = paneByIdStmt.get(paneId);

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const userId = asText(body.user_id);
      if (!userId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'user_id is required.')));
        return;
      }

      const membership = projectMembershipExistsStmt.get(pane.project_id, userId);
      if (!membership?.ok) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Pane members must be project members.')));
        return;
      }

      insertPaneMemberStmt.run(paneId, userId, nowIso());

      emitTimelineEvent({
        projectId: pane.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'pane.member_added',
        primaryEntityType: 'pane',
        primaryEntityId: paneId,
        secondaryEntities: [{ entity_type: 'user', entity_id: userId }],
        summary: { message: 'Pane member added' },
      });

      send(response, jsonResponse(200, okEnvelope({ pane: paneSummary(paneByIdStmt.get(paneId), auth.user.user_id) })));
      return;
    }

    const paneMemberItemMatch = pathMatch(pathname, /^\/api\/hub\/panes\/([^/]+)\/members\/([^/]+)$/);
    if (paneMemberItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const paneId = decodeURIComponent(paneMemberItemMatch[1]);
      const userId = decodeURIComponent(paneMemberItemMatch[2]);
      const paneGate = requirePaneMember(paneId, auth.user.user_id);
      if (paneGate.error) {
        send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
        return;
      }
      const pane = paneByIdStmt.get(paneId);

      deletePaneMemberStmt.run(paneId, userId);

      emitTimelineEvent({
        projectId: pane.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'pane.member_removed',
        primaryEntityType: 'pane',
        primaryEntityId: paneId,
        secondaryEntities: [{ entity_type: 'user', entity_id: userId }],
        summary: { message: 'Pane member removed' },
      });

      send(response, jsonResponse(200, okEnvelope({ removed: true })));
      return;
    }

    const docItemMatch = pathMatch(pathname, /^\/api\/hub\/docs\/([^/]+)$/);
    if (docItemMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const docId = decodeURIComponent(docItemMatch[1]);
      const docGate = requireDocReadable(docId, auth.user.user_id);
      if (docGate.error) {
        send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
        return;
      }
      const doc = docByIdStmt.get(docId);

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            doc: {
              doc_id: doc.doc_id,
              pane_id: doc.pane_id,
              snapshot_version: doc.snapshot_version || 0,
              snapshot_payload: parseJson(doc.snapshot_payload, {}),
              updated_at: doc.storage_updated_at || doc.updated_at,
            },
          }),
        ),
      );
      return;
    }

    if (docItemMatch && request.method === 'PUT') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const docId = decodeURIComponent(docItemMatch[1]);
      const docGate = requireDocEditable(docId, auth.user.user_id);
      if (docGate.error) {
        send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
        return;
      }
      const doc = docByIdStmt.get(docId);

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const incomingPayload = body.snapshot_payload ?? body;
      const currentPayload = parseJson(doc.snapshot_payload, {});
      const payload =
        isPlainObject(currentPayload) && isPlainObject(incomingPayload)
          ? {
              ...currentPayload,
              ...incomingPayload,
            }
          : incomingPayload;
      const providedVersion = Number(body.snapshot_version);
      const nextVersion = Number.isInteger(providedVersion) && providedVersion >= 0
        ? providedVersion
        : Number(doc.snapshot_version || 0) + 1;
      const timestamp = nowIso();

      updateDocStorageStmt.run(nextVersion, toJson(payload), timestamp, docId);
      updateDocTimestampStmt.run(timestamp, docId);

      if (docGate.doc_id) {
        emitTimelineEvent({
          projectId: docGate.project_id,
          actorUserId: auth.user.user_id,
          eventType: 'doc.snapshot_saved',
          primaryEntityType: 'doc',
          primaryEntityId: docId,
          summary: {
            message: 'Workspace snapshot updated',
            snapshot_version: nextVersion,
          },
        });
      }

      send(response, jsonResponse(200, okEnvelope({ doc_id: docId, snapshot_version: nextVersion })));
      return;
    }

    const docPresenceMatch = pathMatch(pathname, /^\/api\/hub\/docs\/([^/]+)\/presence$/);
    if (docPresenceMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const docId = decodeURIComponent(docPresenceMatch[1]);
      const docGate = requireDocReadable(docId, auth.user.user_id);
      if (docGate.error) {
        send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        body = {};
      }

      upsertDocPresenceStmt.run(docId, auth.user.user_id, toJson(body.cursor_payload ?? null), nowIso());
      send(response, jsonResponse(200, okEnvelope({ updated: true })));
      return;
    }

    const collectionsByProjectMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/collections$/);
    if (collectionsByProjectMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(collectionsByProjectMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const collections = collectionsByProjectStmt.all(projectId).map((collection) => ({
        collection_id: collection.collection_id,
        project_id: collection.project_id,
        name: collection.name,
        icon: collection.icon,
        color: collection.color,
        created_at: collection.created_at,
        updated_at: collection.updated_at,
      }));
      send(response, jsonResponse(200, okEnvelope({ collections })));
      return;
    }

    if (collectionsByProjectMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(collectionsByProjectMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name);
      if (!name) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Collection name is required.')));
        return;
      }

      const now = nowIso();
      const collectionId = newId('col');
      insertCollectionStmt.run(collectionId, projectId, name, asNullableText(body.icon), asNullableText(body.color), now, now);

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'collection.created',
        primaryEntityType: 'collection',
        primaryEntityId: collectionId,
        summary: { message: `Collection created: ${name}` },
      });

      send(response, jsonResponse(201, okEnvelope({ collection_id: collectionId })));
      return;
    }

    const collectionFieldsMatch = pathMatch(pathname, /^\/api\/hub\/collections\/([^/]+)\/fields$/);
    if (collectionFieldsMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const collectionId = decodeURIComponent(collectionFieldsMatch[1]);
      const collection = collectionByIdStmt.get(collectionId);
      if (!collection) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Collection not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, collection.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const fields = fieldsByCollectionStmt.all(collectionId).map((field) => ({
        field_id: field.field_id,
        collection_id: field.collection_id,
        name: field.name,
        type: field.type,
        config: parseJsonObject(field.config, {}),
        sort_order: field.sort_order,
      }));

      send(response, jsonResponse(200, okEnvelope({ fields })));
      return;
    }

    if (collectionFieldsMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const collectionId = decodeURIComponent(collectionFieldsMatch[1]);
      const collection = collectionByIdStmt.get(collectionId);
      if (!collection) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Collection not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, collection.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name);
      const type = asText(body.type);
      if (!name || !fieldTypeSet.has(type)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Valid field name and type are required.')));
        return;
      }

      const now = nowIso();
      const sortOrder = asInteger(body.sort_order, Number(nextFieldSortStmt.get(collectionId)?.max_sort || -1) + 1, 0, 100000);
      const fieldId = newId('fld');
      insertFieldStmt.run(fieldId, collectionId, name, type, toJson(parseJsonObject(body.config, {})), sortOrder, now, now);

      send(
        response,
        jsonResponse(
          201,
          okEnvelope({
            field_id: fieldId,
          }),
        ),
      );
      return;
    }

    const projectRecordsMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/records$/);
    if (projectRecordsMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectRecordsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const collectionId = asText(body.collection_id);
      const collection = collectionByIdStmt.get(collectionId);
      if (!collection || collection.project_id !== projectId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Collection must belong to project.')));
        return;
      }

      const sourcePaneId = asText(body.source_pane_id || body.pane_id);
      if (sourcePaneId) {
        const sourcePaneGate = requireEditablePaneInProject(projectId, sourcePaneId, auth.user.user_id, {
          fieldName: 'source_pane_id',
          forbiddenMessage: 'Only editors of the source pane can create pane-originated records.',
        });
        if (sourcePaneGate.error) {
          send(
            response,
            jsonResponse(sourcePaneGate.error.status, errorEnvelope(sourcePaneGate.error.code, sourcePaneGate.error.message)),
          );
          return;
        }
      }

      const recordId = newId('rec');
      const title = asText(body.title) || 'Untitled Record';
      const timestamp = nowIso();
      const sourceViewId = asNullableText(body.source_view_id);

      db.exec('BEGIN');
      try {
        insertRecordStmt.run(recordId, projectId, collectionId, title, auth.user.user_id, timestamp, timestamp);
        if (sourcePaneId) {
          insertRecordProvenanceStmt.run(recordId, sourcePaneId, auth.user.user_id, timestamp);
        }

        const values = parseJsonObject(body.values, {});
        for (const [fieldId, value] of Object.entries(values)) {
          const field = fieldByIdStmt.get(fieldId);
          if (!field || field.collection_id !== collectionId) {
            continue;
          }
          upsertRecordValueStmt.run(recordId, fieldId, toJson(value), timestamp);
        }

        const capabilityTypes = Array.isArray(body.capability_types)
          ? body.capability_types.map((value) => asText(value)).filter((value) => capabilitySet.has(value))
          : [];

        for (const capability of capabilityTypes) {
          insertRecordCapabilityStmt.run(recordId, capability, timestamp);
        }

        const taskState = parseJsonObject(body.task_state, null);
        if (taskState) {
          insertRecordCapabilityStmt.run(recordId, 'task', timestamp);
          upsertTaskStateStmt.run(
            recordId,
            asText(taskState.status) || 'todo',
            asNullableText(taskState.priority),
            asNullableText(taskState.completed_at),
            timestamp,
          );
          insertTaskOriginStmt.run(
            recordId,
            sourcePaneId ? 'pane' : 'project',
            sourcePaneId || null,
            sourceViewId,
            auth.user.user_id,
            timestamp,
          );
        }

        const eventState = parseJsonObject(body.event_state, null);
        if (eventState) {
          const start = asText(eventState.start_dt);
          const end = asText(eventState.end_dt);
          if (!start || !end) {
            throw new Error('event_state requires start_dt and end_dt.');
          }
          if (!isParsableDateTime(start) || !isParsableDateTime(end)) {
            throw new Error('event_state requires parseable ISO datetimes.');
          }
          if (!hasChronologicalDateTimeRange(start, end)) {
            throw new Error('event_state requires end_dt to be after start_dt.');
          }

          insertRecordCapabilityStmt.run(recordId, 'calendar_event', timestamp);
          upsertEventStateStmt.run(recordId, start, end, asText(eventState.timezone) || 'UTC', asNullableText(eventState.location), timestamp);

          clearEventParticipantsStmt.run(recordId);
          const participants = normalizeParticipants(projectId, eventState.participant_user_ids || []);
          for (const userId of participants) {
            insertEventParticipantStmt.run(recordId, userId, null, timestamp);
          }
        }

        const recurrenceRule = body.recurrence_rule;
        if (recurrenceRule) {
          insertRecordCapabilityStmt.run(recordId, 'recurring', timestamp);
          upsertRecurrenceStmt.run(recordId, toJson(recurrenceRule), timestamp);
        }

        const reminders = Array.isArray(body.reminders) ? body.reminders : [];
        if (reminders.length > 0) {
          insertRecordCapabilityStmt.run(recordId, 'remindable', timestamp);
          clearRemindersStmt.run(recordId);
          for (const reminder of reminders) {
            const remindAt = asText(reminder.remind_at);
            if (!remindAt) {
              continue;
            }
            const channels = Array.isArray(reminder.channels) ? reminder.channels.map((item) => asText(item)).filter(Boolean) : ['in_app'];
            insertReminderStmt.run(newId('rem'), recordId, remindAt, toJson(channels), timestamp);
          }
        }

        const assignmentUserIds = normalizeParticipants(projectId, body.assignment_user_ids || []);
        clearAssignmentsStmt.run(recordId);
        for (const userId of assignmentUserIds) {
          insertAssignmentStmt.run(recordId, userId, timestamp);
          createNotification({
            projectId,
            userId,
            reason: 'assignment',
            entityType: 'record',
            entityId: recordId,
            payload: { message: 'You were assigned to a record.' },
          });
        }

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        send(response, jsonResponse(400, errorEnvelope('invalid_input', error instanceof Error ? error.message : 'Failed to create record.')));
        return;
      }

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'record.created',
        primaryEntityType: 'record',
        primaryEntityId: recordId,
        summary: { title },
      });
      if (taskStateByRecordStmt.get(recordId)) {
        broadcastTaskChanged(recordId);
      }

      send(response, jsonResponse(201, okEnvelope({ record_id: recordId })));
      return;
    }

    const projectRecordSearchMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/records\/search$/);
    if (projectRecordSearchMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectRecordSearchMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const query = asText(requestUrl.searchParams.get('query') || requestUrl.searchParams.get('q')).toLowerCase();
      const collectionId = asText(requestUrl.searchParams.get('collection_id'));
      const excludeRecordId = asText(requestUrl.searchParams.get('exclude_record_id'));
      const limit = asInteger(requestUrl.searchParams.get('limit'), 20, 1, 50);
      const likeQuery = `%${query.replace(/[%_]/g, '')}%`;

      if (collectionId) {
        const collection = collectionByIdStmt.get(collectionId);
        if (!collection || collection.project_id !== projectId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'collection_id must belong to project.')));
          return;
        }
      }

      const items = relationSearchRecordsStmt
        .all(projectId, query, likeQuery, collectionId, collectionId, excludeRecordId, excludeRecordId, limit)
        .map((row) => ({
          record_id: row.record_id,
          collection_id: row.collection_id,
          title: row.title || 'Untitled record',
          collection_name: row.collection_name || null,
          collection_icon: row.collection_icon || null,
        }));

      send(response, jsonResponse(200, okEnvelope({ query, items })));
      return;
    }

    const recordItemMatch = pathMatch(pathname, /^\/api\/hub\/records\/([^/]+)$/);
    if (recordItemMatch && request.method === 'PATCH') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const recordId = decodeURIComponent(recordItemMatch[1]);
      const record = recordByIdStmt.get(recordId);
      if (!record) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Record not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, record.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const mutationContextGate = requireRecordMutationContext(
        record.project_id,
        recordId,
        mutationContextPaneIdFromPayload(body),
        auth.user.user_id,
      );
      if (mutationContextGate?.error) {
        send(
          response,
          jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
        );
        return;
      }

      const title = body.title !== undefined ? asText(body.title) || record.title : record.title;
      const archivedAt = body.archived === true ? nowIso() : body.archived === false ? null : record.archived_at;
      updateRecordStmt.run(title, nowIso(), archivedAt, recordId);

      emitTimelineEvent({
        projectId: record.project_id,
        actorUserId: auth.user.user_id,
        eventType: archivedAt && !record.archived_at ? 'record.archived' : 'record.updated',
        primaryEntityType: 'record',
        primaryEntityId: recordId,
        summary: { title },
      });
      if (taskStateByRecordStmt.get(recordId)) {
        broadcastTaskChanged(recordId);
      }

      send(response, jsonResponse(200, okEnvelope({ record: recordDetail(recordByIdStmt.get(recordId)) })));
      return;
    }

    if (recordItemMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const recordId = decodeURIComponent(recordItemMatch[1]);
      const record = recordByIdStmt.get(recordId);
      if (!record) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Record not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, record.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      send(response, jsonResponse(200, okEnvelope({ record: recordDetail(record) })));
      return;
    }

    const recordValuesMatch = pathMatch(pathname, /^\/api\/hub\/records\/([^/]+)\/values$/);
    if (recordValuesMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const recordId = decodeURIComponent(recordValuesMatch[1]);
      const record = recordByIdStmt.get(recordId);
      if (!record) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Record not found.')));
        return;
      }
      const accessError = ensureProjectMembership(auth.user.user_id, record.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const mutationContextGate = requireRecordMutationContext(
        record.project_id,
        recordId,
        mutationContextPaneIdFromPayload(body),
        auth.user.user_id,
      );
      if (mutationContextGate?.error) {
        send(
          response,
          jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
        );
        return;
      }

      const values = parseJsonObject(body.values, {});
      const timestamp = nowIso();
      for (const [fieldId, value] of Object.entries(values)) {
        const field = fieldByIdStmt.get(fieldId);
        if (!field || field.collection_id !== record.collection_id) {
          continue;
        }
        upsertRecordValueStmt.run(recordId, fieldId, toJson(value), timestamp);
      }

      updateRecordStmt.run(record.title, timestamp, record.archived_at, recordId);

      emitTimelineEvent({
        projectId: record.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'record.updated',
        primaryEntityType: 'record',
        primaryEntityId: recordId,
        summary: { message: 'Record values updated' },
      });
      if (taskStateByRecordStmt.get(recordId)) {
        broadcastTaskChanged(recordId);
      }

      send(response, jsonResponse(200, okEnvelope({ values: recordValuesMap(recordId) })));
      return;
    }

    const recordRelationsMatch = pathMatch(pathname, /^\/api\/hub\/records\/([^/]+)\/relations$/);
    if (recordRelationsMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const fromRecordId = decodeURIComponent(recordRelationsMatch[1]);
      const fromRecord = recordByIdStmt.get(fromRecordId);
      if (!fromRecord) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Source record not found.')));
        return;
      }
      if (fromRecord.archived_at) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Cannot add relations from archived records.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, fromRecord.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const mutationContextGate = requireRecordMutationContext(
        fromRecord.project_id,
        fromRecord.record_id,
        mutationContextPaneIdFromPayload(body),
        auth.user.user_id,
      );
      if (mutationContextGate?.error) {
        send(
          response,
          jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
        );
        return;
      }

      const toRecordId = asText(body.to_record_id);
      const viaFieldId = asText(body.via_field_id);
      const requestedProjectId = asText(body.project_id);
      const requestedFromRecordId = asText(body.from_record_id);
      if (requestedProjectId && requestedProjectId !== fromRecord.project_id) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id must match source record project.')));
        return;
      }
      if (requestedFromRecordId && requestedFromRecordId !== fromRecordId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'from_record_id must match route record id.')));
        return;
      }
      const toRecord = recordByIdStmt.get(toRecordId);
      const relationField = fieldByIdStmt.get(viaFieldId);
      if (!toRecord || !relationField || !toRecordId || !viaFieldId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'to_record_id and via_field_id are required.')));
        return;
      }
      if (toRecord.project_id !== fromRecord.project_id) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Related record must belong to the same project.')));
        return;
      }
      if (toRecord.archived_at) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Cannot relate to archived records.')));
        return;
      }
      if (relationField.type !== 'relation') {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'via_field_id must reference a relation field.')));
        return;
      }
      const fieldCollection = collectionByIdStmt.get(relationField.collection_id);
      if (!fieldCollection || fieldCollection.project_id !== fromRecord.project_id) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Relation field must belong to the same project.')));
        return;
      }
      if (relationField.collection_id !== fromRecord.collection_id) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Relation field must belong to the source record collection.')));
        return;
      }
      const targetCollectionId = relationTargetCollectionIdFromField(relationField);
      if (targetCollectionId && toRecord.collection_id !== targetCollectionId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Related record does not match relation field target collection.')));
        return;
      }
      const relationId = newId('rel');
      const createdAt = nowIso();
      try {
        db.exec('BEGIN IMMEDIATE');
        const duplicate = relationByEdgeStmt.get(fromRecord.project_id, fromRecordId, toRecordId, viaFieldId);
        if (duplicate) {
          db.exec('ROLLBACK');
          send(response, jsonResponse(409, errorEnvelope('conflict', 'Relation already exists for this field.')));
          return;
        }

        insertRelationStmt.run(relationId, fromRecord.project_id, fromRecordId, toRecordId, viaFieldId, auth.user.user_id, createdAt);
        emitTimelineEvent({
          projectId: fromRecord.project_id,
          actorUserId: auth.user.user_id,
          eventType: 'record.relation_added',
          primaryEntityType: 'record',
          primaryEntityId: fromRecordId,
          secondaryEntities: [{ entity_type: 'record', entity_id: toRecordId }],
          summary: { relation_id: relationId, via_field_id: viaFieldId },
        });
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // no-op
        }
        if (String(error?.message || '').includes('UNIQUE constraint failed')) {
          send(response, jsonResponse(409, errorEnvelope('conflict', 'Relation already exists for this field.')));
          return;
        }
        throw error;
      }

      send(response, jsonResponse(201, okEnvelope({
        relation: {
          relation_id: relationId,
          project_id: fromRecord.project_id,
          from_record_id: fromRecordId,
          to_record_id: toRecordId,
          via_field_id: viaFieldId,
          created_by: auth.user.user_id,
          created_at: createdAt,
        },
      })));
      if (taskStateByRecordStmt.get(fromRecordId)) {
        broadcastTaskChanged(fromRecordId);
      }
      return;
    }

    const relationItemMatch = pathMatch(pathname, /^\/api\/hub\/relations\/([^/]+)$/);
    if (relationItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const relationId = decodeURIComponent(relationItemMatch[1]);
      const requestedProjectId = asText(requestUrl.searchParams.get('project_id'));
      const relation = relationByIdStmt.get(relationId);
      if (!relation) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Relation not found.')));
        return;
      }
      if (requestedProjectId && requestedProjectId !== relation.project_id) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id must match relation project.')));
        return;
      }
      const mutationContextGate = requireRecordMutationContext(
        relation.project_id,
        relation.from_record_id,
        requestUrl.searchParams.get('mutation_context_pane_id'),
        auth.user.user_id,
      );
      if (mutationContextGate?.error) {
        send(
          response,
          jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
        );
        return;
      }
      const accessError = ensureProjectMembership(auth.user.user_id, relation.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      try {
        db.exec('BEGIN IMMEDIATE');
        deleteRelationStmt.run(relationId);
        emitTimelineEvent({
          projectId: relation.project_id,
          actorUserId: auth.user.user_id,
          eventType: 'record.relation_removed',
          primaryEntityType: 'record',
          primaryEntityId: relation.from_record_id,
          secondaryEntities: [{ entity_type: 'record', entity_id: relation.to_record_id }],
          summary: { relation_id: relationId, via_field_id: relation.via_field_id },
        });
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // no-op
        }
        throw error;
      }

      if (taskStateByRecordStmt.get(relation.from_record_id)) {
        broadcastTaskChanged(relation.from_record_id);
      }
      send(response, jsonResponse(200, okEnvelope({ deleted: true, relation_id: relationId })));
      return;
    }

    const projectMentionSearchMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/mentions\/search$/);
    if (projectMentionSearchMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectMentionSearchMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const query = asText(requestUrl.searchParams.get('q')).toLowerCase();
      const limit = asInteger(requestUrl.searchParams.get('limit'), 20, 1, 50);
      const likeQuery = `%${query.replace(/[%_]/g, '')}%`;

      const users = mentionSearchUsersStmt.all(projectId, query, likeQuery, likeQuery, limit).map((row) => ({
        entity_ref: {
          entity_type: 'user',
          entity_id: row.user_id,
        },
        label: row.display_name,
        secondary_label: row.email || null,
        entity_type: 'user',
        metadata: {
          display_name: row.display_name,
          email: row.email || null,
        },
      }));

      const records = mentionSearchRecordsStmt.all(projectId, query, likeQuery, limit).map((row) => ({
        entity_ref: {
          entity_type: 'record',
          entity_id: row.record_id,
        },
        label: row.title || 'Untitled record',
        secondary_label: row.collection_name || null,
        entity_type: 'record',
        metadata: {
          record_id: row.record_id,
          collection_id: row.collection_id,
          collection_name: row.collection_name || null,
        },
      }));

      const items = [];
      let userIndex = 0;
      let recordIndex = 0;
      while (items.length < limit && (userIndex < users.length || recordIndex < records.length)) {
        if (userIndex < users.length) {
          items.push(users[userIndex]);
          userIndex += 1;
        }
        if (items.length >= limit) {
          break;
        }
        if (recordIndex < records.length) {
          items.push(records[recordIndex]);
          recordIndex += 1;
        }
      }
      send(response, jsonResponse(200, okEnvelope({ query, items })));
      return;
    }

    const projectBacklinksMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/backlinks$/);
    if (projectBacklinksMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectBacklinksMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const targetEntityType = asText(requestUrl.searchParams.get('target_entity_type'));
      const targetEntityId = asText(requestUrl.searchParams.get('target_entity_id'));
      if (!targetEntityType || !targetEntityId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'target_entity_type and target_entity_id are required.')));
        return;
      }
      if (targetEntityType === 'doc') {
        const docGate = requireDocReadable(targetEntityId, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
        if (docGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Doc not found in project.')));
          return;
        }
      }

      const backlinks = mentionsByTargetStmt
        .all(projectId, targetEntityType, targetEntityId)
        .map(mapMentionRowToBacklink);

      send(response, jsonResponse(200, okEnvelope({ backlinks })));
      return;
    }

    const projectViewsMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/views$/);
    if (projectViewsMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectViewsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const views = viewsByProjectStmt.all(projectId).map((view) => ({
        view_id: view.view_id,
        project_id: view.project_id,
        collection_id: view.collection_id,
        type: view.type,
        name: view.name,
        config: parseJsonObject(view.config, {}),
      }));
      send(response, jsonResponse(200, okEnvelope({ views })));
      return;
    }

    if (projectViewsMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectViewsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const collectionId = asText(body.collection_id);
      const type = asText(body.type);
      const name = asText(body.name) || `${type || 'table'} view`;
      if (!viewTypeSet.has(type)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Invalid view type.')));
        return;
      }

      const collection = collectionByIdStmt.get(collectionId);
      if (!collection || collection.project_id !== projectId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Collection must belong to project.')));
        return;
      }

      const viewId = newId('view');
      const timestamp = nowIso();
      insertViewStmt.run(viewId, projectId, collectionId, type, name, toJson(parseJsonObject(body.config, {})), auth.user.user_id, timestamp, timestamp);

      send(response, jsonResponse(201, okEnvelope({ view_id: viewId })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/views/query') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const viewId = asText(body.view_id);
      const view = viewByIdStmt.get(viewId);
      if (!view) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'View not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, view.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const schema = collectionSchema(view.collection_id);
      const allRecords = recordsByCollectionStmt.all(view.project_id, view.collection_id);
      const mode = asText(body.mode).toLowerCase();
      let filtered = allRecords;

      if (mode === 'relevant') {
        filtered = allRecords.filter((record) => {
          const hasEventCapability = capabilitiesByRecordStmt
            .all(record.record_id)
            .some((row) => row.capability_type === 'calendar_event');
          if (!hasEventCapability) {
            return false;
          }
          const participant = db
            .prepare('SELECT 1 AS ok FROM event_participants WHERE record_id = ? AND user_id = ? LIMIT 1')
            .get(record.record_id, auth.user.user_id);
          return Boolean(participant?.ok);
        });
      }

      const limit = asInteger(body?.pagination?.limit, 50, 1, 200);
      const offset = parseCursorOffset(body?.pagination?.cursor);
      const page = filtered.slice(offset, offset + limit);
      const nextOffset = offset + page.length;
      const nextCursor = nextOffset < filtered.length ? encodeCursorOffset(nextOffset) : null;
      const sourcePaneByRecordId = loadSourcePaneByRecordId(page.map((record) => record.record_id));

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            schema,
            records: page.map((record) => recordSummary(record, sourcePaneByRecordId)),
            next_cursor: nextCursor,
            view: {
              view_id: view.view_id,
              collection_id: view.collection_id,
              type: view.type,
              name: view.name,
              config: parseJsonObject(view.config, {}),
            },
          }),
        ),
      );
      return;
    }

    const eventFromNlpMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/events\/from-nlp$/);
    if (eventFromNlpMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(eventFromNlpMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const nlpFields = parseJsonObject(body.nlp_fields_json, {});
      const title = asText(body.title || nlpFields.title) || 'Untitled Event';
      const startDt = asText(body.start_dt || body.start || nlpFields.start_dt || nlpFields.start);
      const endDt = asText(body.end_dt || body.end || nlpFields.end_dt || nlpFields.end);
      if (!startDt || !endDt) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'start_dt and end_dt are required.')));
        return;
      }
      if (!isParsableDateTime(startDt) || !isParsableDateTime(endDt)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'start_dt and end_dt must be parseable ISO datetimes.')));
        return;
      }
      if (!hasChronologicalDateTimeRange(startDt, endDt)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'end_dt must be after start_dt.')));
        return;
      }

      const sourcePaneId = asText(body.source_pane_id || body.pane_id);
      if (sourcePaneId) {
        const sourcePaneGate = requireEditablePaneInProject(projectId, sourcePaneId, auth.user.user_id, {
          fieldName: 'source_pane_id',
          forbiddenMessage: 'Only editors of the source pane can create pane-originated events.',
        });
        if (sourcePaneGate.error) {
          send(
            response,
            jsonResponse(sourcePaneGate.error.status, errorEnvelope(sourcePaneGate.error.code, sourcePaneGate.error.message)),
          );
          return;
        }
      }

      const eventsCollection = findOrCreateEventsCollection(projectId);
      const timestamp = nowIso();
      const recordId = newId('rec');
      const timezone = asText(body.timezone || nlpFields.timezone) || 'UTC';

      db.exec('BEGIN');
      try {
        insertRecordStmt.run(recordId, projectId, eventsCollection.collection_id, title, auth.user.user_id, timestamp, timestamp);
        if (sourcePaneId) {
          insertRecordProvenanceStmt.run(recordId, sourcePaneId, auth.user.user_id, timestamp);
        }
        insertRecordCapabilityStmt.run(recordId, 'calendar_event', timestamp);
        upsertEventStateStmt.run(recordId, startDt, endDt, timezone, asNullableText(body.location || nlpFields.location), timestamp);

        const participantIds = normalizeParticipants(
          projectId,
          body.participants_user_ids || body.participant_user_ids || nlpFields.participants_user_ids || [auth.user.user_id],
        );
        clearEventParticipantsStmt.run(recordId);
        for (const userId of participantIds) {
          insertEventParticipantStmt.run(recordId, userId, null, timestamp);
          if (userId !== auth.user.user_id) {
            createNotification({
              projectId,
              userId,
              reason: 'assignment',
              entityType: 'record',
              entityId: recordId,
              payload: { message: `You were added to event ${title}` },
            });
          }
        }

        const recurrenceRule = body.recurrence_rule || body.rule_json || nlpFields.recurrence_rule || nlpFields.rule_json;
        if (recurrenceRule) {
          insertRecordCapabilityStmt.run(recordId, 'recurring', timestamp);
          upsertRecurrenceStmt.run(recordId, toJson(recurrenceRule), timestamp);
        }

        const reminders = Array.isArray(body.reminders)
          ? body.reminders
          : Array.isArray(nlpFields.reminders)
            ? nlpFields.reminders
            : [];
        if (reminders.length > 0) {
          insertRecordCapabilityStmt.run(recordId, 'remindable', timestamp);
          clearRemindersStmt.run(recordId);
          for (const reminder of reminders) {
            const remindAt = asText(reminder.remind_at);
            if (!remindAt) {
              continue;
            }
            const channels = Array.isArray(reminder.channels) ? reminder.channels.map((item) => asText(item)).filter(Boolean) : ['in_app'];
            insertReminderStmt.run(newId('rem'), recordId, remindAt, toJson(channels), timestamp);
          }
        }

        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        send(response, jsonResponse(400, errorEnvelope('invalid_input', error instanceof Error ? error.message : 'Failed to create event record.')));
        return;
      }

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'event.created',
        primaryEntityType: 'record',
        primaryEntityId: recordId,
        summary: { title, start_dt: startDt, end_dt: endDt },
      });

      send(response, jsonResponse(201, okEnvelope({ record: recordDetail(recordByIdStmt.get(recordId)) })));
      return;
    }

    const projectCalendarMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/calendar$/);
    if (projectCalendarMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectCalendarMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const mode = asText(requestUrl.searchParams.get('mode')).toLowerCase() || 'all';
      const startBound = asNullableText(requestUrl.searchParams.get('start'));
      const endBound = asNullableText(requestUrl.searchParams.get('end'));
      const allRecords = db
        .prepare(`
          SELECT r.*
          FROM records r
          JOIN record_capabilities rc ON rc.record_id = r.record_id AND rc.capability_type = 'calendar_event'
          JOIN event_state es ON es.record_id = r.record_id
          WHERE r.project_id = ? AND r.archived_at IS NULL
          ORDER BY es.start_dt ASC
        `)
        .all(projectId);

      let filtered = allRecords;
      if (mode === 'relevant') {
        filtered = filtered.filter((record) => {
          const participant = db
            .prepare('SELECT 1 AS ok FROM event_participants WHERE record_id = ? AND user_id = ? LIMIT 1')
            .get(record.record_id, auth.user.user_id);
          return Boolean(participant?.ok);
        });
      }

      if (startBound || endBound) {
        filtered = filtered.filter((record) => {
          const event = eventStateByRecordStmt.get(record.record_id);
          if (!event) {
            return false;
          }
          const start = new Date(event.start_dt).getTime();
          const end = new Date(event.end_dt).getTime();
          const floor = startBound ? new Date(startBound).getTime() : Number.NEGATIVE_INFINITY;
          const ceil = endBound ? new Date(endBound).getTime() : Number.POSITIVE_INFINITY;
          return end >= floor && start <= ceil;
        });
      }

      const sourcePaneByRecordId = loadSourcePaneByRecordId(filtered.map((record) => record.record_id));
      const events = filtered.map((record) => ({
        record_id: record.record_id,
        title: record.title,
        event_state: eventStateByRecordStmt.get(record.record_id),
        participants: participantsByRecordStmt.all(record.record_id).map((row) => ({ user_id: row.user_id, role: row.role })),
        source_pane: sourcePaneByRecordId.get(record.record_id) || null,
      }));

      send(response, jsonResponse(200, okEnvelope({ mode, events })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/comments') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const projectId = asText(body.project_id);
      const targetEntityType = asText(body.target_entity_type);
      const targetEntityId = asText(body.target_entity_id);
      const bodyJson = parseJson(body.body_json, body.body_json || body.body || null);

      if (!projectId || !targetEntityType || !targetEntityId || bodyJson === null) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id, target_entity_type, target_entity_id, body_json are required.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }
      if (targetEntityType === 'doc') {
        const docGate = requireDocReadable(targetEntityId, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
        if (docGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Doc not found in project.')));
          return;
        }
      }

      const timestamp = nowIso();
      const commentId = newId('cmt');
      insertCommentStmt.run(commentId, projectId, auth.user.user_id, targetEntityType, targetEntityId, toJson(bodyJson), 'open', timestamp, timestamp);

      const mentionUserIds = normalizeParticipants(projectId, body.mention_user_ids || []);
      const explicitMentions = Array.isArray(body.mentions) ? body.mentions : [];
      const mentions = [
        ...explicitMentions,
        ...mentionUserIds.map((userId) => ({
          target_entity_type: 'user',
          target_entity_id: userId,
          context: { source: 'comment' },
        })),
      ];
      const mentionRows = materializeMentions({
        projectId,
        sourceEntityType: 'comment',
        sourceEntityId: commentId,
        mentions,
        actorUserId: auth.user.user_id,
      });

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'comment.created',
        primaryEntityType: targetEntityType,
        primaryEntityId: targetEntityId,
        secondaryEntities: [{ entity_type: 'comment', entity_id: commentId }],
        summary: { message: 'Comment created' },
      });

      send(
        response,
        jsonResponse(
          201,
          okEnvelope({
            comment_id: commentId,
            mentions: mentionRows,
          }),
        ),
      );
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/comments/doc-anchor') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const projectId = asText(body.project_id);
      const docId = asText(body.doc_id);
      const anchorPayload = parseJson(body.anchor_payload, body.anchor_payload || null);
      const bodyJson = parseJson(body.body_json, body.body_json || body.body || null);

      if (!projectId || !docId || !anchorPayload || !bodyJson) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id, doc_id, anchor_payload, body_json are required.')));
        return;
      }

      const anchorKind = asText(anchorPayload.kind);
      const nodeKey = asText(anchorPayload.nodeKey);
      if (anchorKind !== 'node' || !nodeKey) {
        send(
          response,
          jsonResponse(400, errorEnvelope('invalid_input', 'Doc comment anchors must be node-based: { kind: \"node\", nodeKey }.')),
        );
        return;
      }

      const docGate = requireDocReadable(docId, auth.user.user_id);
      if (docGate.error) {
        send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
        return;
      }
      if (docGate.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Doc not found in project.')));
        return;
      }

      const timestamp = nowIso();
      const commentId = newId('cmt');
      insertCommentStmt.run(commentId, projectId, auth.user.user_id, 'doc', docId, toJson(bodyJson), 'open', timestamp, timestamp);
      insertCommentAnchorStmt.run(
        commentId,
        docId,
        toJson({
          kind: 'node',
          nodeKey,
          context: isPlainObject(anchorPayload.context) ? anchorPayload.context : null,
        }),
        timestamp,
        timestamp,
      );
      const mentionRows = materializeMentions({
        projectId,
        sourceEntityType: 'comment',
        sourceEntityId: commentId,
        mentions: Array.isArray(body.mentions) ? body.mentions : [],
        actorUserId: auth.user.user_id,
      });

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'doc.comment_created',
        primaryEntityType: 'doc',
        primaryEntityId: docId,
        secondaryEntities: [{ entity_type: 'comment', entity_id: commentId }],
        summary: { message: 'Doc node comment created', node_key: nodeKey },
      });

      send(response, jsonResponse(201, okEnvelope({ comment_id: commentId, mentions: mentionRows })));
      return;
    }

    const commentStatusMatch = pathMatch(pathname, /^\/api\/hub\/comments\/([^/]+)\/status$/);
    if (commentStatusMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const commentId = decodeURIComponent(commentStatusMatch[1]);
      const comment = commentByIdStmt.get(commentId);
      if (!comment) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Comment not found.')));
        return;
      }
      if (comment.target_entity_type === 'doc') {
        const docGate = requireDocEditable(comment.target_entity_id, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
      } else {
        const projectGate = requireProjectMember(comment.project_id, auth.user.user_id);
        if (projectGate.error) {
          send(
            response,
            jsonResponse(projectGate.error.status, errorEnvelope(projectGate.error.code, projectGate.error.message)),
          );
          return;
        }
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const status = asText(body.status);
      if (!commentStatusSet.has(status)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Status must be open or resolved.')));
        return;
      }

      updateCommentStatusStmt.run(status, nowIso(), commentId);
      if (status === 'resolved') {
        emitTimelineEvent({
          projectId: comment.project_id,
          actorUserId: auth.user.user_id,
          eventType: 'comment.resolved',
          primaryEntityType: comment.target_entity_type,
          primaryEntityId: comment.target_entity_id,
          secondaryEntities: [{ entity_type: 'comment', entity_id: commentId }],
          summary: { message: 'Comment resolved' },
        });
      }
      send(response, jsonResponse(200, okEnvelope({ comment_id: commentId, status })));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/comments') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = asText(requestUrl.searchParams.get('project_id'));
      const targetEntityType = asText(requestUrl.searchParams.get('target_entity_type'));
      const targetEntityId = asText(requestUrl.searchParams.get('target_entity_id'));
      const docId = asText(requestUrl.searchParams.get('doc_id'));

      if (!projectId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id is required.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      if (docId) {
        const docGate = requireDocReadable(docId, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
        if (docGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Doc not found in project.')));
          return;
        }

        const docSnapshot = docByIdStmt.get(docId);
        const snapshotPayload = parseJson(docSnapshot?.snapshot_payload, {});
        const nodeState = extractDocNodeKeyState(snapshotPayload);

        const allAnchors = commentAnchorsByDocStmt.all(docId).map((row) => {
          const anchorPayload = parseJsonObject(row.anchor_payload, {});
          const nodeKey = asText(anchorPayload.nodeKey);
          const isOrphaned = nodeState.hasSignal ? !nodeState.nodeKeys.has(nodeKey) : false;
          return {
            comment_id: row.comment_id,
            doc_id: row.doc_id,
            anchor_payload: {
              ...anchorPayload,
              kind: 'node',
              nodeKey,
            },
            body_json: parseJson(row.body_json, {}),
            status: row.status,
            author_user_id: row.author_user_id,
            created_at: row.comment_created_at,
            orphaned: isOrphaned,
            is_orphaned: isOrphaned,
          };
        });

        const comments = allAnchors.filter((row) => !row.is_orphaned);
        const orphanedComments = allAnchors.filter((row) => row.is_orphaned);

        send(
          response,
          jsonResponse(
            200,
            okEnvelope({
              comments,
              orphaned_comments: orphanedComments,
            }),
          ),
        );
        return;
      }

      if (!targetEntityType || !targetEntityId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'target_entity_type and target_entity_id are required when doc_id is absent.')));
        return;
      }

      if (targetEntityType === 'doc') {
        const docGate = requireDocReadable(targetEntityId, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
        if (docGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Doc not found in project.')));
          return;
        }
      }

      const comments = commentsByTargetStmt.all(projectId, targetEntityType, targetEntityId).map((row) => ({
        comment_id: row.comment_id,
        project_id: row.project_id,
        author_user_id: row.author_user_id,
        target_entity_type: row.target_entity_type,
        target_entity_id: row.target_entity_id,
        body_json: parseJson(row.body_json, {}),
        status: row.status,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }));
      send(response, jsonResponse(200, okEnvelope({ comments })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/mentions/materialize') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const projectId = asText(body.project_id);
      if (!projectId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id is required.')));
        return;
      }
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const sourceEntityType = asText(body.source_entity_type);
      const sourceEntityId = asText(body.source_entity_id);
      if (!sourceEntityType || !sourceEntityId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'source_entity_type and source_entity_id are required.')));
        return;
      }

      if (sourceEntityType === 'doc') {
        const docGate = requireDocEditable(sourceEntityId, auth.user.user_id);
        if (docGate.error) {
          send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
          return;
        }
        if (docGate.project_id !== projectId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Doc must belong to project_id.')));
          return;
        }
      }
      if (sourceEntityType === 'comment') {
        const comment = commentByIdStmt.get(sourceEntityId);
        if (!comment || comment.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Comment source not found in project.')));
          return;
        }
        const membership = projectMembershipRoleStmt.get(projectId, auth.user.user_id);
        const membershipRole = asText(membership?.role || 'member');
        const canMutateCommentMentions =
          comment.author_user_id === auth.user.user_id || membershipRole === 'owner' || membershipRole === 'admin';
        if (!canMutateCommentMentions) {
          send(response, jsonResponse(403, errorEnvelope('forbidden', 'Comment mention mutation not permitted.')));
          return;
        }
        if (comment.target_entity_type === 'doc') {
          const docGate = requireDocReadable(comment.target_entity_id, auth.user.user_id);
          if (docGate.error) {
            send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
            return;
          }
        }
      }

      const mentions = materializeMentions({
        projectId,
        sourceEntityType,
        sourceEntityId,
        mentions: Array.isArray(body.mentions) ? body.mentions : [],
        actorUserId: auth.user.user_id,
        replaceSource: asBoolean(body.replace_source, false),
      });

      send(response, jsonResponse(200, okEnvelope({ mentions })));
      return;
    }

    const projectTimelineMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/timeline$/);
    if (projectTimelineMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectTimelineMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const limit = asInteger(requestUrl.searchParams.get('limit'), 50, 1, 200);
      const offset = parseCursorOffset(requestUrl.searchParams.get('cursor'));
      const rows = timelineByProjectStmt.all(projectId).map(timelineRecord);
      const page = rows.slice(offset, offset + limit);
      const nextOffset = offset + page.length;
      const nextCursor = nextOffset < rows.length ? encodeCursorOffset(nextOffset) : null;

      send(response, jsonResponse(200, okEnvelope({ timeline: page, next_cursor: nextCursor })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/tasks') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const personalSpace = ensurePersonalTaskSpace(auth.user.user_id);
      const recordId = newId('rec');
      const timestamp = nowIso();
      const title = asText(body.title) || 'Untitled Task';
      const status = asText(body.status) || 'todo';
      const priority = asNullableText(body.priority);

      db.exec('BEGIN');
      try {
        insertRecordStmt.run(
          recordId,
          personalSpace.project_id,
          personalSpace.collection_id,
          title,
          auth.user.user_id,
          timestamp,
          timestamp,
        );
        insertRecordCapabilityStmt.run(recordId, 'task', timestamp);
        upsertTaskStateStmt.run(recordId, status, priority, null, timestamp);
        insertTaskOriginStmt.run(recordId, 'personal', null, null, auth.user.user_id, timestamp);
        insertAssignmentStmt.run(recordId, auth.user.user_id, timestamp);
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // no-op
        }
        send(response, jsonResponse(400, errorEnvelope('invalid_input', error instanceof Error ? error.message : 'Failed to create personal task.')));
        return;
      }

      broadcastTaskChanged(recordId);
      const row = taskSummaryRowByRecordStmt.get(recordId);
      send(
        response,
        jsonResponse(201, okEnvelope({ task: taskSummaryRecord(row, loadAssignmentsByRecordId([recordId]), new Map([[recordId, null]])) })),
      );
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/tasks') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const lens = asText(requestUrl.searchParams.get('lens')) || 'assigned';
      const projectId = asText(requestUrl.searchParams.get('project_id'));
      const paneId = asText(requestUrl.searchParams.get('pane_id'));
      const limit = asInteger(requestUrl.searchParams.get('limit'), 50, 1, 100);
      const cursor = asText(requestUrl.searchParams.get('cursor'));

      if (!['assigned', 'project', 'pane'].includes(lens)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'lens must be assigned, project, or pane.')));
        return;
      }

      if (lens === 'project' || lens === 'pane') {
        if (!projectId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id is required for project and pane task lenses.')));
          return;
        }
        const accessError = ensureProjectMembership(auth.user.user_id, projectId);
        if (accessError) {
          send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
          return;
        }
      }

      if (lens === 'assigned' && projectId) {
        const accessError = ensureProjectMembership(auth.user.user_id, projectId);
        if (accessError) {
          send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
          return;
        }
      }

      if (lens === 'pane') {
        if (!paneId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'pane_id is required for the pane task lens.')));
          return;
        }
        const paneGate = requirePaneReadable(paneId, auth.user.user_id);
        if (paneGate.error) {
          send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
          return;
        }
        if (projectId && paneGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Pane not found in project.')));
          return;
        }
      }

      const page = loadTaskLensPage({
        projectId,
        assignedUserId: lens === 'assigned' ? auth.user.user_id : '',
        sourcePaneId: lens === 'pane' ? paneId : '',
        limit,
        cursor,
      });
      const assignmentsByRecordId = loadAssignmentsByRecordId(page.rows.map((row) => row.record_id));
      const sourcePaneByRecordId = loadSourcePaneByRecordId(page.rows.map((row) => row.record_id));
      const tasks = page.rows.map((row) => taskSummaryRecord(row, assignmentsByRecordId, sourcePaneByRecordId));
      send(response, jsonResponse(200, okEnvelope({ tasks, next_cursor: page.next_cursor })));
      return;
    }

    const projectTasksMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/tasks$/);
    if (projectTasksMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectTasksMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const limit = asInteger(requestUrl.searchParams.get('limit'), 50, 1, 100);
      const cursor = asText(requestUrl.searchParams.get('cursor'));
      const sourcePaneId = asText(requestUrl.searchParams.get('source_pane_id'));
      if (sourcePaneId) {
        const paneGate = requirePaneReadable(sourcePaneId, auth.user.user_id);
        if (paneGate.error) {
          send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
          return;
        }
        if (paneGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Pane not found in project.')));
          return;
        }
      }

      const page = loadTaskLensPage({
        projectId,
        sourcePaneId,
        limit,
        cursor,
      });
      const assignmentsByRecordId = loadAssignmentsByRecordId(page.rows.map((row) => row.record_id));
      const sourcePaneByRecordId = loadSourcePaneByRecordId(page.rows.map((row) => row.record_id));
      const tasks = page.rows.map((row) => taskSummaryRecord(row, assignmentsByRecordId, sourcePaneByRecordId));
      send(response, jsonResponse(200, okEnvelope({ tasks, next_cursor: page.next_cursor })));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/home') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const tasksLimit = asInteger(requestUrl.searchParams.get('tasks_limit'), 12, 1, 100);
      const eventsLimit = asInteger(requestUrl.searchParams.get('events_limit'), 12, 1, 100);
      const notificationsLimit = asInteger(requestUrl.searchParams.get('notifications_limit'), 10, 1, 100);
      const unreadOnly = asBoolean(requestUrl.searchParams.get('unread'), false);

      const taskPage = loadTaskLensPage({
        assignedUserId: auth.user.user_id,
        limit: tasksLimit,
      });
      const taskAssignmentsByRecordId = loadAssignmentsByRecordId(taskPage.rows.map((row) => row.record_id));
      const taskSourcePaneByRecordId = loadSourcePaneByRecordId(taskPage.rows.map((row) => row.record_id));
      const tasks = taskPage.rows.map((row) => taskSummaryRecord(row, taskAssignmentsByRecordId, taskSourcePaneByRecordId));
      const eventRows = eventRowsByParticipantStmt.all(auth.user.user_id, nowIso(), eventsLimit);
      const eventSourcePaneByRecordId = loadSourcePaneByRecordId(eventRows.map((row) => row.record_id));
      const events = eventRows.map((row) => homeEventRecord(row, eventSourcePaneByRecordId));
      const notificationRows = unreadOnly
        ? unreadNotificationsByUserStmt.all(auth.user.user_id, notificationsLimit)
        : notificationsByUserStmt.all(auth.user.user_id, notificationsLimit);
      const notifications = notificationRows.map(notificationRecord);

      send(response, jsonResponse(200, okEnvelope({ home: { tasks, tasks_next_cursor: taskPage.next_cursor, events, notifications } })));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/notifications') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const unreadOnly = asBoolean(requestUrl.searchParams.get('unread'), false);
      const limit = asInteger(requestUrl.searchParams.get('limit'), 100, 1, 250);
      const notificationRows = unreadOnly
        ? unreadNotificationsByUserStmt.all(auth.user.user_id, limit)
        : notificationsByUserStmt.all(auth.user.user_id, limit);
      const notifications = notificationRows.map(notificationRecord);

      send(response, jsonResponse(200, okEnvelope({ notifications })));
      return;
    }

    const notificationReadMatch = pathMatch(pathname, /^\/api\/hub\/notifications\/([^/]+)\/read$/);
    if (notificationReadMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const notificationId = decodeURIComponent(notificationReadMatch[1]);
      const existing = notificationByIdStmt.get(notificationId);
      if (!existing || existing.user_id !== auth.user.user_id) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Notification not found.')));
        return;
      }

      markNotificationReadStmt.run(nowIso(), notificationId, auth.user.user_id);
      const refreshed = notificationByIdStmt.get(notificationId);
      send(response, jsonResponse(200, okEnvelope({ notification: notificationRecord(refreshed) })));
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/files/upload') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const projectId = asText(body.project_id);
      const name = asText(body.name);
      const mimeType = asText(body.mime_type) || 'application/octet-stream';
      const contentBase64 = asText(body.content_base64);
      const metadata = parseJsonObject(body.metadata, {});

      if (!projectId || !name || !contentBase64) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'project_id, name, content_base64 are required.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const requestedScope = asText(metadata.scope);
      const requestedPaneId = asText(metadata.pane_id);
      const mutationContextPaneId = mutationContextPaneIdFromPayload(body);
      let trackedMetadata = { ...metadata };
      if (requestedScope === 'pane') {
        if (!requestedPaneId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'metadata.pane_id is required for pane-scoped uploads.')));
          return;
        }
        const paneGate = requireEditablePaneInProject(projectId, requestedPaneId, auth.user.user_id, {
          fieldName: 'metadata.pane_id',
          forbiddenMessage: 'Only editors of the target pane can upload files there.',
        });
        if (paneGate.error) {
          send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
          return;
        }
        if (paneGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Pane not found in project.')));
          return;
        }
        trackedMetadata = {
          ...trackedMetadata,
          scope: 'pane',
          pane_id: requestedPaneId,
        };
      } else {
        const { pane_id: _paneId, pane_name: _paneName, ...restMetadata } = trackedMetadata;
        trackedMetadata = {
          ...restMetadata,
          scope: 'project',
        };
      }

      if (asText(metadata.attached_entity_type) === 'record') {
        const attachedEntityId = asText(metadata.attached_entity_id);
        const sourcePane = attachedEntityId ? recordSourcePane(attachedEntityId) : null;
        const mutationContextGate = attachedEntityId
          ? requireRecordMutationContext(projectId, attachedEntityId, mutationContextPaneId, auth.user.user_id)
          : null;
        if (mutationContextGate?.error) {
          send(
            response,
            jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
          );
          return;
        }
        if (requestedPaneId && sourcePane?.pane_id && requestedPaneId !== sourcePane.pane_id) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'metadata.pane_id must match the record source pane.')));
          return;
        }
      }

      const content = decodeValidatedBase64(contentBase64);
      if (!content) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'content_base64 must be valid base64.')));
        return;
      }
      const detectedMimeType = detectMimeBySignature(content);
      if (!isMimeCompatibleWithContent(mimeType, detectedMimeType)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'mime_type does not match the uploaded file content.')));
        return;
      }

      const rootResult = resolveProjectAssetRoot(projectId, body.asset_root_id);
      if (rootResult.error) {
        send(
          response,
          jsonResponse(rootResult.error.status, errorEnvelope(rootResult.error.code, rootResult.error.message)),
        );
        return;
      }

      const root = rootResult.root;
      const requestedDirectory = normalizeAssetRelativePath(body.path || body.directory || 'Uploads');
      const safeName = asText(body.name);
      if (!safeName) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'name is required.')));
        return;
      }
      const providerPath = buildAssetRelativePath(requestedDirectory || 'Uploads', safeName);
      const uploadResult = await uploadToNextcloud({
        rootPath: root.root_path,
        relativePath: providerPath,
        mimeType,
        content,
      });
      if (uploadResult.error) {
        send(
          response,
          jsonResponse(uploadResult.error.status, errorEnvelope(uploadResult.error.code, uploadResult.error.message)),
        );
        return;
      }

      const fileId = newId('fil');
      const createdAt = nowIso();
      insertFileStmt.run(
        fileId,
        projectId,
        root.asset_root_id,
        'nextcloud',
        providerPath,
        name,
        mimeType,
        content.byteLength,
        null,
        toJson(trackedMetadata),
        auth.user.user_id,
        createdAt,
      );
      insertFileBlobStmt.run(
        fileId,
        toJson({
          provider: 'nextcloud',
          asset_root_id: root.asset_root_id,
          provider_path: providerPath,
        }),
        createdAt,
      );

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'file.uploaded',
        primaryEntityType: 'file',
        primaryEntityId: fileId,
        summary: {
          name,
          size_bytes: content.byteLength,
          provider: 'nextcloud',
          asset_root_id: root.asset_root_id,
          asset_path: providerPath,
        },
      });

      send(
        response,
        jsonResponse(
          201,
          okEnvelope({
            file: {
              file_id: fileId,
              project_id: projectId,
              asset_root_id: root.asset_root_id,
              provider: 'nextcloud',
              asset_path: providerPath,
              name,
              mime_type: mimeType,
              size_bytes: content.byteLength,
              metadata: trackedMetadata,
              proxy_url: buildAssetProxyPath({
                projectId,
                assetRootId: root.asset_root_id,
                assetPath: providerPath,
              }),
            },
          }),
        ),
      );
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/attachments') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const projectId = asText(body.project_id);
      const entityType = asText(body.entity_type);
      const entityId = asText(body.entity_id);
      const provider = asText(body.provider) || 'nextcloud';
      const assetRootId = asText(body.asset_root_id);
      const assetPath = normalizeAssetRelativePath(body.asset_path);

      if (!projectId || !entityType || !entityId || !provider || !assetRootId || !assetPath) {
        send(
          response,
          jsonResponse(
            400,
            errorEnvelope(
              'invalid_input',
              'project_id, entity_type, entity_id, provider, asset_root_id, asset_path are required.',
            ),
          ),
        );
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const root = assetRootByIdStmt.get(assetRootId);
      if (!root || root.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Asset root not found in project.')));
        return;
      }
      if (provider !== root.provider) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Attachment provider must match asset root provider.')));
        return;
      }

      const fileName = asText(body.name) || assetPath.split('/').filter(Boolean).pop() || 'Asset';
      const mimeType = asText(body.mime_type) || 'application/octet-stream';
      const sizeBytes = asInteger(body.size_bytes, 0, 0);
      const metadata = parseJsonObject(body.metadata, {});
      const targetPaneId = asText(metadata.pane_id);
      if (entityType === 'record') {
        const sourcePane = recordSourcePane(entityId);
        const mutationContextGate = requireRecordMutationContext(
          projectId,
          entityId,
          mutationContextPaneIdFromPayload(body),
          auth.user.user_id,
        );
        if (mutationContextGate?.error) {
          send(
            response,
            jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
          );
          return;
        }
        if (targetPaneId && sourcePane?.pane_id && targetPaneId !== sourcePane.pane_id) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'metadata.pane_id must match the record source pane.')));
          return;
        }
      }
      if (targetPaneId) {
        const targetPaneGate = requireEditablePaneInProject(projectId, targetPaneId, auth.user.user_id, {
          fieldName: 'metadata.pane_id',
          forbiddenMessage: 'Only editors of the target pane can attach files there.',
        });
        if (targetPaneGate.error) {
          send(
            response,
            jsonResponse(targetPaneGate.error.status, errorEnvelope(targetPaneGate.error.code, targetPaneGate.error.message)),
          );
          return;
        }
      }

      const attachmentId = newId('att');
      insertAttachmentStmt.run(
        attachmentId,
        projectId,
        entityType,
        entityId,
        provider,
        assetRootId,
        assetPath,
        fileName,
        mimeType,
        sizeBytes,
        toJson(metadata),
        auth.user.user_id,
        nowIso(),
      );

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'file.attached',
        primaryEntityType: entityType,
        primaryEntityId: entityId,
        secondaryEntities: [{ entity_type: 'file', entity_id: assetPath }],
        summary: {
          attachment_id: attachmentId,
          provider,
          asset_root_id: assetRootId,
          asset_path: assetPath,
          name: fileName,
        },
      });

      send(
        response,
        jsonResponse(
          201,
          okEnvelope({
            attachment_id: attachmentId,
            attachment: {
              attachment_id: attachmentId,
              project_id: projectId,
              entity_type: entityType,
              entity_id: entityId,
              provider,
              asset_root_id: assetRootId,
              asset_path: assetPath,
              name: fileName,
              mime_type: mimeType,
              size_bytes: sizeBytes,
              metadata,
              proxy_url: buildAssetProxyPath({
                projectId,
                assetRootId,
                assetPath,
              }),
            },
          }),
        ),
      );
      return;
    }

    const attachmentItemMatch = pathMatch(pathname, /^\/api\/hub\/attachments\/([^/]+)$/);
    if (attachmentItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const attachmentId = decodeURIComponent(attachmentItemMatch[1]);
      const attachment = attachmentByIdStmt.get(attachmentId);
      if (!attachment) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Attachment not found.')));
        return;
      }
      const attachmentMetadata = parseJsonObject(attachment.metadata_json, {});
      const attachmentPaneId = asText(attachmentMetadata.pane_id);
      const attachmentPaneExists = attachmentPaneId ? Boolean(paneByIdStmt.get(attachmentPaneId)) : false;
      if (attachmentPaneId && attachmentPaneExists) {
        const attachmentPaneGate = requireEditablePaneInProject(attachment.project_id, attachmentPaneId, auth.user.user_id, {
          fieldName: 'attachment.metadata.pane_id',
          forbiddenMessage: 'Only editors of the attachment pane can remove this file.',
        });
        if (attachmentPaneGate.error) {
          send(
            response,
            jsonResponse(attachmentPaneGate.error.status, errorEnvelope(attachmentPaneGate.error.code, attachmentPaneGate.error.message)),
          );
          return;
        }
      } else if (attachment.entity_type === 'record') {
        const mutationContextGate = requireRecordMutationContext(
          attachment.project_id,
          attachment.entity_id,
          requestUrl.searchParams.get('mutation_context_pane_id'),
          auth.user.user_id,
        );
        if (mutationContextGate?.error) {
          send(
            response,
            jsonResponse(mutationContextGate.error.status, errorEnvelope(mutationContextGate.error.code, mutationContextGate.error.message)),
          );
          return;
        }
      }

      const accessError = ensureProjectMembership(auth.user.user_id, attachment.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      deleteAttachmentStmt.run(attachmentId);

      emitTimelineEvent({
        projectId: attachment.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'file.detached',
        primaryEntityType: attachment.entity_type,
        primaryEntityId: attachment.entity_id,
        secondaryEntities: [{ entity_type: 'file', entity_id: attachment.asset_path }],
        summary: {
          attachment_id: attachmentId,
          provider: attachment.provider,
          asset_root_id: attachment.asset_root_id,
          asset_path: attachment.asset_path,
        },
      });

      send(response, jsonResponse(200, okEnvelope({ deleted: true })));
      return;
    }

    const projectAssetRootsMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/asset-roots$/);
    if (projectAssetRootsMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAssetRootsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const roots = assetRootsByProjectStmt.all(projectId).map((root) => ({
        asset_root_id: root.asset_root_id,
        project_id: root.project_id,
        provider: root.provider,
        root_path: root.root_path,
        connection_ref: parseJson(root.connection_ref, null),
        created_at: root.created_at,
        updated_at: root.updated_at,
      }));
      send(response, jsonResponse(200, okEnvelope({ asset_roots: roots })));
      return;
    }

    if (projectAssetRootsMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAssetRootsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const provider = asText(body.provider) || 'nextcloud';
      const rootPath = asText(body.root_path);
      if (!rootPath) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'root_path is required.')));
        return;
      }
      if (provider !== 'nextcloud') {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'V1 supports nextcloud asset roots only.')));
        return;
      }

      const rootId = newId('ast');
      const timestamp = nowIso();
      insertAssetRootStmt.run(rootId, projectId, provider, rootPath, toJson(body.connection_ref ?? null), timestamp, timestamp);
      send(response, jsonResponse(201, okEnvelope({ asset_root_id: rootId })));
      return;
    }

    const projectFilesMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/files$/);
    if (projectFilesMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectFilesMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const scope = asText(requestUrl.searchParams.get('scope')) || 'all';
      const paneId = asText(requestUrl.searchParams.get('pane_id'));
      if (!['all', 'project', 'pane'].includes(scope)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'scope must be all, project, or pane.')));
        return;
      }
      if (scope === 'pane') {
        if (!paneId) {
          send(response, jsonResponse(400, errorEnvelope('invalid_input', 'pane_id is required when scope=pane.')));
          return;
        }
        const paneGate = requirePaneReadable(paneId, auth.user.user_id);
        if (paneGate.error) {
          send(response, jsonResponse(paneGate.error.status, errorEnvelope(paneGate.error.code, paneGate.error.message)));
          return;
        }
        if (paneGate.project_id !== projectId) {
          send(response, jsonResponse(404, errorEnvelope('not_found', 'Pane not found in project.')));
          return;
        }
      }

      const fileRows =
        scope === 'pane'
          ? paneScopedFilesByProjectStmt.all(projectId, paneId)
          : scope === 'project'
            ? projectScopedFilesByProjectStmt.all(projectId)
            : filesByProjectStmt.all(projectId);
      const files = fileRows.map(trackedFileRecord);

      send(response, jsonResponse(200, okEnvelope({ files })));
      return;
    }

    const projectAssetsListMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/assets\/list$/);
    if (projectAssetsListMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAssetsListMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const assetRootId = asText(requestUrl.searchParams.get('asset_root_id'));
      const relativePath = normalizeAssetRelativePath(requestUrl.searchParams.get('path') || '');
      const root = assetRootByIdStmt.get(assetRootId);
      if (!root || root.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Asset root not found.')));
        return;
      }

      if (root.provider !== 'nextcloud') {
        send(
          response,
          jsonResponse(200, okEnvelope({ provider: root.provider, path: relativePath || '/', entries: [], warning: 'Provider adapter not configured.' })),
        );
        return;
      }

      if (!safeNextcloudConfig()) {
        send(response, jsonResponse(503, errorEnvelope('nextcloud_unavailable', 'Nextcloud runtime credentials are not configured.')));
        return;
      }

      const targetUrl = nextcloudUrl(root.root_path, relativePath || '/');
      const propfindBody =
        '<?xml version="1.0" encoding="UTF-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>';

      const upstreamResult = await fetchWithTimeout(targetUrl, {
        method: 'PROPFIND',
        headers: {
          Authorization: nextcloudAuthHeader(),
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: propfindBody,
      });
      if (upstreamResult.error) {
        send(
          response,
          jsonResponse(upstreamResult.error.status, errorEnvelope(upstreamResult.error.code, upstreamResult.error.message)),
        );
        return;
      }
      const upstream = upstreamResult.response;

      if (![200, 207].includes(upstream.status)) {
        send(response, jsonResponse(502, errorEnvelope('upstream_error', `Nextcloud list failed (${upstream.status}).`)));
        return;
      }

      const xml = await upstream.text();
      const hrefs = [...xml.matchAll(/<d:href>(.*?)<\/d:href>/g)].map((match) => decodeURIComponent(match[1] || ''));
      const rootPrefix = `/remote.php/dav/files/${NEXTCLOUD_USER}/${asText(root.root_path).replace(/^\/+/, '').replace(/\/+$/, '')}`;
      const entries = hrefs
        .filter((href) => href && !href.endsWith('/remote.php/dav/files/') && !href.endsWith(encodeURIComponent(NEXTCLOUD_USER)))
        .map((href) => {
          const normalizedHref = href.replace(/^https?:\/\/[^/]+/i, '');
          const relativeFromRoot = normalizeAssetRelativePath(normalizedHref.replace(rootPrefix, ''));
          const parts = relativeFromRoot.split('/').filter(Boolean);
          const name = parts[parts.length - 1] || '/';
          return {
            name,
            path: relativeFromRoot,
            proxy_url: buildAssetProxyPath({
              projectId,
              assetRootId,
              assetPath: relativeFromRoot,
            }),
          };
        });

      send(response, jsonResponse(200, okEnvelope({ provider: 'nextcloud', path: relativePath || '/', entries })));
      return;
    }

    const projectAssetsUploadMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/assets\/upload$/);
    if (projectAssetsUploadMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAssetsUploadMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const assetRootId = asText(body.asset_root_id);
      const root = assetRootByIdStmt.get(assetRootId);
      if (!root || root.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Asset root not found.')));
        return;
      }

      if (root.provider !== 'nextcloud') {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Only nextcloud provider is supported.')));
        return;
      }

      if (!safeNextcloudConfig()) {
        send(response, jsonResponse(503, errorEnvelope('nextcloud_unavailable', 'Nextcloud runtime credentials are not configured.')));
        return;
      }

      const name = asText(body.name);
      const contentBase64 = asText(body.content_base64);
      if (!name || !contentBase64) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'name and content_base64 are required.')));
        return;
      }
      const relativePath = buildAssetRelativePath(body.path || 'Uploads', name);
      const content = decodeValidatedBase64(contentBase64);
      if (!content) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'content_base64 must be valid base64.')));
        return;
      }
      const detectedMimeType = detectMimeBySignature(content);
      const declaredMimeType = asText(body.mime_type) || 'application/octet-stream';
      if (!isMimeCompatibleWithContent(declaredMimeType, detectedMimeType)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'mime_type does not match the uploaded file content.')));
        return;
      }
      const uploadResult = await uploadToNextcloud({
        rootPath: root.root_path,
        relativePath,
        mimeType: declaredMimeType,
        content,
      });
      if (uploadResult.error) {
        send(
          response,
          jsonResponse(uploadResult.error.status, errorEnvelope(uploadResult.error.code, uploadResult.error.message)),
        );
        return;
      }

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            uploaded: true,
            provider: 'nextcloud',
            asset_root_id: assetRootId,
            path: relativePath,
            proxy_url: buildAssetProxyPath({
              projectId,
              assetRootId,
              assetPath: relativePath,
            }),
          }),
        ),
      );
      return;
    }

    const projectAssetsDeleteMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/assets\/delete$/);
    if (projectAssetsDeleteMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAssetsDeleteMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const assetRootId = asText(requestUrl.searchParams.get('asset_root_id'));
      const relativePath = normalizeAssetRelativePath(requestUrl.searchParams.get('path') || '');
      const root = assetRootByIdStmt.get(assetRootId);
      if (!root || root.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Asset root not found.')));
        return;
      }
      if (!relativePath) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'path is required.')));
        return;
      }

      if (root.provider !== 'nextcloud') {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Only nextcloud provider is supported.')));
        return;
      }

      if (!safeNextcloudConfig()) {
        send(response, jsonResponse(503, errorEnvelope('nextcloud_unavailable', 'Nextcloud runtime credentials are not configured.')));
        return;
      }

      const targetUrl = nextcloudUrl(root.root_path, relativePath);
      const upstreamResult = await fetchWithTimeout(targetUrl, {
        method: 'DELETE',
        headers: {
          Authorization: nextcloudAuthHeader(),
        },
      });
      if (upstreamResult.error) {
        send(
          response,
          jsonResponse(upstreamResult.error.status, errorEnvelope(upstreamResult.error.code, upstreamResult.error.message)),
        );
        return;
      }
      const upstream = upstreamResult.response;

      if (![200, 204].includes(upstream.status)) {
        send(response, jsonResponse(502, errorEnvelope('upstream_error', `Nextcloud delete failed (${upstream.status}).`)));
        return;
      }

      send(response, jsonResponse(200, okEnvelope({ deleted: true })));
      return;
    }

    const projectAssetsProxyMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/assets\/proxy$/);
    if (projectAssetsProxyMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectAssetsProxyMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const assetRootId = asText(requestUrl.searchParams.get('asset_root_id'));
      const relativePath = normalizeAssetRelativePath(requestUrl.searchParams.get('path') || '');
      if (!assetRootId || !relativePath) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'asset_root_id and path are required.')));
        return;
      }

      const root = assetRootByIdStmt.get(assetRootId);
      if (!root || root.project_id !== projectId) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Asset root not found.')));
        return;
      }
      if (root.provider !== 'nextcloud') {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Only nextcloud provider is supported.')));
        return;
      }
      if (!safeNextcloudConfig()) {
        send(response, jsonResponse(503, errorEnvelope('nextcloud_unavailable', 'Nextcloud runtime credentials are not configured.')));
        return;
      }

      const targetUrl = nextcloudUrl(root.root_path, relativePath);
      const upstreamResult = await fetchWithTimeout(targetUrl, {
        method: 'GET',
        headers: {
          Authorization: nextcloudAuthHeader(),
        },
      });
      if (upstreamResult.error) {
        send(
          response,
          jsonResponse(upstreamResult.error.status, errorEnvelope(upstreamResult.error.code, upstreamResult.error.message)),
        );
        return;
      }
      const upstream = upstreamResult.response;

      if (!upstream.ok) {
        send(response, jsonResponse(502, errorEnvelope('upstream_error', `Nextcloud proxy failed (${upstream.status}).`)));
        return;
      }

      const payload = Buffer.from(await upstream.arrayBuffer());
      const downloadName = safeDownloadFilename(relativePath);
      response.writeHead(200, {
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Cache-Control': 'private, max-age=30',
        'Content-Disposition': `attachment; filename="${downloadName.fallback}"; filename*=UTF-8''${encodeURIComponent(downloadName.raw)}`,
        'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(payload);
      return;
    }

    const projectAutomationRulesMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/automation-rules$/);
    if (projectAutomationRulesMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAutomationRulesMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const rules = automationRulesByProjectStmt.all(projectId).map((rule) => ({
        automation_rule_id: rule.automation_rule_id,
        project_id: rule.project_id,
        name: rule.name,
        enabled: rule.enabled === 1,
        trigger_json: parseJson(rule.trigger_json, {}),
        actions_json: parseJson(rule.actions_json, []),
        created_by: rule.created_by,
        created_at: rule.created_at,
        updated_at: rule.updated_at,
      }));
      send(response, jsonResponse(200, okEnvelope({ automation_rules: rules })));
      return;
    }

    if (projectAutomationRulesMatch && request.method === 'POST') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const projectId = decodeURIComponent(projectAutomationRulesMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const name = asText(body.name);
      if (!name) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'Rule name is required.')));
        return;
      }

      const timestamp = nowIso();
      const ruleId = newId('aut');
      insertAutomationRuleStmt.run(
        ruleId,
        projectId,
        name,
        asBoolean(body.enabled, true) ? 1 : 0,
        toJson(parseJsonObject(body.trigger_json, {})),
        toJson(Array.isArray(body.actions_json) ? body.actions_json : []),
        auth.user.user_id,
        timestamp,
        timestamp,
      );

      emitTimelineEvent({
        projectId,
        actorUserId: auth.user.user_id,
        eventType: 'automation.rule_created',
        primaryEntityType: 'automation_rule',
        primaryEntityId: ruleId,
        summary: { name },
      });

      send(response, jsonResponse(201, okEnvelope({ automation_rule_id: ruleId })));
      return;
    }

    const automationRuleItemMatch = pathMatch(pathname, /^\/api\/hub\/automation-rules\/([^/]+)$/);
    if (automationRuleItemMatch && request.method === 'PATCH') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const ruleId = decodeURIComponent(automationRuleItemMatch[1]);
      const rule = automationRuleByIdStmt.get(ruleId);
      if (!rule) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Automation rule not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, rule.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const nextName = asText(body.name) || rule.name;
      const enabled = body.enabled === undefined ? rule.enabled === 1 : asBoolean(body.enabled, true);
      const triggerJson = body.trigger_json === undefined ? parseJson(rule.trigger_json, {}) : parseJsonObject(body.trigger_json, {});
      const actionsJson = body.actions_json === undefined ? parseJson(rule.actions_json, []) : (Array.isArray(body.actions_json) ? body.actions_json : []);

      updateAutomationRuleStmt.run(nextName, enabled ? 1 : 0, toJson(triggerJson), toJson(actionsJson), nowIso(), ruleId);
      emitTimelineEvent({
        projectId: rule.project_id,
        actorUserId: auth.user.user_id,
        eventType: 'automation.rule_updated',
        primaryEntityType: 'automation_rule',
        primaryEntityId: ruleId,
        summary: { name: nextName, enabled },
      });
      send(response, jsonResponse(200, okEnvelope({ updated: true })));
      return;
    }

    if (automationRuleItemMatch && request.method === 'DELETE') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }
      const ruleId = decodeURIComponent(automationRuleItemMatch[1]);
      const rule = automationRuleByIdStmt.get(ruleId);
      if (!rule) {
        send(response, jsonResponse(404, errorEnvelope('not_found', 'Automation rule not found.')));
        return;
      }

      const accessError = ensureProjectMembership(auth.user.user_id, rule.project_id);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      deleteAutomationRuleStmt.run(ruleId);
      send(response, jsonResponse(200, okEnvelope({ deleted: true })));
      return;
    }

    const projectAutomationRunsMatch = pathMatch(pathname, /^\/api\/hub\/projects\/([^/]+)\/automation-runs$/);
    if (projectAutomationRunsMatch && request.method === 'GET') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const projectId = decodeURIComponent(projectAutomationRunsMatch[1]);
      const accessError = ensureProjectMembership(auth.user.user_id, projectId);
      if (accessError) {
        send(response, jsonResponse(accessError.status, errorEnvelope(accessError.code, accessError.message)));
        return;
      }

      const runs = automationRunsByProjectStmt.all(projectId).map((run) => ({
        automation_run_id: run.automation_run_id,
        project_id: run.project_id,
        automation_rule_id: run.automation_rule_id,
        status: run.status,
        input_event_json: parseJson(run.input_event_json, {}),
        output_json: parseJson(run.output_json, {}),
        started_at: run.started_at,
        finished_at: run.finished_at,
      }));

      send(response, jsonResponse(200, okEnvelope({ automation_runs: runs })));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/collab/authorize') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const docId = asText(requestUrl.searchParams.get('doc_id'));
      if (!docId) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'doc_id is required.')));
        return;
      }

      const docGate = requireDocReadable(docId, auth.user.user_id);
      if (docGate.error) {
        send(response, jsonResponse(docGate.error.status, errorEnvelope(docGate.error.code, docGate.error.message)));
        return;
      }

      const ticket = issueCollabTicket({
        docId,
        paneId: docGate.pane_id,
        projectId: docGate.project_id,
        userId: auth.user.user_id,
        displayName: auth.user.display_name,
        accessToken: auth.token,
        canEdit: docGate.can_edit,
      });

      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            authorization: {
              doc_id: docId,
              pane_id: docGate.pane_id,
              project_id: docGate.project_id,
              user_id: auth.user.user_id,
              display_name: auth.user.display_name,
              can_edit: docGate.can_edit,
              ws_ticket: ticket.ws_ticket,
              ticket_issued_at: ticket.issued_at,
              ticket_expires_at: ticket.expires_at,
              ticket_expires_in_ms: ticket.expires_in_ms,
            },
          }),
          { 'Cache-Control': 'no-store' },
        ),
      );
      return;
    }

    if (request.method === 'GET' && pathname === '/api/hub/live/authorize') {
      const auth = await withAuth(request);
      if (auth.error) {
        send(response, auth.error);
        return;
      }

      const ticket = issueLiveTicket({ userId: auth.user.user_id });
      send(
        response,
        jsonResponse(
          200,
          okEnvelope({
            authorization: {
              user_id: auth.user.user_id,
              ws_ticket: ticket.ws_ticket,
              ticket_issued_at: ticket.issued_at,
              ticket_expires_at: ticket.expires_at,
              ticket_expires_in_ms: ticket.expires_in_ms,
            },
          }),
          { 'Cache-Control': 'no-store' },
        ),
      );
      return;
    }

    if (request.method === 'POST' && pathname === '/api/hub/collab/tickets/consume') {
      let body;
      try {
        body = await parseBody(request);
      } catch {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        send(response, jsonResponse(400, errorEnvelope('invalid_json', 'Body must be valid JSON.')));
        return;
      }

      const docId = asText(body.doc_id);
      const wsTicket = asText(body.ws_ticket);
      if (!docId || !wsTicket) {
        send(response, jsonResponse(400, errorEnvelope('invalid_input', 'doc_id and ws_ticket are required.')));
        return;
      }

      const consumed = consumeCollabTicket({ wsTicket, docId });
      if (consumed.error) {
        send(response, jsonResponse(consumed.error.status, errorEnvelope(consumed.error.code, consumed.error.message)));
        return;
      }

      send(response, jsonResponse(200, okEnvelope({ ticket: consumed.ticket }), { 'Cache-Control': 'no-store' }));
      return;
    }

    send(response, jsonResponse(404, errorEnvelope('not_found', 'Endpoint not found.')));
  } catch (error) {
    send(
      response,
      jsonResponse(
        500,
        errorEnvelope('internal_error', error instanceof Error ? error.message : 'Internal server error.'),
      ),
    );
  }
});

const liveWsServer = new WebSocketServer({ noServer: true });

liveWsServer.on('connection', (socket, _request, identity) => {
  const userId = identity?.user?.user_id;
  if (!userId) {
    socket.close(1008, 'Unauthorized');
    return;
  }

  const sockets = hubLiveSocketsByUserId.get(userId) || new Set();
  sockets.add(socket);
  hubLiveSocketsByUserId.set(userId, sockets);
  sendLiveMessage(socket, { type: 'ready', user_id: userId });

  const removeSocket = () => {
    const current = hubLiveSocketsByUserId.get(userId);
    if (!current) {
      return;
    }
    current.delete(socket);
    if (current.size === 0) {
      hubLiveSocketsByUserId.delete(userId);
    }
  };

  socket.on('close', removeSocket);
  socket.on('error', () => {
    removeSocket();
  });
});

server.on('upgrade', async (request, socket, head) => {
  let requestUrl;
  try {
    requestUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  } catch {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  if (requestUrl.pathname !== '/api/hub/live') {
    socket.destroy();
    return;
  }

  const wsTicket = asText(requestUrl.searchParams.get('ws_ticket'));
  const consumed = consumeLiveTicket(wsTicket);
  if (consumed.error) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const user = userByIdStmt.get(consumed.ticket.user_id);
  if (!user) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const identity = { user };

  liveWsServer.handleUpgrade(request, socket, head, (ws) => {
    liveWsServer.emit('connection', ws, request, identity);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log(`Hub API contract server listening on ${PORT}`);
});
