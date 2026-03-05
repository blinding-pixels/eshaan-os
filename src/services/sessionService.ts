import type { SessionSummary } from '../types/domain';
import { readEnvelope } from './hubContractApi';

interface MeResponse {
  sessionSummary: SessionSummary;
}

export const fetchSessionSummary = async (accessToken: string): Promise<SessionSummary> => {
  const response = await fetch('/api/hub/me', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const data = await readEnvelope<MeResponse>(response);
  return data.sessionSummary;
};
