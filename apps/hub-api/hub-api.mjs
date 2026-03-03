import {
  constants,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || '3001');
const POSTMARK_SERVER_TOKEN = process.env.POSTMARK_SERVER_TOKEN || '';
const POSTMARK_FROM_EMAIL = process.env.POSTMARK_FROM_EMAIL || '';
const ALLOWED_ORIGIN = process.env.POSTMARK_ALLOWED_ORIGIN || 'https://eshaansood.org';
const KEYCLOAK_ISSUER = process.env.KEYCLOAK_ISSUER || 'https://auth.eshaansood.org/realms/eshaan-os';
const KEYCLOAK_ISSUER_NORMALIZED = KEYCLOAK_ISSUER.replace(/\/+$/, '');
const KEYCLOAK_AUDIENCES = (process.env.KEYCLOAK_AUDIENCE || 'account,eshaan-os-hub')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const KEYCLOAK_JWKS_URL = `${KEYCLOAK_ISSUER_NORMALIZED}/protocol/openid-connect/certs`;
const KEYCLOAK_JWKS_CACHE_MAX_AGE_MS = Number.isFinite(Number(process.env.KEYCLOAK_JWKS_CACHE_MAX_AGE_MS))
  ? Math.max(60_000, Number(process.env.KEYCLOAK_JWKS_CACHE_MAX_AGE_MS))
  : 600_000;

const HUB_DB_PATH = process.env.HUB_DB_PATH || '/data/hub.sqlite';
const HUB_OWNER_EMAIL = (process.env.HUB_OWNER_EMAIL || '').trim().toLowerCase();
const HUB_INVITE_TTL_DAYS = Number(process.env.HUB_INVITE_TTL_DAYS || '14');
const HUB_EDGE_TOKEN_SECRET = (process.env.HUB_EDGE_TOKEN_SECRET || '').trim();
const HUB_EDGE_TOKEN_TTL_SECONDS = Number(process.env.HUB_EDGE_TOKEN_TTL_SECONDS || '180');
const HUB_EDGE_COOKIE_NAME = (process.env.HUB_EDGE_COOKIE_NAME || 'hub_owner_edge').trim();
const HUB_EDGE_COOKIE_DOMAIN = (process.env.HUB_EDGE_COOKIE_DOMAIN || '.eshaansood.org').trim();
const HUB_EDGE_COOKIE_TTL_SECONDS = Number(process.env.HUB_EDGE_COOKIE_TTL_SECONDS || '1800');
const HUB_COLLAB_TOKEN_SECRET = (process.env.HUB_COLLAB_TOKEN_SECRET || HUB_EDGE_TOKEN_SECRET || '').trim();
const HUB_COLLAB_TOKEN_TTL_SECONDS = Number(process.env.HUB_COLLAB_TOKEN_TTL_SECONDS || '300');
const HUB_COLLAB_WS_URL = (process.env.HUB_COLLAB_WS_URL || '').trim();
const HUB_SNAPSHOT_RESTORE_WEBHOOK = (process.env.HUB_SNAPSHOT_RESTORE_WEBHOOK || '').trim();
const HUB_REVERT_WINDOW_WEBHOOK = (process.env.HUB_REVERT_WINDOW_WEBHOOK || '').trim();

const OPENPROJECT_BASE_URL = (process.env.OPENPROJECT_BASE_URL || '').trim();
const OPENPROJECT_TOKEN = (process.env.OPENPROJECT_TOKEN || '').trim();
const OPENPROJECT_TIMEOUT_MS = Number.isFinite(Number(process.env.OPENPROJECT_TIMEOUT_MS))
  ? Number(process.env.OPENPROJECT_TIMEOUT_MS)
  : 5000;
const NEXTCLOUD_BASE_URL = (process.env.NEXTCLOUD_BASE_URL || '').trim();
const NEXTCLOUD_USER = (process.env.NEXTCLOUD_USER || '').trim();
const NEXTCLOUD_APP_PASSWORD = (process.env.NEXTCLOUD_APP_PASSWORD || '').trim();
const TASKS_PROVIDER = (process.env.TASKS_PROVIDER || 'sqlite').trim().toLowerCase();
const CALENDAR_PROVIDER = (process.env.CALENDAR_PROVIDER || 'sqlite').trim().toLowerCase();
const FILES_PROVIDER = (process.env.FILES_PROVIDER || 'nextcloud').trim().toLowerCase();
const HUB_DEFAULT_TIMEZONE = (process.env.HUB_DEFAULT_TIMEZONE || 'UTC').trim();

const nowIso = () => new Date().toISOString();
const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const normalizeServiceId = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const normalizeText = (value) => (typeof value === 'string' ? value.trim() : '');
const isIsoTimestamp = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const asWsOrigin = (origin) => {
  if (typeof origin !== 'string' || !origin.trim()) {
    return '';
  }

  return origin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:').replace(/\/$/, '');
};
const defaultCollabWsUrl = () => {
  if (/localhost|127\\.0\\.0\\.1/i.test(ALLOWED_ORIGIN)) {
    return `${asWsOrigin(ALLOWED_ORIGIN)}/api/hub/collab`;
  }

  return 'wss://collab.eshaansood.org';
};

const RESOLVED_HUB_COLLAB_WS_URL = HUB_COLLAB_WS_URL || defaultCollabWsUrl();
const supportedJwtAlgs = new Set(['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512']);
const keycloakJwksCache = {
  keysByKid: new Map(),
  keyObjectsByKid: new Map(),
  expiresAtMs: 0,
  refreshPromise: null,
};

const parseCookies = (cookieHeader) => {
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return {};
  }

  return cookieHeader.split(';').reduce((accumulator, pair) => {
    const [rawName, ...rest] = pair.split('=');
    const name = rawName?.trim();
    if (!name) {
      return accumulator;
    }

    accumulator[name] = decodeURIComponent(rest.join('=').trim());
    return accumulator;
  }, {});
};

const serializeCookie = (name, value, maxAgeSeconds) => {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Domain=${HUB_EDGE_COOKIE_DOMAIN}`,
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax',
    'Secure',
  ];

  return parts.join('; ');
};

const toBase64Url = (text) =>
  Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const fromBase64Url = (value) => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
};

const fromBase64UrlBuffer = (value) => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
};

const signTokenWithSecret = (payloadBase64, secret) =>
  createHmac('sha256', secret).update(payloadBase64).digest('base64url');

const signToken = (payloadBase64) => signTokenWithSecret(payloadBase64, HUB_EDGE_TOKEN_SECRET);

const timingSafeEqualString = (left, right) => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
};

const json = (statusCode, payload, headers = {}) => {
  return {
    statusCode,
    body: JSON.stringify(payload),
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
      ...headers,
    },
  };
};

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

const parseMultipartForm = async (request) => {
  const contentType = normalizeText(request.headers['content-type']);
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = normalizeText(boundaryMatch?.[1] || boundaryMatch?.[2]);
  if (!boundary) {
    throw new Error('Missing multipart boundary.');
  }

  const bodyBuffer = await readRequestBuffer(request);
  const raw = bodyBuffer.toString('latin1');
  const sections = raw.split(`--${boundary}`);
  const fields = {};
  let file = null;

  for (const sectionRaw of sections) {
    let section = sectionRaw;
    if (!section || section === '--' || section === '--\r\n') {
      continue;
    }

    if (section.startsWith('\r\n')) {
      section = section.slice(2);
    }

    if (section.endsWith('--')) {
      section = section.slice(0, -2);
    }

    if (section.endsWith('\r\n')) {
      section = section.slice(0, -2);
    }

    if (!section) {
      continue;
    }

    const headerBoundary = section.indexOf('\r\n\r\n');
    if (headerBoundary < 0) {
      continue;
    }

    const rawHeaders = section.slice(0, headerBoundary).split('\r\n');
    const body = section.slice(headerBoundary + 4);
    const headers = {};
    for (const headerLine of rawHeaders) {
      const separator = headerLine.indexOf(':');
      if (separator <= 0) {
        continue;
      }

      const name = headerLine.slice(0, separator).trim().toLowerCase();
      const value = headerLine.slice(separator + 1).trim();
      headers[name] = value;
    }

    const disposition = headers['content-disposition'] || '';
    const nameMatch = disposition.match(/name="([^"]+)"/i);
    const fieldName = normalizeText(nameMatch?.[1]);
    if (!fieldName) {
      continue;
    }

    const filenameMatch = disposition.match(/filename="([^"]*)"/i);
    const data = Buffer.from(body, 'latin1');
    if (filenameMatch) {
      file = {
        fieldName,
        filename: filenameMatch[1] || '',
        contentType: headers['content-type'] || 'application/octet-stream',
        data,
      };
      continue;
    }

    fields[fieldName] = data.toString('utf8');
  }

  return { fields, file };
};

const configured = () => Boolean(POSTMARK_SERVER_TOKEN && POSTMARK_FROM_EMAIL);

const validateEmail = (value) => typeof value === 'string' && value.includes('@') && value.length <= 320;

const getBearerToken = (authorizationHeader) => {
  if (typeof authorizationHeader !== 'string') {
    return '';
  }

  const [scheme, token] = authorizationHeader.trim().split(/\s+/);
  if (scheme !== 'Bearer' || !token) {
    return '';
  }

  return token;
};

const quoteSqlIdentifier = (identifier) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid SQLite identifier: ${identifier}`);
  }

  return `"${identifier}"`;
};

const tableExists = (database, tableName) => {
  const row = database
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName);
  return Boolean(row?.ok);
};

const tableColumnNames = (database, tableName) => {
  const escapedTableName = quoteSqlIdentifier(tableName);
  const rows = database.prepare(`PRAGMA table_info(${escapedTableName});`).all();
  return new Set(rows.map((row) => row.name));
};

const addColumnIfMissing = (database, tableName, columnName, columnSql) => {
  if (!tableExists(database, tableName)) {
    throw new Error(`Cannot add column ${columnName}: missing table ${tableName}`);
  }

  const columns = tableColumnNames(database, tableName);
  if (columns.has(columnName)) {
    return false;
  }

  const escapedTableName = quoteSqlIdentifier(tableName);
  const escapedColumnName = quoteSqlIdentifier(columnName);
  database.exec(`ALTER TABLE ${escapedTableName} ADD COLUMN ${escapedColumnName} ${columnSql};`);
  return true;
};

const ensureSchemaVersionTable = (database) => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL CHECK (version >= 0),
      updated_at TEXT NOT NULL
    );
  `);

  const existing = database.prepare('SELECT version FROM schema_version WHERE id = 1').get();
  if (!existing) {
    database
      .prepare('INSERT INTO schema_version (id, version, updated_at) VALUES (1, 0, ?)')
      .run(nowIso());
    return 0;
  }

  return Number(existing.version) || 0;
};

const assertMonotonicMigrations = (migrations) => {
  let previousVersion = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= previousVersion) {
      throw new Error(`Invalid migration order at version ${migration.version}`);
    }

    previousVersion = migration.version;
  }
};

const HUB_MIGRATIONS = [
  {
    version: 1,
    description: 'Initial hub schema',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          keycloak_sub TEXT UNIQUE,
          email TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          hub_role TEXT NOT NULL CHECK (hub_role IN ('owner', 'collaborator')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          summary TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'paused')),
          owner_user_id TEXT,
          openproject_project_id TEXT,
          nextcloud_folder TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(owner_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS memberships (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          membership_role TEXT NOT NULL CHECK (membership_role IN ('owner', 'editor', 'viewer')),
          created_at TEXT NOT NULL,
          UNIQUE(user_id, project_id),
          FOREIGN KEY(user_id) REFERENCES users(id),
          FOREIGN KEY(project_id) REFERENCES projects(id)
        );

        CREATE TABLE IF NOT EXISTS invites (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          project_id TEXT NOT NULL,
          membership_role TEXT NOT NULL CHECK (membership_role IN ('editor', 'viewer')),
          invited_by_user_id TEXT NOT NULL,
          token TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          accepted_at TEXT,
          accepted_by_user_id TEXT,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(invited_by_user_id) REFERENCES users(id),
          FOREIGN KEY(accepted_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          content_json TEXT NOT NULL,
          content_text TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          updated_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          archived_at TEXT,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(created_by_user_id) REFERENCES users(id),
          FOREIGN KEY(updated_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS audit_events (
          id TEXT PRIMARY KEY,
          actor_user_id TEXT NOT NULL,
          action TEXT NOT NULL,
          project_id TEXT,
          target_type TEXT,
          target_id TEXT,
          details_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(actor_user_id) REFERENCES users(id),
          FOREIGN KEY(project_id) REFERENCES projects(id)
        );

        CREATE TABLE IF NOT EXISTS snapshots (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          storage_ref TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          note TEXT,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(created_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS recovery_jobs (
          id TEXT PRIMARY KEY,
          requested_by_user_id TEXT NOT NULL,
          project_id TEXT,
          action TEXT NOT NULL CHECK (action IN ('restore_snapshot', 'revert_window')),
          snapshot_id TEXT,
          from_iso TEXT,
          to_iso TEXT,
          status TEXT NOT NULL CHECK (status IN ('queued', 'done', 'failed')),
          details_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(requested_by_user_id) REFERENCES users(id),
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(snapshot_id) REFERENCES snapshots(id)
        );

        CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
        CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
        CREATE INDEX IF NOT EXISTS idx_memberships_project ON memberships(project_id);
        CREATE INDEX IF NOT EXISTS idx_invites_email_status ON invites(email, status);
        CREATE INDEX IF NOT EXISTS idx_notes_project_updated ON notes(project_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_events_project ON audit_events(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_snapshots_project_created ON snapshots(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recovery_jobs_created ON recovery_jobs(created_at DESC);

        CREATE TABLE IF NOT EXISTS note_revisions (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          actor_user_id TEXT NOT NULL,
          actor_email TEXT NOT NULL,
          created_at TEXT NOT NULL,
          plain_text TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          content_json TEXT NOT NULL,
          FOREIGN KEY(note_id) REFERENCES notes(id),
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(actor_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS note_views (
          user_id TEXT NOT NULL,
          note_id TEXT NOT NULL,
          last_viewed_revision_id TEXT,
          viewed_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(user_id, note_id),
          FOREIGN KEY(user_id) REFERENCES users(id),
          FOREIGN KEY(note_id) REFERENCES notes(id)
        );

        CREATE INDEX IF NOT EXISTS idx_note_revisions_note_created ON note_revisions(note_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_note_revisions_project_created ON note_revisions(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_note_views_user_note ON note_views(user_id, note_id);
      `);
    },
  },
  {
    version: 2,
    description: 'Notes revision metadata columns',
    up(database) {
      addColumnIfMissing(database, 'notes', 'latest_revision_id', 'TEXT');
      addColumnIfMissing(database, 'notes', 'latest_revision_actor', 'TEXT');
      addColumnIfMissing(database, 'notes', 'latest_revision_at', 'TEXT');
      addColumnIfMissing(database, 'notes', 'content_hash', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_notes_latest_revision ON notes(latest_revision_id);');
    },
  },
  {
    version: 3,
    description: 'User first/last name columns with legacy backfill',
    up(database) {
      addColumnIfMissing(database, 'users', 'first_name', "TEXT NOT NULL DEFAULT ''");
      addColumnIfMissing(database, 'users', 'last_name', "TEXT NOT NULL DEFAULT ''");

      database.exec(`
        UPDATE users
        SET
          first_name = CASE
            WHEN COALESCE(TRIM(first_name), '') <> '' THEN TRIM(first_name)
            WHEN INSTR(TRIM(name), ' ') > 0 THEN TRIM(SUBSTR(TRIM(name), 1, INSTR(TRIM(name), ' ') - 1))
            WHEN TRIM(name) <> '' THEN TRIM(name)
            ELSE '(unknown)'
          END,
          last_name = CASE
            WHEN COALESCE(TRIM(last_name), '') <> '' THEN TRIM(last_name)
            WHEN INSTR(TRIM(name), ' ') > 0 THEN
              CASE
                WHEN TRIM(SUBSTR(TRIM(name), INSTR(TRIM(name), ' ') + 1)) <> '' THEN TRIM(SUBSTR(TRIM(name), INSTR(TRIM(name), ' ') + 1))
                ELSE '(unknown)'
              END
            ELSE '(unknown)'
          END
        WHERE COALESCE(TRIM(first_name), '') = ''
           OR COALESCE(TRIM(last_name), '') = '';
      `);

      database.exec(`
        UPDATE users
        SET first_name = '(unknown)'
        WHERE COALESCE(TRIM(first_name), '') = '';
      `);
      database.exec(`
        UPDATE users
        SET last_name = '(unknown)'
        WHERE COALESCE(TRIM(last_name), '') = '';
      `);
    },
  },
  {
    version: 4,
    description: 'Hub-native tasks, calendar, activity log, and notifications',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          title TEXT NOT NULL,
          description TEXT,
          status TEXT NOT NULL CHECK (status IN ('open', 'done')),
          category TEXT,
          starts_at TEXT,
          due_at TEXT,
          created_by_user_id TEXT NOT NULL,
          updated_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(created_by_user_id) REFERENCES users(id),
          FOREIGN KEY(updated_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS task_assignees (
          task_id TEXT PRIMARY KEY,
          assignee_user_id TEXT NOT NULL,
          assigned_by_user_id TEXT NOT NULL,
          assigned_at TEXT NOT NULL,
          FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
          FOREIGN KEY(assignee_user_id) REFERENCES users(id),
          FOREIGN KEY(assigned_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS task_time_entries (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          duration_seconds INTEGER,
          note TEXT,
          FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
          FOREIGN KEY(user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS calendar_events (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          title TEXT NOT NULL,
          description TEXT,
          starts_at TEXT NOT NULL,
          ends_at TEXT,
          all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
          location TEXT,
          created_by_user_id TEXT NOT NULL,
          updated_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(created_by_user_id) REFERENCES users(id),
          FOREIGN KEY(updated_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS activity_log (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          actor_user_id TEXT NOT NULL,
          type TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(actor_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS notifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT,
          link_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          read_at TEXT,
          FOREIGN KEY(user_id) REFERENCES users(id),
          FOREIGN KEY(project_id) REFERENCES projects(id)
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_project_updated ON tasks(project_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tasks_status_due ON tasks(status, due_at);
        CREATE INDEX IF NOT EXISTS idx_tasks_created_by ON tasks(created_by_user_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_task_assignees_assignee ON task_assignees(assignee_user_id, assigned_at DESC);
        CREATE INDEX IF NOT EXISTS idx_task_time_entries_task_started ON task_time_entries(task_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_task_time_entries_user_started ON task_time_entries(user_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_calendar_events_project_start ON calendar_events(project_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_calendar_events_creator_start ON calendar_events(created_by_user_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_activity_log_project_created ON activity_log(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_activity_log_actor_created ON activity_log(actor_user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);
      `);
    },
  },
  {
    version: 5,
    description: 'Calendar recurrence model + ingest-forward metadata',
    up(database) {
      addColumnIfMissing(database, 'calendar_events', 'timezone', "TEXT NOT NULL DEFAULT 'UTC'");
      addColumnIfMissing(database, 'calendar_events', 'attendees_json', 'TEXT');
      addColumnIfMissing(database, 'calendar_events', 'alerts_json', 'TEXT');
      addColumnIfMissing(database, 'calendar_events', 'source', "TEXT NOT NULL DEFAULT 'manual'");
      addColumnIfMissing(database, 'calendar_events', 'source_text', 'TEXT');

      database.exec(`
        CREATE TABLE IF NOT EXISTS calendar_series (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          title TEXT NOT NULL,
          description TEXT,
          location TEXT,
          timezone TEXT NOT NULL,
          dtstart_local TEXT NOT NULL,
          duration_minutes INTEGER NOT NULL,
          all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
          rrule TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'manual',
          source_text TEXT,
          attendees_json TEXT,
          alerts_json TEXT,
          created_by_user_id TEXT NOT NULL,
          updated_by_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(project_id) REFERENCES projects(id),
          FOREIGN KEY(created_by_user_id) REFERENCES users(id),
          FOREIGN KEY(updated_by_user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS calendar_series_exceptions (
          id TEXT PRIMARY KEY,
          series_id TEXT NOT NULL,
          exception_dtstart_local TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('skip', 'override')),
          override_title TEXT,
          override_description TEXT,
          override_location TEXT,
          override_starts_at TEXT,
          override_ends_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(series_id) REFERENCES calendar_series(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_calendar_events_project_start_v2 ON calendar_events(project_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_calendar_events_personal_start_v2 ON calendar_events(created_by_user_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_calendar_series_project_updated ON calendar_series(project_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_calendar_series_personal_updated ON calendar_series(created_by_user_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_calendar_series_exceptions_series_local ON calendar_series_exceptions(series_id, exception_dtstart_local);
      `);
    },
  },
];

const runMigrations = (database, migrations) => {
  assertMonotonicMigrations(migrations);

  database.exec('BEGIN IMMEDIATE;');
  try {
    let currentVersion = ensureSchemaVersionTable(database);
    const updateSchemaVersionStmt = database.prepare(
      'UPDATE schema_version SET version = ?, updated_at = ? WHERE id = 1',
    );

    for (const migration of migrations) {
      if (migration.version <= currentVersion) {
        continue;
      }

      migration.up(database);
      updateSchemaVersionStmt.run(migration.version, nowIso());
      currentVersion = migration.version;
    }

    database.exec('COMMIT;');
    return currentVersion;
  } catch (error) {
    try {
      database.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors and surface the original failure.
    }
    throw error;
  }
};

const db = new DatabaseSync(HUB_DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
const hubSchemaVersion = runMigrations(db, HUB_MIGRATIONS);

const seedProjectRows = [
  {
    id: 'backend-pilot',
    name: 'Backend Pilot',
    summary: 'Core platform hardening and app orchestration.',
  },
  {
    id: 'lessons-studio',
    name: 'Lessons Studio',
    summary: 'Students, communication, and invoicing workflows.',
  },
];

const insertSeedProject = db.prepare(`
  INSERT OR IGNORE INTO projects (
    id,
    name,
    summary,
    status,
    owner_user_id,
    openproject_project_id,
    nextcloud_folder,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, 'active', NULL, NULL, NULL, ?, ?)
`);

for (const project of seedProjectRows) {
  const timestamp = nowIso();
  insertSeedProject.run(project.id, project.name, project.summary, timestamp, timestamp);
}

const edgeServiceUrlById = {
  nextcloud: 'https://cloud.eshaansood.org',
  openproject: 'https://projects.eshaansood.org',
};

const maskEmail = (email) => {
  const [local = '', domain = ''] = email.split('@');
  if (!local || !domain) {
    return null;
  }

  const first = local.slice(0, 1);
  return `${first}***@${domain}`;
};

const toSessionRole = (hubRole) => {
  if (hubRole === 'owner') {
    return 'Owner';
  }

  return 'Collaborator';
};

const globalCapabilitiesByHubRole = {
  owner: [
    'hub.view',
    'projects.view',
    'lessons.view',
    'media.view',
    'dev.view',
    'blockedInputs.view',
    'services.external.view',
  ],
  collaborator: ['hub.view', 'projects.view'],
};

const projectCapabilitiesByMembershipRole = {
  owner: [
    'project.view',
    'project.activity.view',
    'project.notes.view',
    'project.files.view',
    'project.automations.view',
  ],
  editor: ['project.view', 'project.activity.view', 'project.notes.view'],
  viewer: ['project.view', 'project.activity.view', 'project.notes.view'],
};

const membershipByUserStmt = db.prepare(`
  SELECT project_id, membership_role
  FROM memberships
  WHERE user_id = ?
  ORDER BY project_id ASC
`);

const getUserByEmailStmt = db.prepare(`
  SELECT id, keycloak_sub, email, name, first_name, last_name, hub_role
  FROM users
  WHERE email = ?
`);

const getUserByIdStmt = db.prepare(`
  SELECT id, email, name, first_name, last_name, hub_role
  FROM users
  WHERE id = ?
`);

const createUserStmt = db.prepare(`
  INSERT INTO users (id, keycloak_sub, email, name, first_name, last_name, hub_role, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateUserStmt = db.prepare(`
  UPDATE users
  SET keycloak_sub = ?, name = ?, first_name = ?, last_name = ?, hub_role = ?, updated_at = ?
  WHERE id = ?
`);

const demoteNonCanonicalOwnersStmt = db.prepare(`
  UPDATE users
  SET hub_role = 'collaborator', updated_at = ?
  WHERE hub_role = 'owner'
    AND email <> ?
`);

const countMembershipsStmt = db.prepare(`
  SELECT COUNT(*) AS count
  FROM memberships
  WHERE user_id = ?
`);

const insertMembershipStmt = db.prepare(`
  INSERT OR IGNORE INTO memberships (id, user_id, project_id, membership_role, created_at)
  VALUES (?, ?, ?, ?, ?)
`);

const updateInviteStatusStmt = db.prepare(`
  UPDATE invites
  SET status = ?, accepted_at = ?, accepted_by_user_id = ?
  WHERE id = ?
`);

const expireInvitesStmt = db.prepare(`
  UPDATE invites
  SET status = 'expired'
  WHERE status = 'pending' AND expires_at <= ?
`);

const pendingInvitesByEmailStmt = db.prepare(`
  SELECT id, email, project_id, membership_role, status, token, created_at, expires_at
  FROM invites
  WHERE email = ?
    AND status = 'pending'
    AND expires_at > ?
  ORDER BY created_at ASC
`);

const activeInvitesByEmailCountStmt = db.prepare(`
  SELECT COUNT(*) AS count
  FROM invites
  WHERE email = ?
    AND status IN ('pending', 'accepted')
`);

const anyInvitesByEmailCountStmt = db.prepare(`
  SELECT COUNT(*) AS count
  FROM invites
  WHERE email = ?
`);

const ownerMembershipMissingStmt = db.prepare(`
  SELECT p.id AS project_id
  FROM projects p
  LEFT JOIN memberships m ON m.project_id = p.id AND m.user_id = ?
  WHERE m.id IS NULL
`);

const projectExistsStmt = db.prepare(`
  SELECT id, name, summary, status, owner_user_id, openproject_project_id, nextcloud_folder, created_at, updated_at
  FROM projects
  WHERE id = ?
`);

const projectDetailByIdStmt = db.prepare(`
  SELECT
    p.id,
    p.name,
    p.summary,
    p.status,
    p.owner_user_id,
    p.openproject_project_id,
    p.nextcloud_folder,
    p.created_at,
    p.updated_at,
    m.membership_role
  FROM projects p
  LEFT JOIN memberships m ON m.project_id = p.id AND m.user_id = ?
  WHERE p.id = ?
`);

const insertProjectStmt = db.prepare(`
  INSERT INTO projects (
    id,
    name,
    summary,
    status,
    owner_user_id,
    openproject_project_id,
    nextcloud_folder,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)
`);

const listOwnerProjectsStmt = db.prepare(`
  SELECT
    p.id,
    p.name,
    p.summary,
    p.status,
    p.openproject_project_id,
    p.nextcloud_folder,
    COALESCE(m.membership_role, 'owner') AS membership_role
  FROM projects p
  LEFT JOIN memberships m ON m.project_id = p.id AND m.user_id = ?
  ORDER BY p.created_at DESC
`);

const listCollaboratorProjectsStmt = db.prepare(`
  SELECT
    p.id,
    p.name,
    p.summary,
    p.status,
    p.openproject_project_id,
    p.nextcloud_folder,
    m.membership_role
  FROM memberships m
  JOIN projects p ON p.id = m.project_id
  WHERE m.user_id = ?
  ORDER BY p.created_at DESC
`);

const listProjectMembersStmt = db.prepare(`
  SELECT
    m.user_id,
    m.project_id,
    m.membership_role,
    m.created_at,
    u.email,
    u.name,
    u.first_name,
    u.last_name
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.project_id = ?
  ORDER BY m.created_at ASC
`);

const insertInviteStmt = db.prepare(`
  INSERT INTO invites (
    id,
    email,
    project_id,
    membership_role,
    invited_by_user_id,
    token,
    status,
    created_at,
    expires_at,
    accepted_at,
    accepted_by_user_id
  ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL)
`);

const listInvitesStmt = db.prepare(`
  SELECT id, email, project_id, membership_role, status, token, created_at, expires_at
  FROM invites
  ORDER BY created_at DESC
  LIMIT 250
`);

const listAuditEventsStmt = db.prepare(`
  SELECT
    a.id,
    a.action,
    a.project_id,
    a.target_type,
    a.target_id,
    a.details_json,
    a.created_at,
    u.email AS actor_email,
    u.name AS actor_name
  FROM audit_events a
  JOIN users u ON u.id = a.actor_user_id
  ORDER BY a.created_at DESC
  LIMIT ?
`);

const listAuditEventsByProjectStmt = db.prepare(`
  SELECT
    a.id,
    a.action,
    a.project_id,
    a.target_type,
    a.target_id,
    a.details_json,
    a.created_at,
    u.email AS actor_email,
    u.name AS actor_name
  FROM audit_events a
  JOIN users u ON u.id = a.actor_user_id
  WHERE a.project_id = ?
  ORDER BY a.created_at DESC
  LIMIT ?
`);

const insertAuditEventStmt = db.prepare(`
  INSERT INTO audit_events (
    id,
    actor_user_id,
    action,
    project_id,
    target_type,
    target_id,
    details_json,
    created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const listSnapshotsStmt = db.prepare(`
  SELECT id, project_id, scope, storage_ref, created_by_user_id, created_at, note
  FROM snapshots
  ORDER BY created_at DESC
  LIMIT 250
`);

const listSnapshotsByProjectStmt = db.prepare(`
  SELECT id, project_id, scope, storage_ref, created_by_user_id, created_at, note
  FROM snapshots
  WHERE project_id = ?
  ORDER BY created_at DESC
  LIMIT 250
`);

const getSnapshotByIdStmt = db.prepare(`
  SELECT id, project_id, scope, storage_ref, created_by_user_id, created_at, note
  FROM snapshots
  WHERE id = ?
`);

const insertSnapshotStmt = db.prepare(`
  INSERT INTO snapshots (id, project_id, scope, storage_ref, created_by_user_id, created_at, note)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const insertRecoveryJobStmt = db.prepare(`
  INSERT INTO recovery_jobs (
    id,
    requested_by_user_id,
    project_id,
    action,
    snapshot_id,
    from_iso,
    to_iso,
    status,
    details_json,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const updateRecoveryJobStmt = db.prepare(`
  UPDATE recovery_jobs
  SET status = ?, details_json = ?, updated_at = ?
  WHERE id = ?
`);

const listRecoveryJobsStmt = db.prepare(`
  SELECT id, requested_by_user_id, project_id, action, snapshot_id, from_iso, to_iso, status, details_json, created_at, updated_at
  FROM recovery_jobs
  ORDER BY created_at DESC
  LIMIT 100
`);

const projectMembershipByUserStmt = db.prepare(`
  SELECT membership_role
  FROM memberships
  WHERE user_id = ? AND project_id = ?
`);

const projectMembershipDetailByUserStmt = db.prepare(`
  SELECT id, user_id, project_id, membership_role
  FROM memberships
  WHERE user_id = ? AND project_id = ?
`);

const updateProjectMembershipRoleStmt = db.prepare(`
  UPDATE memberships
  SET membership_role = ?
  WHERE user_id = ? AND project_id = ?
`);

const deleteProjectMembershipByUserStmt = db.prepare(`
  DELETE FROM memberships
  WHERE user_id = ? AND project_id = ?
`);

const deleteProjectMembershipsStmt = db.prepare(`
  DELETE FROM memberships
  WHERE project_id = ?
`);

const deleteProjectInvitesStmt = db.prepare(`
  DELETE FROM invites
  WHERE project_id = ?
`);

const deleteInviteByIdStmt = db.prepare(`
  DELETE FROM invites
  WHERE id = ?
`);

const deleteProjectNoteViewsStmt = db.prepare(`
  DELETE FROM note_views
  WHERE note_id IN (
    SELECT id FROM notes WHERE project_id = ?
  )
`);

const deleteProjectNoteRevisionsStmt = db.prepare(`
  DELETE FROM note_revisions
  WHERE project_id = ?
`);

const deleteProjectNotesStmt = db.prepare(`
  DELETE FROM notes
  WHERE project_id = ?
`);

const deleteProjectRecoveryJobsBySnapshotStmt = db.prepare(`
  DELETE FROM recovery_jobs
  WHERE snapshot_id IN (
    SELECT id FROM snapshots WHERE project_id = ?
  )
`);

const deleteProjectRecoveryJobsStmt = db.prepare(`
  DELETE FROM recovery_jobs
  WHERE project_id = ?
`);

const deleteProjectSnapshotsStmt = db.prepare(`
  DELETE FROM snapshots
  WHERE project_id = ?
`);

const deleteProjectAuditEventsStmt = db.prepare(`
  DELETE FROM audit_events
  WHERE project_id = ?
`);

const deleteProjectStmt = db.prepare(`
  DELETE FROM projects
  WHERE id = ?
`);

const listNotesByProjectStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    content_json,
    content_text,
    latest_revision_id,
    latest_revision_actor,
    latest_revision_at,
    content_hash,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM notes
  WHERE project_id = ?
    AND archived_at IS NULL
  ORDER BY updated_at DESC
  LIMIT 250
`);

const searchNotesByProjectStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    content_json,
    content_text,
    latest_revision_id,
    latest_revision_actor,
    latest_revision_at,
    content_hash,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM notes
  WHERE project_id = ?
    AND archived_at IS NULL
    AND (title LIKE ? OR content_text LIKE ?)
  ORDER BY updated_at DESC
  LIMIT 250
`);

const getNoteByIdStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    content_json,
    content_text,
    latest_revision_id,
    latest_revision_actor,
    latest_revision_at,
    content_hash,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM notes
  WHERE id = ?
    AND project_id = ?
    AND archived_at IS NULL
`);

const insertNoteStmt = db.prepare(`
  INSERT INTO notes (
    id,
    project_id,
    title,
    content_json,
    content_text,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at,
    archived_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
`);

const updateNoteStmt = db.prepare(`
  UPDATE notes
  SET title = ?, content_json = ?, content_text = ?, updated_by_user_id = ?, updated_at = ?
  WHERE id = ? AND project_id = ? AND archived_at IS NULL
`);

const archiveNoteStmt = db.prepare(`
  UPDATE notes
  SET archived_at = ?, updated_by_user_id = ?, updated_at = ?
  WHERE id = ? AND project_id = ? AND archived_at IS NULL
`);

const updateNoteRevisionMetaStmt = db.prepare(`
  UPDATE notes
  SET latest_revision_id = ?, latest_revision_actor = ?, latest_revision_at = ?, content_hash = ?, updated_by_user_id = ?, updated_at = ?
  WHERE id = ? AND project_id = ? AND archived_at IS NULL
`);

const insertNoteRevisionStmt = db.prepare(`
  INSERT OR REPLACE INTO note_revisions (
    id,
    note_id,
    project_id,
    actor_user_id,
    actor_email,
    created_at,
    plain_text,
    content_hash,
    content_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getNoteRevisionByIdStmt = db.prepare(`
  SELECT id, note_id
  FROM note_revisions
  WHERE id = ? AND note_id = ?
`);

const listNoteViewsByUserStmt = db.prepare(`
  SELECT note_id, last_viewed_revision_id
  FROM note_views
  WHERE user_id = ?
`);

const getNoteViewByUserStmt = db.prepare(`
  SELECT last_viewed_revision_id
  FROM note_views
  WHERE user_id = ? AND note_id = ?
`);

const upsertNoteViewStmt = db.prepare(`
  INSERT INTO note_views (user_id, note_id, last_viewed_revision_id, viewed_at, updated_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(user_id, note_id)
  DO UPDATE SET
    last_viewed_revision_id = excluded.last_viewed_revision_id,
    viewed_at = excluded.viewed_at,
    updated_at = excluded.updated_at
`);

const insertTaskStmt = db.prepare(`
  INSERT INTO tasks (
    id,
    project_id,
    title,
    description,
    status,
    category,
    starts_at,
    due_at,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at,
    completed_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const listProjectTasksStmt = db.prepare(`
  SELECT
    t.id,
    t.project_id,
    t.title,
    t.description,
    t.status,
    t.category,
    t.starts_at,
    t.due_at,
    t.created_by_user_id,
    t.updated_by_user_id,
    t.created_at,
    t.updated_at,
    t.completed_at,
    ta.assignee_user_id,
    ta.assigned_by_user_id,
    ta.assigned_at
  FROM tasks t
  LEFT JOIN task_assignees ta ON ta.task_id = t.id
  WHERE t.project_id = ?
  ORDER BY
    CASE t.status WHEN 'open' THEN 0 ELSE 1 END ASC,
    COALESCE(t.due_at, '9999-12-31T23:59:59.999Z') ASC,
    t.updated_at DESC
  LIMIT 500
`);

const listMyTasksStmt = db.prepare(`
  SELECT
    t.id,
    t.project_id,
    t.title,
    t.description,
    t.status,
    t.category,
    t.starts_at,
    t.due_at,
    t.created_by_user_id,
    t.updated_by_user_id,
    t.created_at,
    t.updated_at,
    t.completed_at,
    ta.assignee_user_id,
    ta.assigned_by_user_id,
    ta.assigned_at
  FROM tasks t
  LEFT JOIN task_assignees ta ON ta.task_id = t.id
  WHERE (t.project_id IS NULL AND t.created_by_user_id = ?)
     OR (t.project_id IS NOT NULL AND ta.assignee_user_id = ?)
  ORDER BY
    CASE t.status WHEN 'open' THEN 0 ELSE 1 END ASC,
    COALESCE(t.due_at, '9999-12-31T23:59:59.999Z') ASC,
    t.updated_at DESC
  LIMIT 500
`);

const getTaskByIdStmt = db.prepare(`
  SELECT
    t.id,
    t.project_id,
    t.title,
    t.description,
    t.status,
    t.category,
    t.starts_at,
    t.due_at,
    t.created_by_user_id,
    t.updated_by_user_id,
    t.created_at,
    t.updated_at,
    t.completed_at,
    ta.assignee_user_id,
    ta.assigned_by_user_id,
    ta.assigned_at
  FROM tasks t
  LEFT JOIN task_assignees ta ON ta.task_id = t.id
  WHERE t.id = ?
`);

const updateTaskStmt = db.prepare(`
  UPDATE tasks
  SET
    title = ?,
    description = ?,
    status = ?,
    category = ?,
    starts_at = ?,
    due_at = ?,
    updated_by_user_id = ?,
    updated_at = ?,
    completed_at = ?
  WHERE id = ?
`);

const deleteTaskStmt = db.prepare(`
  DELETE FROM tasks
  WHERE id = ?
`);

const upsertTaskAssigneeStmt = db.prepare(`
  INSERT INTO task_assignees (task_id, assignee_user_id, assigned_by_user_id, assigned_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(task_id)
  DO UPDATE SET
    assignee_user_id = excluded.assignee_user_id,
    assigned_by_user_id = excluded.assigned_by_user_id,
    assigned_at = excluded.assigned_at
`);

const deleteTaskAssigneeStmt = db.prepare(`
  DELETE FROM task_assignees
  WHERE task_id = ?
`);

const insertTaskTimeEntryStmt = db.prepare(`
  INSERT INTO task_time_entries (
    id,
    task_id,
    user_id,
    started_at,
    ended_at,
    duration_seconds,
    note
  ) VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const getRunningTaskTimeEntryStmt = db.prepare(`
  SELECT id, task_id, user_id, started_at, ended_at, duration_seconds, note
  FROM task_time_entries
  WHERE task_id = ? AND user_id = ? AND ended_at IS NULL
  ORDER BY started_at DESC
  LIMIT 1
`);

const getTaskTimeEntryByIdStmt = db.prepare(`
  SELECT id, task_id, user_id, started_at, ended_at, duration_seconds, note
  FROM task_time_entries
  WHERE id = ?
`);

const updateTaskTimeEntryStopStmt = db.prepare(`
  UPDATE task_time_entries
  SET ended_at = ?, duration_seconds = ?, note = COALESCE(?, note)
  WHERE id = ?
`);

const listTaskTimeEntriesStmt = db.prepare(`
  SELECT id, task_id, user_id, started_at, ended_at, duration_seconds, note
  FROM task_time_entries
  WHERE task_id = ?
  ORDER BY started_at DESC
  LIMIT 500
`);

const insertCalendarEventStmt = db.prepare(`
  INSERT INTO calendar_events (
    id,
    project_id,
    title,
    description,
    starts_at,
    ends_at,
    all_day,
    location,
    timezone,
    attendees_json,
    alerts_json,
    source,
    source_text,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getCalendarEventByIdStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    starts_at,
    ends_at,
    all_day,
    location,
    timezone,
    attendees_json,
    alerts_json,
    source,
    source_text,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_events
  WHERE id = ?
`);

const listProjectCalendarEventsStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    starts_at,
    ends_at,
    all_day,
    location,
    timezone,
    attendees_json,
    alerts_json,
    source,
    source_text,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_events
  WHERE project_id = ?
  ORDER BY starts_at ASC, created_at ASC
  LIMIT 1000
`);

const listPersonalCalendarEventsStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    starts_at,
    ends_at,
    all_day,
    location,
    timezone,
    attendees_json,
    alerts_json,
    source,
    source_text,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_events
  WHERE project_id IS NULL
    AND created_by_user_id = ?
  ORDER BY starts_at ASC, created_at ASC
  LIMIT 1000
`);

const updateCalendarEventStmt = db.prepare(`
  UPDATE calendar_events
  SET
    title = ?,
    description = ?,
    starts_at = ?,
    ends_at = ?,
    all_day = ?,
    location = ?,
    timezone = ?,
    attendees_json = ?,
    alerts_json = ?,
    source = ?,
    source_text = ?,
    updated_by_user_id = ?,
    updated_at = ?
  WHERE id = ?
`);

const deleteCalendarEventStmt = db.prepare(`
  DELETE FROM calendar_events
  WHERE id = ?
`);

const insertCalendarSeriesStmt = db.prepare(`
  INSERT INTO calendar_series (
    id,
    project_id,
    title,
    description,
    location,
    timezone,
    dtstart_local,
    duration_minutes,
    all_day,
    rrule,
    source,
    source_text,
    attendees_json,
    alerts_json,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getCalendarSeriesByIdStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    location,
    timezone,
    dtstart_local,
    duration_minutes,
    all_day,
    rrule,
    source,
    source_text,
    attendees_json,
    alerts_json,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_series
  WHERE id = ?
`);

const listProjectCalendarSeriesStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    location,
    timezone,
    dtstart_local,
    duration_minutes,
    all_day,
    rrule,
    source,
    source_text,
    attendees_json,
    alerts_json,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_series
  WHERE project_id = ?
  ORDER BY updated_at DESC
  LIMIT 1000
`);

const listPersonalCalendarSeriesStmt = db.prepare(`
  SELECT
    id,
    project_id,
    title,
    description,
    location,
    timezone,
    dtstart_local,
    duration_minutes,
    all_day,
    rrule,
    source,
    source_text,
    attendees_json,
    alerts_json,
    created_by_user_id,
    updated_by_user_id,
    created_at,
    updated_at
  FROM calendar_series
  WHERE project_id IS NULL
    AND created_by_user_id = ?
  ORDER BY updated_at DESC
  LIMIT 1000
`);

const insertCalendarSeriesExceptionStmt = db.prepare(`
  INSERT INTO calendar_series_exceptions (
    id,
    series_id,
    exception_dtstart_local,
    kind,
    override_title,
    override_description,
    override_location,
    override_starts_at,
    override_ends_at,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const listCalendarSeriesExceptionsBySeriesStmt = db.prepare(`
  SELECT
    id,
    series_id,
    exception_dtstart_local,
    kind,
    override_title,
    override_description,
    override_location,
    override_starts_at,
    override_ends_at,
    created_at,
    updated_at
  FROM calendar_series_exceptions
  WHERE series_id = ?
  ORDER BY exception_dtstart_local ASC
`);

const insertActivityLogStmt = db.prepare(`
  INSERT INTO activity_log (
    id,
    project_id,
    actor_user_id,
    type,
    entity_type,
    entity_id,
    summary,
    payload_json,
    created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertNotificationStmt = db.prepare(`
  INSERT INTO notifications (
    id,
    user_id,
    project_id,
    type,
    title,
    body,
    link_json,
    created_at,
    read_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
`);

const listProjectTimelineStmt = db.prepare(`
  SELECT
    a.id,
    a.project_id,
    a.actor_user_id,
    a.type,
    a.entity_type,
    a.entity_id,
    a.summary,
    a.payload_json,
    a.created_at,
    u.email AS actor_email,
    u.name AS actor_name
  FROM activity_log a
  JOIN users u ON u.id = a.actor_user_id
  WHERE a.project_id = ?
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT ?
`);

const listProjectTimelineWithCursorStmt = db.prepare(`
  SELECT
    a.id,
    a.project_id,
    a.actor_user_id,
    a.type,
    a.entity_type,
    a.entity_id,
    a.summary,
    a.payload_json,
    a.created_at,
    u.email AS actor_email,
    u.name AS actor_name
  FROM activity_log a
  JOIN users u ON u.id = a.actor_user_id
  WHERE a.project_id = ?
    AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT ?
`);

const listNotificationsByUserStmt = db.prepare(`
  SELECT
    id,
    user_id,
    project_id,
    type,
    title,
    body,
    link_json,
    created_at,
    read_at
  FROM notifications
  WHERE user_id = ?
  ORDER BY created_at DESC, id DESC
  LIMIT ?
`);

const getNotificationByIdStmt = db.prepare(`
  SELECT
    id,
    user_id,
    project_id,
    type,
    title,
    body,
    link_json,
    created_at,
    read_at
  FROM notifications
  WHERE id = ? AND user_id = ?
`);

const markNotificationReadStmt = db.prepare(`
  UPDATE notifications
  SET read_at = ?
  WHERE id = ? AND user_id = ?
`);

const listProjectMemberUserIdsStmt = db.prepare(`
  SELECT m.user_id
  FROM memberships m
  WHERE m.project_id = ?
`);

const userExistsByIdStmt = db.prepare(`
  SELECT id, email, name, first_name, last_name
  FROM users
  WHERE id = ?
`);

const normalizeProjectId = (value) => {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim().toLowerCase();
};

const normalizeLimit = (value, fallback = 100, min = 1, max = 250) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, min), max);
};

const normalizeNullableText = (value, { max = 4000 } = {}) => {
  if (value === undefined || value === null) {
    return null;
  }

  const normalized = normalizeText(String(value));
  if (!normalized) {
    return null;
  }

  return normalized.slice(0, max);
};

const normalizeNullableIso = (value) => {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const normalized = normalizeText(String(value));
  if (!normalized || !isIsoTimestamp(normalized)) {
    return null;
  }

  return new Date(normalized).toISOString();
};

const normalizeTaskStatus = (value, fallback = 'open') => {
  const normalized = normalizeText(String(value || '')).toLowerCase();
  return normalized === 'done' ? 'done' : fallback;
};

const normalizeTaskCategory = (value) => normalizeNullableText(value, { max: 120 });

const normalizeBoolean = (value, fallback = false) => {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) {
      return true;
    }
    if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) {
      return false;
    }
  }

  return fallback;
};

const pad2 = (value) => String(value).padStart(2, '0');

const normalizeIsoDate = (value) => {
  const normalized = normalizeText(String(value || ''));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return null;
  }
  return normalized;
};

const normalizeIsoTime = (value) => {
  const normalized = normalizeText(String(value || ''));
  if (!/^\d{2}:\d{2}$/.test(normalized)) {
    return null;
  }
  const [hour, minute] = normalized.split(':').map((part) => Number(part));
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return `${pad2(hour)}:${pad2(minute)}`;
};

const addDaysIsoDate = (isoDate, days) => {
  const [year, month, day] = String(isoDate || '').split('-').map((part) => Number(part));
  if (!year || !month || !day) {
    return isoDate;
  }
  const utcMs = Date.UTC(year, month - 1, day) + days * 24 * 60 * 60 * 1000;
  const adjusted = new Date(utcMs);
  return `${adjusted.getUTCFullYear()}-${pad2(adjusted.getUTCMonth() + 1)}-${pad2(adjusted.getUTCDate())}`;
};

const parseLocalDateTime = (value) => {
  const raw = normalizeText(String(value || ''));
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) {
    return null;
  }
  const date = normalizeIsoDate(match[1]);
  if (!date) {
    return null;
  }
  const time = normalizeIsoTime(`${match[2]}:${match[3]}`);
  if (!time) {
    return null;
  }
  const second = match[4] ? Number(match[4]) : 0;
  if (!Number.isInteger(second) || second < 0 || second > 59) {
    return null;
  }
  return {
    date,
    hour: Number(match[2]),
    minute: Number(match[3]),
    second,
  };
};

const formatLocalDateTime = ({ date, hour, minute, second = 0 }) =>
  `${date}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

const isValidIanaTimezone = (value) => {
  const timezone = normalizeText(value);
  if (!timezone) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
    return true;
  } catch {
    return false;
  }
};

const zonedParts = (date, timezone) => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone || HUB_DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const find = (type) => Number(parts.find((part) => part.type === type)?.value || NaN);
  const year = find('year');
  const month = find('month');
  const day = find('day');
  const hour = find('hour');
  const minute = find('minute');
  const second = find('second');
  if ([year, month, day, hour, minute, second].some((value) => Number.isNaN(value))) {
    throw new Error(`Unable to resolve zoned date parts for timezone ${timezone}.`);
  }
  return { year, month, day, hour, minute, second };
};

const utcIsoFromLocalDateTime = ({ date, hour, minute, second = 0, timezone }) => {
  const [year, month, day] = String(date || '').split('-').map((part) => Number(part));
  if (!year || !month || !day) {
    return null;
  }

  let guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const targetKey = `${year}${pad2(month)}${pad2(day)}${pad2(hour)}${pad2(minute)}${pad2(second)}`;

  for (let attempts = 0; attempts < 4; attempts += 1) {
    const parts = zonedParts(new Date(guess), timezone || HUB_DEFAULT_TIMEZONE);
    const currentKey = `${parts.year}${pad2(parts.month)}${pad2(parts.day)}${pad2(parts.hour)}${pad2(parts.minute)}${pad2(parts.second)}`;
    if (currentKey === targetKey) {
      return new Date(guess).toISOString();
    }

    const targetMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const currentMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    guess += targetMs - currentMs;
  }

  return new Date(guess).toISOString();
};

const localDateInTimezone = (date = new Date(), timezone = HUB_DEFAULT_TIMEZONE) => {
  const parts = zonedParts(date, timezone);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
};

const providersStatus = () => ({
  tasks: TASKS_PROVIDER,
  calendar: CALENDAR_PROVIDER,
  files: FILES_PROVIDER,
});

const ensureTasksProviderReady = () => {
  if (!activeTasksProvider) {
    return { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
  }

  return { status: 200 };
};

const ensureCalendarProviderReady = () => {
  if (!activeCalendarProvider) {
    return { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
  }

  return { status: 200 };
};

const ownerConfigured = () => Boolean(HUB_OWNER_EMAIL);

const ensureOwnerConfigured = () => {
  if (ownerConfigured()) {
    return null;
  }

  return {
    status: 503,
    error: 'Server misconfigured: HUB_OWNER_EMAIL must be set to the canonical owner email.',
  };
};

const getMembershipRoleForProject = (userId, projectId) => {
  const row = projectMembershipByUserStmt.get(userId, projectId);
  return row?.membership_role || null;
};

const isProjectAccessibleByUser = (user, projectId) => {
  if (!projectId) {
    return false;
  }

  if (user.hub_role === 'owner') {
    return true;
  }

  return Boolean(getMembershipRoleForProject(user.id, projectId));
};

const resolveProjectAccessForUser = (user, projectId) => {
  const normalizedProjectId = normalizeProjectId(projectId);
  if (!normalizedProjectId) {
    return { status: 400, error: 'Invalid project id.' };
  }

  const project = projectExistsStmt.get(normalizedProjectId);
  if (!project) {
    return { status: 404, error: 'Project not found.' };
  }

  if (!isProjectAccessibleByUser(user, normalizedProjectId)) {
    return { status: 403, error: 'Forbidden: project membership required.' };
  }

  return { status: 200, project };
};

const ensureProjectMemberExists = (projectId, userId) => {
  const user = userExistsByIdStmt.get(userId);
  if (!user) {
    return { status: 404, error: 'Assignee user not found.' };
  }

  const membership = getMembershipRoleForProject(userId, projectId);
  if (!membership) {
    return { status: 400, error: 'Assignee must be a collaborator in this project.' };
  }

  return { status: 200, user };
};

const hasProjectCapability = (sessionSummary, projectId, capability) =>
  (sessionSummary.projectCapabilities[projectId] || []).includes(capability);

const requireProjectCapability = (sessionSummary, projectId, capability) => {
  if (!hasProjectCapability(sessionSummary, projectId, capability)) {
    throw new Error(`Forbidden: missing capability ${capability} for project ${projectId}.`);
  }
};

const requireNotesWriteAccess = (user, projectId) => {
  if (user.hub_role === 'owner') {
    return;
  }

  const membershipRole = getMembershipRoleForProject(user.id, projectId);
  if (!membershipRole || membershipRole === 'viewer') {
    throw new Error('Forbidden: editor or owner membership required for note edits.');
  }
};

const lexicalStateToText = (state) => {
  if (!state || typeof state !== 'object') {
    return '';
  }

  const raw = JSON.stringify(state);
  return raw.replace(/[\[\]{}":,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 8000);
};

const hashNoteContent = (title, contentJson, plainText) =>
  createHash('sha256')
    .update(`${title}\n${contentJson}\n${plainText}`)
    .digest('hex');

const hashIdentityForLog = (value) => createHash('sha256').update(String(value || '')).digest('hex').slice(0, 12);

const parseLexicalState = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      root: {
        children: [],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    };
  }

  return value;
};

const parseNoteState = (contentJson) => {
  try {
    return JSON.parse(contentJson);
  } catch {
    return parseLexicalState(null);
  }
};

const toNoteRecord = (row, lastViewedRevisionId = null) => ({
  id: row.id,
  projectId: row.project_id,
  title: row.title,
  lexicalState: parseNoteState(row.content_json),
  excerpt: row.content_text.slice(0, 220),
  createdByUserId: row.created_by_user_id,
  updatedByUserId: row.updated_by_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  latestRevisionId: row.latest_revision_id || null,
  latestRevisionActor: row.latest_revision_actor || null,
  latestRevisionAt: row.latest_revision_at || null,
  contentHash: row.content_hash || null,
  updatedSinceLastViewed: Boolean(
    row.latest_revision_id && (!lastViewedRevisionId || row.latest_revision_id !== lastViewedRevisionId),
  ),
  lastViewedRevisionId: lastViewedRevisionId || null,
});

const toNoteRecordForUser = (row, userId, noteViewMap) =>
  toNoteRecord(row, noteViewMap?.get(row.id) || getNoteViewByUserStmt.get(userId, row.id)?.last_viewed_revision_id || null);

const parseAuditDetails = (detailsJson) => {
  try {
    return JSON.parse(detailsJson);
  } catch {
    return {};
  }
};

const toAuditEventRecord = (row) => ({
  id: row.id,
  actorName: row.actor_name,
  actorEmail: row.actor_email,
  action: row.action,
  projectId: row.project_id,
  targetType: row.target_type,
  targetId: row.target_id,
  details: parseAuditDetails(row.details_json),
  createdAt: row.created_at,
});

const toSnapshotRecord = (row) => ({
  id: row.id,
  projectId: row.project_id,
  scope: row.scope,
  storageRef: row.storage_ref,
  createdByUserId: row.created_by_user_id,
  createdAt: row.created_at,
  note: row.note,
});

const toRecoveryJobRecord = (row) => ({
  id: row.id,
  requestedByUserId: row.requested_by_user_id,
  projectId: row.project_id,
  action: row.action,
  snapshotId: row.snapshot_id,
  fromIso: row.from_iso,
  toIso: row.to_iso,
  status: row.status,
  details: parseAuditDetails(row.details_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const recordAuditEvent = (actorUserId, action, details = {}) => {
  const detailPayload = {
    ...details,
  };
  insertAuditEventStmt.run(
    `audit_${randomUUID()}`,
    actorUserId,
    action,
    detailPayload.projectId || null,
    detailPayload.targetType || null,
    detailPayload.targetId || null,
    JSON.stringify(detailPayload),
    nowIso(),
  );
};

const recordActivityEntry = ({
  projectId = null,
  actorUserId,
  type,
  entityType,
  entityId,
  summary,
  payload = {},
  createdAt = nowIso(),
}) => {
  insertActivityLogStmt.run(
    `act_${randomUUID()}`,
    projectId,
    actorUserId,
    type,
    entityType,
    entityId,
    summary,
    JSON.stringify(payload || {}),
    createdAt,
  );
};

const createNotification = ({
  userId,
  projectId = null,
  type,
  title,
  body = null,
  link = {},
  createdAt = nowIso(),
}) => {
  insertNotificationStmt.run(
    `ntf_${randomUUID()}`,
    userId,
    projectId,
    type,
    title,
    body,
    JSON.stringify(link || {}),
    createdAt,
  );
};

const listProjectNotificationRecipients = (projectId, actorUserId) => {
  const rows = listProjectMemberUserIdsStmt.all(projectId);
  const recipients = [];
  for (const row of rows) {
    if (!row?.user_id || row.user_id === actorUserId) {
      continue;
    }
    recipients.push(row.user_id);
  }
  return recipients;
};

const applyMutationSideEffects = ({ activity, notifications = [] }) => {
  if (activity) {
    recordActivityEntry(activity);
  }

  for (const notification of notifications) {
    createNotification(notification);
  }
};

const buildEdgeGrantToken = ({ serviceId, ownerEmail }) => {
  if (!HUB_EDGE_TOKEN_SECRET) {
    throw new Error('Server misconfigured: HUB_EDGE_TOKEN_SECRET is required for edge access grants.');
  }

  const payload = {
    serviceId,
    ownerEmail,
    issuedAt: nowIso(),
    expiresAt: new Date(Date.now() + HUB_EDGE_TOKEN_TTL_SECONDS * 1000).toISOString(),
  };
  const payloadBase64 = toBase64Url(JSON.stringify(payload));
  const signature = signToken(payloadBase64);
  return `${payloadBase64}.${signature}`;
};

const collabReady = () => Boolean(HUB_COLLAB_TOKEN_SECRET && RESOLVED_HUB_COLLAB_WS_URL);

const buildCollabSessionToken = ({ user, sessionSummary, projectId, noteId }) => {
  if (!HUB_COLLAB_TOKEN_SECRET) {
    throw new Error('Server misconfigured: HUB_COLLAB_TOKEN_SECRET is required for note collaboration.');
  }

  const payload = {
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.hub_role,
    sessionRole: sessionSummary.role,
    projectId,
    noteId,
    roomId: noteId,
    issuedAt: nowIso(),
    expiresAt: new Date(Date.now() + HUB_COLLAB_TOKEN_TTL_SECONDS * 1000).toISOString(),
  };
  const payloadBase64 = toBase64Url(JSON.stringify(payload));
  const signature = signTokenWithSecret(payloadBase64, HUB_COLLAB_TOKEN_SECRET);
  return `${payloadBase64}.${signature}`;
};

const upsertNoteView = ({ userId, noteId, revisionId, viewedAt }) => {
  const timestamp = viewedAt || nowIso();
  upsertNoteViewStmt.run(userId, noteId, revisionId || null, timestamp, timestamp);
};

const writeNoteRevisionBoundary = ({
  user,
  projectId,
  noteId,
  revisionId,
  actor,
  timestamp,
  plainText,
  contentHash,
  lexicalState,
}) => {
  const contentJson = JSON.stringify(lexicalState);

  insertNoteRevisionStmt.run(
    revisionId,
    noteId,
    projectId,
    user.id,
    actor,
    timestamp,
    plainText,
    contentHash,
    contentJson,
  );

  updateNoteRevisionMetaStmt.run(
    revisionId,
    actor,
    timestamp,
    contentHash,
    user.id,
    timestamp,
    noteId,
    projectId,
  );

  upsertNoteView({
    userId: user.id,
    noteId,
    revisionId,
    viewedAt: timestamp,
  });
};

const verifyEdgeGrantToken = (token, expectedServiceId) => {
  if (!HUB_EDGE_TOKEN_SECRET || !token || typeof token !== 'string') {
    return { ok: false };
  }

  const [payloadBase64, signature] = token.split('.');
  if (!payloadBase64 || !signature) {
    return { ok: false };
  }

  const expectedSignature = signToken(payloadBase64);
  if (!timingSafeEqualString(signature, expectedSignature)) {
    return { ok: false };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(payloadBase64));
  } catch {
    return { ok: false };
  }

  if (normalizeServiceId(payload?.serviceId) !== normalizeServiceId(expectedServiceId)) {
    return { ok: false };
  }

  if (normalizeEmail(payload?.ownerEmail) !== HUB_OWNER_EMAIL) {
    return { ok: false };
  }

  if (!isIsoTimestamp(payload?.expiresAt) || new Date(payload.expiresAt).getTime() <= Date.now()) {
    return { ok: false };
  }

  return { ok: true, payload };
};

const parseEdgeGrantFromCookie = (request, serviceId) => {
  const cookies = parseCookies(request.headers.cookie);
  const token = cookies[HUB_EDGE_COOKIE_NAME] || '';
  return verifyEdgeGrantToken(token, serviceId);
};

const createMembership = (userId, projectId, membershipRole) => {
  insertMembershipStmt.run(`membership_${randomUUID()}`, userId, projectId, membershipRole, nowIso());
};

const expirePendingInvites = () => {
  expireInvitesStmt.run(nowIso());
};

const applyPendingInvites = (userId, email) => {
  const pendingInvites = pendingInvitesByEmailStmt.all(email, nowIso());

  for (const invite of pendingInvites) {
    createMembership(userId, invite.project_id, invite.membership_role);
    updateInviteStatusStmt.run('accepted', nowIso(), userId, invite.id);
    recordAuditEvent(userId, 'invite.accept', {
      projectId: invite.project_id,
      targetType: 'invite',
      targetId: invite.id,
      email,
      membershipRole: invite.membership_role,
    });
  }
};

const ensureOwnerMemberships = (ownerUserId) => {
  const missing = ownerMembershipMissingStmt.all(ownerUserId);
  for (const row of missing) {
    createMembership(ownerUserId, row.project_id, 'owner');
  }
};

const buildSessionSummary = (user) => {
  const memberships = membershipByUserStmt.all(user.id);
  const projectCapabilities = {};

  for (const membership of memberships) {
    projectCapabilities[membership.project_id] =
      projectCapabilitiesByMembershipRole[membership.membership_role] || [];
  }

  return {
    userId: user.keycloak_sub || user.id,
    name: user.name,
    firstName: user.first_name,
    lastName: user.last_name,
    email: user.email,
    role: toSessionRole(user.hub_role),
    projectMemberships: memberships.map((membership) => ({
      projectId: membership.project_id,
      membershipRole: membership.membership_role,
    })),
    globalCapabilities: globalCapabilitiesByHubRole[user.hub_role] || [],
    projectCapabilities,
  };
};

const requireCapability = (sessionSummary, capability) => {
  if (sessionSummary.globalCapabilities.includes(capability)) {
    return;
  }

  for (const capabilities of Object.values(sessionSummary.projectCapabilities)) {
    if (capabilities.includes(capability)) {
      return;
    }
  }

  throw new Error(`Forbidden: missing capability ${capability}.`);
};

const requireOwner = (user) => {
  if (user.hub_role !== 'owner') {
    throw new Error('Forbidden: owner role required.');
  }
};

class TokenVerificationError extends Error {
  constructor(message, details = undefined) {
    super(message);
    this.name = 'TokenVerificationError';
    this.details = details;
  }
}

const logAuthWarning = (message, details = {}) => {
  const hasDetails = details && Object.keys(details).length > 0;
  if (hasDetails) {
    console.warn(`[hub-api auth] ${message}`, details);
    return;
  }

  console.warn(`[hub-api auth] ${message}`);
};

const parseJwtJsonSegment = (segmentBase64, segmentName) => {
  if (typeof segmentBase64 !== 'string' || !segmentBase64) {
    throw new TokenVerificationError(`Malformed bearer token (${segmentName}).`);
  }

  let decoded;
  try {
    decoded = fromBase64Url(segmentBase64);
  } catch {
    throw new TokenVerificationError(`Malformed bearer token (${segmentName}).`);
  }

  try {
    return JSON.parse(decoded);
  } catch {
    throw new TokenVerificationError(`Malformed bearer token (${segmentName}).`);
  }
};

const parseJwt = (token) => {
  const segments = String(token || '').split('.');
  if (segments.length !== 3) {
    throw new TokenVerificationError('Malformed bearer token.');
  }

  const [headerBase64, payloadBase64, signatureBase64] = segments;
  return {
    header: parseJwtJsonSegment(headerBase64, 'header'),
    payload: parseJwtJsonSegment(payloadBase64, 'payload'),
    signingInput: `${headerBase64}.${payloadBase64}`,
    signature: fromBase64UrlBuffer(signatureBase64),
  };
};

const parseAudiences = (audClaim) => {
  if (typeof audClaim === 'string' && audClaim.trim()) {
    return [audClaim.trim()];
  }

  if (Array.isArray(audClaim)) {
    return audClaim.map((value) => (typeof value === 'string' ? value.trim() : '')).filter(Boolean);
  }

  return [];
};

const numericClaim = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return NaN;
};

const verifyTokenExpiryWindow = (claims) => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const exp = numericClaim(claims.exp);
  if (!Number.isFinite(exp)) {
    throw new TokenVerificationError('Token missing valid exp claim.');
  }

  if (exp <= nowSeconds) {
    throw new TokenVerificationError('Token is expired.');
  }

  if (claims.nbf !== undefined) {
    const nbf = numericClaim(claims.nbf);
    if (!Number.isFinite(nbf)) {
      throw new TokenVerificationError('Token has invalid nbf claim.');
    }

    if (nbf > nowSeconds) {
      throw new TokenVerificationError('Token is not active yet.');
    }
  }
};

const verifyTokenAudience = (claims) => {
  const receivedAudiences = parseAudiences(claims.aud);
  if (!receivedAudiences.length) {
    logAuthWarning('Audience mismatch (missing aud claim).', {
      expectedAudiences: KEYCLOAK_AUDIENCES,
      receivedAudiences,
    });
    throw new TokenVerificationError('Token audience mismatch.', {
      expectedAudiences: KEYCLOAK_AUDIENCES,
      receivedAudiences,
    });
  }

  const matchesExpectedAudience = KEYCLOAK_AUDIENCES.some((expected) => receivedAudiences.includes(expected));
  if (!matchesExpectedAudience) {
    logAuthWarning('Audience mismatch.', {
      expectedAudiences: KEYCLOAK_AUDIENCES,
      receivedAudiences,
    });
    throw new TokenVerificationError('Token audience mismatch.', {
      expectedAudiences: KEYCLOAK_AUDIENCES,
      receivedAudiences,
    });
  }
};

const verifyTokenSignature = (algorithm, keyObject, signingInput, signature) => {
  const payloadBuffer = Buffer.from(signingInput, 'utf8');
  if (algorithm === 'RS256') {
    return verifySignature('RSA-SHA256', payloadBuffer, keyObject, signature);
  }
  if (algorithm === 'RS384') {
    return verifySignature('RSA-SHA384', payloadBuffer, keyObject, signature);
  }
  if (algorithm === 'RS512') {
    return verifySignature('RSA-SHA512', payloadBuffer, keyObject, signature);
  }
  if (algorithm === 'PS256') {
    return verifySignature(
      'RSA-SHA256',
      payloadBuffer,
      { key: keyObject, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
      signature,
    );
  }
  if (algorithm === 'PS384') {
    return verifySignature(
      'RSA-SHA384',
      payloadBuffer,
      { key: keyObject, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 },
      signature,
    );
  }
  if (algorithm === 'PS512') {
    return verifySignature(
      'RSA-SHA512',
      payloadBuffer,
      { key: keyObject, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 64 },
      signature,
    );
  }

  throw new TokenVerificationError(`Unsupported JWT algorithm: ${algorithm}.`);
};

const fetchKeycloakJwks = async () => {
  const response = await fetch(KEYCLOAK_JWKS_URL, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`JWKS endpoint returned ${response.status}.`);
  }

  const payload = await response.json();
  if (!payload || !Array.isArray(payload.keys)) {
    throw new Error('JWKS response missing keys array.');
  }

  return payload.keys
    .filter((jwk) => jwk && typeof jwk.kid === 'string' && jwk.kid.trim())
    .map((jwk) => ({ ...jwk, kid: jwk.kid.trim() }));
};

const refreshKeycloakJwks = async (reason) => {
  if (keycloakJwksCache.refreshPromise) {
    return keycloakJwksCache.refreshPromise;
  }

  keycloakJwksCache.refreshPromise = (async () => {
    try {
      const keys = await fetchKeycloakJwks();
      const nextMap = new Map();
      for (const key of keys) {
        nextMap.set(key.kid, key);
      }

      keycloakJwksCache.keysByKid = nextMap;
      keycloakJwksCache.keyObjectsByKid = new Map();
      keycloakJwksCache.expiresAtMs = Date.now() + KEYCLOAK_JWKS_CACHE_MAX_AGE_MS;
      return nextMap;
    } catch (error) {
      logAuthWarning('JWKS fetch failed.', {
        reason,
        message: error instanceof Error ? error.message : 'Unknown JWKS fetch error.',
      });
      if (!keycloakJwksCache.keysByKid.size) {
        throw new TokenVerificationError('Unable to verify token signature (JWKS unavailable).');
      }

      return keycloakJwksCache.keysByKid;
    } finally {
      keycloakJwksCache.refreshPromise = null;
    }
  })();

  return keycloakJwksCache.refreshPromise;
};

const resolveJwkForKid = async (kid) => {
  if (!keycloakJwksCache.keysByKid.size || Date.now() >= keycloakJwksCache.expiresAtMs) {
    await refreshKeycloakJwks('cache-expired');
  }

  let jwk = keycloakJwksCache.keysByKid.get(kid);
  if (jwk) {
    return jwk;
  }

  const refreshPromise = refreshKeycloakJwks(`kid-miss:${kid}`);
  await refreshPromise;
  jwk = keycloakJwksCache.keysByKid.get(kid);
  if (jwk) {
    return jwk;
  }

  throw new TokenVerificationError('Token key id not found in JWKS.', { kid });
};

const keyObjectForKid = (kid, jwk) => {
  const cached = keycloakJwksCache.keyObjectsByKid.get(kid);
  if (cached) {
    return cached;
  }

  const keyObject = createPublicKey({
    key: jwk,
    format: 'jwk',
  });
  keycloakJwksCache.keyObjectsByKid.set(kid, keyObject);
  return keyObject;
};

const verifyAccessTokenLocally = async (token) => {
  const parsed = parseJwt(token);
  const algorithm = typeof parsed.header?.alg === 'string' ? parsed.header.alg.trim() : '';
  const kid = typeof parsed.header?.kid === 'string' ? parsed.header.kid.trim() : '';

  if (!algorithm || !supportedJwtAlgs.has(algorithm)) {
    throw new TokenVerificationError('Unsupported or missing JWT algorithm.');
  }

  if (!kid) {
    throw new TokenVerificationError('Missing JWT key id (kid).');
  }

  const jwk = await resolveJwkForKid(kid);
  let signatureValid = false;
  try {
    signatureValid = verifyTokenSignature(algorithm, keyObjectForKid(kid, jwk), parsed.signingInput, parsed.signature);
  } catch (error) {
    throw new TokenVerificationError('Token signature verification failed.', {
      algorithm,
      kid,
      message: error instanceof Error ? error.message : 'Unknown signature verification error.',
    });
  }

  if (!signatureValid) {
    throw new TokenVerificationError('Token signature verification failed.', { algorithm, kid });
  }

  const receivedIssuer = typeof parsed.payload?.iss === 'string' ? parsed.payload.iss.replace(/\/+$/, '') : '';
  if (!receivedIssuer || receivedIssuer !== KEYCLOAK_ISSUER_NORMALIZED) {
    logAuthWarning('Issuer mismatch.', {
      expectedIssuer: KEYCLOAK_ISSUER_NORMALIZED,
      receivedIssuer: receivedIssuer || null,
    });
    throw new TokenVerificationError('Token issuer mismatch.', {
      expectedIssuer: KEYCLOAK_ISSUER_NORMALIZED,
      receivedIssuer: receivedIssuer || null,
    });
  }

  verifyTokenExpiryWindow(parsed.payload);
  verifyTokenAudience(parsed.payload);

  return {
    sub: typeof parsed.payload?.sub === 'string' ? parsed.payload.sub : '',
    email: typeof parsed.payload?.email === 'string' ? parsed.payload.email : '',
    name: typeof parsed.payload?.name === 'string' ? parsed.payload.name : '',
    preferred_username:
      typeof parsed.payload?.preferred_username === 'string' ? parsed.payload.preferred_username : '',
    given_name: typeof parsed.payload?.given_name === 'string' ? parsed.payload.given_name : '',
    family_name: typeof parsed.payload?.family_name === 'string' ? parsed.payload.family_name : '',
  };
};

const getOrCreateUser = async (request) => {
  const ownerConfigError = ensureOwnerConfigured();
  if (ownerConfigError) {
    return ownerConfigError;
  }

  expirePendingInvites();

  const token = getBearerToken(request.headers.authorization);
  if (!token) {
    return { status: 401, error: 'Missing bearer token.' };
  }

  let userInfo;
  try {
    userInfo = await verifyAccessTokenLocally(token);
  } catch (error) {
    logAuthWarning('Token verification failure.', {
      message: error instanceof Error ? error.message : 'Unknown token verification failure.',
      ...(error instanceof TokenVerificationError && error.details ? { details: error.details } : {}),
    });
    return {
      status: 401,
      error: 'Invalid or expired bearer token.',
    };
  }

  const email = normalizeEmail(userInfo.email);
  if (!email) {
    return { status: 403, error: 'Invite-only policy requires an email-bearing identity.' };
  }

  const firstName = normalizeText(userInfo.given_name);
  const lastName = normalizeText(userInfo.family_name);
  if (!firstName || !lastName) {
    return { status: 403, error: 'Profile incomplete: first and last name required.' };
  }

  const isOwner = email === HUB_OWNER_EMAIL;

  const existingUser = getUserByEmailStmt.get(email);
  const userName =
    normalizeText(userInfo.name) ||
    `${firstName} ${lastName}`.trim() ||
    (typeof userInfo.preferred_username === 'string' && userInfo.preferred_username.trim()) ||
    email;

  if (!existingUser) {
    if (!isOwner) {
      const inviteCount = activeInvitesByEmailCountStmt.get(email).count;
      if (!inviteCount) {
        return { status: 403, error: 'Access denied: invite required.' };
      }
    }

    const createdAt = nowIso();
    const userId = `usr_${randomUUID()}`;
    createUserStmt.run(
      userId,
      typeof userInfo.sub === 'string' ? userInfo.sub : '',
      email,
      userName,
      firstName,
      lastName,
      isOwner ? 'owner' : 'collaborator',
      createdAt,
      createdAt,
    );
  }

  demoteNonCanonicalOwnersStmt.run(nowIso(), HUB_OWNER_EMAIL);

  const user = getUserByEmailStmt.get(email);
  const nextRole = isOwner ? 'owner' : 'collaborator';

  updateUserStmt.run(
    typeof userInfo.sub === 'string' ? userInfo.sub : user.keycloak_sub,
    userName,
    firstName,
    lastName,
    nextRole,
    nowIso(),
    user.id,
  );

  const refreshedUser = getUserByEmailStmt.get(email);

  if (refreshedUser.hub_role === 'owner') {
    ensureOwnerMemberships(refreshedUser.id);
  } else {
    applyPendingInvites(refreshedUser.id, email);
    const membershipCount = countMembershipsStmt.get(refreshedUser.id).count;
    if (!membershipCount) {
      return { status: 403, error: 'Access denied: invite required.' };
    }
  }

  const sessionSummary = buildSessionSummary(refreshedUser);

  return {
    status: 200,
    user: refreshedUser,
    sessionSummary,
  };
};

const toProjectRecord = (row) => ({
  id: row.id,
  name: row.name,
  summary: row.summary,
  status: row.status,
  ownerUserId: row.owner_user_id || null,
  openProjectProjectId: row.openproject_project_id,
  nextcloudFolder: row.nextcloud_folder,
  membershipRole: row.membership_role || null,
  createdAt: row.created_at || null,
  updatedAt: row.updated_at || null,
});

const toProjectMemberRecord = (row) => ({
  userId: row.user_id,
  projectId: row.project_id,
  membershipRole: row.membership_role,
  email: row.email,
  name: row.name,
  firstName: row.first_name,
  lastName: row.last_name,
  joinedAt: row.created_at,
});

const toTaskRecord = (row) => ({
  id: row.id,
  projectId: row.project_id || null,
  title: row.title,
  description: row.description || null,
  status: row.status,
  category: row.category || null,
  startsAt: row.starts_at || null,
  dueAt: row.due_at || null,
  createdByUserId: row.created_by_user_id,
  updatedByUserId: row.updated_by_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at || null,
  assigneeUserId: row.assignee_user_id || null,
  assignedByUserId: row.assigned_by_user_id || null,
  assignedAt: row.assigned_at || null,
});

const toTaskTimeEntryRecord = (row) => ({
  id: row.id,
  taskId: row.task_id,
  userId: row.user_id,
  startedAt: row.started_at,
  endedAt: row.ended_at || null,
  durationSeconds: Number.isInteger(row.duration_seconds) ? row.duration_seconds : null,
  note: row.note || null,
});

const parseJsonOrNull = (value) => {
  if (!value || typeof value !== 'string') {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const toCalendarEventRecord = (row) => ({
  id: row.id,
  projectId: row.project_id || null,
  title: row.title,
  description: row.description || null,
  startsAt: row.starts_at,
  endsAt: row.ends_at || null,
  allDay: row.all_day === 1,
  location: row.location || null,
  timezone: row.timezone || HUB_DEFAULT_TIMEZONE,
  attendees: parseJsonOrNull(row.attendees_json),
  alerts: parseJsonOrNull(row.alerts_json),
  source: row.source || 'manual',
  sourceText: row.source_text || null,
  createdByUserId: row.created_by_user_id,
  updatedByUserId: row.updated_by_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toCalendarSeriesRecord = (row) => ({
  id: row.id,
  projectId: row.project_id || null,
  title: row.title,
  description: row.description || null,
  location: row.location || null,
  timezone: row.timezone || HUB_DEFAULT_TIMEZONE,
  dtstartLocal: row.dtstart_local,
  durationMinutes: Number(row.duration_minutes) || 0,
  allDay: row.all_day === 1,
  rrule: row.rrule,
  source: row.source || 'manual',
  sourceText: row.source_text || null,
  attendees: parseJsonOrNull(row.attendees_json),
  alerts: parseJsonOrNull(row.alerts_json),
  createdByUserId: row.created_by_user_id,
  updatedByUserId: row.updated_by_user_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toCalendarSeriesExceptionRecord = (row) => ({
  id: row.id,
  seriesId: row.series_id,
  exceptionDtstartLocal: row.exception_dtstart_local,
  kind: row.kind,
  overrideTitle: row.override_title || null,
  overrideDescription: row.override_description || null,
  overrideLocation: row.override_location || null,
  overrideStartsAt: row.override_starts_at || null,
  overrideEndsAt: row.override_ends_at || null,
});

const toCalendarOccurrenceRecord = (input) => ({
  occurrenceId: input.occurrenceId,
  seriesId: input.seriesId || null,
  eventId: input.eventId || null,
  title: input.title,
  startsAt: input.startsAt,
  endsAt: input.endsAt || null,
  allDay: Boolean(input.allDay),
  location: input.location || null,
  description: input.description || null,
  source: input.source,
  timezone: input.timezone || HUB_DEFAULT_TIMEZONE,
  attendees: input.attendees || null,
  alerts: input.alerts || null,
  isException: Boolean(input.isException),
});

const defaultDeepLink = (projectId, entityType, entityId) => {
  if (entityType === 'task') {
    return {
      path: projectId ? `/projects/${projectId}?tab=tasks&taskId=${entityId}` : `/hub/tasks?taskId=${entityId}`,
    };
  }

  if (entityType === 'note') {
    return {
      path: projectId ? `/projects/${projectId}?tab=notes&noteId=${entityId}` : '/hub',
    };
  }

  if (entityType === 'file') {
    return {
      path: projectId ? `/projects/${projectId}?tab=files&path=${encodeURIComponent(entityId)}` : '/hub',
    };
  }

  if (entityType === 'event') {
    return {
      path: projectId ? `/projects/${projectId}?tab=calendar&eventId=${entityId}` : `/hub/calendar?eventId=${entityId}`,
    };
  }

  if (entityType === 'series') {
    return {
      path: projectId ? `/projects/${projectId}?tab=calendar&seriesId=${entityId}` : `/hub/calendar?seriesId=${entityId}`,
    };
  }

  return {
    path: projectId ? `/projects/${projectId}` : '/hub',
  };
};

const parseJsonObject = (value, fallback = {}) => {
  if (!value || typeof value !== 'string') {
    return fallback;
  }

  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore parse errors and fall through.
  }

  return fallback;
};

const encodeTimelineCursor = (row) => toBase64Url(JSON.stringify({ createdAt: row.created_at, id: row.id }));

const parseTimelineCursor = (cursorRaw) => {
  const cursor = normalizeText(cursorRaw);
  if (!cursor) {
    return null;
  }

  try {
    const parsed = JSON.parse(fromBase64Url(cursor));
    if (isIsoTimestamp(parsed?.createdAt) && normalizeText(parsed?.id)) {
      return {
        createdAt: parsed.createdAt,
        id: normalizeText(parsed.id),
      };
    }
  } catch {
    return null;
  }

  return null;
};

const toTimelineRecord = (row) => {
  const payload = parseJsonObject(row.payload_json, {});
  return {
    id: row.id,
    projectId: row.project_id || null,
    actor: {
      userId: row.actor_user_id,
      name: row.actor_name,
      email: row.actor_email,
    },
    type: row.type,
    entityType: row.entity_type,
    entityId: row.entity_id,
    summary: row.summary,
    payload,
    link: payload.link && typeof payload.link === 'object'
      ? payload.link
      : defaultDeepLink(row.project_id || null, row.entity_type, row.entity_id),
    createdAt: row.created_at,
    cursor: encodeTimelineCursor(row),
  };
};

const toNotificationRecord = (row) => ({
  id: row.id,
  userId: row.user_id,
  projectId: row.project_id || null,
  type: row.type,
  title: row.title,
  body: row.body || null,
  link: parseJsonObject(row.link_json, {}),
  createdAt: row.created_at,
  readAt: row.read_at || null,
});

const nextcloudAuthHeader = () => {
  const raw = `${NEXTCLOUD_USER}:${NEXTCLOUD_APP_PASSWORD}`;
  return `Basic ${Buffer.from(raw).toString('base64')}`;
};

const decodeXmlEntities = (value) =>
  String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

const sanitizePathSegments = (value) => {
  if (typeof value !== 'string') {
    return [];
  }

  const segments = value
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);

  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      return null;
    }
  }

  return segments;
};

const normalizeAbsoluteSafePath = (value) => {
  const segments = sanitizePathSegments(typeof value === 'string' ? value : '');
  if (!segments) {
    return null;
  }

  return segments.length ? `/${segments.join('/')}` : '/';
};

const normalizeRelativeSafePath = (value) => {
  if (value === undefined || value === null || value === '') {
    return '';
  }

  const segments = sanitizePathSegments(String(value));
  if (!segments) {
    return null;
  }

  return segments.join('/');
};

const joinAbsolutePath = (absoluteBasePath, relativePath = '') => {
  const base = normalizeAbsoluteSafePath(absoluteBasePath);
  if (!base) {
    return null;
  }

  const relative = normalizeRelativeSafePath(relativePath);
  if (relative === null) {
    return null;
  }

  if (!relative) {
    return base;
  }

  const baseSegments = base === '/' ? [] : base.slice(1).split('/');
  return `/${[...baseSegments, ...relative.split('/')].join('/')}`;
};

const relativePathFromBase = (absoluteBasePath, absolutePath) => {
  const base = normalizeAbsoluteSafePath(absoluteBasePath);
  const target = normalizeAbsoluteSafePath(absolutePath);
  if (!base || !target) {
    return null;
  }

  if (base === '/') {
    return target.slice(1);
  }

  if (target === base) {
    return '';
  }

  if (!target.startsWith(`${base}/`)) {
    return null;
  }

  return target.slice(base.length + 1);
};

const fileNameFromRelativePath = (relativePath) => {
  const normalized = normalizeRelativeSafePath(relativePath);
  if (normalized === null) {
    return '';
  }

  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
};

const invalidPathResult = () => ({ status: 400, error: 'invalid_path' });

const normalizeNextcloudRelativeInputPath = (value, { requireNonEmpty = false } = {}) => {
  if (value === undefined || value === null || value === '') {
    return requireNonEmpty ? null : '';
  }

  const raw = String(value).trim();
  if (!raw) {
    return requireNonEmpty ? null : '';
  }

  if (raw.includes('\\')) {
    return null;
  }

  const normalized = normalizeRelativeSafePath(raw);
  if (normalized === null) {
    return null;
  }

  if (requireNonEmpty && !normalized) {
    return null;
  }

  return normalized;
};

const resolveNextcloudDavTargetPath = (nextcloudFolder, relativePathRaw, { requireNonEmpty = false } = {}) => {
  const relativePath = normalizeNextcloudRelativeInputPath(relativePathRaw, { requireNonEmpty });
  if (relativePath === null) {
    return invalidPathResult();
  }

  const absolutePath = joinAbsolutePath(nextcloudFolder, relativePath);
  if (!absolutePath) {
    return invalidPathResult();
  }

  if (relativePathFromBase(nextcloudFolder, absolutePath) === null) {
    return invalidPathResult();
  }

  return {
    status: 200,
    relativePath,
    absolutePath,
  };
};

const resolveHubProjectForUser = (user, projectId) => {
  const project = projectExistsStmt.get(projectId);
  if (!project) {
    return { status: 404, error: 'Project not found.' };
  }

  if (user.hub_role !== 'owner' && !getMembershipRoleForProject(user.id, projectId)) {
    return { status: 403, error: 'Forbidden: project membership required.' };
  }

  return { status: 200, project };
};

const nextcloudDavBaseUrl = () => `${NEXTCLOUD_BASE_URL.replace(/\/$/, '')}/remote.php/dav/files/${encodeURIComponent(NEXTCLOUD_USER)}`;

const nextcloudDavRootPath = () => `/remote.php/dav/files/${encodeURIComponent(NEXTCLOUD_USER)}`;

const toNextcloudDavUrl = (absolutePath) => {
  const normalized = normalizeAbsoluteSafePath(absolutePath);
  if (!normalized) {
    return null;
  }

  const base = nextcloudDavBaseUrl();
  const encodedPath = normalized
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  return encodedPath ? `${base}/${encodedPath}` : `${base}/`;
};

const nextcloudDavRequest = async (absolutePath, { method = 'GET', headers = {}, body } = {}) => {
  if (!NEXTCLOUD_BASE_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_PASSWORD) {
    throw new Error('Missing NEXTCLOUD_BASE_URL, NEXTCLOUD_USER, or NEXTCLOUD_APP_PASSWORD.');
  }

  const url = toNextcloudDavUrl(absolutePath);
  if (!url) {
    throw new Error('Invalid Nextcloud path.');
  }

  return fetch(url, {
    method,
    headers: {
      Authorization: nextcloudAuthHeader(),
      ...headers,
    },
    body,
  });
};

const mapNextcloudRequestError = (error, fallback = 'Nextcloud request failed.') => {
  if (error instanceof Error) {
    if (error.message.includes('Missing NEXTCLOUD_BASE_URL')) {
      return {
        status: 503,
        error: 'Missing NEXTCLOUD_BASE_URL, NEXTCLOUD_USER, or NEXTCLOUD_APP_PASSWORD.',
      };
    }

    return { status: 502, error: error.message || fallback };
  }

  return { status: 502, error: fallback };
};

const extractXmlTagContent = (source, tagName) => {
  const match = String(source || '').match(
    new RegExp(
      `<(?:[a-z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${tagName}>`,
      'i',
    ),
  );
  return match ? match[1] : '';
};

const extractXmlTagText = (source, tagName) => decodeXmlEntities(extractXmlTagContent(source, tagName)).trim();

const toDecodedAbsolutePathname = (pathname) => {
  const segments = String(pathname || '')
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  const normalized = normalizeAbsoluteSafePath(`/${segments.join('/')}`);
  return normalized || '/';
};

const parseNextcloudDavPathFromHref = (href) => {
  const target = normalizeText(href);
  if (!target) {
    return null;
  }

  let pathname;
  try {
    pathname = new URL(target, `${NEXTCLOUD_BASE_URL.replace(/\/$/, '')}/`).pathname;
  } catch {
    return null;
  }

  const rootPath = nextcloudDavRootPath();
  if (!pathname.startsWith(rootPath)) {
    return null;
  }

  const suffix = pathname.slice(rootPath.length) || '/';
  return toDecodedAbsolutePathname(suffix);
};

const parseNextcloudPropfindItems = (xmlPayload) => {
  const responses = [];
  const responseMatches = String(xmlPayload || '').matchAll(
    /<(?:[a-z0-9_-]+:)?response\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?response>/gi,
  );

  for (const match of responseMatches) {
    const responseXml = match[0];
    const href = extractXmlTagText(responseXml, 'href');
    if (!href) {
      continue;
    }

    const propstatMatches = responseXml.matchAll(
      /<(?:[a-z0-9_-]+:)?propstat\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?propstat>/gi,
    );
    let propBlock = '';
    for (const propstatMatch of propstatMatches) {
      const propstatXml = propstatMatch[0];
      const statusLine = extractXmlTagText(propstatXml, 'status');
      if (/ 200 /i.test(statusLine)) {
        propBlock = extractXmlTagContent(propstatXml, 'prop');
        break;
      }
    }

    if (!propBlock) {
      propBlock = extractXmlTagContent(responseXml, 'prop');
    }

    const isDir = /<(?:[a-z0-9_-]+:)?collection(?:\s|\/|>)/i.test(propBlock);
    const sizeRaw = extractXmlTagText(propBlock, 'getcontentlength');
    const modifiedRaw = extractXmlTagText(propBlock, 'getlastmodified');
    const size = Number(sizeRaw);
    const modifiedAt = Date.parse(modifiedRaw);

    responses.push({
      href,
      path: parseNextcloudDavPathFromHref(href),
      isDir,
      size: Number.isFinite(size) ? size : null,
      mtime: Number.isNaN(modifiedAt) ? null : new Date(modifiedAt).toISOString(),
    });
  }

  return responses;
};

const openProjectApiRoot = () => `${OPENPROJECT_BASE_URL.replace(/\/$/, '')}/api/v3`;

const openProjectAuthHeaders = ({ jsonBody = false } = {}) => ({
  ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
  Authorization: `Bearer ${OPENPROJECT_TOKEN}`,
});

const openProjectAbsoluteUrl = (href) => {
  const target = normalizeText(href);
  if (!target) {
    return null;
  }

  if (/^https?:\/\//i.test(target)) {
    return target;
  }

  const base = OPENPROJECT_BASE_URL.replace(/\/$/, '');
  if (!base) {
    return target;
  }

  return `${base}${target.startsWith('/') ? '' : '/'}${target}`;
};

const openProjectErrorMessage = (payload) => {
  if (!payload || typeof payload !== 'object') {
    return '';
  }

  const topLevel = normalizeText(payload.message) || normalizeText(payload.errorIdentifier);
  if (topLevel) {
    return topLevel;
  }

  const embeddedErrors = Array.isArray(payload?._embedded?.errors) ? payload._embedded.errors : [];
  for (const entry of embeddedErrors) {
    const message = normalizeText(entry?.message);
    if (message) {
      return message;
    }
  }

  return '';
};

const openProjectRequest = async (path, { method = 'GET', query, body } = {}) => {
  if (!OPENPROJECT_BASE_URL || !OPENPROJECT_TOKEN) {
    throw new Error('Missing OPENPROJECT_BASE_URL or OPENPROJECT_TOKEN.');
  }

  const normalizedPath = normalizeText(path).replace(/^\/+/, '');
  const url = /^https?:\/\//i.test(normalizedPath)
    ? new URL(normalizedPath)
    : new URL(`${openProjectApiRoot()}/${normalizedPath}`);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') {
        continue;
      }
      url.searchParams.set(key, String(value));
    }
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), OPENPROJECT_TIMEOUT_MS);

  try {
    return await fetch(url, {
      method,
      headers: openProjectAuthHeaders({ jsonBody: body !== undefined }),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

const mapOpenProjectRequestError = (error, fallback = 'OpenProject request failed.') => {
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return { status: 504, error: `OpenProject request timed out after ${String(OPENPROJECT_TIMEOUT_MS)}ms.` };
    }

    if (error.message.includes('Missing OPENPROJECT_BASE_URL') || error.message.includes('OPENPROJECT_TOKEN')) {
      return { status: 503, error: 'Missing OPENPROJECT_BASE_URL or OPENPROJECT_TOKEN.' };
    }

    return { status: 502, error: error.message || fallback };
  }

  return { status: 502, error: fallback };
};

const compactOpenProjectDescription = (descriptionRaw) => {
  const description = normalizeText(descriptionRaw);
  if (!description) {
    return null;
  }

  return description.slice(0, 1200);
};

const toOpenProjectWorkPackageRecord = (payload) => {
  const id = payload?.id === undefined || payload?.id === null ? '' : String(payload.id);
  const subject = normalizeText(payload?.subject) || '(untitled)';
  const description = compactOpenProjectDescription(
    normalizeText(payload?.description?.raw) || normalizeText(payload?.description),
  );
  const status =
    normalizeText(payload?._embedded?.status?.name) ||
    normalizeText(payload?._links?.status?.title) ||
    normalizeText(payload?.status) ||
    'unknown';
  const assignee =
    normalizeText(payload?._embedded?.assignee?.name) ||
    normalizeText(payload?._links?.assignee?.title) ||
    '';
  const url =
    openProjectAbsoluteUrl(payload?._links?.show?.href) ||
    openProjectAbsoluteUrl(payload?._links?.self?.href) ||
    openProjectAbsoluteUrl(id ? `/work_packages/${encodeURIComponent(id)}` : '');

  const record = {
    id,
    subject,
    status,
    updatedAt: isIsoTimestamp(payload?.updatedAt) ? payload.updatedAt : null,
    url: url || null,
  };

  if (description) {
    record.description = description;
  }

  if (assignee) {
    record.assignee = assignee;
  }

  return record;
};

const toOpenProjectCreatedWorkPackageRecord = (payload) => {
  const normalized = toOpenProjectWorkPackageRecord(payload);
  return {
    id: normalized.id,
    subject: normalized.subject,
    status: normalized.status,
    url: normalized.url,
  };
};

const parseOpenProjectProjectIdFromHref = (href) => {
  const target = normalizeText(href);
  if (!target) {
    return '';
  }

  const match = target.match(/\/projects\/([^/?#]+)/i);
  if (!match) {
    return '';
  }

  return decodeURIComponent(match[1] || '').trim();
};

const resolveHubProjectOpenProjectMapping = (user, projectId) => {
  const projectAccess = resolveHubProjectForUser(user, projectId);
  if (projectAccess.status !== 200) {
    return projectAccess;
  }

  const { project } = projectAccess;
  const openProjectProjectId = normalizeText(project.openproject_project_id);
  if (!openProjectProjectId) {
    return {
      status: 409,
      error: 'Project is not mapped to OpenProject (missing openproject_project_id).',
    };
  }

  return { status: 200, openProjectProjectId };
};

const listProjectOpenProjectWorkPackages = async (user, projectId) => {
  const mapping = resolveHubProjectOpenProjectMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const filter = JSON.stringify([
    {
      project: {
        operator: '=',
        values: [mapping.openProjectProjectId],
      },
    },
  ]);

  try {
    let response = await openProjectRequest('/work_packages', {
      method: 'GET',
      query: {
        filters: filter,
        pageSize: 100,
      },
    });

    // Fallback for OpenProject variants that reject filters in favor of project-scoped collections.
    if (!response.ok && response.status === 400) {
      response = await openProjectRequest(`/projects/${encodeURIComponent(mapping.openProjectProjectId)}/work_packages`, {
        method: 'GET',
        query: { pageSize: 100 },
      });
    }

    if (!response.ok) {
      const upstreamPayload = await response.json().catch(() => ({}));
      const detail = openProjectErrorMessage(upstreamPayload);
      return {
        status: 502,
        error: detail
          ? `OpenProject work package list failed (${response.status}): ${detail}`
          : `OpenProject work package list failed (${response.status}).`,
      };
    }

    const payload = await response.json().catch(() => ({}));
    const elements = Array.isArray(payload?._embedded?.elements) ? payload._embedded.elements : [];
    return {
      status: 200,
      workPackages: elements.map(toOpenProjectWorkPackageRecord),
    };
  } catch (error) {
    return mapOpenProjectRequestError(error, 'Unable to list OpenProject work packages.');
  }
};

const createProjectOpenProjectWorkPackage = async (user, projectId, payload) => {
  const mapping = resolveHubProjectOpenProjectMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const subject = normalizeText(payload?.subject);
  const description = normalizeText(payload?.description);
  if (!subject) {
    return { status: 400, error: 'subject is required.' };
  }

  try {
    const response = await openProjectRequest(
      `/projects/${encodeURIComponent(mapping.openProjectProjectId)}/work_packages`,
      {
        method: 'POST',
        body: {
          subject,
          ...(description ? { description: { raw: description.slice(0, 4000) } } : {}),
        },
      },
    );

    if (!response.ok) {
      const upstreamPayload = await response.json().catch(() => ({}));
      const detail = openProjectErrorMessage(upstreamPayload);
      const status = response.status === 400 || response.status === 422 ? 400 : 502;

      return {
        status,
        error: detail
          ? `OpenProject work package create failed (${response.status}): ${detail}`
          : `OpenProject work package create failed (${response.status}).`,
      };
    }

    const createdPayload = await response.json().catch(() => ({}));
    return {
      status: 200,
      workPackage: toOpenProjectCreatedWorkPackageRecord(createdPayload),
    };
  } catch (error) {
    return mapOpenProjectRequestError(error, 'Unable to create OpenProject work package.');
  }
};

const deleteProjectOpenProjectWorkPackage = async (user, projectId, workPackageIdRaw) => {
  const mapping = resolveHubProjectOpenProjectMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const workPackageId = normalizeText(workPackageIdRaw);
  if (!workPackageId || !/^[0-9]+$/.test(workPackageId)) {
    return { status: 400, error: 'workPackageId must be a numeric id.' };
  }

  try {
    const getResponse = await openProjectRequest(`/work_packages/${encodeURIComponent(workPackageId)}`, {
      method: 'GET',
    });

    if (!getResponse.ok) {
      if (getResponse.status === 404) {
        return { status: 404, error: 'Work package not found.' };
      }

      const upstreamPayload = await getResponse.json().catch(() => ({}));
      const detail = openProjectErrorMessage(upstreamPayload);
      return {
        status: 502,
        error: detail
          ? `OpenProject work package fetch failed (${getResponse.status}): ${detail}`
          : `OpenProject work package fetch failed (${getResponse.status}).`,
      };
    }

    const existingPayload = await getResponse.json().catch(() => ({}));
    const linkedProjectId =
      normalizeText(existingPayload?._embedded?.project?.id ? String(existingPayload._embedded.project.id) : '') ||
      parseOpenProjectProjectIdFromHref(existingPayload?._links?.project?.href);
    if (linkedProjectId && linkedProjectId !== mapping.openProjectProjectId) {
      return { status: 404, error: 'Work package not found for this project.' };
    }

    const deleteResponse = await openProjectRequest(`/work_packages/${encodeURIComponent(workPackageId)}`, {
      method: 'DELETE',
    });

    if (![200, 202, 204].includes(deleteResponse.status)) {
      if (deleteResponse.status === 404) {
        return { status: 404, error: 'Work package not found.' };
      }

      const upstreamPayload = await deleteResponse.json().catch(() => ({}));
      const detail = openProjectErrorMessage(upstreamPayload);
      return {
        status: 502,
        error: detail
          ? `OpenProject work package delete failed (${deleteResponse.status}): ${detail}`
          : `OpenProject work package delete failed (${deleteResponse.status}).`,
      };
    }

    return {
      status: 200,
      deleted: true,
      id: workPackageId,
    };
  } catch (error) {
    return mapOpenProjectRequestError(error, 'Unable to delete OpenProject work package.');
  }
};

const resolveHubProjectNextcloudMapping = (user, projectId) => {
  if (FILES_PROVIDER !== 'nextcloud') {
    return { status: 503, error: `Unsupported FILES_PROVIDER=${FILES_PROVIDER}.` };
  }

  const projectAccess = resolveHubProjectForUser(user, projectId);
  if (projectAccess.status !== 200) {
    return projectAccess;
  }

  const { project } = projectAccess;
  const nextcloudFolder = normalizeAbsoluteSafePath(project.nextcloud_folder || '');
  if (!nextcloudFolder || nextcloudFolder === '/') {
    return {
      status: 409,
      error: 'Project is not mapped to Nextcloud (missing nextcloud_folder).',
    };
  }

  return { status: 200, nextcloudFolder };
};

const readHubProjectIntegrationsStatus = (user, projectId) => {
  const projectAccess = resolveHubProjectForUser(user, projectId);
  if (projectAccess.status !== 200) {
    return projectAccess;
  }

  const { project } = projectAccess;
  const openProjectId = normalizeText(project.openproject_project_id);
  const nextcloudFolder = normalizeAbsoluteSafePath(project.nextcloud_folder || '');

  return {
    status: 200,
    payload: {
      openproject: {
        id: openProjectId || null,
        ok: Boolean(openProjectId),
      },
      nextcloud: {
        folder: nextcloudFolder && nextcloudFolder !== '/' ? nextcloudFolder : null,
        ok: Boolean(nextcloudFolder && nextcloudFolder !== '/'),
      },
    },
  };
};

const nextcloudPropfindPayload =
  '<?xml version="1.0" encoding="UTF-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>';
const nextcloudTestFilePrefix = 'TEST-nextcloud-';

const listProjectNextcloudFiles = async (user, projectId, relativePathRaw) => {
  const mapping = resolveHubProjectNextcloudMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const target = resolveNextcloudDavTargetPath(mapping.nextcloudFolder, relativePathRaw || '');
  if (target.status !== 200) {
    return target;
  }

  const requestedAbsolutePath = target.absolutePath;

  try {
    const response = await nextcloudDavRequest(requestedAbsolutePath, {
      method: 'PROPFIND',
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: nextcloudPropfindPayload,
    });

    if (response.status === 404) {
      return { status: 404, error: 'Requested Nextcloud folder not found.' };
    }

    if (![200, 207].includes(response.status)) {
      return {
        status: 502,
        error: `Nextcloud file list failed (${response.status}).`,
      };
    }

    const payload = await response.text();
    const entries = parseNextcloudPropfindItems(payload);
    const files = [];

    for (const entry of entries) {
      if (!entry.path || entry.path === requestedAbsolutePath) {
        continue;
      }

      const relativePath = relativePathFromBase(mapping.nextcloudFolder, entry.path);
      if (relativePath === null || !relativePath) {
        continue;
      }

      const name = fileNameFromRelativePath(relativePath);
      if (!name) {
        continue;
      }

      const item = {
        name,
        path: relativePath,
        isDir: entry.isDir,
      };

      if (!entry.isDir && Number.isFinite(entry.size)) {
        item.size = entry.size;
      }

      if (entry.mtime) {
        item.mtime = entry.mtime;
      }

      files.push(item);
    }

    files.sort((left, right) => left.name.localeCompare(right.name));
    return { status: 200, files };
  } catch (error) {
    return mapNextcloudRequestError(error, 'Unable to list Nextcloud files.');
  }
};

const sanitizeUploadFilename = (filenameRaw) => {
  const filename = normalizeText(String(filenameRaw || '').split(/[/\\]/).pop() || '');
  if (!filename || filename === '.' || filename === '..') {
    return '';
  }

  if (filename.includes('\0')) {
    return '';
  }

  return filename;
};

const resolveUploadRelativePath = (pathRaw, filename) => {
  const raw = typeof pathRaw === 'string' ? pathRaw.trim() : '';
  if (!raw) {
    return filename;
  }

  const normalized = normalizeNextcloudRelativeInputPath(raw);
  if (normalized === null) {
    return null;
  }

  if (!normalized) {
    return filename;
  }

  if (raw.endsWith('/')) {
    return `${normalized}/${filename}`;
  }

  return normalized;
};

const uploadProjectNextcloudFile = async (user, projectId, request) => {
  const mapping = resolveHubProjectNextcloudMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  let form;
  try {
    form = await parseMultipartForm(request);
  } catch (error) {
    return {
      status: 400,
      error: error instanceof Error ? error.message : 'Invalid multipart payload.',
    };
  }

  if (!form.file) {
    return { status: 400, error: 'Multipart payload must include a file field named "file".' };
  }

  const filename = sanitizeUploadFilename(form.file.filename);
  if (!filename) {
    return { status: 400, error: 'Uploaded file requires a valid filename.' };
  }

  const relativePath = resolveUploadRelativePath(form.fields.path, filename);
  if (!relativePath) {
    return invalidPathResult();
  }

  const target = resolveNextcloudDavTargetPath(mapping.nextcloudFolder, relativePath, {
    requireNonEmpty: true,
  });
  if (target.status !== 200) {
    return target;
  }

  try {
    const uploadResponse = await nextcloudDavRequest(target.absolutePath, {
      method: 'PUT',
      headers: {
        'Content-Type': form.file.contentType || 'application/octet-stream',
      },
      body: form.file.data,
    });

    if (![200, 201, 204].includes(uploadResponse.status)) {
      if (uploadResponse.status === 409) {
        return { status: 409, error: 'Destination path does not exist in Nextcloud.' };
      }

      return {
        status: 502,
        error: `Nextcloud upload failed (${uploadResponse.status}).`,
      };
    }

    applyMutationSideEffects({
      activity: {
        projectId,
        actorUserId: user.id,
        type: 'file.uploaded',
        entityType: 'file',
        entityId: relativePath,
        summary: `${user.name || user.email} uploaded file "${filename}"`,
        payload: {
          path: relativePath,
          size: form.file.data.length,
          link: defaultDeepLink(projectId, 'file', relativePath),
        },
      },
      notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
        userId: recipientId,
        projectId,
        type: 'file.uploaded',
        title: `File uploaded: ${filename}`,
        body: `${user.name || user.email} uploaded a project file.`,
        link: {
          entityType: 'file',
          path: relativePath,
          projectId,
        },
      })),
    });

    return {
      status: 200,
      uploaded: {
        ok: true,
        path: relativePath,
        size: form.file.data.length,
      },
    };
  } catch (error) {
    const mapped = mapNextcloudRequestError(error, 'Unable to upload file to Nextcloud.');
    return { status: mapped.status, error: mapped.error };
  }
};

const downloadProjectNextcloudFile = async (user, projectId, relativePathRaw) => {
  const mapping = resolveHubProjectNextcloudMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const target = resolveNextcloudDavTargetPath(mapping.nextcloudFolder, relativePathRaw, {
    requireNonEmpty: true,
  });
  if (target.status !== 200) {
    return target;
  }

  const relativePath = target.relativePath;

  try {
    const upstream = await nextcloudDavRequest(target.absolutePath, { method: 'GET' });
    if (upstream.status === 404) {
      return { status: 404, error: 'Requested Nextcloud file not found.' };
    }

    if (!upstream.ok) {
      return {
        status: 502,
        error: `Nextcloud download failed (${upstream.status}).`,
      };
    }

    if (!upstream.body) {
      return { status: 502, error: 'Nextcloud returned an empty download stream.' };
    }

    return { status: 200, relativePath, upstream };
  } catch (error) {
    const mapped = mapNextcloudRequestError(error, 'Unable to download file from Nextcloud.');
    return { status: mapped.status, error: mapped.error };
  }
};

const deleteProjectNextcloudFile = async (user, projectId, relativePathRaw, allowNonTestOverride = false) => {
  const mapping = resolveHubProjectNextcloudMapping(user, projectId);
  if (mapping.status !== 200) {
    return mapping;
  }

  const target = resolveNextcloudDavTargetPath(mapping.nextcloudFolder, relativePathRaw, {
    requireNonEmpty: true,
  });
  if (target.status !== 200) {
    return target;
  }

  const relativePath = target.relativePath;

  const fileBaseName = fileNameFromRelativePath(relativePath);
  if (!fileBaseName) {
    return invalidPathResult();
  }

  const isTestFile = fileBaseName.startsWith(nextcloudTestFilePrefix);
  if (!isTestFile) {
    if (!(allowNonTestOverride && user.hub_role === 'owner')) {
      return {
        status: 403,
        error: 'Forbidden: only TEST-nextcloud-* files can be deleted without owner override.',
      };
    }
  }

  try {
    const deleteResponse = await nextcloudDavRequest(target.absolutePath, { method: 'DELETE' });
    if (deleteResponse.status === 404) {
      return { status: 404, error: 'Requested Nextcloud file not found.' };
    }

    if (![200, 204].includes(deleteResponse.status)) {
      return {
        status: 502,
        error: `Nextcloud delete failed (${deleteResponse.status}).`,
      };
    }

    applyMutationSideEffects({
      activity: {
        projectId,
        actorUserId: user.id,
        type: 'file.deleted',
        entityType: 'file',
        entityId: relativePath,
        summary: `${user.name || user.email} deleted file "${fileBaseName}"`,
        payload: {
          path: relativePath,
          link: defaultDeepLink(projectId, 'file', relativePath),
        },
      },
      notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
        userId: recipientId,
        projectId,
        type: 'file.deleted',
        title: `File deleted: ${fileBaseName}`,
        body: `${user.name || user.email} deleted a project file.`,
        link: {
          entityType: 'file',
          path: relativePath,
          projectId,
        },
      })),
    });

    return {
      status: 200,
      deleted: {
        ok: true,
        path: relativePath,
      },
    };
  } catch (error) {
    const mapped = mapNextcloudRequestError(error, 'Unable to delete file from Nextcloud.');
    return { status: mapped.status, error: mapped.error };
  }
};

const mkcol = async (folderPath) => {
  const path = folderPath.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const url = `${NEXTCLOUD_BASE_URL.replace(/\/$/, '')}/remote.php/dav/files/${encodeURIComponent(NEXTCLOUD_USER)}/${path}`;

  const response = await fetch(url, {
    method: 'MKCOL',
    headers: {
      Authorization: nextcloudAuthHeader(),
    },
  });

  if (![201, 405].includes(response.status)) {
    throw new Error(`Nextcloud folder provisioning failed (${response.status}).`);
  }
};

const provisionNextcloudFolders = async (projectId) => {
  if (!NEXTCLOUD_BASE_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_PASSWORD) {
    throw new Error('Missing Nextcloud credentials for provisioning.');
  }

  const baseFolder = `/EshaanOS/${projectId}`;
  await mkcol('/EshaanOS');
  await mkcol(baseFolder);
  await mkcol(`${baseFolder}/files`);
  await mkcol(`${baseFolder}/notes`);
  return baseFolder;
};

const provisionOpenProjectProject = async (projectId, name) => {
  if (!OPENPROJECT_BASE_URL || !OPENPROJECT_TOKEN) {
    throw new Error('Missing OpenProject credentials for provisioning.');
  }

  const response = await openProjectRequest('/projects', {
    method: 'POST',
    body: {
      name,
      identifier: projectId,
    },
  });

  if (!response.ok) {
    throw new Error(`OpenProject provisioning failed (${response.status}).`);
  }

  const payload = await response.json().catch(() => ({}));
  return payload?.id ? String(payload.id) : projectId;
};

const createProject = async (user, payload) => {
  const id = normalizeProjectId(payload?.id);
  const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
  const summary = typeof payload?.summary === 'string' ? payload.summary.trim() : '';

  if (!id || !/^[a-z0-9-]{3,40}$/.test(id)) {
    return { status: 400, error: 'Project id must be 3-40 chars: lowercase letters, numbers, hyphen.' };
  }

  if (!name || !summary) {
    return { status: 400, error: 'Project name and summary are required.' };
  }

  if (projectExistsStmt.get(id)) {
    return { status: 409, error: `Project ${id} already exists.` };
  }

  let openProjectProjectId;
  let nextcloudFolder;

  try {
    openProjectProjectId = await provisionOpenProjectProject(id, name);
    nextcloudFolder = await provisionNextcloudFolders(id);
  } catch (error) {
    return {
      status: 502,
      error: error instanceof Error ? error.message : 'Project provisioning failed.',
    };
  }

  const timestamp = nowIso();
  insertProjectStmt.run(
    id,
    name,
    summary,
    user.id,
    openProjectProjectId,
    nextcloudFolder,
    timestamp,
    timestamp,
  );
  createMembership(user.id, id, 'owner');
  recordAuditEvent(user.id, 'project.create', {
    projectId: id,
    targetType: 'project',
    targetId: id,
    name,
  });

  return {
    status: 200,
    project: {
      id,
      name,
      summary,
      status: 'active',
      openProjectProjectId: openProjectProjectId || null,
      nextcloudFolder: nextcloudFolder || null,
      membershipRole: 'owner',
    },
  };
};

const readProjectDetailForUser = (user, projectId) => {
  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  const row = projectDetailByIdStmt.get(user.id, normalizeProjectId(projectId));
  if (!row) {
    return { status: 404, error: 'Project not found.' };
  }

  const membershipRole = row.membership_role || (user.hub_role === 'owner' ? 'owner' : null);
  return {
    status: 200,
    project: toProjectRecord({
      ...row,
      membership_role: membershipRole,
    }),
    integrations: {
      openproject: {
        id: normalizeText(row.openproject_project_id) || null,
        ok: Boolean(normalizeText(row.openproject_project_id)),
      },
      nextcloud: {
        folder: normalizeAbsoluteSafePath(row.nextcloud_folder || '') || null,
        ok: Boolean(normalizeAbsoluteSafePath(row.nextcloud_folder || '')),
      },
    },
  };
};

const listProjectMembersForUser = (user, projectId) => {
  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  const members = listProjectMembersStmt.all(normalizeProjectId(projectId)).map(toProjectMemberRecord);
  return { status: 200, members };
};

const createInvite = (actorUser, payload) => {
  const email = normalizeEmail(payload?.email);
  const projectId = normalizeProjectId(payload?.projectId);
  const membershipRole = payload?.membershipRole === 'viewer' ? 'viewer' : 'editor';

  if (!validateEmail(email)) {
    return { status: 400, error: 'Valid invite email is required.' };
  }

  if (!projectExistsStmt.get(projectId)) {
    return { status: 404, error: 'Project not found for invite.' };
  }

  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + HUB_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const invite = {
    id: `inv_${randomUUID()}`,
    email,
    projectId,
    membershipRole,
    status: 'pending',
    token: randomBytes(24).toString('hex'),
    createdAt,
    expiresAt,
  };

  insertInviteStmt.run(
    invite.id,
    invite.email,
    invite.projectId,
    invite.membershipRole,
    actorUser.id,
    invite.token,
    invite.createdAt,
    invite.expiresAt,
  );
  recordAuditEvent(actorUser.id, 'invite.create', {
    projectId,
    targetType: 'invite',
    targetId: invite.id,
    email,
    membershipRole,
  });

  return { status: 200, invite };
};

const createProjectInvite = (actorUser, projectId, payload) => {
  const access = resolveProjectAccessForUser(actorUser, projectId);
  if (access.status !== 200) {
    return access;
  }

  return createInvite(actorUser, {
    email: payload?.email,
    projectId: normalizeProjectId(projectId),
    membershipRole: payload?.membershipRole || 'editor',
  });
};

const assignProjectMember = (actorUser, projectId, payload) => {
  const email = normalizeEmail(payload?.email);
  const membershipRole = payload?.membershipRole === 'viewer' ? 'viewer' : 'editor';

  if (!projectExistsStmt.get(projectId)) {
    return { status: 404, error: 'Project not found.' };
  }

  if (!validateEmail(email)) {
    return { status: 400, error: 'Valid email is required to assign a project member.' };
  }

  const existingUser = getUserByEmailStmt.get(email);
  const inviteCount = anyInvitesByEmailCountStmt.get(email)?.count || 0;
  if (!existingUser && !inviteCount) {
    return {
      status: 400,
      error: 'Cannot add member: email is not recognized. Create an invite first or use an existing user.',
    };
  }

  if (!existingUser) {
    return {
      status: 400,
      error: 'Cannot add member: invite exists but user account has not signed in yet.',
    };
  }

  const existingMembership = projectMembershipDetailByUserStmt.get(existingUser.id, projectId);
  if (existingMembership) {
    updateProjectMembershipRoleStmt.run(membershipRole, existingUser.id, projectId);
  } else {
    createMembership(existingUser.id, projectId, membershipRole);
  }

  recordAuditEvent(actorUser.id, 'membership.assign', {
    projectId,
    targetType: 'membership',
    targetId: existingUser.id,
    email,
    membershipRole,
  });

  return {
    status: 200,
    member: {
      userId: existingUser.id,
      email: existingUser.email,
      name: existingUser.name,
      membershipRole,
      projectId,
    },
  };
};

const addProjectMemberForUser = (actorUser, projectId, payload) => {
  const access = resolveProjectAccessForUser(actorUser, projectId);
  if (access.status !== 200) {
    return access;
  }

  return assignProjectMember(actorUser, normalizeProjectId(projectId), payload);
};

const removeProjectMember = (actorUser, projectId, userId) => {
  if (!projectExistsStmt.get(projectId)) {
    return { status: 404, error: 'Project not found.' };
  }

  const membership = projectMembershipDetailByUserStmt.get(userId, projectId);
  if (!membership) {
    return { status: 404, error: 'Membership not found for this project.' };
  }

  if (membership.membership_role === 'owner') {
    return { status: 400, error: 'Owner membership cannot be removed by this route.' };
  }

  deleteProjectMembershipByUserStmt.run(userId, projectId);
  const member = getUserByIdStmt.get(userId);
  recordAuditEvent(actorUser.id, 'membership.remove', {
    projectId,
    targetType: 'membership',
    targetId: userId,
    email: member?.email || null,
  });

  return {
    status: 200,
    member: {
      userId,
      email: member?.email || null,
      projectId,
      removed: true,
    },
  };
};

const removeProjectMemberForUser = (actorUser, projectId, userId) => {
  const access = resolveProjectAccessForUser(actorUser, projectId);
  if (access.status !== 200) {
    return access;
  }

  const target = getUserByIdStmt.get(userId);
  if (!target) {
    return { status: 404, error: 'User not found.' };
  }

  if (target.email && normalizeEmail(target.email) === normalizeEmail(actorUser.email)) {
    return { status: 400, error: 'You cannot remove your own project membership.' };
  }

  return removeProjectMember(actorUser, normalizeProjectId(projectId), userId);
};

const validTaskRange = (startsAt, dueAt) => {
  if (!startsAt || !dueAt) {
    return true;
  }

  return new Date(startsAt).getTime() <= new Date(dueAt).getTime();
};

const matchesTaskFilters = (task, filters = {}) => {
  if (filters.status && task.status !== filters.status) {
    return false;
  }

  if (filters.assigneeUserId && task.assigneeUserId !== filters.assigneeUserId) {
    return false;
  }

  if (filters.category && (task.category || '') !== filters.category) {
    return false;
  }

  if (filters.dueStart) {
    if (!task.dueAt || new Date(task.dueAt).getTime() < new Date(filters.dueStart).getTime()) {
      return false;
    }
  }

  if (filters.dueEnd) {
    if (!task.dueAt || new Date(task.dueAt).getTime() > new Date(filters.dueEnd).getTime()) {
      return false;
    }
  }

  return true;
};

const resolveTaskForUser = (user, taskId) => {
  const task = getTaskByIdStmt.get(taskId);
  if (!task) {
    return { status: 404, error: 'Task not found.' };
  }

  if (task.project_id) {
    if (!isProjectAccessibleByUser(user, task.project_id)) {
      return { status: 403, error: 'Forbidden: project membership required.' };
    }
    return { status: 200, task };
  }

  if (user.hub_role === 'owner' || task.created_by_user_id === user.id || task.assignee_user_id === user.id) {
    return { status: 200, task };
  }

  return { status: 403, error: 'Forbidden: personal task access denied.' };
};

const canMutateTask = (user, taskRow) => {
  if (user.hub_role === 'owner') {
    return true;
  }

  if (taskRow.project_id) {
    return isProjectAccessibleByUser(user, taskRow.project_id);
  }

  return taskRow.created_by_user_id === user.id;
};

const listProjectTasksForUser = (user, projectId, filters = {}) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  const rows = listProjectTasksStmt.all(normalizeProjectId(projectId)).map(toTaskRecord);
  const tasks = rows.filter((task) => matchesTaskFilters(task, filters));
  return { status: 200, tasks };
};

const listMyTasksForUser = (user, filters = {}) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const rows = listMyTasksStmt.all(user.id, user.id).map(toTaskRecord);
  const tasks = rows.filter((task) => matchesTaskFilters(task, filters));
  return { status: 200, tasks };
};

const createTaskBase = (actorUser, payload, { projectId = null, personal = false } = {}) => {
  const title = normalizeText(payload?.title);
  if (!title) {
    return { status: 400, error: 'title is required.' };
  }

  const description = normalizeNullableText(payload?.description, { max: 4000 });
  const category = normalizeTaskCategory(payload?.category);
  const startsAt = normalizeNullableIso(payload?.startsAt);
  const dueAt = normalizeNullableIso(payload?.dueAt);
  if ((payload?.startsAt && !startsAt) || (payload?.dueAt && !dueAt)) {
    return { status: 400, error: 'startsAt/dueAt must be valid ISO timestamps when provided.' };
  }

  if (!validTaskRange(startsAt, dueAt)) {
    return { status: 400, error: 'startsAt must be before or equal to dueAt.' };
  }

  let assigneeUserId = normalizeText(payload?.assigneeUserId || '');
  if (personal) {
    if (assigneeUserId && assigneeUserId !== actorUser.id) {
      return { status: 400, error: 'Personal tasks can only be assigned to yourself.' };
    }
    assigneeUserId = actorUser.id;
  } else if (assigneeUserId) {
    const assigneeCheck = ensureProjectMemberExists(projectId, assigneeUserId);
    if (assigneeCheck.status !== 200) {
      return assigneeCheck;
    }
  }

  const id = `task_${randomUUID()}`;
  const timestamp = nowIso();
  insertTaskStmt.run(
    id,
    projectId,
    title,
    description,
    'open',
    category,
    startsAt,
    dueAt,
    actorUser.id,
    actorUser.id,
    timestamp,
    timestamp,
    null,
  );

  if (assigneeUserId) {
    upsertTaskAssigneeStmt.run(id, assigneeUserId, actorUser.id, timestamp);
  }

  const created = getTaskByIdStmt.get(id);
  const task = created ? toTaskRecord(created) : null;
  if (!task) {
    return { status: 500, error: 'Task creation failed.' };
  }

  const notifications = [];
  if (task.assigneeUserId && task.assigneeUserId !== actorUser.id) {
    notifications.push({
      userId: task.assigneeUserId,
      projectId: task.projectId,
      type: 'task.assigned',
      title: `Task assigned: ${task.title}`,
      body: `${actorUser.name || actorUser.email} assigned a task to you.`,
      link: {
        entityType: 'task',
        taskId: task.id,
        projectId: task.projectId,
      },
    });
  }

  applyMutationSideEffects({
    activity: {
      projectId: task.projectId,
      actorUserId: actorUser.id,
      type: 'task.created',
      entityType: 'task',
      entityId: task.id,
      summary: `${actorUser.name || actorUser.email} created task "${task.title}"`,
      payload: {
        status: task.status,
        assigneeUserId: task.assigneeUserId,
        projectId: task.projectId,
      },
    },
    notifications,
  });

  return { status: 200, task };
};

const createProjectTaskForUser = (user, projectId, payload) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  return createTaskBase(user, payload, { projectId: normalizeProjectId(projectId), personal: false });
};

const createPersonalTaskForUser = (user, payload) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  return createTaskBase(user, payload, { projectId: null, personal: true });
};

const updateTaskForUser = (user, taskId, payload, { expectedProjectId = null, muteSideEffects = false } = {}) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveTaskForUser(user, taskId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const current = resolved.task;
  if (expectedProjectId !== null && normalizeProjectId(expectedProjectId) !== normalizeProjectId(current.project_id || '')) {
    return { status: 404, error: 'Task not found for this project.' };
  }

  if (!canMutateTask(user, current)) {
    return { status: 403, error: 'Forbidden: task mutation denied.' };
  }

  const title = payload?.title !== undefined ? normalizeText(payload.title) : current.title;
  if (!title) {
    return { status: 400, error: 'title cannot be empty.' };
  }

  const description =
    payload?.description !== undefined
      ? normalizeNullableText(payload.description, { max: 4000 })
      : current.description || null;
  const category = payload?.category !== undefined ? normalizeTaskCategory(payload.category) : current.category || null;
  const startsAt =
    payload?.startsAt !== undefined
      ? normalizeNullableIso(payload.startsAt)
      : current.starts_at || null;
  const dueAt = payload?.dueAt !== undefined ? normalizeNullableIso(payload.dueAt) : current.due_at || null;
  if ((payload?.startsAt !== undefined && payload?.startsAt && !startsAt) || (payload?.dueAt !== undefined && payload?.dueAt && !dueAt)) {
    return { status: 400, error: 'startsAt/dueAt must be valid ISO timestamps when provided.' };
  }

  if (!validTaskRange(startsAt, dueAt)) {
    return { status: 400, error: 'startsAt must be before or equal to dueAt.' };
  }

  let status = current.status;
  if (payload?.status !== undefined) {
    status = normalizeTaskStatus(payload.status, status);
  }
  if (!['open', 'done'].includes(status)) {
    return { status: 400, error: 'status must be open or done.' };
  }

  let assigneeUserId;
  let assigneeUpdated = false;
  if (payload?.assigneeUserId !== undefined) {
    assigneeUpdated = true;
    assigneeUserId = normalizeText(String(payload.assigneeUserId || ''));
    if (!current.project_id) {
      if (assigneeUserId && assigneeUserId !== current.created_by_user_id) {
        return { status: 400, error: 'Personal task assignee must be the task owner.' };
      }
      assigneeUserId = current.created_by_user_id;
    } else if (assigneeUserId) {
      const assigneeCheck = ensureProjectMemberExists(current.project_id, assigneeUserId);
      if (assigneeCheck.status !== 200) {
        return assigneeCheck;
      }
    }
  } else {
    assigneeUserId = current.assignee_user_id || null;
  }

  const timestamp = nowIso();
  const completedAt = status === 'done' ? current.completed_at || timestamp : null;
  updateTaskStmt.run(
    title,
    description,
    status,
    category,
    startsAt,
    dueAt,
    user.id,
    timestamp,
    completedAt,
    taskId,
  );

  if (assigneeUpdated) {
    if (assigneeUserId) {
      upsertTaskAssigneeStmt.run(taskId, assigneeUserId, user.id, timestamp);
    } else {
      deleteTaskAssigneeStmt.run(taskId);
    }
  }

  const updatedRow = getTaskByIdStmt.get(taskId);
  const task = updatedRow ? toTaskRecord(updatedRow) : null;
  if (!task) {
    return { status: 500, error: 'Task update failed.' };
  }

  const notifications = [];
  if (assigneeUpdated && task.assigneeUserId && task.assigneeUserId !== user.id && task.assigneeUserId !== current.assignee_user_id) {
    notifications.push({
      userId: task.assigneeUserId,
      projectId: task.projectId,
      type: 'task.assigned',
      title: `Task assigned: ${task.title}`,
      body: `${user.name || user.email} assigned a task to you.`,
      link: {
        entityType: 'task',
        taskId: task.id,
        projectId: task.projectId,
      },
    });
  }

  if (!muteSideEffects) {
    applyMutationSideEffects({
      activity: {
        projectId: task.projectId,
        actorUserId: user.id,
        type: assigneeUpdated ? 'task.assigned' : 'task.updated',
        entityType: 'task',
        entityId: task.id,
        summary: `${user.name || user.email} updated task "${task.title}"`,
        payload: {
          status: task.status,
          assigneeUserId: task.assigneeUserId,
        },
      },
      notifications,
    });
  }

  return { status: 200, task };
};

const completeTaskForUser = (user, taskId, { expectedProjectId = null } = {}) => {
  const result = updateTaskForUser(user, taskId, { status: 'done' }, { expectedProjectId, muteSideEffects: true });
  if (result.status !== 200 || !result.task) {
    return result;
  }

  const task = result.task;
  if (task.projectId) {
    const recipients = listProjectNotificationRecipients(task.projectId, user.id);
    for (const recipientId of recipients) {
      createNotification({
        userId: recipientId,
        projectId: task.projectId,
        type: 'task.completed',
        title: `Task completed: ${task.title}`,
        body: `${user.name || user.email} marked a task as done.`,
        link: {
          entityType: 'task',
          taskId: task.id,
          projectId: task.projectId,
        },
      });
    }
  }

  applyMutationSideEffects({
    activity: {
      projectId: task.projectId,
      actorUserId: user.id,
      type: 'task.completed',
      entityType: 'task',
      entityId: task.id,
      summary: `${user.name || user.email} completed task "${task.title}"`,
      payload: {
        status: task.status,
      },
    },
  });

  return result;
};

const reopenTaskForUser = (user, taskId, { expectedProjectId = null } = {}) => {
  const result = updateTaskForUser(user, taskId, { status: 'open' }, { expectedProjectId, muteSideEffects: true });
  if (result.status !== 200 || !result.task) {
    return result;
  }

  applyMutationSideEffects({
    activity: {
      projectId: result.task.projectId,
      actorUserId: user.id,
      type: 'task.reopened',
      entityType: 'task',
      entityId: result.task.id,
      summary: `${user.name || user.email} reopened task "${result.task.title}"`,
      payload: {
        status: result.task.status,
      },
    },
  });

  return result;
};

const deleteTaskForUser = (user, taskId, { expectedProjectId = null } = {}) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveTaskForUser(user, taskId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const task = resolved.task;
  if (expectedProjectId !== null && normalizeProjectId(expectedProjectId) !== normalizeProjectId(task.project_id || '')) {
    return { status: 404, error: 'Task not found for this project.' };
  }

  if (!canMutateTask(user, task)) {
    return { status: 403, error: 'Forbidden: task mutation denied.' };
  }

  const deleted = deleteTaskStmt.run(taskId);
  if (!deleted?.changes) {
    return { status: 404, error: 'Task not found.' };
  }

  applyMutationSideEffects({
    activity: {
      projectId: task.project_id || null,
      actorUserId: user.id,
      type: 'task.deleted',
      entityType: 'task',
      entityId: taskId,
      summary: `${user.name || user.email} deleted task "${task.title}"`,
      payload: {
        status: task.status,
      },
    },
  });

  return { status: 200, deleted: true };
};

const startTaskTimerForUser = (user, taskId) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveTaskForUser(user, taskId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const running = getRunningTaskTimeEntryStmt.get(taskId, user.id);
  if (running) {
    return { status: 409, error: 'Timer is already running for this task.' };
  }

  const timestamp = nowIso();
  const entryId = `tte_${randomUUID()}`;
  insertTaskTimeEntryStmt.run(entryId, taskId, user.id, timestamp, null, null, null);
  const entry = getTaskTimeEntryByIdStmt.get(entryId);
  if (!entry) {
    return { status: 500, error: 'Failed to start timer.' };
  }

  applyMutationSideEffects({
    activity: {
      projectId: resolved.task.project_id || null,
      actorUserId: user.id,
      type: 'task.timer.started',
      entityType: 'task',
      entityId: taskId,
      summary: `${user.name || user.email} started a task timer`,
      payload: {
        taskId,
        timeEntryId: entryId,
      },
    },
  });

  return { status: 200, timeEntry: toTaskTimeEntryRecord(entry) };
};

const stopTaskTimerForUser = (user, taskId, payload) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveTaskForUser(user, taskId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const running = getRunningTaskTimeEntryStmt.get(taskId, user.id);
  if (!running) {
    return { status: 404, error: 'No running timer found for this task.' };
  }

  const endedAt = nowIso();
  const durationSeconds = Math.max(0, Math.floor((new Date(endedAt).getTime() - new Date(running.started_at).getTime()) / 1000));
  const note = normalizeNullableText(payload?.note, { max: 600 });
  updateTaskTimeEntryStopStmt.run(endedAt, durationSeconds, note, running.id);
  const stopped = getTaskTimeEntryByIdStmt.get(running.id);
  if (!stopped) {
    return { status: 500, error: 'Failed to stop timer.' };
  }

  applyMutationSideEffects({
    activity: {
      projectId: resolved.task.project_id || null,
      actorUserId: user.id,
      type: 'task.timer.stopped',
      entityType: 'task',
      entityId: taskId,
      summary: `${user.name || user.email} stopped a task timer`,
      payload: {
        taskId,
        timeEntryId: running.id,
        durationSeconds,
      },
    },
  });

  return { status: 200, timeEntry: toTaskTimeEntryRecord(stopped) };
};

const listTaskTimeEntriesForUser = (user, taskId) => {
  const providerCheck = ensureTasksProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveTaskForUser(user, taskId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const entries = listTaskTimeEntriesStmt.all(taskId).map(toTaskTimeEntryRecord);
  return { status: 200, timeEntries: entries };
};

const normalizeCalendarRange = (startRaw, endRaw) => {
  const start = startRaw ? normalizeNullableIso(startRaw) : null;
  const end = endRaw ? normalizeNullableIso(endRaw) : null;
  if ((startRaw && !start) || (endRaw && !end)) {
    return { status: 400, error: 'start/end must be valid ISO timestamps when provided.' };
  }
  if (start && end && new Date(start).getTime() > new Date(end).getTime()) {
    return { status: 400, error: 'start must be before or equal to end.' };
  }
  return { status: 200, start, end };
};

const normalizeCalendarSource = (value, fallback = 'manual') => {
  const normalized = normalizeText(String(value || '')).toLowerCase();
  if (['manual', 'nlp', 'ingest'].includes(normalized)) {
    return normalized;
  }
  return fallback;
};

const normalizeCalendarAlerts = (value) => {
  if (!Array.isArray(value)) {
    return null;
  }
  const alerts = value
    .map((item) => {
      const offset = Number(item?.offset_minutes);
      if (!Number.isFinite(offset)) {
        return null;
      }
      return { offset_minutes: Math.trunc(offset) };
    })
    .filter(Boolean);
  return alerts.length > 0 ? alerts : null;
};

const normalizeCalendarAttendees = (value) => {
  if (!Array.isArray(value)) {
    return null;
  }
  const attendees = value
    .map((item) => normalizeText(String(item || '')).toLowerCase())
    .filter((item) => item.includes('@'));
  return attendees.length > 0 ? [...new Set(attendees)] : null;
};

const calendarEventIntersectsRange = (eventRecord, start, end) => {
  if (!start && !end) {
    return true;
  }

  const startsAtMs = new Date(eventRecord.startsAt).getTime();
  const endsAtMs = new Date(eventRecord.endsAt || eventRecord.startsAt).getTime();
  const rangeStartMs = start ? new Date(start).getTime() : Number.NEGATIVE_INFINITY;
  const rangeEndMs = end ? new Date(end).getTime() : Number.POSITIVE_INFINITY;

  return endsAtMs >= rangeStartMs && startsAtMs <= rangeEndMs;
};

const resolveCalendarEventForUser = (user, eventId) => {
  const event = getCalendarEventByIdStmt.get(eventId);
  if (!event) {
    return { status: 404, error: 'Calendar event not found.' };
  }

  if (event.project_id) {
    if (!isProjectAccessibleByUser(user, event.project_id)) {
      return { status: 403, error: 'Forbidden: project membership required.' };
    }
    return { status: 200, event };
  }

  if (user.hub_role === 'owner' || event.created_by_user_id === user.id) {
    return { status: 200, event };
  }

  return { status: 403, error: 'Forbidden: personal calendar access denied.' };
};

const normalizeCalendarEventInput = (payload, existing = null) => {
  const title =
    payload?.title !== undefined
      ? normalizeText(payload.title)
      : existing
        ? existing.title
        : '';
  if (!title) {
    return { status: 400, error: 'title is required.' };
  }

  const startsAt =
    payload?.startsAt !== undefined
      ? normalizeNullableIso(payload.startsAt)
      : existing
        ? existing.starts_at
        : null;
  if (!startsAt) {
    return { status: 400, error: 'startsAt is required and must be a valid ISO timestamp.' };
  }

  const endsAt =
    payload?.endsAt !== undefined
      ? normalizeNullableIso(payload.endsAt)
      : existing
        ? existing.ends_at
        : null;
  if (payload?.endsAt !== undefined && payload?.endsAt && !endsAt) {
    return { status: 400, error: 'endsAt must be a valid ISO timestamp when provided.' };
  }

  if (endsAt && new Date(endsAt).getTime() < new Date(startsAt).getTime()) {
    return { status: 400, error: 'endsAt must be after startsAt.' };
  }

  const allDay =
    payload?.allDay !== undefined
      ? normalizeBoolean(payload.allDay, false)
      : existing
        ? existing.all_day === 1
        : false;
  const description =
    payload?.description !== undefined
      ? normalizeNullableText(payload.description, { max: 5000 })
      : existing
        ? existing.description || null
        : null;
  const location =
    payload?.location !== undefined
      ? normalizeNullableText(payload.location, { max: 500 })
      : existing
        ? existing.location || null
        : null;
  const timezone =
    payload?.timezone !== undefined
      ? normalizeText(payload.timezone)
      : existing
        ? normalizeText(existing.timezone || HUB_DEFAULT_TIMEZONE)
        : HUB_DEFAULT_TIMEZONE;
  const attendees =
    payload?.attendees !== undefined
      ? normalizeCalendarAttendees(payload.attendees)
      : existing
        ? normalizeCalendarAttendees(parseJsonOrNull(existing.attendees_json))
        : null;
  const alerts =
    payload?.alerts !== undefined
      ? normalizeCalendarAlerts(payload.alerts)
      : existing
        ? normalizeCalendarAlerts(parseJsonOrNull(existing.alerts_json))
        : null;
  const source =
    payload?.source !== undefined
      ? normalizeCalendarSource(payload.source, existing ? normalizeCalendarSource(existing.source, 'manual') : 'manual')
      : existing
        ? normalizeCalendarSource(existing.source, 'manual')
        : 'manual';
  const sourceText =
    payload?.sourceText !== undefined
      ? normalizeNullableText(payload.sourceText, { max: 4000 })
      : existing
        ? normalizeNullableText(existing.source_text, { max: 4000 })
        : null;

  return {
    status: 200,
    input: {
      title,
      startsAt,
      endsAt,
      allDay,
      description,
      location,
      timezone: timezone || HUB_DEFAULT_TIMEZONE,
      attendees,
      alerts,
      source,
      sourceText,
    },
  };
};

const parseRRule = (rruleText) => {
  const tokens = String(rruleText || '')
    .split(';')
    .map((token) => token.trim())
    .filter(Boolean);
  const out = {};
  for (const token of tokens) {
    const [key, ...rest] = token.split('=');
    if (!key || rest.length === 0) {
      continue;
    }
    out[key.toUpperCase()] = rest.join('=').trim();
  }
  return out;
};

const parseRRuleUntilToIso = (untilText) => {
  const until = normalizeText(untilText).toUpperCase();
  if (!until) {
    return null;
  }

  const match = until.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/);
  if (!match) {
    return null;
  }

  const [, year, month, day, hour = '00', minute = '00', second = '00'] = match;
  const yearNum = Number(year);
  const monthNum = Number(month);
  const dayNum = Number(day);
  const hourNum = Number(hour);
  const minuteNum = Number(minute);
  const secondNum = Number(second);
  const candidate = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  if (
    Number.isNaN(candidate.getTime()) ||
    candidate.getUTCFullYear() !== yearNum ||
    candidate.getUTCMonth() + 1 !== monthNum ||
    candidate.getUTCDate() !== dayNum ||
    candidate.getUTCHours() !== hourNum ||
    candidate.getUTCMinutes() !== minuteNum ||
    candidate.getUTCSeconds() !== secondNum
  ) {
    return null;
  }
  return candidate.toISOString();
};

const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayToByDay = {
  sunday: 'SU',
  monday: 'MO',
  tuesday: 'TU',
  wednesday: 'WE',
  thursday: 'TH',
  friday: 'FR',
  saturday: 'SA',
};
const byDayToWeekdayIndex = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const byDayFromLowercaseWeekdays = (days) => {
  if (!Array.isArray(days)) {
    return [];
  }
  const mapped = days
    .map((day) => weekdayToByDay[normalizeText(day).toLowerCase()])
    .filter(Boolean);
  return [...new Set(mapped)];
};

const buildRRuleFromRecurrence = ({ recurrence, timezone, localStart }) => {
  if (!recurrence?.frequency) {
    return null;
  }

  const frequency = normalizeText(recurrence.frequency).toLowerCase();
  const freqToken =
    frequency === 'daily'
      ? 'DAILY'
      : frequency === 'weekly'
        ? 'WEEKLY'
        : frequency === 'monthly'
          ? 'MONTHLY'
          : frequency === 'yearly'
            ? 'YEARLY'
            : null;
  if (!freqToken) {
    return null;
  }

  const interval = Number(recurrence.interval);
  const safeInterval = Number.isInteger(interval) && interval > 0 ? interval : 1;
  const parts = [`FREQ=${freqToken}`, `INTERVAL=${safeInterval}`];

  if (freqToken === 'WEEKLY') {
    const byDay = byDayFromLowercaseWeekdays(recurrence.days);
    if (byDay.length > 0) {
      parts.push(`BYDAY=${byDay.join(',')}`);
    } else {
      const parsed = parseLocalDateTime(localStart);
      if (parsed) {
        const weekdayIndex = new Date(`${parsed.date}T00:00:00Z`).getUTCDay();
        const fallback = weekdayToByDay[weekdayNames[weekdayIndex]];
        if (fallback) {
          parts.push(`BYDAY=${fallback}`);
        }
      }
    }
  }

  const endDate = normalizeIsoDate(recurrence.end_date);
  if (endDate) {
    const untilIso =
      utcIsoFromLocalDateTime({
        date: endDate,
        hour: 23,
        minute: 59,
        second: 59,
        timezone: timezone || HUB_DEFAULT_TIMEZONE,
      }) || `${endDate}T23:59:59.000Z`;
    parts.push(`UNTIL=${toIcsDateTime(untilIso)}`);
  }

  return parts.join(';');
};

const resolveCalendarWindow = ({ start, end, timezone }) => {
  if (start || end) {
    return {
      start: start || null,
      end: end || null,
    };
  }

  const now = new Date();
  const defaultStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const defaultEnd = new Date(now.getTime() + 120 * 24 * 60 * 60 * 1000).toISOString();
  return {
    start: defaultStart,
    end: defaultEnd,
    timezone,
  };
};

const expandSeriesOccurrences = ({ series, exceptions, rangeStartIso, rangeEndIso, limit = 1500 }) => {
  const parsedStart = parseLocalDateTime(series.dtstartLocal);
  if (!parsedStart) {
    return [];
  }

  const exceptionSet = new Set((exceptions || []).map((row) => row.exceptionDtstartLocal));
  const rrule = parseRRule(series.rrule);
  const freq = normalizeText(rrule.FREQ || '').toUpperCase();
  const interval = Number(rrule.INTERVAL);
  const safeInterval = Number.isInteger(interval) && interval > 0 ? interval : 1;
  const untilIso = parseRRuleUntilToIso(rrule.UNTIL);
  const rangeStartMs = rangeStartIso ? new Date(rangeStartIso).getTime() : Number.NEGATIVE_INFINITY;
  const rangeEndMs = rangeEndIso ? new Date(rangeEndIso).getTime() : Number.POSITIVE_INFINITY;

  const startLocalDateUtc = new Date(`${parsedStart.date}T${pad2(parsedStart.hour)}:${pad2(parsedStart.minute)}:${pad2(parsedStart.second)}Z`);
  const occurrences = [];
  let guard = 0;
  const maxGuard = 12000;

  const pushOccurrence = (localDateUtc) => {
    const localDate = `${localDateUtc.getUTCFullYear()}-${pad2(localDateUtc.getUTCMonth() + 1)}-${pad2(localDateUtc.getUTCDate())}`;
    const localTime = `${pad2(localDateUtc.getUTCHours())}:${pad2(localDateUtc.getUTCMinutes())}:${pad2(localDateUtc.getUTCSeconds())}`;
    const localDateTime = `${localDate}T${localTime}`;
    if (exceptionSet.has(localDateTime)) {
      return;
    }

    const startsAtIso =
      utcIsoFromLocalDateTime({
        date: localDate,
        hour: localDateUtc.getUTCHours(),
        minute: localDateUtc.getUTCMinutes(),
        second: localDateUtc.getUTCSeconds(),
        timezone: series.timezone,
      }) || new Date(localDateUtc.getTime()).toISOString();
    const endsAtIso = new Date(new Date(startsAtIso).getTime() + Math.max(1, series.durationMinutes) * 60 * 1000).toISOString();

    const startsAtMs = new Date(startsAtIso).getTime();
    const endsAtMs = new Date(endsAtIso).getTime();
    if (untilIso && startsAtMs > new Date(untilIso).getTime()) {
      return;
    }
    if (endsAtMs < rangeStartMs || startsAtMs > rangeEndMs) {
      return;
    }

    occurrences.push(
      toCalendarOccurrenceRecord({
        occurrenceId: `occ_series_${series.id}_${localDateTime.replace(/[^0-9]/g, '')}`,
        seriesId: series.id,
        eventId: null,
        title: series.title,
        startsAt: startsAtIso,
        endsAt: endsAtIso,
        allDay: series.allDay,
        location: series.location,
        description: series.description,
        source: 'series',
        timezone: series.timezone,
        attendees: series.attendees,
        alerts: series.alerts,
        isException: false,
      }),
    );
  };

  if (freq === 'DAILY' || !freq) {
    let cursor = new Date(startLocalDateUtc.getTime());
    while (guard < maxGuard && occurrences.length < limit) {
      guard += 1;
      pushOccurrence(cursor);
      if (untilIso && cursor.getTime() > new Date(untilIso).getTime()) {
        break;
      }
      cursor = new Date(cursor.getTime() + safeInterval * 24 * 60 * 60 * 1000);
      if (rangeEndIso && cursor.getTime() - 60 * 1000 > new Date(rangeEndIso).getTime() + 366 * 24 * 60 * 60 * 1000) {
        break;
      }
    }
  } else if (freq === 'WEEKLY') {
    const byDayTokens = String(rrule.BYDAY || '')
      .split(',')
      .map((token) => normalizeText(token).toUpperCase())
      .filter(Boolean);
    const byDayIndexes = byDayTokens.length > 0
      ? [...new Set(byDayTokens.map((token) => byDayToWeekdayIndex[token]).filter((value) => Number.isInteger(value)))].sort((a, b) => a - b)
      : [startLocalDateUtc.getUTCDay()];

    const anchorWeekStart = new Date(startLocalDateUtc.getTime() - startLocalDateUtc.getUTCDay() * 24 * 60 * 60 * 1000);
    for (let weekStep = 0; weekStep < maxGuard && occurrences.length < limit; weekStep += 1) {
      const weekBase = new Date(anchorWeekStart.getTime() + weekStep * safeInterval * 7 * 24 * 60 * 60 * 1000);
      for (const dayIndex of byDayIndexes) {
        const localDateUtc = new Date(weekBase.getTime() + dayIndex * 24 * 60 * 60 * 1000);
        localDateUtc.setUTCHours(startLocalDateUtc.getUTCHours(), startLocalDateUtc.getUTCMinutes(), startLocalDateUtc.getUTCSeconds(), 0);
        if (localDateUtc.getTime() < startLocalDateUtc.getTime()) {
          continue;
        }
        pushOccurrence(localDateUtc);
      }
      if (untilIso && weekBase.getTime() > new Date(untilIso).getTime()) {
        break;
      }
      if (rangeEndIso && weekBase.getTime() > new Date(rangeEndIso).getTime() + 370 * 24 * 60 * 60 * 1000) {
        break;
      }
    }
  } else if (freq === 'MONTHLY') {
    let cursor = new Date(startLocalDateUtc.getTime());
    while (guard < maxGuard && occurrences.length < limit) {
      guard += 1;
      pushOccurrence(cursor);
      if (untilIso && cursor.getTime() > new Date(untilIso).getTime()) {
        break;
      }
      const year = cursor.getUTCFullYear();
      const month = cursor.getUTCMonth();
      const day = startLocalDateUtc.getUTCDate();
      const targetMonth = month + safeInterval;
      const monthStart = new Date(Date.UTC(year, targetMonth, 1, cursor.getUTCHours(), cursor.getUTCMinutes(), cursor.getUTCSeconds()));
      const lastDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
      cursor = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), Math.min(day, lastDay), cursor.getUTCHours(), cursor.getUTCMinutes(), cursor.getUTCSeconds()));
      if (rangeEndIso && cursor.getTime() > new Date(rangeEndIso).getTime() + 750 * 24 * 60 * 60 * 1000) {
        break;
      }
    }
  } else if (freq === 'YEARLY') {
    let cursor = new Date(startLocalDateUtc.getTime());
    while (guard < maxGuard && occurrences.length < limit) {
      guard += 1;
      pushOccurrence(cursor);
      if (untilIso && cursor.getTime() > new Date(untilIso).getTime()) {
        break;
      }
      cursor = new Date(Date.UTC(cursor.getUTCFullYear() + safeInterval, cursor.getUTCMonth(), cursor.getUTCDate(), cursor.getUTCHours(), cursor.getUTCMinutes(), cursor.getUTCSeconds()));
      if (rangeEndIso && cursor.getTime() > new Date(rangeEndIso).getTime() + 5 * 366 * 24 * 60 * 60 * 1000) {
        break;
      }
    }
  }

  return occurrences;
};

const loadCalendarCollectionsForUser = (user, { projectId = null, start = null, end = null } = {}) => {
  const hasExplicitRange = Boolean(start || end);
  const range = resolveCalendarWindow({ start, end, timezone: HUB_DEFAULT_TIMEZONE });
  const oneOffEvents = projectId
    ? listProjectCalendarEventsStmt.all(projectId).map(toCalendarEventRecord)
    : listPersonalCalendarEventsStmt.all(user.id).map(toCalendarEventRecord);
  const seriesRecords = projectId
    ? listProjectCalendarSeriesStmt.all(projectId).map(toCalendarSeriesRecord)
    : listPersonalCalendarSeriesStmt.all(user.id).map(toCalendarSeriesRecord);

  const filteredOneOffEvents = oneOffEvents.filter((event) => calendarEventIntersectsRange(event, range.start, range.end));
  const oneOffOccurrences = filteredOneOffEvents.map((event) =>
    toCalendarOccurrenceRecord({
      occurrenceId: `occ_event_${event.id}`,
      seriesId: null,
      eventId: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      allDay: event.allDay,
      location: event.location,
      description: event.description,
      source: 'oneoff',
      timezone: event.timezone,
      attendees: event.attendees,
      alerts: event.alerts,
      isException: false,
    }),
  );

  const exceptionsBySeriesId = {};
  const seriesOccurrences = [];
  const filteredSeriesRecords = [];
  for (const series of seriesRecords) {
    const exceptions = listCalendarSeriesExceptionsBySeriesStmt.all(series.id).map(toCalendarSeriesExceptionRecord);
    const expanded = expandSeriesOccurrences({
      series,
      exceptions,
      rangeStartIso: range.start,
      rangeEndIso: range.end,
      limit: 1200,
    });
    const includeSeries = !hasExplicitRange || expanded.length > 0;
    if (includeSeries) {
      filteredSeriesRecords.push(series);
      exceptionsBySeriesId[series.id] = exceptions;
    }
    seriesOccurrences.push(...expanded);
  }

  const occurrences = [...oneOffOccurrences, ...seriesOccurrences].sort(
    (left, right) => new Date(left.startsAt).getTime() - new Date(right.startsAt).getTime(),
  );

  return {
    range,
    oneOffEvents: filteredOneOffEvents,
    seriesRecords: filteredSeriesRecords,
    exceptionsBySeriesId,
    occurrences,
  };
};

const listProjectCalendarForUser = (user, projectId, { start = null, end = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  const collections = loadCalendarCollectionsForUser(user, {
    projectId: normalizeProjectId(projectId),
    start,
    end,
  });
  return { status: 200, ...collections };
};

const listPersonalCalendarForUser = (user, { start = null, end = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const collections = loadCalendarCollectionsForUser(user, {
    projectId: null,
    start,
    end,
  });
  return { status: 200, ...collections };
};

const createCalendarEventForUser = (user, payload, { projectId = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  if (projectId) {
    const access = resolveProjectAccessForUser(user, projectId);
    if (access.status !== 200) {
      return access;
    }
  }

  const normalized = normalizeCalendarEventInput(payload);
  if (normalized.status !== 200) {
    return normalized;
  }

  const id = `evt_${randomUUID()}`;
  const timestamp = nowIso();
  insertCalendarEventStmt.run(
    id,
    projectId,
    normalized.input.title,
    normalized.input.description,
    normalized.input.startsAt,
    normalized.input.endsAt,
    normalized.input.allDay ? 1 : 0,
    normalized.input.location,
    normalized.input.timezone,
    JSON.stringify(normalized.input.attendees || []),
    JSON.stringify(normalized.input.alerts || []),
    normalized.input.source,
    normalized.input.sourceText,
    user.id,
    user.id,
    timestamp,
    timestamp,
  );

  const created = getCalendarEventByIdStmt.get(id);
  const event = created ? toCalendarEventRecord(created) : null;
  if (!event) {
    return { status: 500, error: 'Calendar event creation failed.' };
  }

  const notifications = [];
  if (event.projectId) {
    const recipients = listProjectNotificationRecipients(event.projectId, user.id);
    for (const recipientId of recipients) {
      notifications.push({
        userId: recipientId,
        projectId: event.projectId,
        type: 'calendar.event.created',
        title: `Calendar event created: ${event.title}`,
        body: `${user.name || user.email} added a project event.`,
        link: {
          entityType: 'calendar_event',
          eventId: event.id,
          projectId: event.projectId,
        },
      });
    }
  }

  applyMutationSideEffects({
    activity: {
      projectId: event.projectId,
      actorUserId: user.id,
      type: 'event.created',
      entityType: 'event',
      entityId: event.id,
      summary: `${user.name || user.email} created event "${event.title}"`,
      payload: {
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        link: defaultDeepLink(event.projectId, 'event', event.id),
      },
    },
    notifications,
  });

  return { status: 200, event };
};

const updateCalendarEventForUser = (user, eventId, payload, { expectedProjectId = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveCalendarEventForUser(user, eventId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const current = resolved.event;
  const currentProjectId = normalizeProjectId(current.project_id || '');
  if (expectedProjectId !== null && normalizeProjectId(expectedProjectId || '') !== currentProjectId) {
    return { status: 404, error: 'Calendar event not found for this scope.' };
  }

  if (!current.project_id && current.created_by_user_id !== user.id && user.hub_role !== 'owner') {
    return { status: 403, error: 'Forbidden: only the creator can update personal events.' };
  }

  const normalized = normalizeCalendarEventInput(payload, current);
  if (normalized.status !== 200) {
    return normalized;
  }

  const timestamp = nowIso();
  updateCalendarEventStmt.run(
    normalized.input.title,
    normalized.input.description,
    normalized.input.startsAt,
    normalized.input.endsAt,
    normalized.input.allDay ? 1 : 0,
    normalized.input.location,
    normalized.input.timezone,
    JSON.stringify(normalized.input.attendees || []),
    JSON.stringify(normalized.input.alerts || []),
    normalized.input.source,
    normalized.input.sourceText,
    user.id,
    timestamp,
    eventId,
  );

  const updated = getCalendarEventByIdStmt.get(eventId);
  const event = updated ? toCalendarEventRecord(updated) : null;
  if (!event) {
    return { status: 500, error: 'Calendar event update failed.' };
  }

  const notifications = [];
  if (event.projectId) {
    const recipients = listProjectNotificationRecipients(event.projectId, user.id);
    for (const recipientId of recipients) {
      notifications.push({
        userId: recipientId,
        projectId: event.projectId,
        type: 'calendar.event.updated',
        title: `Calendar event updated: ${event.title}`,
        body: `${user.name || user.email} updated a project event.`,
        link: {
          entityType: 'calendar_event',
          eventId: event.id,
          projectId: event.projectId,
        },
      });
    }
  }

  applyMutationSideEffects({
    activity: {
      projectId: event.projectId,
      actorUserId: user.id,
      type: 'event.updated',
      entityType: 'event',
      entityId: event.id,
      summary: `${user.name || user.email} updated event "${event.title}"`,
      payload: {
        startsAt: event.startsAt,
        endsAt: event.endsAt,
      },
    },
    notifications,
  });

  return { status: 200, event };
};

const deleteCalendarEventForUser = (user, eventId, { expectedProjectId = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  const resolved = resolveCalendarEventForUser(user, eventId);
  if (resolved.status !== 200) {
    return resolved;
  }

  const current = resolved.event;
  const currentProjectId = normalizeProjectId(current.project_id || '');
  if (expectedProjectId !== null && normalizeProjectId(expectedProjectId || '') !== currentProjectId) {
    return { status: 404, error: 'Calendar event not found for this scope.' };
  }

  if (!current.project_id && current.created_by_user_id !== user.id && user.hub_role !== 'owner') {
    return { status: 403, error: 'Forbidden: only the creator can delete personal events.' };
  }

  const deleted = deleteCalendarEventStmt.run(eventId);
  if (!deleted?.changes) {
    return { status: 404, error: 'Calendar event not found.' };
  }

  applyMutationSideEffects({
    activity: {
      projectId: current.project_id || null,
      actorUserId: user.id,
      type: 'event.deleted',
      entityType: 'event',
      entityId: eventId,
      summary: `${user.name || user.email} deleted event "${current.title}"`,
      payload: {
        startsAt: current.starts_at,
        endsAt: current.ends_at,
      },
    },
  });

  return { status: 200, deleted: true };
};

const createCalendarSeriesForUser = (user, payload, { projectId = null } = {}) => {
  if (projectId) {
    const access = resolveProjectAccessForUser(user, projectId);
    if (access.status !== 200) {
      return access;
    }
  }

  const title = normalizeText(payload?.title);
  const timezone = normalizeText(payload?.timezone || HUB_DEFAULT_TIMEZONE) || HUB_DEFAULT_TIMEZONE;
  const parsedDtstartLocal = parseLocalDateTime(normalizeText(payload?.dtstartLocal));
  const dtstartLocal = parsedDtstartLocal ? formatLocalDateTime(parsedDtstartLocal) : '';
  const durationMinutes = Number(payload?.durationMinutes);
  const rrule = normalizeText(payload?.rrule);
  const parsedRRule = parseRRule(rrule);
  const source = normalizeCalendarSource(payload?.source, 'nlp');
  const sourceText = normalizeNullableText(payload?.sourceText, { max: 4000 });
  const attendees = normalizeCalendarAttendees(payload?.attendees);
  const alerts = normalizeCalendarAlerts(payload?.alerts);
  const exceptions = Array.isArray(payload?.exceptions) ? payload.exceptions : [];

  if (!title) {
    return { status: 400, error: 'title is required for recurring series.' };
  }
  if (!isValidIanaTimezone(timezone)) {
    return { status: 400, error: 'timezone must be a valid IANA timezone.' };
  }
  if (!dtstartLocal) {
    return { status: 400, error: 'dtstartLocal must be a valid local datetime (YYYY-MM-DDTHH:MM:SS).' };
  }
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
    return { status: 400, error: 'durationMinutes must be a positive integer.' };
  }
  if (!rrule || !parsedRRule.FREQ || (parsedRRule.UNTIL && !parseRRuleUntilToIso(parsedRRule.UNTIL))) {
    return { status: 400, error: 'rrule is required and must include FREQ.' };
  }

  const id = `ser_${randomUUID()}`;
  const timestamp = nowIso();
  insertCalendarSeriesStmt.run(
    id,
    projectId,
    title,
    normalizeNullableText(payload?.description, { max: 5000 }),
    normalizeNullableText(payload?.location, { max: 500 }),
    timezone,
    dtstartLocal,
    durationMinutes,
    normalizeBoolean(payload?.allDay, false) ? 1 : 0,
    rrule,
    source,
    sourceText,
    JSON.stringify(attendees || []),
    JSON.stringify(alerts || []),
    user.id,
    user.id,
    timestamp,
    timestamp,
  );

  for (const exception of exceptions) {
    const parsedExceptionLocal = parseLocalDateTime(normalizeText(String(exception || '')));
    if (!parsedExceptionLocal) {
      continue;
    }
    const exceptionLocal = formatLocalDateTime(parsedExceptionLocal);
    insertCalendarSeriesExceptionStmt.run(
      `srex_${randomUUID()}`,
      id,
      exceptionLocal,
      'skip',
      null,
      null,
      null,
      null,
      null,
      timestamp,
      timestamp,
    );
  }

  const created = getCalendarSeriesByIdStmt.get(id);
  const series = created ? toCalendarSeriesRecord(created) : null;
  if (!series) {
    return { status: 500, error: 'Calendar series creation failed.' };
  }

  const notifications = [];
  if (series.projectId) {
    const recipients = listProjectNotificationRecipients(series.projectId, user.id);
    for (const recipientId of recipients) {
      notifications.push({
        userId: recipientId,
        projectId: series.projectId,
        type: 'calendar.series.created',
        title: `Recurring event created: ${series.title}`,
        body: `${user.name || user.email} added a recurring schedule.`,
        link: {
          entityType: 'calendar_series',
          seriesId: series.id,
          projectId: series.projectId,
        },
      });
    }
  }

  applyMutationSideEffects({
    activity: {
      projectId: series.projectId,
      actorUserId: user.id,
      type: 'series.created',
      entityType: 'series',
      entityId: series.id,
      summary: `${user.name || user.email} created recurring series "${series.title}"`,
      payload: {
        seriesId: series.id,
        rrule: series.rrule,
        link: defaultDeepLink(series.projectId, 'series', series.id),
      },
    },
    notifications,
  });

  return { status: 200, series };
};

const inferAnchorDateFromParsed = (parsed, sourceText, timezone) => {
  const warnings = Array.isArray(parsed?.warnings) ? parsed.warnings : [];
  for (const warning of warnings) {
    const candidate = normalizeIsoDate(warning?.details?.anchorDateISO);
    if (candidate) {
      return candidate;
    }
  }

  const source = normalizeText(sourceText || '');
  const startMatch = source.match(/\b(?:starting|from)\s+(\d{4}-\d{2}-\d{2})\b/i);
  if (startMatch && normalizeIsoDate(startMatch[1])) {
    return startMatch[1];
  }

  return localDateInTimezone(new Date(), timezone || HUB_DEFAULT_TIMEZONE);
};

const buildIngestLocalTiming = ({ parsed, timezone, sourceText }) => {
  const fields = parsed?.fields || {};
  const recurrence = fields.recurrence || {};
  const hasRecurrence = Boolean(normalizeText(recurrence.frequency));

  const dateFromFields = normalizeIsoDate(fields.date);
  const date = dateFromFields || (hasRecurrence ? inferAnchorDateFromParsed(parsed, sourceText, timezone) : localDateInTimezone(new Date(), timezone));
  const time = normalizeIsoTime(fields.time);
  const allDay = !time;
  const hour = allDay ? 0 : Number(time.split(':')[0]);
  const minute = allDay ? 0 : Number(time.split(':')[1]);
  const startLocal = formatLocalDateTime({
    date,
    hour,
    minute,
    second: 0,
  });

  const endTime = normalizeIsoTime(fields.end_time);
  const parsedDuration = Number(fields.duration_minutes);
  const durationMinutes = Number.isInteger(parsedDuration) && parsedDuration > 0
    ? parsedDuration
    : endTime
      ? null
      : allDay
        ? 24 * 60
        : 60;

  let endsAtLocal = null;
  if (endTime) {
    const endHour = Number(endTime.split(':')[0]);
    const endMinute = Number(endTime.split(':')[1]);
    let endDate = date;
    if (endHour < hour || (endHour === hour && endMinute <= minute)) {
      endDate = addDaysIsoDate(date, 1);
    }
    endsAtLocal = formatLocalDateTime({
      date: endDate,
      hour: endHour,
      minute: endMinute,
      second: 0,
    });
  } else if (durationMinutes) {
    const startUtc = new Date(`${date}T${pad2(hour)}:${pad2(minute)}:00Z`);
    const endUtc = new Date(startUtc.getTime() + durationMinutes * 60 * 1000);
    const endDate = `${endUtc.getUTCFullYear()}-${pad2(endUtc.getUTCMonth() + 1)}-${pad2(endUtc.getUTCDate())}`;
    endsAtLocal = formatLocalDateTime({
      date: endDate,
      hour: endUtc.getUTCHours(),
      minute: endUtc.getUTCMinutes(),
      second: 0,
    });
  }

  return {
    date,
    time,
    allDay,
    startLocal,
    endsAtLocal,
    durationMinutes: durationMinutes || null,
  };
};

const ingestCalendarForUser = (user, payload, { projectId = null } = {}) => {
  const providerCheck = ensureCalendarProviderReady();
  if (providerCheck.status !== 200) {
    return providerCheck;
  }

  if (projectId) {
    const access = resolveProjectAccessForUser(user, projectId);
    if (access.status !== 200) {
      return access;
    }
  }

  const parsed = payload?.parsed;
  if (!parsed || typeof parsed !== 'object') {
    return { status: 400, error: 'parsed payload is required for calendar ingest.' };
  }

  const fields = parsed.fields || {};
  const timezone = normalizeText(payload?.options?.timezone || parsed?.meta?.timezone || HUB_DEFAULT_TIMEZONE) || HUB_DEFAULT_TIMEZONE;
  const sourceText = normalizeNullableText(payload?.sourceText || payload?.source_text || null, { max: 4000 });
  const title = normalizeNullableText(fields.title, { max: 240 }) || 'Untitled Event';
  const recurrence = fields.recurrence || {};
  const hasRecurrence = Boolean(normalizeText(recurrence.frequency));
  const timing = buildIngestLocalTiming({ parsed, timezone, sourceText });
  const attendees = normalizeCalendarAttendees(fields.attendees);
  const alerts = normalizeCalendarAlerts(fields.alerts);
  const warnings = Array.isArray(parsed?.warnings) ? parsed.warnings : [];

  if (!hasRecurrence) {
    const startsAt =
      utcIsoFromLocalDateTime({
        date: timing.date,
        hour: parseLocalDateTime(timing.startLocal)?.hour || 0,
        minute: parseLocalDateTime(timing.startLocal)?.minute || 0,
        second: 0,
        timezone,
      }) || nowIso();
    const endsAt = timing.endsAtLocal
      ? utcIsoFromLocalDateTime({
        date: parseLocalDateTime(timing.endsAtLocal)?.date,
        hour: parseLocalDateTime(timing.endsAtLocal)?.hour || 0,
        minute: parseLocalDateTime(timing.endsAtLocal)?.minute || 0,
        second: 0,
        timezone,
      })
      : null;

    const created = createCalendarEventForUser(
      user,
      {
        title,
        description: normalizeNullableText(fields.description, { max: 5000 }) || null,
        startsAt,
        endsAt,
        allDay: timing.allDay,
        location: fields.location,
        timezone,
        attendees,
        alerts,
        source: 'nlp',
        sourceText,
      },
      { projectId },
    );
    if (created.status !== 200) {
      return created;
    }
    return {
      status: 200,
      created: [
        toCalendarOccurrenceRecord({
          occurrenceId: `occ_event_${created.event.id}`,
          seriesId: null,
          eventId: created.event.id,
          title: created.event.title,
          startsAt: created.event.startsAt,
          endsAt: created.event.endsAt,
          allDay: created.event.allDay,
          location: created.event.location,
          description: created.event.description,
          source: 'oneoff',
          timezone: created.event.timezone,
          attendees: created.event.attendees,
          alerts: created.event.alerts,
          isException: false,
        }),
      ],
      warnings,
    };
  }

  const rrule = buildRRuleFromRecurrence({
    recurrence,
    timezone,
    localStart: timing.startLocal,
  });
  if (!rrule) {
    return { status: 400, error: 'Unable to derive recurrence rule from parsed payload.' };
  }

  const recurrenceExceptions = Array.isArray(recurrence.exceptions) ? recurrence.exceptions : [];
  const exceptionLocalStarts = recurrenceExceptions
    .map((isoDate) => normalizeIsoDate(isoDate))
    .filter(Boolean)
    .map((isoDate) => {
      const parsedStart = parseLocalDateTime(timing.startLocal);
      return formatLocalDateTime({
        date: isoDate,
        hour: parsedStart?.hour || 0,
        minute: parsedStart?.minute || 0,
        second: parsedStart?.second || 0,
      });
    });

  const createdSeries = createCalendarSeriesForUser(
    user,
    {
      title,
      description: normalizeNullableText(fields.description, { max: 5000 }) || null,
      location: fields.location,
      timezone,
      dtstartLocal: timing.startLocal,
      durationMinutes: timing.durationMinutes || 60,
      allDay: timing.allDay,
      rrule,
      source: 'nlp',
      sourceText,
      attendees,
      alerts,
      exceptions: exceptionLocalStarts,
    },
    { projectId },
  );
  if (createdSeries.status !== 200) {
    return createdSeries;
  }

  const firstOccurrences = expandSeriesOccurrences({
    series: createdSeries.series,
    exceptions: listCalendarSeriesExceptionsBySeriesStmt.all(createdSeries.series.id).map(toCalendarSeriesExceptionRecord),
    rangeStartIso: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    rangeEndIso: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
    limit: 10,
  });

  return {
    status: 200,
    created: firstOccurrences,
    series: createdSeries.series,
    warnings,
  };
};

const escapeIcsText = (value) =>
  String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');

const toIcsDateTime = (isoTimestamp) => {
  const iso = new Date(isoTimestamp).toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
};

const toIcsDate = (isoTimestamp) => new Date(isoTimestamp).toISOString().slice(0, 10).replace(/-/g, '');

const nextDayIcsDate = (isoTimestamp) => {
  const date = new Date(isoTimestamp);
  date.setUTCDate(date.getUTCDate() + 1);
  return toIcsDate(date.toISOString());
};

const buildCalendarIcs = ({ calendarName, events = [], oneOffEvents = [], seriesRecords = [], exceptionsBySeriesId = {} }) => {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Eshaan OS Hub//Calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ];

  const stamp = toIcsDateTime(nowIso());
  const oneOffList = oneOffEvents.length > 0 ? oneOffEvents : events;
  for (const event of oneOffList) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(`${event.id}@eshaan-os`)}`);
    lines.push(`DTSTAMP:${stamp}`);
    if (event.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${toIcsDate(event.startsAt)}`);
      lines.push(`DTEND;VALUE=DATE:${nextDayIcsDate(event.endsAt || event.startsAt)}`);
    } else {
      lines.push(`DTSTART:${toIcsDateTime(event.startsAt)}`);
      if (event.endsAt) {
        lines.push(`DTEND:${toIcsDateTime(event.endsAt)}`);
      }
    }
    lines.push(`SUMMARY:${escapeIcsText(event.title)}`);
    if (event.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    }
    if (event.location) {
      lines.push(`LOCATION:${escapeIcsText(event.location)}`);
    }
    lines.push('END:VEVENT');
  }

  for (const series of seriesRecords) {
    const parsed = parseLocalDateTime(series.dtstartLocal);
    if (!parsed) {
      continue;
    }
    const startIso = utcIsoFromLocalDateTime({
      date: parsed.date,
      hour: parsed.hour,
      minute: parsed.minute,
      second: parsed.second,
      timezone: series.timezone,
    });
    if (!startIso) {
      continue;
    }

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(`${series.id}@eshaan-os`)}`);
    lines.push(`DTSTAMP:${stamp}`);
    if (series.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${parsed.date.replace(/-/g, '')}`);
      lines.push(`DTEND;VALUE=DATE:${addDaysIsoDate(parsed.date, 1).replace(/-/g, '')}`);
    } else {
      lines.push(`DTSTART:${toIcsDateTime(startIso)}`);
      const endIso = new Date(new Date(startIso).getTime() + Math.max(1, series.durationMinutes) * 60 * 1000).toISOString();
      lines.push(`DTEND:${toIcsDateTime(endIso)}`);
    }
    lines.push(`RRULE:${series.rrule}`);

    const exceptions = exceptionsBySeriesId[series.id] || [];
    const exDates = [];
    for (const exception of exceptions) {
      if (exception.kind !== 'skip') {
        continue;
      }
      const parsedException = parseLocalDateTime(exception.exceptionDtstartLocal);
      if (!parsedException) {
        continue;
      }
      if (series.allDay) {
        exDates.push(parsedException.date.replace(/-/g, ''));
        continue;
      }
      const exceptionIso = utcIsoFromLocalDateTime({
        date: parsedException.date,
        hour: parsedException.hour,
        minute: parsedException.minute,
        second: parsedException.second,
        timezone: series.timezone,
      });
      if (exceptionIso) {
        exDates.push(toIcsDateTime(exceptionIso));
      }
    }
    if (exDates.length > 0) {
      lines.push(series.allDay ? `EXDATE;VALUE=DATE:${exDates.join(',')}` : `EXDATE:${exDates.join(',')}`);
    }

    lines.push(`SUMMARY:${escapeIcsText(series.title)}`);
    if (series.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(series.description)}`);
    }
    if (series.location) {
      lines.push(`LOCATION:${escapeIcsText(series.location)}`);
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
};

const listProjectTimelineForUser = (user, projectId, { limit = 50, cursor = null } = {}) => {
  const access = resolveProjectAccessForUser(user, projectId);
  if (access.status !== 200) {
    return access;
  }

  const safeLimit = normalizeLimit(limit, 50, 1, 100);
  const fetchLimit = safeLimit + 1;
  const parsedCursor = parseTimelineCursor(cursor);
  const rows = parsedCursor
    ? listProjectTimelineWithCursorStmt.all(
      normalizeProjectId(projectId),
      parsedCursor.createdAt,
      parsedCursor.createdAt,
      parsedCursor.id,
      fetchLimit,
    )
    : listProjectTimelineStmt.all(normalizeProjectId(projectId), fetchLimit);

  const page = rows.slice(0, safeLimit).map(toTimelineRecord);
  const hasMore = rows.length > safeLimit;
  const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].cursor : null;
  return {
    status: 200,
    timeline: page,
    pageInfo: {
      hasMore,
      nextCursor,
    },
  };
};

const listNotificationsForUser = (user, { limit = 100, unreadOnly = false } = {}) => {
  const safeLimit = normalizeLimit(limit, 100, 1, 250);
  const rows = listNotificationsByUserStmt.all(user.id, safeLimit).map(toNotificationRecord);
  const notifications = unreadOnly ? rows.filter((row) => !row.readAt) : rows;
  return {
    status: 200,
    notifications,
  };
};

const markNotificationReadForUser = (user, notificationId) => {
  const existing = getNotificationByIdStmt.get(notificationId, user.id);
  if (!existing) {
    return { status: 404, error: 'Notification not found.' };
  }

  if (!existing.read_at) {
    markNotificationReadStmt.run(nowIso(), notificationId, user.id);
  }

  const refreshed = getNotificationByIdStmt.get(notificationId, user.id);
  return {
    status: 200,
    notification: toNotificationRecord(refreshed),
  };
};

const sqliteTasksProvider = {
  id: 'sqlite',
  listProjectTasks: (user, projectId, filters) => listProjectTasksForUser(user, projectId, filters),
  listMyTasks: (user, filters) => listMyTasksForUser(user, filters),
  createProjectTask: (user, projectId, payload) => createProjectTaskForUser(user, projectId, payload),
  createPersonalTask: (user, payload) => createPersonalTaskForUser(user, payload),
  updateTask: (user, taskId, payload, options) => updateTaskForUser(user, taskId, payload, options),
  deleteTask: (user, taskId, options) => deleteTaskForUser(user, taskId, options),
  completeTask: (user, taskId, options) => completeTaskForUser(user, taskId, options),
  reopenTask: (user, taskId, options) => reopenTaskForUser(user, taskId, options),
  startTimer: (user, taskId) => startTaskTimerForUser(user, taskId),
  stopTimer: (user, taskId, payload) => stopTaskTimerForUser(user, taskId, payload),
  listTimeEntries: (user, taskId) => listTaskTimeEntriesForUser(user, taskId),
};

const sqliteCalendarProvider = {
  id: 'sqlite',
  listProjectCalendar: (user, projectId, range) => listProjectCalendarForUser(user, projectId, range),
  listPersonalCalendar: (user, range) => listPersonalCalendarForUser(user, range),
  createProjectEvent: (user, projectId, payload) => createCalendarEventForUser(user, payload, { projectId }),
  createPersonalEvent: (user, payload) => createCalendarEventForUser(user, payload, { projectId: null }),
  ingestProjectCalendar: (user, projectId, payload) => ingestCalendarForUser(user, payload, { projectId }),
  ingestPersonalCalendar: (user, payload) => ingestCalendarForUser(user, payload, { projectId: null }),
  updateProjectEvent: (user, eventId, payload, options) => updateCalendarEventForUser(user, eventId, payload, options),
  deleteProjectEvent: (user, eventId, options) => deleteCalendarEventForUser(user, eventId, options),
  buildIcs: ({ calendarName, oneOffEvents, seriesRecords, exceptionsBySeriesId }) =>
    buildCalendarIcs({ calendarName, oneOffEvents, seriesRecords, exceptionsBySeriesId }),
};

const tasksProvidersById = {
  sqlite: sqliteTasksProvider,
};

const calendarProvidersById = {
  sqlite: sqliteCalendarProvider,
};

const activeTasksProvider = tasksProvidersById[TASKS_PROVIDER] || null;
const activeCalendarProvider = calendarProvidersById[CALENDAR_PROVIDER] || null;

const deleteProjectLocalData = (ownerUser, projectId) => {
  const project = projectExistsStmt.get(projectId);
  if (!project) {
    return { status: 404, error: 'Project not found.' };
  }

  try {
    db.exec('BEGIN');
    deleteProjectRecoveryJobsBySnapshotStmt.run(projectId);
    deleteProjectRecoveryJobsStmt.run(projectId);
    deleteProjectNoteViewsStmt.run(projectId);
    deleteProjectNoteRevisionsStmt.run(projectId);
    deleteProjectNotesStmt.run(projectId);
    deleteProjectSnapshotsStmt.run(projectId);
    deleteProjectInvitesStmt.run(projectId);
    deleteProjectMembershipsStmt.run(projectId);
    deleteProjectAuditEventsStmt.run(projectId);
    const deleted = deleteProjectStmt.run(projectId);
    db.exec('COMMIT');

    if (!deleted?.changes) {
      return { status: 404, error: 'Project not found.' };
    }
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // No-op rollback fallback.
    }
    return {
      status: 500,
      error: error instanceof Error ? error.message : 'Failed to delete project data.',
    };
  }

  // TODO: external OpenProject/Nextcloud resources are intentionally not deleted here.
  recordAuditEvent(ownerUser.id, 'project.delete', {
    targetType: 'project',
    targetId: projectId,
    deletedLocalMappingsOnly: true,
  });

  return { status: 200, deleted: true };
};

const deleteInviteById = (ownerUser, inviteId) => {
  const deleted = deleteInviteByIdStmt.run(inviteId);
  if (!deleted?.changes) {
    return { status: 404, error: 'Invite not found.' };
  }

  recordAuditEvent(ownerUser.id, 'invite.delete', {
    targetType: 'invite',
    targetId: inviteId,
  });
  return { status: 200, deleted: true };
};

const checkOpenProjectIntegrationHealth = async () => {
  if (!OPENPROJECT_BASE_URL || !OPENPROJECT_TOKEN) {
    return {
      status: 503,
      payload: {
        status: 'error',
        ok: false,
        message: 'Missing OPENPROJECT_BASE_URL or OPENPROJECT_TOKEN.',
      },
    };
  }

  try {
    const response = await openProjectRequest('');

    if (!response.ok) {
      const upstreamPayload = await response.json().catch(() => ({}));
      const detail = openProjectErrorMessage(upstreamPayload);
      return {
        status: 502,
        payload: {
          status: 'error',
          ok: false,
          message: detail
            ? `OpenProject health check failed (${response.status}): ${detail}`
            : `OpenProject health check failed (${response.status}).`,
        },
      };
    }

    return {
      status: 200,
      payload: {
        status: 'ok',
        ok: true,
        message: 'OpenProject integration reachable.',
      },
    };
  } catch (error) {
    const mapped = mapOpenProjectRequestError(error, 'Unable to reach OpenProject integration endpoint.');
    return {
      status: mapped.status,
      payload: {
        status: 'error',
        ok: false,
        message: mapped.error,
      },
    };
  }
};

const checkNextcloudIntegrationHealth = async () => {
  if (!NEXTCLOUD_BASE_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_PASSWORD) {
    return {
      status: 503,
      payload: {
        status: 'error',
        ok: false,
        message: 'Missing NEXTCLOUD_BASE_URL, NEXTCLOUD_USER, or NEXTCLOUD_APP_PASSWORD.',
      },
    };
  }

  try {
    const response = await nextcloudDavRequest('/', {
      method: 'PROPFIND',
      headers: {
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: nextcloudPropfindPayload,
    });

    if (![200, 207].includes(response.status)) {
      return {
        status: 502,
        payload: {
          status: 'error',
          ok: false,
          message: `Nextcloud health check failed (${response.status}).`,
        },
      };
    }

    return {
      status: 200,
      payload: {
        status: 'ok',
        ok: true,
        message: 'Nextcloud integration reachable.',
      },
    };
  } catch (error) {
    const mapped = mapNextcloudRequestError(error, 'Unable to reach Nextcloud integration endpoint.');
    return {
      status: mapped.status,
      payload: {
        status: 'error',
        ok: false,
        message: mapped.error,
      },
    };
  }
};

const listProjectNotes = (user, projectId, searchQuery) => {
  const query = normalizeText(searchQuery);
  const rows = query
    ? searchNotesByProjectStmt.all(projectId, `%${query}%`, `%${query}%`)
    : listNotesByProjectStmt.all(projectId);

  const viewRows = listNoteViewsByUserStmt.all(user.id);
  const noteViewMap = new Map(viewRows.map((row) => [row.note_id, row.last_viewed_revision_id]));
  return rows.map((row) => toNoteRecordForUser(row, user.id, noteViewMap));
};

const createProjectNote = (user, projectId, payload) => {
  const title = normalizeText(payload?.title);
  if (!title) {
    return { status: 400, error: 'Note title is required.' };
  }

  const lexicalState = parseLexicalState(payload?.lexicalState);
  const contentJson = JSON.stringify(lexicalState);
  const contentText = lexicalStateToText(lexicalState);
  const timestamp = nowIso();
  const revisionId = `rev_${randomUUID()}`;
  const contentHash = hashNoteContent(title, contentJson, contentText);
  const note = {
    id: `note_${randomUUID()}`,
    projectId,
    title,
    lexicalState,
    excerpt: contentText.slice(0, 220),
    createdByUserId: user.id,
    updatedByUserId: user.id,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  insertNoteStmt.run(
    note.id,
    note.projectId,
    note.title,
    contentJson,
    contentText,
    user.id,
    user.id,
    timestamp,
    timestamp,
  );

  writeNoteRevisionBoundary({
    user,
    projectId,
    noteId: note.id,
    revisionId,
    actor: user.email,
    timestamp,
    plainText: contentText,
    contentHash,
    lexicalState,
  });

  const refreshed = getNoteByIdStmt.get(note.id, projectId);
  recordAuditEvent(user.id, 'note.create', {
    projectId,
    targetType: 'note',
    targetId: note.id,
    title,
    revisionId,
  });
  applyMutationSideEffects({
    activity: {
      projectId,
      actorUserId: user.id,
      type: 'note.created',
      entityType: 'note',
      entityId: note.id,
      summary: `${user.name || user.email} created note "${title}"`,
      payload: {
        noteId: note.id,
        link: defaultDeepLink(projectId, 'note', note.id),
      },
    },
    notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
      userId: recipientId,
      projectId,
      type: 'note.updated',
      title: `Note updated: ${title}`,
      body: `${user.name || user.email} created a note.`,
      link: {
        entityType: 'note',
        noteId: note.id,
        projectId,
      },
    })),
  });
  return { status: 200, note: refreshed ? toNoteRecordForUser(refreshed, user.id) : note };
};

const updateProjectNote = (user, projectId, noteId, payload) => {
  const existing = getNoteByIdStmt.get(noteId, projectId);
  if (!existing) {
    return { status: 404, error: 'Note not found.' };
  }

  const shouldArchive = payload?.archived === true;
  if (shouldArchive) {
    const timestamp = nowIso();
    archiveNoteStmt.run(timestamp, user.id, timestamp, noteId, projectId);
    recordAuditEvent(user.id, 'note.archive', {
      projectId,
      targetType: 'note',
      targetId: noteId,
      title: existing.title,
    });
    applyMutationSideEffects({
      activity: {
        projectId,
        actorUserId: user.id,
        type: 'note.archived',
        entityType: 'note',
        entityId: noteId,
        summary: `${user.name || user.email} archived note "${existing.title}"`,
        payload: {
          noteId,
          link: defaultDeepLink(projectId, 'note', noteId),
        },
      },
    });
    return { status: 200, note: null };
  }

  const title = normalizeText(payload?.title) || existing.title;
  const lexicalState = payload?.lexicalState ? parseLexicalState(payload.lexicalState) : parseNoteState(existing.content_json);
  const contentJson = JSON.stringify(lexicalState);
  const contentText = normalizeText(payload?.plainText) || lexicalStateToText(lexicalState);
  const timestamp = nowIso();
  const revisionId = normalizeText(payload?.revisionId) || null;
  const contentHash = normalizeText(payload?.contentHash) || hashNoteContent(title, contentJson, contentText);

  updateNoteStmt.run(
    title,
    contentJson,
    contentText,
    user.id,
    timestamp,
    noteId,
    projectId,
  );

  if (revisionId) {
    writeNoteRevisionBoundary({
      user,
      projectId,
      noteId,
      revisionId,
      actor: user.email,
      timestamp,
      plainText: contentText,
      contentHash,
      lexicalState,
    });
  }

  const refreshed = getNoteByIdStmt.get(noteId, projectId);
  if (!refreshed) {
    return { status: 500, error: 'Note update failed.' };
  }

  recordAuditEvent(user.id, 'note.update', {
    projectId,
    targetType: 'note',
    targetId: noteId,
    title,
    revisionId: revisionId || null,
  });
  applyMutationSideEffects({
    activity: {
      projectId,
      actorUserId: user.id,
      type: 'note.updated',
      entityType: 'note',
      entityId: noteId,
      summary: `${user.name || user.email} updated note "${title}"`,
      payload: {
        noteId,
        revisionId: revisionId || null,
        link: defaultDeepLink(projectId, 'note', noteId),
      },
    },
    notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
      userId: recipientId,
      projectId,
      type: 'note.updated',
      title: `Note updated: ${title}`,
      body: `${user.name || user.email} updated a note.`,
      link: {
        entityType: 'note',
        noteId,
        projectId,
      },
    })),
  });

  return { status: 200, note: toNoteRecordForUser(refreshed, user.id) };
};

const createProjectNoteSnapshot = (user, projectId, noteId, payload) => {
  const existing = getNoteByIdStmt.get(noteId, projectId);
  if (!existing) {
    return { status: 404, error: 'Note not found.' };
  }

  const title = normalizeText(payload?.title) || existing.title;
  const lexicalState = payload?.lexicalState ? parseLexicalState(payload.lexicalState) : parseNoteState(existing.content_json);
  const contentJson = JSON.stringify(lexicalState);
  const plainText = normalizeText(payload?.plainText) || lexicalStateToText(lexicalState);
  const revisionId = normalizeText(payload?.revisionId) || `rev_${randomUUID()}`;
  const actor = normalizeText(payload?.actor) || user.email;
  const timestamp = isIsoTimestamp(payload?.timestamp) ? payload.timestamp : nowIso();
  const contentHash = normalizeText(payload?.contentHash) || hashNoteContent(title, contentJson, plainText);

  updateNoteStmt.run(
    title,
    contentJson,
    plainText,
    user.id,
    timestamp,
    noteId,
    projectId,
  );

  writeNoteRevisionBoundary({
    user,
    projectId,
    noteId,
    revisionId,
    actor,
    timestamp,
    plainText,
    contentHash,
    lexicalState,
  });

  const refreshed = getNoteByIdStmt.get(noteId, projectId);
  if (!refreshed) {
    return { status: 500, error: 'Unable to persist note snapshot.' };
  }

  recordAuditEvent(user.id, 'note.snapshot', {
    projectId,
    targetType: 'note',
    targetId: noteId,
    revisionId,
  });
  applyMutationSideEffects({
    activity: {
      projectId,
      actorUserId: user.id,
      type: 'note.updated',
      entityType: 'note',
      entityId: noteId,
      summary: `${user.name || user.email} snapshotted note "${title}"`,
      payload: {
        noteId,
        revisionId,
        link: defaultDeepLink(projectId, 'note', noteId),
      },
    },
    notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
      userId: recipientId,
      projectId,
      type: 'note.updated',
      title: `Note updated: ${title}`,
      body: `${user.name || user.email} updated a note snapshot.`,
      link: {
        entityType: 'note',
        noteId,
        projectId,
      },
    })),
  });

  return { status: 200, note: toNoteRecordForUser(refreshed, user.id) };
};

const acknowledgeProjectNoteView = (user, projectId, noteId, payload) => {
  const existing = getNoteByIdStmt.get(noteId, projectId);
  if (!existing) {
    return { status: 404, error: 'Note not found.' };
  }

  const requestedRevisionId = normalizeText(payload?.revisionId) || existing.latest_revision_id || null;
  if (requestedRevisionId) {
    const revision = getNoteRevisionByIdStmt.get(requestedRevisionId, noteId);
    if (!revision && existing.latest_revision_id !== requestedRevisionId) {
      return { status: 404, error: 'Requested revision was not found for this note.' };
    }
  }

  upsertNoteView({
    userId: user.id,
    noteId,
    revisionId: requestedRevisionId,
    viewedAt: nowIso(),
  });

  const refreshed = getNoteByIdStmt.get(noteId, projectId);
  if (!refreshed) {
    return { status: 500, error: 'Unable to update note view status.' };
  }

  return { status: 200, note: toNoteRecordForUser(refreshed, user.id) };
};

const createProjectNoteNotifyEvent = (user, projectId, noteId, payload) => {
  const existing = getNoteByIdStmt.get(noteId, projectId);
  if (!existing) {
    return { status: 404, error: 'Note not found.' };
  }

  const event = {
    noteId,
    projectId,
    actor: user.email,
    timestamp: nowIso(),
    message: normalizeText(payload?.message) || null,
  };

  recordAuditEvent(user.id, 'note.notify', {
    projectId,
    targetType: 'note',
    targetId: noteId,
    revisionId: existing.latest_revision_id || null,
    message: event.message,
  });
  applyMutationSideEffects({
    activity: {
      projectId,
      actorUserId: user.id,
      type: 'note.updated',
      entityType: 'note',
      entityId: noteId,
      summary: `${user.name || user.email} notified collaborators about note activity`,
      payload: {
        noteId,
        message: event.message,
        link: defaultDeepLink(projectId, 'note', noteId),
      },
    },
    notifications: listProjectNotificationRecipients(projectId, user.id).map((recipientId) => ({
      userId: recipientId,
      projectId,
      type: 'note.updated',
      title: 'Note updated',
      body: `${user.name || user.email} shared a note update.`,
      link: {
        entityType: 'note',
        noteId,
        projectId,
      },
    })),
  });

  return { status: 200, event };
};

const createNoteCollaborationSession = (user, sessionSummary, projectId, noteId) => {
  if (!collabReady()) {
    return { status: 503, error: 'Collaboration service is not configured on the hub.' };
  }

  const note = getNoteByIdStmt.get(noteId, projectId);
  if (!note) {
    return { status: 404, error: 'Note not found.' };
  }

  let token;
  try {
    token = buildCollabSessionToken({ user, sessionSummary, projectId, noteId });
  } catch (error) {
    return { status: 503, error: error instanceof Error ? error.message : 'Unable to mint collaboration token.' };
  }

  console.log(
    JSON.stringify({
      ts: nowIso(),
      level: 'info',
      scope: 'hub-sidecar',
      message: 'collab.session.minted',
      projectId,
      noteId,
      roomId: noteId,
      actorHash: hashIdentityForLog(user.email || user.id),
    }),
  );

  return {
    status: 200,
    session: {
      roomId: noteId,
      websocketUrl: RESOLVED_HUB_COLLAB_WS_URL,
      token,
      expiresAt: new Date(Date.now() + HUB_COLLAB_TOKEN_TTL_SECONDS * 1000).toISOString(),
    },
  };
};

const registerSnapshot = (user, payload) => {
  const scope = payload?.scope === 'project' ? 'project' : 'global';
  const projectId = scope === 'project' ? normalizeProjectId(payload?.projectId) : null;
  const storageRef = normalizeText(payload?.storageRef);
  const note = normalizeText(payload?.note);

  if (scope === 'project' && !projectExistsStmt.get(projectId)) {
    return { status: 404, error: 'Project not found for snapshot.' };
  }

  if (!storageRef) {
    return { status: 400, error: 'Snapshot storageRef is required.' };
  }

  const snapshot = {
    id: `snap_${randomUUID()}`,
    projectId: scope === 'project' ? projectId : null,
    scope,
    storageRef,
    createdByUserId: user.id,
    createdAt: nowIso(),
    note: note || null,
  };

  insertSnapshotStmt.run(
    snapshot.id,
    snapshot.projectId,
    snapshot.scope,
    snapshot.storageRef,
    snapshot.createdByUserId,
    snapshot.createdAt,
    snapshot.note,
  );
  recordAuditEvent(user.id, 'snapshot.register', {
    projectId: snapshot.projectId,
    targetType: 'snapshot',
    targetId: snapshot.id,
    scope: snapshot.scope,
    storageRef: snapshot.storageRef,
  });
  return { status: 200, snapshot };
};

const invokeRecoveryWebhook = async (url, payload) => {
  if (!url) {
    return {
      ok: false,
      detail: { message: 'Recovery webhook is not configured.' },
    };
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({}));
    return {
      ok: response.ok,
      detail: {
        status: response.status,
        response: body,
      },
    };
  } catch (error) {
    return {
      ok: false,
      detail: { message: error instanceof Error ? error.message : 'Recovery webhook call failed.' },
    };
  }
};

const queueRecoveryJob = (user, payload) => {
  const action = payload.action;
  const projectId = payload.projectId ? normalizeProjectId(payload.projectId) : null;
  if (projectId && !projectExistsStmt.get(projectId)) {
    return { status: 404, error: 'Project not found for recovery action.' };
  }

  if (action === 'restore_snapshot') {
    const snapshotId = normalizeText(payload.snapshotId);
    if (!snapshotId) {
      return { status: 400, error: 'snapshotId is required for restore_snapshot.' };
    }
    const snapshot = getSnapshotByIdStmt.get(snapshotId);
    if (!snapshot) {
      return { status: 404, error: 'Snapshot not found.' };
    }

    return {
      status: 200,
      action,
      projectId: projectId || snapshot.project_id || null,
      snapshotId,
      fromIso: null,
      toIso: null,
      webhook: HUB_SNAPSHOT_RESTORE_WEBHOOK,
      webhookPayload: {
        snapshotId,
        projectId: projectId || snapshot.project_id || null,
        requestedAt: nowIso(),
        requestedBy: user.email,
        reason: normalizeText(payload.reason) || null,
      },
    };
  }

  if (action === 'revert_window') {
    const fromIso = normalizeText(payload.fromIso);
    const toIso = normalizeText(payload.toIso);
    if (!isIsoTimestamp(fromIso) || !isIsoTimestamp(toIso)) {
      return { status: 400, error: 'fromIso and toIso must be valid ISO timestamps.' };
    }
    if (new Date(fromIso).getTime() >= new Date(toIso).getTime()) {
      return { status: 400, error: 'fromIso must be before toIso.' };
    }

    return {
      status: 200,
      action,
      projectId: projectId || null,
      snapshotId: null,
      fromIso,
      toIso,
      webhook: HUB_REVERT_WINDOW_WEBHOOK,
      webhookPayload: {
        projectId: projectId || null,
        fromIso,
        toIso,
        requestedAt: nowIso(),
        requestedBy: user.email,
        reason: normalizeText(payload.reason) || null,
      },
    };
  }

  return { status: 400, error: 'Unknown recovery action.' };
};

const server = createServer(async (request, response) => {
  if (!request.url) {
    send(response, json(400, { error: 'Bad request.' }));
    return;
  }

  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const requestHost = (request.headers.host || '').toLowerCase();

  if (requestHost.startsWith('notes.eshaansood.org')) {
    response.writeHead(302, {
      Location: 'https://eshaansood.org',
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    });
    response.end();
    return;
  }

  if (request.method === 'OPTIONS') {
    send(response, json(204, {}));
    return;
  }

  const projectNotesCollectionMatch = requestUrl.pathname.match(/^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes$/);
  const projectItemMatch = requestUrl.pathname.match(/^\/api\/hub\/projects\/([a-z0-9-]{3,40})$/);
  const projectMembersCollectionMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/members$/,
  );
  const projectInvitesCollectionMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/invites$/,
  );
  const projectMemberItemMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/members\/(usr_[a-z0-9-]+)$/,
  );
  const projectNotesItemMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes\/(note_[a-z0-9-]+)$/,
  );
  const projectNoteCollabSessionMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes\/(note_[a-z0-9-]+)\/collab\/session$/,
  );
  const projectNoteSnapshotsMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes\/(note_[a-z0-9-]+)\/snapshots$/,
  );
  const projectNoteViewsMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes\/(note_[a-z0-9-]+)\/views$/,
  );
  const projectNoteNotifyMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/notes\/(note_[a-z0-9-]+)\/notify$/,
  );
  const projectTasksCollectionMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/tasks$/,
  );
  const projectTaskItemMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/tasks\/(task_[a-z0-9-]+)$/,
  );
  const projectTaskCompleteMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/tasks\/(task_[a-z0-9-]+)\/complete$/,
  );
  const projectTaskReopenMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/tasks\/(task_[a-z0-9-]+)\/reopen$/,
  );
  const projectCalendarCollectionMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/calendar$/,
  );
  const projectCalendarIngestMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/calendar\/ingest$/,
  );
  const projectCalendarItemMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/calendar\/(evt_[a-z0-9-]+)$/,
  );
  const projectCalendarIcsMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/calendar\.ics$/,
  );
  const taskTimerStartMatch = requestUrl.pathname.match(/^\/api\/hub\/tasks\/(task_[a-z0-9-]+)\/timer\/start$/);
  const taskTimerStopMatch = requestUrl.pathname.match(/^\/api\/hub\/tasks\/(task_[a-z0-9-]+)\/timer\/stop$/);
  const taskTimeEntriesMatch = requestUrl.pathname.match(/^\/api\/hub\/tasks\/(task_[a-z0-9-]+)\/time-entries$/);
  const projectOpenProjectWorkPackagesMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/openproject\/work-packages$/,
  );
  const projectOpenProjectWorkPackageItemMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/openproject\/work-packages\/([0-9]+)$/,
  );
  const projectNextcloudFilesMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/nextcloud\/files$/,
  );
  const projectNextcloudUploadMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/nextcloud\/upload$/,
  );
  const projectNextcloudDownloadMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/nextcloud\/download$/,
  );
  const projectIntegrationsStatusMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/integrations\/status$/,
  );
  const projectTimelineMatch = requestUrl.pathname.match(
    /^\/api\/hub\/projects\/([a-z0-9-]{3,40})\/timeline$/,
  );
  const edgeAuthorizeMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/authorize\/([a-z0-9-]+)$/);
  const edgeOpenMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/open\/([a-z0-9-]+)$/);
  const inviteItemMatch = requestUrl.pathname.match(/^\/api\/hub\/invites\/(inv_[a-z0-9-]+)$/);
  const notificationReadMatch = requestUrl.pathname.match(/^\/api\/hub\/notifications\/(ntf_[a-z0-9-]+)\/read$/);

  if (request.method === 'GET' && edgeAuthorizeMatch) {
    const serviceId = normalizeServiceId(edgeAuthorizeMatch[1]);
    if (!edgeServiceUrlById[serviceId]) {
      send(response, json(404, { error: 'Unknown service.' }));
      return;
    }

    const grant = parseEdgeGrantFromCookie(request, serviceId);
    if (!grant.ok) {
      send(response, json(401, { error: 'Owner edge access required.' }));
      return;
    }

    send(response, json(200, { ok: true }, { 'X-Hub-Edge-Auth': 'owner' }));
    return;
  }

  if (request.method === 'GET' && edgeOpenMatch) {
    const serviceId = normalizeServiceId(edgeOpenMatch[1]);
    const serviceUrl = edgeServiceUrlById[serviceId];
    const grantToken = normalizeText(requestUrl.searchParams.get('grant'));
    if (!serviceUrl) {
      send(response, json(404, { error: 'Unknown service.' }));
      return;
    }

    const grant = verifyEdgeGrantToken(grantToken, serviceId);
    if (!grant.ok) {
      send(response, json(403, { error: 'Edge grant is invalid or expired.' }));
      return;
    }

    response.writeHead(302, {
      Location: serviceUrl,
      'Set-Cookie': serializeCookie(HUB_EDGE_COOKIE_NAME, grantToken, HUB_EDGE_COOKIE_TTL_SECONDS),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    });
    response.end();
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/hub/edge/grants') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const serviceId = normalizeServiceId(payload?.serviceId);
    const serviceUrl = edgeServiceUrlById[serviceId];
    if (!serviceUrl) {
      send(response, json(404, { error: 'Unknown service.' }));
      return;
    }

    let grantToken;
    try {
      grantToken = buildEdgeGrantToken({ serviceId, ownerEmail: identity.user.email });
    } catch (error) {
      send(response, json(503, { error: error instanceof Error ? error.message : 'Unable to create edge grant.' }));
      return;
    }

    const openUrl = `${ALLOWED_ORIGIN.replace(/\/$/, '')}/api/hub/edge/open/${serviceId}?grant=${encodeURIComponent(grantToken)}`;
    recordAuditEvent(identity.user.id, 'edge.grant', {
      targetType: 'service',
      targetId: serviceId,
      serviceUrl,
    });
    send(response, json(200, { serviceId, serviceUrl, openUrl, expiresInSeconds: HUB_EDGE_TOKEN_TTL_SECONDS }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/postmark/health') {
    send(
      response,
      json(200, {
        ok: true,
        configured: configured(),
        sender: POSTMARK_FROM_EMAIL || null,
      }),
    );
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/health') {
    send(
      response,
      json(200, {
        ok: true,
        issuer: KEYCLOAK_ISSUER,
        audience: KEYCLOAK_AUDIENCES,
        jwksUrl: KEYCLOAK_JWKS_URL,
        inviteOnly: true,
        ownerEmailConfigured: ownerConfigured(),
        ownerInvariant: 'email_only',
        ownerEmailHint: ownerConfigured() ? maskEmail(HUB_OWNER_EMAIL) : null,
        ownerInvariantReady: ownerConfigured(),
        edgeGateReady: Boolean(HUB_EDGE_TOKEN_SECRET),
        collaborationReady: collabReady(),
        collaborationWebsocketUrl: RESOLVED_HUB_COLLAB_WS_URL || null,
        recoveryHooksReady: Boolean(HUB_SNAPSHOT_RESTORE_WEBHOOK && HUB_REVERT_WINDOW_WEBHOOK),
        dbPath: HUB_DB_PATH,
        providers: providersStatus(),
      }),
    );
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/integrations/openproject/health') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await checkOpenProjectIntegrationHealth();
    send(response, json(result.status, result.payload));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/integrations/nextcloud/health') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await checkNextcloudIntegrationHealth();
    send(response, json(result.status, result.payload));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/me') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    send(response, json(200, { sessionSummary: identity.sessionSummary }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/projects') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireCapability(identity.sessionSummary, 'projects.view');
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const rows =
      identity.user.hub_role === 'owner'
        ? listOwnerProjectsStmt.all(identity.user.id)
        : listCollaboratorProjectsStmt.all(identity.user.id);

    send(response, json(200, { projects: rows.map(toProjectRecord) }));
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/hub/projects') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = await createProject(identity.user, payload);
    send(response, json(result.status, result.status === 200 ? { project: result.project } : { error: result.error }));
    return;
  }

  if (projectItemMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectItemMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = readProjectDetailForUser(identity.user, projectId);
    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            project: result.project,
            integrations: result.integrations,
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (projectItemMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectItemMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const result = deleteProjectLocalData(identity.user, projectId);
    send(response, json(result.status, result.status === 200 ? { ok: true, deleted: true } : { error: result.error }));
    return;
  }

  if (projectMembersCollectionMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectMembersCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = listProjectMembersForUser(identity.user, projectId);
    send(response, json(result.status, result.status === 200 ? { members: result.members } : { error: result.error }));
    return;
  }

  if (projectMembersCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectMembersCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = addProjectMemberForUser(identity.user, projectId, payload);
    send(response, json(result.status, result.status === 200 ? { member: result.member } : { error: result.error }));
    return;
  }

  if (projectMemberItemMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectMemberItemMatch[1]);
    const userId = normalizeText(projectMemberItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = removeProjectMemberForUser(identity.user, projectId, userId);
    send(response, json(result.status, result.status === 200 ? { member: result.member } : { error: result.error }));
    return;
  }

  if (projectInvitesCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectInvitesCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = createProjectInvite(identity.user, projectId, payload);
    send(response, json(result.status, result.status === 200 ? { invite: result.invite } : { error: result.error }));
    return;
  }

  if (requestUrl.pathname === '/api/hub/tasks' && request.method === 'GET') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const status = normalizeText(requestUrl.searchParams.get('status') || '').toLowerCase();
    const filters = {
      ...(status === 'open' || status === 'done' ? { status } : {}),
    };
    const result = activeTasksProvider
      ? activeTasksProvider.listMyTasks(identity.user, filters)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { tasks: result.tasks } : { error: result.error }));
    return;
  }

  if (requestUrl.pathname === '/api/hub/tasks' && request.method === 'POST') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.createPersonalTask(identity.user, payload)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { task: result.task } : { error: result.error }));
    return;
  }

  if (projectTasksCollectionMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectTasksCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const status = normalizeText(requestUrl.searchParams.get('status') || '').toLowerCase();
    const assigneeUserId = normalizeText(requestUrl.searchParams.get('assignee') || '');
    const category = normalizeText(requestUrl.searchParams.get('category') || '');
    const dueStartRaw = requestUrl.searchParams.get('dueStart');
    const dueEndRaw = requestUrl.searchParams.get('dueEnd');
    const dueStart = dueStartRaw ? normalizeNullableIso(dueStartRaw) : null;
    const dueEnd = dueEndRaw ? normalizeNullableIso(dueEndRaw) : null;
    if ((dueStartRaw && !dueStart) || (dueEndRaw && !dueEnd)) {
      send(response, json(400, { error: 'dueStart/dueEnd must be valid ISO timestamps when provided.' }));
      return;
    }

    const filters = {
      ...(status === 'open' || status === 'done' ? { status } : {}),
      ...(assigneeUserId ? { assigneeUserId } : {}),
      ...(category ? { category } : {}),
      ...(dueStart ? { dueStart } : {}),
      ...(dueEnd ? { dueEnd } : {}),
    };
    const result = activeTasksProvider
      ? activeTasksProvider.listProjectTasks(identity.user, projectId, filters)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { tasks: result.tasks } : { error: result.error }));
    return;
  }

  if (projectTasksCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectTasksCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.createProjectTask(identity.user, projectId, payload)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { task: result.task } : { error: result.error }));
    return;
  }

  if (projectTaskItemMatch && request.method === 'PATCH') {
    const projectId = normalizeProjectId(projectTaskItemMatch[1]);
    const taskId = normalizeText(projectTaskItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.updateTask(identity.user, taskId, payload, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { task: result.task } : { error: result.error }));
    return;
  }

  if (projectTaskItemMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectTaskItemMatch[1]);
    const taskId = normalizeText(projectTaskItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.deleteTask(identity.user, taskId, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { deleted: true } : { error: result.error }));
    return;
  }

  if (projectTaskCompleteMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectTaskCompleteMatch[1]);
    const taskId = normalizeText(projectTaskCompleteMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.completeTask(identity.user, taskId, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { task: result.task } : { error: result.error }));
    return;
  }

  if (projectTaskReopenMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectTaskReopenMatch[1]);
    const taskId = normalizeText(projectTaskReopenMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.reopenTask(identity.user, taskId, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { task: result.task } : { error: result.error }));
    return;
  }

  if (taskTimerStartMatch && request.method === 'POST') {
    const taskId = normalizeText(taskTimerStartMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.startTimer(identity.user, taskId)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { timeEntry: result.timeEntry } : { error: result.error }));
    return;
  }

  if (taskTimerStopMatch && request.method === 'POST') {
    const taskId = normalizeText(taskTimerStopMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      payload = {};
    }

    const result = activeTasksProvider
      ? activeTasksProvider.stopTimer(identity.user, taskId, payload)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { timeEntry: result.timeEntry } : { error: result.error }));
    return;
  }

  if (taskTimeEntriesMatch && request.method === 'GET') {
    const taskId = normalizeText(taskTimeEntriesMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeTasksProvider
      ? activeTasksProvider.listTimeEntries(identity.user, taskId)
      : { status: 503, error: `Unsupported TASKS_PROVIDER=${TASKS_PROVIDER}.` };
    send(
      response,
      json(result.status, result.status === 200 ? { timeEntries: result.timeEntries } : { error: result.error }),
    );
    return;
  }

  if (projectCalendarCollectionMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectCalendarCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const range = normalizeCalendarRange(requestUrl.searchParams.get('start'), requestUrl.searchParams.get('end'));
    if (range.status !== 200) {
      send(response, json(range.status, { error: range.error }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.listProjectCalendar(identity.user, projectId, { start: range.start, end: range.end })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            occurrences: result.occurrences,
            range: result.range,
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (projectCalendarCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectCalendarCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.createProjectEvent(identity.user, projectId, payload)
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { event: result.event } : { error: result.error }));
    return;
  }

  if (projectCalendarItemMatch && request.method === 'PATCH') {
    const projectId = normalizeProjectId(projectCalendarItemMatch[1]);
    const eventId = normalizeText(projectCalendarItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.updateProjectEvent(identity.user, eventId, payload, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { event: result.event } : { error: result.error }));
    return;
  }

  if (projectCalendarItemMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectCalendarItemMatch[1]);
    const eventId = normalizeText(projectCalendarItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.deleteProjectEvent(identity.user, eventId, { expectedProjectId: projectId })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { deleted: true } : { error: result.error }));
    return;
  }

  if (projectCalendarIngestMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectCalendarIngestMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.ingestProjectCalendar(identity.user, projectId, payload)
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };

    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            created: result.created,
            series: result.series || null,
            warnings: result.warnings || [],
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (requestUrl.pathname === '/api/hub/calendar' && request.method === 'GET') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const range = normalizeCalendarRange(requestUrl.searchParams.get('start'), requestUrl.searchParams.get('end'));
    if (range.status !== 200) {
      send(response, json(range.status, { error: range.error }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.listPersonalCalendar(identity.user, { start: range.start, end: range.end })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            occurrences: result.occurrences,
            range: result.range,
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (requestUrl.pathname === '/api/hub/calendar' && request.method === 'POST') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.createPersonalEvent(identity.user, payload)
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    send(response, json(result.status, result.status === 200 ? { event: result.event } : { error: result.error }));
    return;
  }

  if (requestUrl.pathname === '/api/hub/calendar/ingest' && request.method === 'POST') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.ingestPersonalCalendar(identity.user, payload)
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };

    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            created: result.created,
            series: result.series || null,
            warnings: result.warnings || [],
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (projectCalendarIcsMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectCalendarIcsMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const range = normalizeCalendarRange(requestUrl.searchParams.get('start'), requestUrl.searchParams.get('end'));
    if (range.status !== 200) {
      send(response, json(range.status, { error: range.error }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.listProjectCalendar(identity.user, projectId, { start: range.start, end: range.end })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    if (result.status !== 200) {
      send(response, json(result.status, { error: result.error }));
      return;
    }

    const ics = activeCalendarProvider.buildIcs({
      calendarName: `Project ${projectId}`,
      oneOffEvents: result.oneOffEvents,
      seriesRecords: result.seriesRecords,
      exceptionsBySeriesId: result.exceptionsBySeriesId,
    });
    response.writeHead(200, {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename=\"project-${projectId}.ics\"`,
      'Cache-Control': 'no-store',
    });
    response.end(ics);
    return;
  }

  if (requestUrl.pathname === '/api/hub/calendar.ics' && request.method === 'GET') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const range = normalizeCalendarRange(requestUrl.searchParams.get('start'), requestUrl.searchParams.get('end'));
    if (range.status !== 200) {
      send(response, json(range.status, { error: range.error }));
      return;
    }

    const result = activeCalendarProvider
      ? activeCalendarProvider.listPersonalCalendar(identity.user, { start: range.start, end: range.end })
      : { status: 503, error: `Unsupported CALENDAR_PROVIDER=${CALENDAR_PROVIDER}.` };
    if (result.status !== 200) {
      send(response, json(result.status, { error: result.error }));
      return;
    }

    const ics = activeCalendarProvider.buildIcs({
      calendarName: `${identity.user.first_name} ${identity.user.last_name}`.trim() || identity.user.email,
      oneOffEvents: result.oneOffEvents,
      seriesRecords: result.seriesRecords,
      exceptionsBySeriesId: result.exceptionsBySeriesId,
    });
    response.writeHead(200, {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename=\"personal-calendar.ics\"',
      'Cache-Control': 'no-store',
    });
    response.end(ics);
    return;
  }

  if (projectTimelineMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectTimelineMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const limit = normalizeLimit(requestUrl.searchParams.get('limit'), 50, 1, 100);
    const cursor = normalizeText(requestUrl.searchParams.get('cursor') || '');
    const result = listProjectTimelineForUser(identity.user, projectId, { limit, cursor });
    send(
      response,
      json(
        result.status,
        result.status === 200
          ? {
            timeline: result.timeline,
            pageInfo: result.pageInfo,
          }
          : { error: result.error },
      ),
    );
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/notifications') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const unreadOnly = normalizeBoolean(requestUrl.searchParams.get('unread'), false);
    const limit = normalizeLimit(requestUrl.searchParams.get('limit'), 100, 1, 250);
    const result = listNotificationsForUser(identity.user, { limit, unreadOnly });
    send(
      response,
      json(result.status, result.status === 200 ? { notifications: result.notifications } : { error: result.error }),
    );
    return;
  }

  if (notificationReadMatch && request.method === 'POST') {
    const notificationId = normalizeText(notificationReadMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = markNotificationReadForUser(identity.user, notificationId);
    send(
      response,
      json(result.status, result.status === 200 ? { notification: result.notification } : { error: result.error }),
    );
    return;
  }

  if (projectIntegrationsStatusMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectIntegrationsStatusMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = readHubProjectIntegrationsStatus(identity.user, projectId);
    send(response, json(result.status, result.status === 200 ? result.payload : { error: result.error }));
    return;
  }

  if (projectOpenProjectWorkPackagesMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectOpenProjectWorkPackagesMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await listProjectOpenProjectWorkPackages(identity.user, projectId);
    send(response, json(result.status, result.status === 200 ? result.workPackages : { error: result.error }));
    return;
  }

  if (projectOpenProjectWorkPackagesMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectOpenProjectWorkPackagesMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = await createProjectOpenProjectWorkPackage(identity.user, projectId, payload);
    send(response, json(result.status, result.status === 200 ? result.workPackage : { error: result.error }));
    return;
  }

  if (projectOpenProjectWorkPackageItemMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectOpenProjectWorkPackageItemMatch[1]);
    const workPackageId = normalizeText(projectOpenProjectWorkPackageItemMatch[2]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await deleteProjectOpenProjectWorkPackage(identity.user, projectId, workPackageId);
    send(
      response,
      json(result.status, result.status === 200 ? { deleted: true, id: result.id } : { error: result.error }),
    );
    return;
  }

  if (projectNextcloudFilesMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectNextcloudFilesMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await listProjectNextcloudFiles(identity.user, projectId, requestUrl.searchParams.get('path') || '');
    send(response, json(result.status, result.status === 200 ? result.files : { error: result.error }));
    return;
  }

  if (projectNextcloudFilesMatch && request.method === 'DELETE') {
    const projectId = normalizeProjectId(projectNextcloudFilesMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const allowNonTestOverride = requestUrl.searchParams.get('allowNonTest') === '1';
    const result = await deleteProjectNextcloudFile(
      identity.user,
      projectId,
      requestUrl.searchParams.get('path'),
      allowNonTestOverride,
    );
    send(response, json(result.status, result.status === 200 ? result.deleted : { error: result.error }));
    return;
  }

  if (projectNextcloudUploadMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNextcloudUploadMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const contentType = normalizeText(request.headers['content-type']);
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      send(response, json(400, { error: 'Content-Type must be multipart/form-data.' }));
      return;
    }

    const result = await uploadProjectNextcloudFile(identity.user, projectId, request);
    send(response, json(result.status, result.status === 200 ? result.uploaded : { error: result.error }));
    return;
  }

  if (projectNextcloudDownloadMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectNextcloudDownloadMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    const result = await downloadProjectNextcloudFile(identity.user, projectId, requestUrl.searchParams.get('path'));
    if (result.status !== 200) {
      send(response, json(result.status, { error: result.error }));
      return;
    }

    const contentType = result.upstream.headers.get('content-type') || 'application/octet-stream';
    const contentLength = result.upstream.headers.get('content-length');
    const contentDisposition =
      result.upstream.headers.get('content-disposition') ||
      `attachment; filename="${fileNameFromRelativePath(result.relativePath) || 'download.bin'}"`;
    const streamHeaders = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Cache-Control': 'no-store',
      'Content-Type': contentType,
      'Content-Disposition': contentDisposition,
    };

    if (contentLength) {
      streamHeaders['Content-Length'] = contentLength;
    }

    response.writeHead(200, streamHeaders);
    Readable.fromWeb(result.upstream.body).on('error', () => {
      response.destroy();
    }).pipe(response);
    return;
  }

  if (projectNotesCollectionMatch && request.method === 'GET') {
    const projectId = normalizeProjectId(projectNotesCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const notes = listProjectNotes(identity.user, projectId, requestUrl.searchParams.get('q'));
    send(response, json(200, { notes }));
    return;
  }

  if (projectNotesCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNotesCollectionMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
      requireNotesWriteAccess(identity.user, projectId);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = createProjectNote(identity.user, projectId, payload);
    send(response, json(result.status, result.status === 200 ? { note: result.note } : { error: result.error }));
    return;
  }

  if (projectNoteCollabSessionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNoteCollabSessionMatch[1]);
    const noteId = projectNoteCollabSessionMatch[2];
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const result = createNoteCollaborationSession(identity.user, identity.sessionSummary, projectId, noteId);
    send(response, json(result.status, result.status === 200 ? { session: result.session } : { error: result.error }));
    return;
  }

  if (projectNoteSnapshotsMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNoteSnapshotsMatch[1]);
    const noteId = projectNoteSnapshotsMatch[2];
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
      requireNotesWriteAccess(identity.user, projectId);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = createProjectNoteSnapshot(identity.user, projectId, noteId, payload);
    send(response, json(result.status, result.status === 200 ? { note: result.note } : { error: result.error }));
    return;
  }

  if (projectNoteViewsMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNoteViewsMatch[1]);
    const noteId = projectNoteViewsMatch[2];
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = acknowledgeProjectNoteView(identity.user, projectId, noteId, payload);
    send(response, json(result.status, result.status === 200 ? { note: result.note } : { error: result.error }));
    return;
  }

  if (projectNoteNotifyMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectNoteNotifyMatch[1]);
    const noteId = projectNoteNotifyMatch[2];
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
      requireNotesWriteAccess(identity.user, projectId);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = createProjectNoteNotifyEvent(identity.user, projectId, noteId, payload);
    send(response, json(result.status, result.status === 200 ? { event: result.event } : { error: result.error }));
    return;
  }

  if (projectNotesItemMatch && request.method === 'PATCH') {
    const projectId = normalizeProjectId(projectNotesItemMatch[1]);
    const noteId = projectNotesItemMatch[2];
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireProjectCapability(identity.sessionSummary, projectId, 'project.notes.view');
      requireNotesWriteAccess(identity.user, projectId);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = updateProjectNote(identity.user, projectId, noteId, payload);
    send(response, json(result.status, result.status === 200 ? { note: result.note } : { error: result.error }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/audit') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const limit = normalizeLimit(requestUrl.searchParams.get('limit'), 100, 1, 250);
    const projectId = normalizeProjectId(requestUrl.searchParams.get('projectId'));
    const rows = projectId ? listAuditEventsByProjectStmt.all(projectId, limit) : listAuditEventsStmt.all(limit);
    send(response, json(200, { events: rows.map(toAuditEventRecord) }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/snapshots') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const projectId = normalizeProjectId(requestUrl.searchParams.get('projectId'));
    const rows = projectId ? listSnapshotsByProjectStmt.all(projectId) : listSnapshotsStmt.all();
    send(response, json(200, { snapshots: rows.map(toSnapshotRecord) }));
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/hub/snapshots') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = registerSnapshot(identity.user, payload);
    send(response, json(result.status, result.status === 200 ? { snapshot: result.snapshot } : { error: result.error }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/recovery/jobs') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const rows = listRecoveryJobsStmt.all();
    send(response, json(200, { jobs: rows.map(toRecoveryJobRecord) }));
    return;
  }

  if (
    request.method === 'POST' &&
    (requestUrl.pathname === '/api/hub/recovery/restore-snapshot' ||
      requestUrl.pathname === '/api/hub/recovery/revert-window')
  ) {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const requestedAction =
      requestUrl.pathname === '/api/hub/recovery/restore-snapshot' ? 'restore_snapshot' : 'revert_window';
    const recoveryInput = queueRecoveryJob(identity.user, {
      ...payload,
      action: requestedAction,
    });
    if (recoveryInput.status !== 200) {
      send(response, json(recoveryInput.status, { error: recoveryInput.error }));
      return;
    }

    const jobId = `job_${randomUUID()}`;
    const timestamp = nowIso();
    insertRecoveryJobStmt.run(
      jobId,
      identity.user.id,
      recoveryInput.projectId,
      recoveryInput.action,
      recoveryInput.snapshotId,
      recoveryInput.fromIso,
      recoveryInput.toIso,
      'queued',
      JSON.stringify({ message: 'Queued for execution.' }),
      timestamp,
      timestamp,
    );

    const invokeResult = await invokeRecoveryWebhook(recoveryInput.webhook, recoveryInput.webhookPayload);
    const finalStatus = invokeResult.ok ? 'done' : 'failed';
    updateRecoveryJobStmt.run(finalStatus, JSON.stringify(invokeResult.detail), nowIso(), jobId);
    recordAuditEvent(identity.user.id, 'recovery.request', {
      projectId: recoveryInput.projectId,
      targetType: 'recovery_job',
      targetId: jobId,
      action: recoveryInput.action,
      snapshotId: recoveryInput.snapshotId,
      fromIso: recoveryInput.fromIso,
      toIso: recoveryInput.toIso,
      status: finalStatus,
    });

    const jobRow = listRecoveryJobsStmt.all().find((row) => row.id === jobId);
    send(
      response,
      json(invokeResult.ok ? 200 : 502, {
        job: jobRow ? toRecoveryJobRecord(jobRow) : { id: jobId, status: finalStatus },
        ok: invokeResult.ok,
        error: invokeResult.ok ? undefined : 'Recovery workflow failed or is not configured.',
      }),
    );
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/hub/invites') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const invites = listInvitesStmt.all().map((row) => ({
      id: row.id,
      email: row.email,
      projectId: row.project_id,
      membershipRole: row.membership_role,
      status: row.status,
      token: row.token,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }));

    send(response, json(200, { invites }));
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/hub/invites') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const result = createInvite(identity.user, payload);
    send(response, json(result.status, result.status === 200 ? { invite: result.invite } : { error: result.error }));
    return;
  }

  if (inviteItemMatch && request.method === 'DELETE') {
    const inviteId = normalizeText(inviteItemMatch[1]);
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const result = deleteInviteById(identity.user, inviteId);
    send(response, json(result.status, result.status === 200 ? { ok: true, deleted: true } : { error: result.error }));
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/postmark/send') {
    const identity = await getOrCreateUser(request);
    if (identity.status !== 200) {
      send(response, json(identity.status, { error: identity.error }));
      return;
    }

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    if (!configured()) {
      send(
        response,
        json(500, {
          error:
            'Postmark not configured on server. Set POSTMARK_SERVER_TOKEN and POSTMARK_FROM_EMAIL.',
        }),
      );
      return;
    }

    let payload;
    try {
      payload = await parseBody(request);
    } catch {
      send(response, json(400, { error: 'Invalid JSON body.' }));
      return;
    }

    const to = typeof payload.to === 'string' ? payload.to.trim() : '';
    const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
    const textBody = typeof payload.textBody === 'string' ? payload.textBody.trim() : '';
    const replyTo = typeof payload.replyTo === 'string' ? payload.replyTo.trim() : '';

    if (!validateEmail(to)) {
      send(response, json(400, { error: 'Invalid recipient email.' }));
      return;
    }

    if (replyTo && !validateEmail(replyTo)) {
      send(response, json(400, { error: 'Invalid replyTo email.' }));
      return;
    }

    if (!subject || !textBody) {
      send(response, json(400, { error: 'Subject and body are required.' }));
      return;
    }

    try {
      const postmarkResponse = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Postmark-Server-Token': POSTMARK_SERVER_TOKEN,
        },
        body: JSON.stringify({
          From: POSTMARK_FROM_EMAIL,
          To: to,
          Subject: subject,
          TextBody: textBody,
          ...(replyTo ? { ReplyTo: replyTo } : {}),
        }),
      });

      const data = await postmarkResponse.json().catch(() => ({}));

      if (!postmarkResponse.ok) {
        send(
          response,
          json(postmarkResponse.status, {
            error: data?.Message || `Postmark error ${postmarkResponse.status}`,
          }),
        );
        return;
      }

      send(
        response,
        json(200, {
          ok: true,
          messageId: data?.MessageID || null,
          submittedAt: nowIso(),
        }),
      );
      return;
    } catch {
      send(response, json(500, { error: 'Unable to process Postmark request.' }));
      return;
    }
  }

  send(response, json(404, { error: 'Not found.' }));
});

server.listen(PORT, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log(`Hub/Postmark API sidecar listening on ${PORT} (schema v${hubSchemaVersion})`);
});
