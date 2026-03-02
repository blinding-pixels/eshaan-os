/* global fetch */

import { createServer as createHttpServer } from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';

const reservePort = async () => {
  const server = createNetServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  server.close();
  await once(server, 'close');
  return port;
};

const toBase64Url = (input) =>
  Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const mintToken = ({ privateKey, issuer, email, subject, name, givenName, familyName, audience }) => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    kid: 'local-kid-1',
  };
  const payload = {
    iss: issuer,
    sub: subject,
    aud: audience,
    exp: nowSeconds + 3600,
    nbf: nowSeconds - 5,
    iat: nowSeconds,
    email,
    name,
    given_name: givenName,
    family_name: familyName,
  };

  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(payload))}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
};

const requestJson = async (baseUrl, path, { method = 'GET', token = '', body } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
};

const requestText = async (baseUrl, path, { method = 'GET', token = '' } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const payload = await response.text();
  return { status: response.status, payload };
};

const expectStatus = (label, response, allowed) => {
  const statuses = Array.isArray(allowed) ? allowed : [allowed];
  if (!statuses.includes(response.status)) {
    throw new Error(`${label}: expected ${statuses.join('|')}, got ${response.status}`);
  }
};

const expect = (label, condition) => {
  if (!condition) {
    throw new Error(`Expectation failed: ${label}`);
  }
};

const waitForHealth = async (baseUrl, timeoutMs = 10_000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await requestJson(baseUrl, '/api/hub/health');
      if (response.status === 200) {
        return;
      }
    } catch {
      // keep retrying
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  throw new Error('Hub API did not become healthy in time.');
};

const jwksPort = await reservePort();
const hubPort = await reservePort();
const dbPath = join(tmpdir(), `hub-tasks-${randomUUID()}.sqlite`);

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = publicKey.export({ format: 'jwk' });
const jwksPayload = {
  keys: [
    {
      ...publicJwk,
      kid: 'local-kid-1',
      use: 'sig',
      alg: 'RS256',
      kty: 'RSA',
    },
  ],
};

const issuer = `http://127.0.0.1:${jwksPort}/realms/test`;
const audience = ['account', 'eshaan-os-hub'];

const jwksServer = createHttpServer((request, response) => {
  if (request.url === '/realms/test/protocol/openid-connect/certs') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(jwksPayload));
    return;
  }

  response.writeHead(404, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ error: 'not found' }));
});

jwksServer.listen(jwksPort, '127.0.0.1');
await once(jwksServer, 'listening');

const hubChild = spawn('node', ['/Users/eshaansood/eshaan-os/apps/hub-api/hub-api.mjs'], {
  env: {
    ...process.env,
    PORT: String(hubPort),
    HUB_DB_PATH: dbPath,
    HUB_OWNER_EMAIL: 'owner@example.com',
    KEYCLOAK_ISSUER: issuer,
    KEYCLOAK_AUDIENCE: audience.join(','),
    POSTMARK_ALLOWED_ORIGIN: 'http://localhost:5173',
    TASKS_PROVIDER: 'sqlite',
    CALENDAR_PROVIDER: 'sqlite',
    FILES_PROVIDER: 'nextcloud',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const ownerToken = mintToken({
  privateKey,
  issuer,
  email: 'owner@example.com',
  subject: 'owner-sub',
  name: 'Owner Example',
  givenName: 'Owner',
  familyName: 'Example',
  audience,
});

const collaboratorToken = mintToken({
  privateKey,
  issuer,
  email: 'collab@example.com',
  subject: 'collab-sub',
  name: 'Collab Example',
  givenName: 'Collab',
  familyName: 'Example',
  audience,
});

const baseUrl = `http://127.0.0.1:${hubPort}`;

try {
  await waitForHealth(baseUrl);

  const ownerMe = await requestJson(baseUrl, '/api/hub/me', { token: ownerToken });
  expectStatus('owner /me', ownerMe, 200);

  const invite = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/invites', {
    method: 'POST',
    token: ownerToken,
    body: {
      email: 'collab@example.com',
    },
  });
  expectStatus('project invite create', invite, 200);

  const collabMe = await requestJson(baseUrl, '/api/hub/me', { token: collaboratorToken });
  expectStatus('collaborator /me', collabMe, 200);

  const members = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/members', { token: ownerToken });
  expectStatus('members list', members, 200);
  const collaborator = Array.isArray(members.payload?.members)
    ? members.payload.members.find((entry) => String(entry?.email || '') === 'collab@example.com')
    : null;
  expect('collaborator exists in members', Boolean(collaborator?.userId));

  const createdTask = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/tasks', {
    method: 'POST',
    token: ownerToken,
    body: {
      title: 'Phase2 local task',
      description: 'Local harness task',
      assigneeUserId: collaborator.userId,
      category: 'ops',
    },
  });
  expectStatus('task create', createdTask, 200);
  const taskId = createdTask.payload?.task?.id;
  expect('task id created', typeof taskId === 'string' && taskId.startsWith('task_'));

  const myTasks = await requestJson(baseUrl, '/api/hub/tasks', { token: collaboratorToken });
  expectStatus('collaborator my tasks', myTasks, 200);
  const hasTask = Array.isArray(myTasks.payload?.tasks)
    ? myTasks.payload.tasks.some((task) => task.id === taskId)
    : false;
  expect('collaborator sees assigned task in my tasks', hasTask);

  const startTimer = await requestJson(baseUrl, `/api/hub/tasks/${encodeURIComponent(taskId)}/timer/start`, {
    method: 'POST',
    token: collaboratorToken,
  });
  expectStatus('timer start', startTimer, 200);

  await new Promise((resolve) => setTimeout(resolve, 40));

  const stopTimer = await requestJson(baseUrl, `/api/hub/tasks/${encodeURIComponent(taskId)}/timer/stop`, {
    method: 'POST',
    token: collaboratorToken,
    body: {
      note: 'done',
    },
  });
  expectStatus('timer stop', stopTimer, 200);

  const entries = await requestJson(baseUrl, `/api/hub/tasks/${encodeURIComponent(taskId)}/time-entries`, {
    token: collaboratorToken,
  });
  expectStatus('time entries list', entries, 200);
  expect(
    'at least one time entry returned',
    Array.isArray(entries.payload?.timeEntries) && entries.payload.timeEntries.length >= 1,
  );

  const complete = await requestJson(baseUrl, `/api/hub/projects/backend-pilot/tasks/${encodeURIComponent(taskId)}/complete`, {
    method: 'POST',
    token: collaboratorToken,
  });
  expectStatus('task complete', complete, 200);
  expect('task completed status', complete.payload?.task?.status === 'done');

  const projectEvent = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/calendar', {
    method: 'POST',
    token: ownerToken,
    body: {
      title: 'Phase3 project event',
      startsAt: '2026-03-10T14:00:00.000Z',
      endsAt: '2026-03-10T15:00:00.000Z',
      location: 'Online',
    },
  });
  expectStatus('project calendar create', projectEvent, 200);

  const projectEventId = projectEvent.payload?.event?.id;
  expect('project event id created', typeof projectEventId === 'string' && projectEventId.startsWith('evt_'));

  const projectCalendar = await requestJson(
    baseUrl,
    '/api/hub/projects/backend-pilot/calendar?start=2026-03-01T00:00:00.000Z&end=2026-03-31T23:59:59.000Z',
    { token: collaboratorToken },
  );
  expectStatus('project calendar list', projectCalendar, 200);
  expect(
    'collaborator sees project event',
    Array.isArray(projectCalendar.payload?.events) &&
      projectCalendar.payload.events.some((event) => event.id === projectEventId),
  );

  const updateProjectEvent = await requestJson(
    baseUrl,
    `/api/hub/projects/backend-pilot/calendar/${encodeURIComponent(projectEventId)}`,
    {
      method: 'PATCH',
      token: ownerToken,
      body: {
        title: 'Phase3 project event updated',
      },
    },
  );
  expectStatus('project calendar update', updateProjectEvent, 200);

  const personalEvent = await requestJson(baseUrl, '/api/hub/calendar', {
    method: 'POST',
    token: collaboratorToken,
    body: {
      title: 'Phase3 personal event',
      startsAt: '2026-03-12T09:00:00.000Z',
      endsAt: '2026-03-12T09:30:00.000Z',
    },
  });
  expectStatus('personal calendar create', personalEvent, 200);

  const personalCalendar = await requestJson(baseUrl, '/api/hub/calendar', {
    token: collaboratorToken,
  });
  expectStatus('personal calendar list', personalCalendar, 200);
  expect(
    'personal calendar contains event',
    Array.isArray(personalCalendar.payload?.events) &&
      personalCalendar.payload.events.some((event) => event.title === 'Phase3 personal event'),
  );

  const projectIcs = await requestText(baseUrl, '/api/hub/projects/backend-pilot/calendar.ics', {
    token: collaboratorToken,
  });
  expectStatus('project calendar ICS export', projectIcs, 200);
  expect('project ICS has VCALENDAR', projectIcs.payload.includes('BEGIN:VCALENDAR'));
  expect('project ICS has updated event title', projectIcs.payload.includes('Phase3 project event updated'));

  const personalIcs = await requestText(baseUrl, '/api/hub/calendar.ics', {
    token: collaboratorToken,
  });
  expectStatus('personal calendar ICS export', personalIcs, 200);
  expect('personal ICS has VCALENDAR', personalIcs.payload.includes('BEGIN:VCALENDAR'));
  expect('personal ICS has personal event title', personalIcs.payload.includes('Phase3 personal event'));

  const noteCreate = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/notes', {
    method: 'POST',
    token: ownerToken,
    body: {
      title: 'Phase4 note',
      lexicalState: {
        root: {
          children: [],
          direction: null,
          format: '',
          indent: 0,
          type: 'root',
          version: 1,
        },
      },
    },
  });
  expectStatus('project note create', noteCreate, 200);

  const timeline = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/timeline?limit=100', {
    token: ownerToken,
  });
  expectStatus('project timeline list', timeline, 200);
  const timelineRows = Array.isArray(timeline.payload?.timeline) ? timeline.payload.timeline : [];
  expect('timeline has task entries', timelineRows.some((entry) => entry.entityType === 'task'));
  expect('timeline has event entries', timelineRows.some((entry) => entry.entityType === 'event'));
  expect('timeline has note entries', timelineRows.some((entry) => entry.entityType === 'note'));

  const notifications = await requestJson(baseUrl, '/api/hub/notifications?unread=1', {
    token: collaboratorToken,
  });
  expectStatus('notifications unread list', notifications, 200);
  const unreadRows = Array.isArray(notifications.payload?.notifications) ? notifications.payload.notifications : [];
  expect('unread notifications are returned', unreadRows.length >= 1);
  expect('unread notifications include note update', unreadRows.some((entry) => entry.type === 'note.updated'));

  const unreadId = unreadRows[0]?.id || '';
  expect('an unread notification exists to mark read', typeof unreadId === 'string' && unreadId.startsWith('ntf_'));
  const markRead = await requestJson(baseUrl, `/api/hub/notifications/${encodeURIComponent(unreadId)}/read`, {
    method: 'POST',
    token: collaboratorToken,
  });
  expectStatus('notification mark read', markRead, 200);
  expect('notification readAt is set', Boolean(markRead.payload?.notification?.readAt));

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const activityCount = Number(
    db
      .prepare("SELECT COUNT(*) AS count FROM activity_log WHERE type IN ('task.created','task.completed','task.timer.started','task.timer.stopped','event.created','event.updated','note.created')")
      .get()?.count || 0,
  );
  const notificationCount = Number(
    db
      .prepare("SELECT COUNT(*) AS count FROM notifications WHERE type IN ('task.assigned','task.completed','calendar.event.created','calendar.event.updated','note.updated')")
      .get()?.count || 0,
  );

  expect('activity entries written for task mutations', activityCount >= 4);
  expect('task assignment/completion notifications exist', notificationCount >= 2);

  console.log('PASS: local task provider harness checks completed.');
  console.log(`activity_count=${activityCount} notification_count=${notificationCount}`);
} finally {
  hubChild.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 100));
  if (!hubChild.killed) {
    hubChild.kill('SIGKILL');
  }
  jwksServer.close();
  await once(jwksServer, 'close');
}
