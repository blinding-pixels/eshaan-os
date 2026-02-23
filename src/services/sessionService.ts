import type { SessionSummary } from '../types/domain';

interface SessionSummaryResponse {
  sessionSummary?: SessionSummary;
  error?: string;
}

export const fetchSessionSummary = async (accessToken: string): Promise<SessionSummary> => {
  const response = await fetch('/api/hub/me', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const body = (await response.json().catch(() => ({}))) as SessionSummaryResponse;

  if (!response.ok || !body.sessionSummary) {
    throw new Error(body.error || `Session API failed (${response.status})`);
  }

  return body.sessionSummary;
};
