import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { URL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

const PORT = Number(process.env.PORT || '1234');
const HOST = (process.env.HOST || '0.0.0.0').trim();
const HUB_COLLAB_TOKEN_SECRET = (process.env.HUB_COLLAB_TOKEN_SECRET || '').trim();
const HUB_COLLAB_MAX_CONNECTIONS = Number(process.env.HUB_COLLAB_MAX_CONNECTIONS || '250');
const HUB_COLLAB_MAX_DOCUMENTS = Number(process.env.HUB_COLLAB_MAX_DOCUMENTS || '500');
const HUB_COLLAB_ALLOWED_ORIGINS = (process.env.HUB_COLLAB_ALLOWED_ORIGINS || 'https://eshaansood.org')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const HUB_COLLAB_REQUIRE_ORIGIN = process.env.HUB_COLLAB_REQUIRE_ORIGIN === 'true';
const HUB_COLLAB_PING_TIMEOUT_MS = Number(process.env.HUB_COLLAB_PING_TIMEOUT_MS || '30000');
const HUB_COLLAB_LOG_LEVEL = (process.env.HUB_COLLAB_LOG_LEVEL || 'info').trim().toLowerCase();

const LOG_LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const ACTIVE_LOG_LEVEL = LOG_LEVELS[HUB_COLLAB_LOG_LEVEL] ?? LOG_LEVELS.info;

const log = (level, message, details = undefined) => {
  if ((LOG_LEVELS[level] ?? LOG_LEVELS.info) > ACTIVE_LOG_LEVEL) {
    return;
  }

  const payload = {
    ts: new Date().toISOString(),
    level,
    scope: 'hub-collab',
    message,
    ...(details && typeof details === 'object' ? details : {}),
  };

  const serialized = JSON.stringify(payload);
  if (level === 'error') {
    console.error(serialized);
    return;
  }

  if (level === 'warn') {
    console.warn(serialized);
    return;
  }

  console.log(serialized);
};

const toBase64 = (value) => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf8');
};

const sign = (payloadBase64, secret) => createHmac('sha256', secret).update(payloadBase64).digest('base64url');

const equalsSafe = (left, right) => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
};

const hashIdentifier = (value) => createHash('sha256').update(String(value || '')).digest('hex').slice(0, 12);

const assertNoteRoom = (room) => {
  if (typeof room !== 'string' || !/^note_[a-z0-9-]{8,120}$/.test(room)) {
    throw new Error('invalid_room');
  }
};

const verifyToken = (token, room) => {
  if (!HUB_COLLAB_TOKEN_SECRET) {
    throw new Error('server_not_configured');
  }

  const [payloadBase64, signature] = String(token || '').split('.');
  if (!payloadBase64 || !signature) {
    throw new Error('token_missing_parts');
  }

  const expectedSignature = sign(payloadBase64, HUB_COLLAB_TOKEN_SECRET);
  if (!equalsSafe(signature, expectedSignature)) {
    throw new Error('token_signature_invalid');
  }

  let payload;
  try {
    payload = JSON.parse(toBase64(payloadBase64));
  } catch {
    throw new Error('token_payload_invalid');
  }

  const noteId = typeof payload?.noteId === 'string' ? payload.noteId.trim() : '';
  const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
  const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
  const email = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const expiresAt = typeof payload?.expiresAt === 'string' ? payload.expiresAt : '';

  if (!noteId || !roomId || !userId || !email || !expiresAt) {
    throw new Error('token_claims_missing');
  }

  if (noteId !== room || roomId !== room) {
    throw new Error('token_room_mismatch');
  }

  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    throw new Error('token_expired');
  }

  return {
    userId,
    email,
    room,
    expiresAt,
  };
};

const ensureOriginAllowed = (origin) => {
  if (!origin && HUB_COLLAB_REQUIRE_ORIGIN) {
    throw new Error('origin_required');
  }

  if (!origin || HUB_COLLAB_ALLOWED_ORIGINS.length === 0) {
    return;
  }

  if (!HUB_COLLAB_ALLOWED_ORIGINS.includes(origin)) {
    throw new Error('origin_not_allowed');
  }
};

const docs = new Map();
const messageSync = 0;
const messageAwareness = 1;
const wsReadyStateConnecting = WebSocket.CONNECTING;
const wsReadyStateOpen = WebSocket.OPEN;

const closeConn = (doc, conn) => {
  if (doc.conns.has(conn)) {
    const controlledIds = doc.conns.get(conn);
    doc.conns.delete(conn);
    awarenessProtocol.removeAwarenessStates(doc.awareness, Array.from(controlledIds || []), null);

    if (doc.conns.size === 0) {
      docs.delete(doc.name);
      doc.destroy();
    }
  }

  try {
    conn.close();
  } catch {
    // Ignore close errors.
  }
};

const send = (doc, conn, payload) => {
  if (conn.readyState !== wsReadyStateConnecting && conn.readyState !== wsReadyStateOpen) {
    closeConn(doc, conn);
    return;
  }

  try {
    conn.send(payload, {}, (error) => {
      if (error) {
        closeConn(doc, conn);
      }
    });
  } catch {
    closeConn(doc, conn);
  }
};

const messageListener = (conn, doc, message) => {
  try {
    const decoder = decoding.createDecoder(message);
    const encoder = encoding.createEncoder();
    const messageType = decoding.readVarUint(decoder);

    if (messageType === messageSync) {
      encoding.writeVarUint(encoder, messageSync);
      syncProtocol.readSyncMessage(decoder, encoder, doc, conn);

      if (encoding.length(encoder) > 1) {
        send(doc, conn, encoding.toUint8Array(encoder));
      }
      return;
    }

    if (messageType === messageAwareness) {
      awarenessProtocol.applyAwarenessUpdate(doc.awareness, decoding.readVarUint8Array(decoder), conn);
    }
  } catch (error) {
    log('warn', 'message processing failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
};

const getDoc = (room) => {
  const existing = docs.get(room);
  if (existing) {
    return existing;
  }

  if (docs.size >= HUB_COLLAB_MAX_DOCUMENTS) {
    throw new Error('document_limit_reached');
  }

  const doc = new Y.Doc({ gc: true });
  doc.name = room;
  doc.conns = new Map();
  doc.awareness = new awarenessProtocol.Awareness(doc);
  doc.awareness.setLocalState(null);

  doc.on('update', (update) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    doc.conns.forEach((_meta, conn) => send(doc, conn, payload));
  });

  doc.awareness.on('update', ({ added, updated, removed }, conn) => {
    const changedClients = added.concat(updated, removed);

    if (conn !== null) {
      const controlledIds = doc.conns.get(conn);
      if (controlledIds) {
        added.forEach((clientId) => controlledIds.add(clientId));
        removed.forEach((clientId) => controlledIds.delete(clientId));
      }
    }

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageAwareness);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(doc.awareness, changedClients));
    const payload = encoding.toUint8Array(encoder);
    doc.conns.forEach((_meta, peer) => send(doc, peer, payload));
  });

  docs.set(room, doc);
  return doc;
};

const setupConnection = (conn, room, identity) => {
  const doc = getDoc(room);
  doc.conns.set(conn, new Set());

  conn.binaryType = 'arraybuffer';
  conn.on('message', (message) => {
    const asUint8 = message instanceof Uint8Array ? message : new Uint8Array(message);
    messageListener(conn, doc, asUint8);
  });

  conn.on('close', () => {
    closeConn(doc, conn);
    log('info', 'connection closed', {
      room,
      user: hashIdentifier(identity.email || identity.userId),
      activeConnections: wsServer.clients.size,
    });
  });

  conn.on('error', (error) => {
    log('warn', 'connection error', {
      room,
      user: hashIdentifier(identity.email || identity.userId),
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });

  let pongReceived = true;
  const pingInterval = setInterval(() => {
    if (!pongReceived) {
      closeConn(doc, conn);
      clearInterval(pingInterval);
      return;
    }

    if (doc.conns.has(conn)) {
      pongReceived = false;
      try {
        conn.ping();
      } catch {
        closeConn(doc, conn);
        clearInterval(pingInterval);
      }
    }
  }, HUB_COLLAB_PING_TIMEOUT_MS);

  conn.on('pong', () => {
    pongReceived = true;
  });

  conn.on('close', () => {
    clearInterval(pingInterval);
  });

  const syncEncoder = encoding.createEncoder();
  encoding.writeVarUint(syncEncoder, messageSync);
  syncProtocol.writeSyncStep1(syncEncoder, doc);
  send(doc, conn, encoding.toUint8Array(syncEncoder));

  const awarenessStates = doc.awareness.getStates();
  if (awarenessStates.size > 0) {
    const awarenessEncoder = encoding.createEncoder();
    encoding.writeVarUint(awarenessEncoder, messageAwareness);
    encoding.writeVarUint8Array(
      awarenessEncoder,
      awarenessProtocol.encodeAwarenessUpdate(doc.awareness, Array.from(awarenessStates.keys())),
    );
    send(doc, conn, encoding.toUint8Array(awarenessEncoder));
  }

  log('info', 'connection accepted', {
    room,
    user: hashIdentifier(identity.email || identity.userId),
    activeConnections: wsServer.clients.size,
    activeDocuments: docs.size,
  });
};

const denyUpgrade = (socket, statusCode, reason, details = undefined) => {
  try {
    const statusText = statusCode === 401 ? 'Unauthorized' : statusCode === 403 ? 'Forbidden' : 'Service Unavailable';
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`);
  } catch {
    // Ignore write failures.
  }

  try {
    socket.destroy();
  } catch {
    // Ignore destroy failures.
  }

  log('warn', 'connection denied', {
    reason,
    statusCode,
    ...(details && typeof details === 'object' ? details : {}),
  });
};

const wsServer = new WebSocketServer({ noServer: true, perMessageDeflate: false });

const server = createServer((request, response) => {
  const requestUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);

  if (request.method !== 'GET') {
    response.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'Method not allowed.' }));
    return;
  }

  if (requestUrl.pathname === '/healthz' || requestUrl.pathname === '/readyz') {
    const ready = Boolean(HUB_COLLAB_TOKEN_SECRET);
    const status = requestUrl.pathname === '/readyz' && !ready ? 503 : 200;

    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(
      JSON.stringify({
        ok: status === 200,
        ready,
        host: HOST,
        port: PORT,
        activeConnections: wsServer.clients.size,
        activeDocuments: docs.size,
        maxConnections: HUB_COLLAB_MAX_CONNECTIONS,
        maxDocuments: HUB_COLLAB_MAX_DOCUMENTS,
      }),
    );
    return;
  }

  response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ error: 'Not found.' }));
});

server.on('upgrade', (request, socket, head) => {
  const requestUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const room = decodeURIComponent(requestUrl.pathname.replace(/^\//, '').split('/')[0] || '');

  if (wsServer.clients.size >= HUB_COLLAB_MAX_CONNECTIONS) {
    denyUpgrade(socket, 503, 'connection_limit_reached', { room: room || 'unknown' });
    return;
  }

  const queryNoteId = (requestUrl.searchParams.get('note_id') || '').trim();
  const queryRoomId = (requestUrl.searchParams.get('room_id') || '').trim();
  const token = (requestUrl.searchParams.get('access_token') || '').trim();

  try {
    assertNoteRoom(room);
    ensureOriginAllowed((request.headers.origin || '').trim());

    if ((queryNoteId && queryNoteId !== room) || (queryRoomId && queryRoomId !== room)) {
      throw new Error('query_room_mismatch');
    }

    if (!token) {
      throw new Error('token_missing');
    }

    const identity = verifyToken(token, room);
    log('info', 'token verified', {
      room,
      user: hashIdentifier(identity.email || identity.userId),
      expiresAt: identity.expiresAt,
    });

    wsServer.handleUpgrade(request, socket, head, (ws) => {
      setupConnection(ws, room, identity);
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unauthorized';
    const statusCode = reason.includes('origin') ? 403 : reason === 'connection_limit_reached' ? 503 : 401;
    denyUpgrade(socket, statusCode, reason, {
      room: room || 'unknown',
    });
  }
});

server.listen(PORT, HOST, () => {
  log('info', 'collab service started', {
    host: HOST,
    port: PORT,
    maxConnections: HUB_COLLAB_MAX_CONNECTIONS,
    maxDocuments: HUB_COLLAB_MAX_DOCUMENTS,
    originPolicy: HUB_COLLAB_ALLOWED_ORIGINS,
    ready: Boolean(HUB_COLLAB_TOKEN_SECRET),
  });

  if (!HUB_COLLAB_TOKEN_SECRET) {
    log('error', 'missing required HUB_COLLAB_TOKEN_SECRET', {
      action: 'all_connections_denied',
    });
  }
});
