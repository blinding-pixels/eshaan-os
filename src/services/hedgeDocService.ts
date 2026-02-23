import { mockNotes, nowIso } from '../data/mockData';
import { env } from '../lib/env';
import type { HubNote, IntegrationOutcome } from '../types/domain';

export const listNotes = async (): Promise<IntegrationOutcome<HubNote[]>> => {
  if (env.useMocks) {
    return { data: mockNotes };
  }

  if (!env.hedgeDocBaseUrl || !env.hedgeDocToken) {
    return {
      blockedReason: 'Set VITE_HEDGEDOC_BASE_URL and VITE_HEDGEDOC_TOKEN for HedgeDoc access.',
    };
  }

  return { data: mockNotes };
};

export const createNote = async (title: string): Promise<IntegrationOutcome<HubNote>> => {
  const slug = title.trim().toLowerCase().replaceAll(' ', '-');
  const note: HubNote = {
    id: `note-${slug}`,
    title,
    updatedAt: nowIso(),
    url: `https://notes.eshaansood.org/${slug}`,
  };

  if (env.useMocks) {
    return { data: note };
  }

  if (!env.hedgeDocBaseUrl || !env.hedgeDocToken) {
    return {
      blockedReason: 'Set HedgeDoc credentials to create notes in the live environment.',
    };
  }

  return { data: note };
};

export const archiveNoteToNextcloud = async (
  noteId: string,
): Promise<IntegrationOutcome<{ noteId: string; archivedAt: string }>> => {
  if (env.useMocks) {
    return { data: { noteId, archivedAt: nowIso() } };
  }

  if (!env.n8nWakeWebhook) {
    return {
      blockedReason: 'Set VITE_N8N_WAKE_WEBHOOK_URL for archive-to-Nextcloud automation.',
    };
  }

  return { data: { noteId, archivedAt: nowIso() } };
};
