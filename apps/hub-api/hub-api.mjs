import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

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
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
      ...headers,
    },
  };
};

const send = (response, output) => {
  response.writeHead(output.statusCode, output.headers);
  response.end(output.body);
};

const parseBody = async (request) => {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }

  return JSON.parse(raw);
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

const db = new DatabaseSync(HUB_DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec(`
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
    latest_revision_id TEXT,
    latest_revision_actor TEXT,
    latest_revision_at TEXT,
    content_hash TEXT,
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
  CREATE INDEX IF NOT EXISTS idx_notes_latest_revision ON notes(latest_revision_id);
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

const addColumnIfMissing = (table, columnDefinition) => {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDefinition};`);
  } catch {
    // Column already exists.
  }
};

addColumnIfMissing('notes', 'latest_revision_id TEXT');
addColumnIfMissing('notes', 'latest_revision_actor TEXT');
addColumnIfMissing('notes', 'latest_revision_at TEXT');
addColumnIfMissing('notes', 'content_hash TEXT');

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

  const response = await fetch(`${OPENPROJECT_BASE_URL.replace(/\/$/, '')}/api/v3/projects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${OPENPROJECT_TOKEN}`,
    },
    body: JSON.stringify({
      name,
      identifier: projectId,
    }),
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
  const edgeAuthorizeMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/authorize\/([a-z0-9-]+)$/);
  const edgeOpenMatch = requestUrl.pathname.match(/^\/api\/hub\/edge\/open\/([a-z0-9-]+)$/);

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

  if (request.method === 'POST' && requestUrl.pathname === '/api/postmark/send') {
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

    if (!validateEmail(to)) {
      send(response, json(400, { error: 'Invalid recipient email.' }));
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
  console.log(`Hub/Postmark API sidecar listening on ${PORT}`);
});
