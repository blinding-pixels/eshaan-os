import { env } from '../lib/env';

export interface HubLiveTaskChangedMessage {
  type: 'task.changed';
  task: {
    record_id: string;
    project_id: string;
    origin_kind: 'pane' | 'project' | 'personal';
  };
}

export interface HubLiveReadyMessage {
  type: 'ready';
  user_id: string;
}

export type HubLiveMessage = HubLiveReadyMessage | HubLiveTaskChangedMessage;

const wsUrlWithToken = (accessToken: string): string => {
  const url = new URL(env.hubLiveWsUrl, typeof window === 'undefined' ? 'http://localhost' : window.location.origin);
  url.searchParams.set('access_token', accessToken);
  return url.toString();
};

export const subscribeHubLive = (
  accessToken: string,
  onMessage: (message: HubLiveMessage) => void,
): (() => void) => {
  let closed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;

  const cleanupReconnect = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const connect = () => {
    cleanupReconnect();
    socket = new WebSocket(wsUrlWithToken(accessToken));
    socket.addEventListener('message', (event) => {
      try {
        const parsed = JSON.parse(String(event.data || '')) as HubLiveMessage;
        if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
          return;
        }
        onMessage(parsed);
      } catch {
        // ignore malformed frames
      }
    });
    socket.addEventListener('close', () => {
      socket = null;
      if (closed) {
        return;
      }
      reconnectTimer = window.setTimeout(() => {
        connect();
      }, 1_500);
    });
  };

  connect();

  return () => {
    closed = true;
    cleanupReconnect();
    if (socket) {
      socket.close();
      socket = null;
    }
  };
};
