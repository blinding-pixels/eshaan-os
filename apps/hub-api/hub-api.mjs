import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || '3001');
const POSTMARK_SERVER_TOKEN = process.env.POSTMARK_SERVER_TOKEN || '';
const POSTMARK_FROM_EMAIL = process.env.POSTMARK_FROM_EMAIL || '';
const ALLOWED_ORIGIN = process.env.POSTMARK_ALLOWED_ORIGIN || 'https://eshaansood.org';
const KEYCLOAK_ISSUER = process.env.KEYCLOAK_ISSUER || 'https://auth.eshaansood.org/realms/eshaan-os';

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
  SELECT id, keycloak_sub, email, name, hub_role
  FROM users
  WHERE email = ?
`);

const getUserByIdStmt = db.prepare(`
  SELECT id, email, name, hub_role
  FROM users
  WHERE id = ?
`);

const createUserStmt = db.prepare(`
  INSERT INTO users (id, keycloak_sub, email, name, hub_role, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const updateUserStmt = db.prepare(`
  UPDATE users
  SET keycloak_sub = ?, name = ?, hub_role = ?, updated_at = ?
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
  SELECT id, name, summary, status, openproject_project_id, nextcloud_folder
  FROM projects
  WHERE id = ?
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

const fetchUserInfoFromToken = async (token) => {
  const response = await fetch(`${KEYCLOAK_ISSUER}/protocol/openid-connect/userinfo`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    throw new Error('Token validation failed at Keycloak.');
  }

  return response.json();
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
    userInfo = await fetchUserInfoFromToken(token);
  } catch (error) {
    return {
      status: 401,
      error: error instanceof Error ? error.message : 'Token validation failed at Keycloak.',
    };
  }

  const email = normalizeEmail(userInfo.email);
  if (!email) {
    return { status: 403, error: 'Invite-only policy requires an email-bearing identity.' };
  }

  const isOwner = email === HUB_OWNER_EMAIL;

  const existingUser = getUserByEmailStmt.get(email);
  const userName =
    (typeof userInfo.name === 'string' && userInfo.name.trim()) ||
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
  openProjectProjectId: row.openproject_project_id,
  nextcloudFolder: row.nextcloud_folder,
  membershipRole: row.membership_role,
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

  const requestedRelativePath = normalizeRelativeSafePath(relativePathRaw || '');
  if (requestedRelativePath === null) {
    return { status: 400, error: 'Invalid path: path cannot include traversal segments.' };
  }

  const requestedAbsolutePath = joinAbsolutePath(mapping.nextcloudFolder, requestedRelativePath);
  if (!requestedAbsolutePath) {
    return { status: 400, error: 'Invalid path: unable to resolve folder path.' };
  }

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

  const normalized = normalizeRelativeSafePath(raw);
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
    return { status: 400, error: 'Invalid upload path.' };
  }

  const absoluteTargetPath = joinAbsolutePath(mapping.nextcloudFolder, relativePath);
  if (!absoluteTargetPath) {
    return { status: 400, error: 'Invalid upload target path.' };
  }

  try {
    const uploadResponse = await nextcloudDavRequest(absoluteTargetPath, {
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

  const relativePath = normalizeRelativeSafePath(relativePathRaw);
  if (relativePath === null || !relativePath) {
    return { status: 400, error: 'path query parameter is required and must be a safe relative path.' };
  }

  const absolutePath = joinAbsolutePath(mapping.nextcloudFolder, relativePath);
  if (!absolutePath) {
    return { status: 400, error: 'Invalid download path.' };
  }

  try {
    const upstream = await nextcloudDavRequest(absolutePath, { method: 'GET' });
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

  const relativePath = normalizeRelativeSafePath(relativePathRaw);
  if (relativePath === null || !relativePath) {
    return { status: 400, error: 'path query parameter is required and must be a safe relative path.' };
  }

  const fileBaseName = fileNameFromRelativePath(relativePath);
  if (!fileBaseName) {
    return { status: 400, error: 'Invalid file path.' };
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

  const absolutePath = joinAbsolutePath(mapping.nextcloudFolder, relativePath);
  if (!absolutePath) {
    return { status: 400, error: 'Invalid delete path.' };
  }

  try {
    const deleteResponse = await nextcloudDavRequest(absolutePath, { method: 'DELETE' });
    if (deleteResponse.status === 404) {
      return { status: 404, error: 'Requested Nextcloud file not found.' };
    }

    if (![200, 204].includes(deleteResponse.status)) {
      return {
        status: 502,
        error: `Nextcloud delete failed (${deleteResponse.status}).`,
      };
    }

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

const createInvite = (ownerUser, payload) => {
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
    ownerUser.id,
    invite.token,
    invite.createdAt,
    invite.expiresAt,
  );
  recordAuditEvent(ownerUser.id, 'invite.create', {
    projectId,
    targetType: 'invite',
    targetId: invite.id,
    email,
    membershipRole,
  });

  return { status: 200, invite };
};

const assignProjectMember = (ownerUser, projectId, payload) => {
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

  recordAuditEvent(ownerUser.id, 'membership.assign', {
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

const removeProjectMember = (ownerUser, projectId, userId) => {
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
  recordAuditEvent(ownerUser.id, 'membership.remove', {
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
  const edgeAuthorizeMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/authorize\/([a-z0-9-]+)$/);
  const edgeOpenMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/open\/([a-z0-9-]+)$/);
  const inviteItemMatch = requestUrl.pathname.match(/^\/api\/hub\/invites\/(inv_[a-z0-9-]+)$/);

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

  if (projectMembersCollectionMatch && request.method === 'POST') {
    const projectId = normalizeProjectId(projectMembersCollectionMatch[1]);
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

    const result = assignProjectMember(identity.user, projectId, payload);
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

    try {
      requireOwner(identity.user);
    } catch (error) {
      send(response, json(403, { error: error instanceof Error ? error.message : 'Forbidden.' }));
      return;
    }

    const result = removeProjectMember(identity.user, projectId, userId);
    send(response, json(result.status, result.status === 200 ? { member: result.member } : { error: result.error }));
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
