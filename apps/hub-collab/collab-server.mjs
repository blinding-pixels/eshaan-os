import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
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
const HUB_COLLAB_DEBUG = process.env.HUB_COLLAB_DEBUG === '1';
const DOC_PERSISTENCE_DIR = resolve(process.cwd(), '.data', 'yjs-docs');
const DOC_SAVE_DEBOUNCE_MS = 750;

const LOG_LEVELS = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
};

const ACTIVE_LOG_LEVEL = LOG_LEVELS[HUB_COLLAB_LOG_LEVEL] ?? LOG_LEVELS.info;
let nextConnectionId = 1;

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

const debugLog = (message, details = undefined) => {
  if (!HUB_COLLAB_DEBUG) {
    return;
  }
  log('info', message, details);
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

const verifyToken = (token, connectionContext) => {
  if (!HUB_COLLAB_TOKEN_SECRET) {
    throw new Error('server_not_configured');
  }

  const projectId = connectionContext?.projectId || '';
  const noteId = connectionContext?.noteId || '';
  const roomId = connectionContext?.roomId || '';
  if (!projectId || !noteId || !roomId) {
    throw new Error('connection_context_invalid');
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

  const tokenNoteId = typeof payload?.noteId === 'string' ? payload.noteId.trim() : '';
  const tokenRoomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
  const tokenProjectId = typeof payload?.projectId === 'string' ? payload.projectId.trim().toLowerCase() : '';
  const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
  const email = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const expiresAt = typeof payload?.expiresAt === 'string' ? payload.expiresAt : '';

  if (!tokenNoteId || !tokenRoomId || !tokenProjectId || !userId || !email || !expiresAt) {
    throw new Error('token_claims_missing');
  }

  if (tokenNoteId !== noteId) {
    throw new Error('note_id_mismatch');
  }

  if (tokenRoomId !== roomId) {
    throw new Error('room_id_mismatch');
  }

  if (tokenProjectId !== projectId) {
    throw new Error('project_id_mismatch');
  }

  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    throw new Error('token_expired');
  }

  return {
    userId,
    email,
    room: roomId,
    projectId: tokenProjectId,
    expiresAt,
  };
};

const readQueryParam = (requestUrl, key, legacyKey) => {
  const value = (requestUrl.searchParams.get(key) || requestUrl.searchParams.get(legacyKey) || '').trim();
  return value;
};

const parseConnectionContext = (requestUrl) => {
  const queryProjectId = readQueryParam(requestUrl, 'projectId', 'project_id').toLowerCase();
  const queryNoteId = readQueryParam(requestUrl, 'noteId', 'note_id');
  const queryRoomId = readQueryParam(requestUrl, 'roomId', 'room_id');

  if (queryProjectId && !/^[a-z0-9-]{3,40}$/.test(queryProjectId)) {
    throw new Error('query_project_invalid');
  }

  if (queryNoteId && !/^note_[a-z0-9-]{8,120}$/.test(queryNoteId)) {
    throw new Error('query_note_invalid');
  }

  if (queryRoomId && !/^note_[a-z0-9-]{8,120}$/.test(queryRoomId)) {
    throw new Error('query_room_invalid');
  }

  if (!queryProjectId) {
    throw new Error('project_id_required');
  }
  if (!queryNoteId) {
    throw new Error('note_id_required');
  }
  if (!queryRoomId) {
    throw new Error('room_id_required');
  }
  if (queryNoteId !== queryRoomId) {
    throw new Error('query_room_mismatch');
  }

  return {
    projectId: queryProjectId,
    noteId: queryNoteId,
    roomId: queryRoomId,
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

const createFilePersistenceAdapter = (rootDir) => {
  let readyPromise = null;
  const ensureReady = () => {
    if (!readyPromise) {
      readyPromise = mkdir(rootDir, { recursive: true });
    }
    return readyPromise;
  };

  const resolveRoomPath = (room) => {
    const roomHash = createHash('sha256').update(room).digest('hex');
    return join(rootDir, `${roomHash}.bin`);
  };

  return {
    async load(room) {
      await ensureReady();
      const roomPath = resolveRoomPath(room);
      try {
        const encodedDoc = await readFile(roomPath);
        return new Uint8Array(encodedDoc);
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    async save(room, encodedDoc) {
      await ensureReady();
      const roomPath = resolveRoomPath(room);
      const tempPath = `${roomPath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await writeFile(tempPath, encodedDoc);
        await rename(tempPath, roomPath);
      } finally {
        await unlink(tempPath).catch(() => {
          // Ignore cleanup failures for temp file best-effort deletion.
        });
      }
    },
  };
};

const docs = new Map();
const docLoads = new Map();
const docPersistenceStates = new WeakMap();
const persistenceAdapter = createFilePersistenceAdapter(DOC_PERSISTENCE_DIR);
const messageSync = 0;
const messageAwareness = 1;
const wsReadyStateConnecting = WebSocket.CONNECTING;
const wsReadyStateOpen = WebSocket.OPEN;

const initDocPersistenceState = (doc) => {
  docPersistenceStates.set(doc, {
    dirty: false,
    timer: null,
    writeQueue: Promise.resolve(),
    closing: false,
  });
};

const flushDocState = async (doc, reason) => {
  const persistenceState = docPersistenceStates.get(doc);
  if (!persistenceState) {
    return;
  }

  if (!persistenceState.dirty) {
    return persistenceState.writeQueue;
  }

  persistenceState.dirty = false;
  const snapshot = Y.encodeStateAsUpdate(doc);
  persistenceState.writeQueue = persistenceState.writeQueue
    .catch(() => {
      // Keep write queue alive after prior failure.
    })
    .then(async () => {
      await persistenceAdapter.save(doc.name, snapshot);
      log('debug', 'document persisted', {
        room: doc.name,
        bytes: snapshot.byteLength,
        reason,
      });
    })
    .catch((error) => {
      persistenceState.dirty = true;
      log('error', 'document persist failed', {
        room: doc.name,
        reason,
        error: error instanceof Error ? error.message : 'unknown',
      });
    });

  return persistenceState.writeQueue;
};

const queueDocSave = (doc, reason) => {
  const persistenceState = docPersistenceStates.get(doc);
  if (!persistenceState || persistenceState.closing) {
    return;
  }

  persistenceState.dirty = true;
  if (persistenceState.timer) {
    return;
  }

  persistenceState.timer = setTimeout(() => {
    persistenceState.timer = null;
    void flushDocState(doc, reason);
  }, DOC_SAVE_DEBOUNCE_MS);
  persistenceState.timer.unref?.();
};

const finalizeDoc = (doc) => {
  const persistenceState = docPersistenceStates.get(doc);
  if (persistenceState?.closing) {
    return;
  }

  if (persistenceState?.timer) {
    clearTimeout(persistenceState.timer);
    persistenceState.timer = null;
  }
  if (persistenceState) {
    persistenceState.closing = true;
  }

  docs.delete(doc.name);
  void flushDocState(doc, 'last_connection_closed')
    .catch(() => {
      // Errors are already logged in flushDocState.
    })
    .finally(() => {
      doc.destroy();
      log('debug', 'document released', {
        room: doc.name,
        activeDocuments: docs.size,
      });
    });
};

const closeConn = (doc, conn) => {
  if (doc.conns.has(conn)) {
    const controlledIds = doc.conns.get(conn);
    doc.conns.delete(conn);
    awarenessProtocol.removeAwarenessStates(doc.awareness, Array.from(controlledIds || []), null);

    if (doc.conns.size === 0) {
      finalizeDoc(doc);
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

const messageListener = (conn, doc, message, context = {}) => {
  try {
    const decoder = decoding.createDecoder(message);
    const encoder = encoding.createEncoder();
    const messageType = decoding.readVarUint(decoder);

    if (messageType === messageSync) {
      debugLog('sync message received', {
        connId: context.connId || 'unknown',
        room: context.room || doc.name,
      });
      encoding.writeVarUint(encoder, messageSync);
      syncProtocol.readSyncMessage(decoder, encoder, doc, conn);

      if (encoding.length(encoder) > 1) {
        debugLog('sync reply sending', {
          connId: context.connId || 'unknown',
          room: context.room || doc.name,
          payloadBytes: encoding.length(encoder),
        });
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

const createDoc = async (room) => {
  const doc = new Y.Doc({ gc: true });
  doc.name = room;
  doc.conns = new Map();
  doc.awareness = new awarenessProtocol.Awareness(doc);
  doc.awareness.setLocalState(null);
  initDocPersistenceState(doc);

  try {
    const restoreStart = Date.now();
    debugLog('doc restore start', {
      room,
    });
    const persistedState = await persistenceAdapter.load(room);
    const restoreLoadMs = Date.now() - restoreStart;
    if (persistedState && persistedState.byteLength > 0) {
      const applyStart = Date.now();
      Y.applyUpdate(doc, persistedState, 'persistence_load');
      const applyMs = Date.now() - applyStart;
      log('info', 'document restored', {
        room,
        bytes: persistedState.byteLength,
        restoreLoadMs,
        applyMs,
      });
      debugLog('doc restore end', {
        room,
        bytes: persistedState.byteLength,
        restoreLoadMs,
        applyMs,
      });
    } else {
      debugLog('doc restore end', {
        room,
        bytes: 0,
        restoreLoadMs,
      });
    }
  } catch (error) {
    doc.destroy();
    log('error', 'document restore failed', {
      room,
      error: error instanceof Error ? error.message : 'unknown',
    });
    throw new Error('document_restore_failed');
  }

  doc.on('update', (update) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    doc.conns.forEach((_meta, conn) => send(doc, conn, payload));
    queueDocSave(doc, 'document_update');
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

  return doc;
};

const getDoc = async (room) => {
  const existing = docs.get(room);
  if (existing) {
    return existing;
  }

  const existingLoad = docLoads.get(room);
  if (existingLoad) {
    return existingLoad;
  }

  if (docs.size + docLoads.size >= HUB_COLLAB_MAX_DOCUMENTS) {
    throw new Error('document_limit_reached');
  }

  const loadPromise = createDoc(room)
    .then((doc) => {
      docs.set(room, doc);
      return doc;
    })
    .finally(() => {
      docLoads.delete(room);
    });

  docLoads.set(room, loadPromise);
  return loadPromise;
};

const setupConnection = async (conn, room, identity) => {
  const connId = `conn_${String(nextConnectionId++)}`;
  let doc;
  let docReady = false;
  let pendingMsgs = [];
  let connectionClosed = false;
  const hashedUser = hashIdentifier(identity.email || identity.userId);
  let firstMessageLogged = false;

  const processInboundMessage = (message) => {
    if (!doc) {
      return;
    }

    const asUint8 = message instanceof Uint8Array ? message : new Uint8Array(message);
    messageListener(conn, doc, asUint8, {
      connId,
      room,
    });
  };

  conn.binaryType = 'arraybuffer';
  debugLog('handler attached', {
    connId,
    room,
    projectId: identity.projectId,
  });
  conn.on('message', (message) => {
    const asUint8 = message instanceof Uint8Array ? message : new Uint8Array(message);
    if (!firstMessageLogged) {
      firstMessageLogged = true;
      debugLog('first message received', {
        connId,
        room,
        byteLength: asUint8.byteLength,
      });
    }
    if (!docReady) {
      pendingMsgs.push(asUint8);
      debugLog('msg buffered', {
        connId,
        room,
        user: hashedUser,
        bufferedCount: pendingMsgs.length,
        byteLength: asUint8.byteLength,
      });
      return;
    }

    processInboundMessage(asUint8);
  });

  conn.on('close', (code, reasonBuffer) => {
    connectionClosed = true;
    const reason = Buffer.isBuffer(reasonBuffer) ? reasonBuffer.toString('utf8') : '';
    if (doc) {
      closeConn(doc, conn);
      log('info', 'connection closed', {
        room,
        user: hashedUser,
        activeConnections: wsServer.clients.size,
        connId,
        code,
        reason,
      });
    } else {
      debugLog('connection closed before doc ready', {
        connId,
        room,
        code,
        reason,
      });
    }
  });

  conn.on('error', (error) => {
    log('warn', 'connection error', {
      room,
      user: hashedUser,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  });

  try {
    const docLoadStart = Date.now();
    debugLog('doc load start', {
      connId,
      room,
    });
    doc = await getDoc(room);
    debugLog('doc load end', {
      connId,
      room,
      elapsedMs: Date.now() - docLoadStart,
    });
  } catch (error) {
    log('warn', 'document unavailable', {
      room,
      reason: error instanceof Error ? error.message : 'unknown',
    });
    try {
      conn.close(1013, 'document_unavailable');
    } catch {
      // Ignore close errors.
    }
    return;
  }

  if (connectionClosed || (conn.readyState !== wsReadyStateConnecting && conn.readyState !== wsReadyStateOpen)) {
    if (doc.conns.size === 0) {
      finalizeDoc(doc);
    }
    return;
  }

  doc.conns.set(conn, new Set());
  docReady = true;

  if (pendingMsgs.length > 0) {
    debugLog('doc ready, draining buffered msgs', {
      connId,
      room,
      user: hashedUser,
      count: pendingMsgs.length,
    });
    for (const bufferedMessage of pendingMsgs) {
      processInboundMessage(bufferedMessage);
    }
    pendingMsgs = [];
  } else {
    debugLog('doc ready, no buffered msgs', {
      connId,
      room,
      user: hashedUser,
    });
  }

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
  debugLog('sync step1 sending', {
    connId,
    room,
    payloadBytes: encoding.length(syncEncoder),
  });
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
    projectId: identity.projectId,
    user: hashedUser,
    activeConnections: wsServer.clients.size,
    activeDocuments: docs.size,
    connId,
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

  const token = (requestUrl.searchParams.get('access_token') || '').trim();

  try {
    assertNoteRoom(room);
    ensureOriginAllowed((request.headers.origin || '').trim());
    const connectionContext = parseConnectionContext(requestUrl);
    if (connectionContext.noteId !== room || connectionContext.roomId !== room) {
      throw new Error('query_room_mismatch');
    }

    if (!token) {
      throw new Error('token_missing');
    }

    const identity = verifyToken(token, connectionContext);
    log('info', 'token verified', {
      room,
      projectId: identity.projectId,
      user: hashIdentifier(identity.email || identity.userId),
      expiresAt: identity.expiresAt,
    });

    wsServer.handleUpgrade(request, socket, head, (ws) => {
      void setupConnection(ws, room, identity);
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unauthorized';
    const statusCode = reason.includes('origin') ? 403 : reason === 'connection_limit_reached' ? 503 : 401;
    denyUpgrade(socket, statusCode, reason, {
      room: room || 'unknown',
      projectId: readQueryParam(requestUrl, 'projectId', 'project_id').trim().toLowerCase() || 'unknown',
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
    persistenceDir: DOC_PERSISTENCE_DIR,
    ready: Boolean(HUB_COLLAB_TOKEN_SECRET),
  });

  if (!HUB_COLLAB_TOKEN_SECRET) {
    log('error', 'missing required HUB_COLLAB_TOKEN_SECRET', {
      action: 'all_connections_denied',
    });
  }
});
