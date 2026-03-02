/* global fetch */

import { createServer as createHttpServer } from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const hubApiEntry = resolve(__dirname, '../apps/hub-api/hub-api.mjs');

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

const hubChild = spawn('node', [hubApiEntry], {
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

const nonMemberToken = mintToken({
  privateKey,
  issuer,
  email: 'outsider@example.com',
  subject: 'outsider-sub',
  name: 'Outsider Example',
  givenName: 'Outsider',
  familyName: 'Example',
  audience,
});

const baseUrl = `http://127.0.0.1:${hubPort}`;

try {
  await waitForHealth(baseUrl);

  const ownerMe = await requestJson(baseUrl, '/api/hub/me', { token: ownerToken });
  expectStatus('owner /me', ownerMe, 200);

  const nonMemberMe = await requestJson(baseUrl, '/api/hub/me', { token: nonMemberToken });
  expectStatus('non-member /me', nonMemberMe, 403);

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
      title: 'Phase3 project, event',
      description: 'Line one\nLine two, detail;',
      startsAt: '2026-03-10T14:00:00.000Z',
      endsAt: '2026-03-10T15:00:00.000Z',
      location: 'Online',
    },
  });
  expectStatus('project calendar create', projectEvent, 200);

  const projectEventId = projectEvent.payload?.event?.id;
  expect('project event id created', typeof projectEventId === 'string' && projectEventId.startsWith('evt_'));

  const projectCalendarInitial = await requestJson(
    baseUrl,
    '/api/hub/projects/backend-pilot/calendar?start=2026-03-01T00:00:00.000Z&end=2026-03-31T23:59:59.000Z',
    { token: collaboratorToken },
  );
  expectStatus('project calendar list (initial)', projectCalendarInitial, 200);
  expect(
    'collaborator sees project event occurrence',
    Array.isArray(projectCalendarInitial.payload?.occurrences) &&
      projectCalendarInitial.payload.occurrences.some((occurrence) => occurrence.eventId === projectEventId),
  );

  const updateProjectEvent = await requestJson(
    baseUrl,
    `/api/hub/projects/backend-pilot/calendar/${encodeURIComponent(projectEventId)}`,
    {
      method: 'PATCH',
      token: ownerToken,
      body: {
        title: 'Phase3 project, event; updated',
      },
    },
  );
  expectStatus('project calendar update', updateProjectEvent, 200);

  const projectOneOffIngest = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/calendar/ingest', {
    method: 'POST',
    token: ownerToken,
    body: {
      sourceText: 'Sprint check-in on 2026-03-11 at 10:00',
      parsed: {
        fields: {
          title: 'Ingested project check-in',
          description: 'From NLP ingest',
          date: '2026-03-11',
          time: '10:00',
          duration_minutes: 45,
          location: 'Room A',
          attendees: ['alice@example.com', 'ALICE@example.com'],
          alerts: [{ offset_minutes: 30 }],
        },
      },
    },
  });
  expectStatus('project calendar ingest one-off', projectOneOffIngest, 200);
  expect(
    'project ingest one-off created occurrence',
    Array.isArray(projectOneOffIngest.payload?.created) &&
      projectOneOffIngest.payload.created.length === 1 &&
      typeof projectOneOffIngest.payload.created[0]?.eventId === 'string',
  );

  const projectSeriesIngest = await requestJson(baseUrl, '/api/hub/projects/backend-pilot/calendar/ingest', {
    method: 'POST',
    token: ownerToken,
    body: {
      sourceText: 'Every Monday and Wednesday at 08:30 starting 2026-03-02 until 2026-04-30',
      parsed: {
        fields: {
          title: 'Weekly platform sync',
          description: 'Recurring via NLP',
          date: '2026-03-02',
          time: '08:30',
          location: 'HQ',
          attendees: ['owner@example.com', 'collab@example.com'],
          alerts: [{ offset_minutes: 15 }],
          recurrence: {
            frequency: 'weekly',
            interval: 1,
            days: ['monday', 'wednesday'],
            end_date: '2026-04-30',
            exceptions: ['2026-03-16'],
          },
        },
      },
    },
  });
  expectStatus('project calendar ingest recurring', projectSeriesIngest, 200);
  const ingestedSeriesId = projectSeriesIngest.payload?.series?.id;
  expect('project ingest recurring created series', typeof ingestedSeriesId === 'string' && ingestedSeriesId.startsWith('ser_'));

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

  const personalIngest = await requestJson(baseUrl, '/api/hub/calendar/ingest', {
    method: 'POST',
    token: collaboratorToken,
    body: {
      sourceText: 'Focus block on 2026-03-13 at 11:00',
      parsed: {
        fields: {
          title: 'Ingested personal focus block',
          date: '2026-03-13',
          time: '11:00',
          duration_minutes: 30,
        },
      },
    },
  });
  expectStatus('personal calendar ingest one-off', personalIngest, 200);

  const projectCalendar = await requestJson(
    baseUrl,
    '/api/hub/projects/backend-pilot/calendar?start=2026-03-01T00:00:00.000Z&end=2026-04-30T23:59:59.000Z',
    { token: collaboratorToken },
  );
  expectStatus('project calendar list', projectCalendar, 200);
  const projectOccurrences = Array.isArray(projectCalendar.payload?.occurrences) ? projectCalendar.payload.occurrences : [];
  expect('project calendar returns occurrences', projectOccurrences.length >= 3);
  expect('collaborator sees updated project one-off occurrence', projectOccurrences.some((occ) => occ.eventId === projectEventId));
  expect('project calendar includes recurring series occurrences', projectOccurrences.some((occ) => occ.seriesId === ingestedSeriesId));

  const personalCalendar = await requestJson(baseUrl, '/api/hub/calendar', {
    token: collaboratorToken,
  });
  expectStatus('personal calendar list default range', personalCalendar, 200);

  const personalCalendarRanged = await requestJson(
    baseUrl,
    '/api/hub/calendar?start=2026-03-01T00:00:00.000Z&end=2026-03-31T23:59:59.000Z',
    {
      token: collaboratorToken,
    },
  );
  expectStatus('personal calendar list ranged', personalCalendarRanged, 200);
  expect(
    'personal calendar contains manual and ingested occurrences',
    Array.isArray(personalCalendarRanged.payload?.occurrences) &&
      personalCalendarRanged.payload.occurrences.some((event) => event.title === 'Phase3 personal event') &&
      personalCalendarRanged.payload.occurrences.some((event) => event.title === 'Ingested personal focus block'),
  );

  const projectIcs = await requestText(baseUrl, '/api/hub/projects/backend-pilot/calendar.ics', {
    token: collaboratorToken,
  });
  expectStatus('project calendar ICS export', projectIcs, 200);
  expect('project ICS has VCALENDAR', projectIcs.payload.includes('BEGIN:VCALENDAR'));
  expect('project ICS has escaped summary text', projectIcs.payload.includes('SUMMARY:Phase3 project\\, event\\; updated'));
  expect('project ICS has escaped newline/comma/semicolon', projectIcs.payload.includes('DESCRIPTION:Line one\\nLine two\\, detail\\;'));
  expect('project ICS has recurrence rule', projectIcs.payload.includes('RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE'));
  expect('project ICS has EXDATE for skip exception', projectIcs.payload.includes('EXDATE:'));
  expect('project ICS uses CRLF line endings', projectIcs.payload.includes('\r\n'));
  expect('project ICS has no bare LF line endings', !projectIcs.payload.replace(/\r\n/g, '').includes('\n'));

  const personalIcs = await requestText(baseUrl, '/api/hub/calendar.ics', {
    token: collaboratorToken,
  });
  expectStatus('personal calendar ICS export', personalIcs, 200);
  expect('personal ICS has VCALENDAR', personalIcs.payload.includes('BEGIN:VCALENDAR'));
  expect(
    'personal ICS has personal and ingested titles',
    personalIcs.payload.includes('Phase3 personal event') && personalIcs.payload.includes('Ingested personal focus block'),
  );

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
  expect('timeline has series entries', timelineRows.some((entry) => entry.entityType === 'series'));
  expect('timeline has note entries', timelineRows.some((entry) => entry.entityType === 'note'));
  expect('timeline is newest-first', timelineRows.every((entry, index, rows) => index === 0 || entry.createdAt <= rows[index - 1].createdAt));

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
      .prepare("SELECT COUNT(*) AS count FROM activity_log WHERE type IN ('task.created','task.completed','task.timer.started','task.timer.stopped','event.created','event.updated','series.created','note.created')")
      .get()?.count || 0,
  );
  const notificationCount = Number(
    db
      .prepare("SELECT COUNT(*) AS count FROM notifications WHERE type IN ('task.assigned','task.completed','calendar.event.created','calendar.event.updated','calendar.series.created','note.updated')")
      .get()?.count || 0,
  );
  const calendarEventCreatedCount = Number(
    db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE type = 'calendar.event.created'").get()?.count || 0,
  );
  const calendarSeriesCreatedCount = Number(
    db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE type = 'calendar.series.created'").get()?.count || 0,
  );

  expect('activity entries written for task mutations', activityCount >= 4);
  expect('task/calendar/note notifications exist', notificationCount >= 4);
  expect('calendar event created notifications exist', calendarEventCreatedCount >= 1);
  expect('calendar series created notifications exist', calendarSeriesCreatedCount >= 1);

  console.log('PASS: local hub task/calendar/timeline/notification harness checks completed.');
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
