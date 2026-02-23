import type { Capability, SessionSummary } from '../types/domain';

export interface HubApiRequest {
  sessionSummary: SessionSummary | null;
  params?: Record<string, string>;
  body?: unknown;
}

export interface HubApiResponse<T> {
  status: number;
  data?: T;
  error?: string;
}

export class AuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

const hasCapability = (sessionSummary: SessionSummary, capability: Capability): boolean => {
  if (sessionSummary.globalCapabilities.includes(capability as never)) {
    return true;
  }

  return Object.values(sessionSummary.projectCapabilities).some((capabilities) =>
    capabilities.includes(capability as never),
  );
};

export const requireCapability = (request: HubApiRequest, capability: Capability): SessionSummary => {
  const summary = request.sessionSummary;
  if (!summary) {
    throw new AuthorizationError('Unauthorized: session summary is missing.');
  }

  if (!hasCapability(summary, capability)) {
    throw new AuthorizationError(`Forbidden: missing capability ${capability}.`);
  }

  return summary;
};

export const withPolicyGate = <T>(
  capability: Capability,
  handler: (request: HubApiRequest, summary: SessionSummary) => Promise<HubApiResponse<T>>,
) => {
  return async (request: HubApiRequest): Promise<HubApiResponse<T>> => {
    try {
      const summary = requireCapability(request, capability);
      return await handler(request, summary);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return { status: 403, error: error.message };
      }
      return { status: 500, error: 'Internal server error.' };
    }
  };
};
