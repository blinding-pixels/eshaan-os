import { buildHubAuthHeaders } from './hubAuthHeaders';

export interface HubErrorPayload {
  code: string;
  message: string;
}

export interface HubEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: HubErrorPayload | null;
}

export interface HubProject {
  project_id: string;
  name: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  membership_role: string | null;
}

export interface HubUserSummary {
  user_id: string;
  kc_sub: string;
  display_name: string;
  email: string | null;
}

export interface HubProjectMember {
  user_id: string;
  role: string;
  joined_at: string;
  display_name: string;
  email: string | null;
}

export interface HubPaneSummary {
  pane_id: string;
  project_id: string;
  name: string;
  sort_order: number;
  pinned: boolean;
  layout_config: Record<string, unknown>;
  doc_id: string | null;
  members: Array<{ user_id: string; display_name: string }>;
  can_edit?: boolean;
}

export interface HubSourcePaneContext {
  pane_id: string | null;
  pane_name: string | null;
  doc_id: string | null;
}

export interface HubCollabAuthorization {
  doc_id: string;
  pane_id: string;
  project_id: string;
  user_id: string;
  display_name: string;
  can_edit?: boolean;
  ws_ticket: string;
  ticket_issued_at: string;
  ticket_expires_at: string;
  ticket_expires_in_ms: number;
}

export interface HubLiveAuthorization {
  user_id: string;
  ws_ticket: string;
  ticket_issued_at: string;
  ticket_expires_at: string;
  ticket_expires_in_ms: number;
}

export interface HubCollection {
  collection_id: string;
  project_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  created_at: string;
  updated_at: string;
}

export interface HubCollectionField {
  field_id: string;
  collection_id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  sort_order: number;
}

export interface HubView {
  view_id: string;
  project_id: string;
  collection_id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
}

export interface HubEntityRef {
  entity_type: string;
  entity_id: string;
}

export interface HubMentionTarget {
  entity_ref: HubEntityRef;
  label: string;
  secondary_label: string | null;
  entity_type: 'user' | 'record';
  metadata: Record<string, unknown>;
}

export interface HubBacklink {
  mention_id: string;
  created_at: string;
  source_entity_type: string;
  source_entity_id: string;
  target_entity_type: string;
  target_entity_id: string;
  context: Record<string, unknown> | null;
  source: {
    doc_id: string | null;
    pane_id: string | null;
    pane_name: string | null;
    node_key: string | null;
    comment_target_entity_type: string | null;
    comment_target_entity_id: string | null;
    comment_author_user_id: string | null;
  };
}

export interface HubMaterializedMention {
  mention_id: string;
  project_id: string;
  source_entity_type: string;
  source_entity_id: string;
  target_entity_type: string;
  target_entity_id: string;
  context: Record<string, unknown> | null;
}

export interface HubRecordSummary {
  record_id: string;
  collection_id: string;
  title: string;
  fields: Record<string, unknown>;
  updated_at: string;
  source_pane: HubSourcePaneContext | null;
}

export interface HubRecordDetail {
  record_id: string;
  project_id: string;
  collection_id: string;
  title: string;
  origin_kind?: 'pane' | 'project' | 'personal' | null;
  source_view_id?: string | null;
  source_pane: HubSourcePaneContext | null;
  schema: {
    collection_id: string;
    name: string;
    fields: Array<{ field_id: string; name: string; type: string; config: Record<string, unknown>; sort_order: number }>;
  } | null;
  values: Record<string, unknown>;
  capabilities: {
    capability_types: string[];
    task_state: { status: string; priority: string | null; completed_at: string | null; updated_at: string } | null;
    event_state:
      | { start_dt: string; end_dt: string; timezone: string; location: string | null; updated_at: string }
      | null;
    recurrence_rule: Record<string, unknown> | null;
    reminders: Array<{ reminder_id: string; remind_at: string; channels: string[]; created_at: string; fired_at: string | null }>;
    participants: Array<{ user_id: string; role: string | null; added_at: string }>;
    assignments: Array<{ user_id: string; assigned_at: string }>;
  };
  relations: {
    outgoing: Array<{
      relation_id: string;
      to_record_id: string;
      via_field_id: string;
      to_record?: {
        record_id: string;
        title: string;
        collection_id: string | null;
        collection_name: string | null;
      };
    }>;
    incoming: Array<{
      relation_id: string;
      from_record_id: string;
      via_field_id: string;
      from_record?: {
        record_id: string;
        title: string;
        collection_id: string | null;
        collection_name: string | null;
      };
    }>;
  };
  attachments: Array<{
    attachment_id: string;
    provider: string;
    asset_root_id: string;
    asset_path: string;
    name: string;
    mime_type: string;
    size_bytes: number;
    metadata: Record<string, unknown>;
    proxy_url: string;
    created_at: string;
  }>;
  comments: Array<{
    comment_id: string;
    author_user_id: string;
    body_json: Record<string, unknown>;
    status: 'open' | 'resolved';
    created_at: string;
    updated_at: string;
  }>;
  activity: Array<{
    timeline_event_id: string;
    event_type: string;
    created_at: string;
    actor_user_id: string;
    summary_json: Record<string, unknown>;
  }>;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface HubTrackedFile {
  file_id: string;
  project_id: string;
  asset_root_id: string;
  provider: string;
  asset_path: string;
  provider_path: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  created_by: string;
  created_at: string;
  scope: 'project' | 'pane';
  pane_id: string | null;
  metadata: Record<string, unknown>;
  proxy_url: string;
}

export interface HubTaskSummary {
  record_id: string;
  project_id: string | null;
  project_name: string | null;
  collection_id: string;
  collection_name: string | null;
  title: string;
  updated_at: string;
  task_state: {
    status: string;
    priority: string | null;
    completed_at: string | null;
    due_at?: string | null;
    updated_at: string;
  };
  assignments: Array<{ user_id: string; assigned_at: string }>;
  origin_kind: 'pane' | 'project' | 'personal';
  source_view_id: string | null;
  source_pane: HubSourcePaneContext | null;
}

export interface HubTaskPage {
  tasks: HubTaskSummary[];
  next_cursor: string | null;
}

export interface HubHomeEvent {
  record_id: string;
  project_id: string;
  project_name: string | null;
  collection_id: string;
  collection_name: string | null;
  title: string;
  updated_at: string;
  event_state: {
    start_dt: string;
    end_dt: string;
    timezone: string;
    location: string | null;
    updated_at: string;
  };
  participants: Array<{ user_id: string; role: string | null; added_at: string }>;
  source_pane: HubSourcePaneContext | null;
}

export interface HubNotification {
  notification_id: string;
  project_id: string;
  user_id: string;
  reason: string;
  entity_type: string;
  entity_id: string;
  payload: Record<string, unknown>;
  notification_scope: 'network' | 'local';
  read_at: string | null;
  created_at: string;
}

const authHeaders = (accessToken: string, hasBody = false): Headers => buildHubAuthHeaders(accessToken, hasBody);

const ensureData = <T>(envelope: HubEnvelope<T>, fallbackMessage: string): T => {
  if (!envelope.ok || envelope.data === null) {
    throw new Error(envelope.error?.message || fallbackMessage);
  }
  return envelope.data;
};

// Normalize source-pane payloads once so the rest of the client only deals with a value or null.
const normalizeSourcePane = (sourcePane: HubSourcePaneContext | null | undefined): HubSourcePaneContext | null => {
  if (!sourcePane) {
    return null;
  }
  return {
    pane_id: sourcePane.pane_id ?? null,
    pane_name: sourcePane.pane_name ?? null,
    doc_id: sourcePane.doc_id ?? null,
  };
};

const normalizeRecordSummary = (record: HubRecordSummary): HubRecordSummary => ({
  ...record,
  source_pane: normalizeSourcePane(record.source_pane),
});

const normalizeRecordDetail = (record: HubRecordDetail): HubRecordDetail => ({
  ...record,
  source_pane: normalizeSourcePane(record.source_pane),
});

export const hubRequest = async <T>(
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<T> => {
  const hasBody = init?.body !== undefined;
  const headers = new Headers(authHeaders(accessToken, hasBody));
  if (init?.headers) {
    const inputHeaders = new Headers(init.headers);
    inputHeaders.forEach((value, key) => {
      headers.set(key, value);
    });
  }
  const response = await fetch(path, {
    ...init,
    headers,
  });

  const envelope = (await response.json().catch(() => null)) as HubEnvelope<T> | null;
  if (!envelope || typeof envelope.ok !== 'boolean') {
    throw new Error(`Unexpected API response (${response.status}).`);
  }

  if (!response.ok || !envelope.ok || envelope.data === null) {
    throw new Error(envelope.error?.message || `Request failed (${response.status}).`);
  }

  return envelope.data;
};

export const listProjects = async (accessToken: string): Promise<HubProject[]> => {
  const data = await hubRequest<{ projects: HubProject[] }>(accessToken, '/api/hub/projects', {
    method: 'GET',
  });
  return data.projects;
};

export const createProject = async (
  accessToken: string,
  payload: { name: string; project_id?: string },
): Promise<HubProject> => {
  const data = await hubRequest<{ project: HubProject }>(accessToken, '/api/hub/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.project;
};

export const getProject = async (accessToken: string, projectId: string): Promise<HubProject> => {
  const data = await hubRequest<{ project: HubProject }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}`, {
    method: 'GET',
  });
  return data.project;
};

export const listProjectMembers = async (accessToken: string, projectId: string): Promise<HubProjectMember[]> => {
  const data = await hubRequest<{ members: HubProjectMember[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/members`,
    { method: 'GET' },
  );
  return data.members;
};

export const addProjectMember = async (
  accessToken: string,
  projectId: string,
  payload: { user_id?: string; email?: string; display_name?: string; role?: string },
): Promise<{ project_id: string; user_id: string; role: string }> => {
  return hubRequest<{ project_id: string; user_id: string; role: string }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/members`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
};

export const createProjectInvite = async (
  accessToken: string,
  projectId: string,
  payload: { email: string; role?: string },
): Promise<{
  invite_request_id: string;
  project_id: string;
  email: string;
  role: string;
  requested_by_user_id: string;
  status: string;
  target_user_id: string | null;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}> => {
  const data = await hubRequest<{
    pending_invite: {
      invite_request_id: string;
      project_id: string;
      email: string;
      role: string;
      requested_by_user_id: string;
      status: string;
      target_user_id: string | null;
      reviewed_by_user_id: string | null;
      reviewed_at: string | null;
      created_at: string;
      updated_at: string;
    };
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/invites`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.pending_invite;
};

export const removeProjectMember = async (accessToken: string, projectId: string, userId: string): Promise<void> => {
  await hubRequest<{ removed: boolean }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
    },
  );
};

export const listPanes = async (accessToken: string, projectId: string): Promise<HubPaneSummary[]> => {
  const data = await hubRequest<{ panes: HubPaneSummary[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/panes`,
    {
      method: 'GET',
    },
  );
  return data.panes;
};

export const createPane = async (
  accessToken: string,
  projectId: string,
  payload: {
    name: string;
    sort_order?: number;
    pinned?: boolean;
    layout_config?: Record<string, unknown>;
    member_user_ids?: string[];
  },
): Promise<HubPaneSummary> => {
  const data = await hubRequest<{ pane: HubPaneSummary }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/panes`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return data.pane;
};

export const authorizeCollabDoc = async (accessToken: string, docId: string): Promise<HubCollabAuthorization> => {
  const data = await hubRequest<{ authorization: HubCollabAuthorization }>(
    accessToken,
    `/api/hub/collab/authorize?doc_id=${encodeURIComponent(docId)}`,
    {
      method: 'GET',
    },
  );
  return data.authorization;
};

export const authorizeHubLive = async (accessToken: string): Promise<HubLiveAuthorization> => {
  const data = await hubRequest<{ authorization: HubLiveAuthorization }>(accessToken, '/api/hub/live/authorize', {
    method: 'GET',
  });
  return data.authorization;
};

export const updatePane = async (
  accessToken: string,
  paneId: string,
  payload: { name?: string; sort_order?: number; pinned?: boolean; layout_config?: Record<string, unknown> },
): Promise<HubPaneSummary> => {
  const data = await hubRequest<{ pane: HubPaneSummary }>(accessToken, `/api/hub/panes/${encodeURIComponent(paneId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return data.pane;
};

export const deletePane = async (accessToken: string, paneId: string): Promise<void> => {
  await hubRequest<{ deleted: boolean }>(accessToken, `/api/hub/panes/${encodeURIComponent(paneId)}`, {
    method: 'DELETE',
  });
};

export const addPaneMember = async (accessToken: string, paneId: string, userId: string): Promise<HubPaneSummary> => {
  const data = await hubRequest<{ pane: HubPaneSummary }>(accessToken, `/api/hub/panes/${encodeURIComponent(paneId)}/members`, {
    method: 'POST',
    body: JSON.stringify({ user_id: userId }),
  });
  return data.pane;
};

export const removePaneMember = async (accessToken: string, paneId: string, userId: string): Promise<void> => {
  await hubRequest<{ removed: boolean }>(
    accessToken,
    `/api/hub/panes/${encodeURIComponent(paneId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
    },
  );
};

export const getDocSnapshot = async (
  accessToken: string,
  docId: string,
): Promise<{ doc_id: string; pane_id: string; snapshot_version: number; snapshot_payload: Record<string, unknown>; updated_at: string }> => {
  const data = await hubRequest<{
    doc: { doc_id: string; pane_id: string; snapshot_version: number; snapshot_payload: Record<string, unknown>; updated_at: string };
  }>(accessToken, `/api/hub/docs/${encodeURIComponent(docId)}`, {
    method: 'GET',
  });
  return data.doc;
};

export const saveDocSnapshot = async (
  accessToken: string,
  docId: string,
  payload: { snapshot_version?: number; snapshot_payload: Record<string, unknown> },
): Promise<{ doc_id: string; snapshot_version: number }> => {
  return hubRequest<{ doc_id: string; snapshot_version: number }>(accessToken, `/api/hub/docs/${encodeURIComponent(docId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
};

export const postDocPresence = async (
  accessToken: string,
  docId: string,
  cursorPayload: Record<string, unknown>,
): Promise<void> => {
  await hubRequest<{ updated: boolean }>(accessToken, `/api/hub/docs/${encodeURIComponent(docId)}/presence`, {
    method: 'POST',
    body: JSON.stringify({ cursor_payload: cursorPayload }),
  });
};

export const listCollections = async (accessToken: string, projectId: string): Promise<HubCollection[]> => {
  const data = await hubRequest<{ collections: HubCollection[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/collections`,
    {
      method: 'GET',
    },
  );
  return data.collections;
};

export const createCollection = async (
  accessToken: string,
  projectId: string,
  payload: { name: string; icon?: string; color?: string },
): Promise<{ collection_id: string }> => {
  return hubRequest<{ collection_id: string }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/collections`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const listCollectionFields = async (accessToken: string, collectionId: string): Promise<HubCollectionField[]> => {
  const data = await hubRequest<{ fields: HubCollectionField[] }>(
    accessToken,
    `/api/hub/collections/${encodeURIComponent(collectionId)}/fields`,
    {
      method: 'GET',
    },
  );
  return data.fields;
};

export const createCollectionField = async (
  accessToken: string,
  collectionId: string,
  payload: { name: string; type: string; config?: Record<string, unknown>; sort_order?: number },
): Promise<{ field_id: string }> => {
  return hubRequest<{ field_id: string }>(accessToken, `/api/hub/collections/${encodeURIComponent(collectionId)}/fields`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const createRecord = async (
  accessToken: string,
  projectId: string,
  payload: {
    collection_id: string;
    title: string;
    source_pane_id?: string;
    source_view_id?: string;
    values?: Record<string, unknown>;
    capability_types?: string[];
    task_state?: Record<string, unknown>;
    event_state?: Record<string, unknown>;
    recurrence_rule?: Record<string, unknown>;
    reminders?: Array<{ remind_at: string; channels: string[] }>;
    assignment_user_ids?: string[];
  },
): Promise<{ record_id: string }> => {
  return hubRequest<{ record_id: string }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/records`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const updateRecord = async (
  accessToken: string,
  recordId: string,
  payload: { title?: string; archived?: boolean },
): Promise<HubRecordDetail> => {
  const data = await hubRequest<{ record: HubRecordDetail }>(accessToken, `/api/hub/records/${encodeURIComponent(recordId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return normalizeRecordDetail(data.record);
};

export const getRecordDetail = async (
  accessToken: string,
  recordId: string,
  options?: { signal?: AbortSignal },
): Promise<HubRecordDetail> => {
  const data = await hubRequest<{ record: HubRecordDetail }>(accessToken, `/api/hub/records/${encodeURIComponent(recordId)}`, {
    method: 'GET',
    signal: options?.signal,
  });
  return normalizeRecordDetail(data.record);
};

export const setRecordValues = async (
  accessToken: string,
  recordId: string,
  values: Record<string, unknown>,
  options?: { mutation_context_pane_id?: string },
): Promise<Record<string, unknown>> => {
  const data = await hubRequest<{ values: Record<string, unknown> }>(
    accessToken,
    `/api/hub/records/${encodeURIComponent(recordId)}/values`,
    {
      method: 'POST',
      body: JSON.stringify({
        values,
        ...(options?.mutation_context_pane_id ? { mutation_context_pane_id: options.mutation_context_pane_id } : {}),
      }),
    },
  );
  return data.values;
};

export const addRelation = async (
  accessToken: string,
  recordId: string,
  payload: {
    project_id?: string;
    from_record_id?: string;
    to_record_id: string;
    via_field_id: string;
    mutation_context_pane_id?: string;
  },
): Promise<{
  relation: {
    relation_id: string;
    project_id: string;
    from_record_id: string;
    to_record_id: string;
    via_field_id: string;
    created_by: string;
    created_at: string;
  };
}> => {
  return hubRequest<{
    relation: {
      relation_id: string;
      project_id: string;
      from_record_id: string;
      to_record_id: string;
      via_field_id: string;
      created_by: string;
      created_at: string;
    };
  }>(accessToken, `/api/hub/records/${encodeURIComponent(recordId)}/relations`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const removeRelation = async (
  accessToken: string,
  relationId: string,
  options?: { mutation_context_pane_id?: string },
): Promise<void> => {
  const params = new URLSearchParams();
  if (options?.mutation_context_pane_id) {
    params.set('mutation_context_pane_id', options.mutation_context_pane_id);
  }
  const query = params.toString();
  await hubRequest<{ deleted: boolean }>(
    accessToken,
    `/api/hub/relations/${encodeURIComponent(relationId)}${query ? `?${query}` : ''}`,
    {
      method: 'DELETE',
    },
  );
};

export interface HubRelationSearchRecord {
  record_id: string;
  collection_id: string;
  title: string;
  collection_name: string | null;
  collection_icon: string | null;
}

export const searchRelationRecords = async (
  accessToken: string,
  projectId: string,
  query: string,
  options?: {
    collection_id?: string;
    exclude_record_id?: string;
    limit?: number;
  },
): Promise<HubRelationSearchRecord[]> => {
  const params = new URLSearchParams();
  params.set('query', query);
  params.set('limit', String(options?.limit ?? 20));
  if (options?.collection_id) {
    params.set('collection_id', options.collection_id);
  }
  if (options?.exclude_record_id) {
    params.set('exclude_record_id', options.exclude_record_id);
  }
  const data = await hubRequest<{ query: string; items: HubRelationSearchRecord[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/records/search?${params.toString()}`,
    {
      method: 'GET',
    },
  );
  return data.items;
};

export const listViews = async (accessToken: string, projectId: string): Promise<HubView[]> => {
  const data = await hubRequest<{ views: HubView[] }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/views`, {
    method: 'GET',
  });
  return data.views;
};

export const searchMentionTargets = async (
  accessToken: string,
  projectId: string,
  query: string,
  limit = 20,
): Promise<HubMentionTarget[]> => {
  const params = new URLSearchParams();
  params.set('q', query);
  params.set('limit', String(limit));
  const data = await hubRequest<{ query: string; items: HubMentionTarget[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/mentions/search?${params.toString()}`,
    {
      method: 'GET',
    },
  );
  return data.items;
};

export const listBacklinks = async (
  accessToken: string,
  projectId: string,
  targetEntityType: string,
  targetEntityId: string,
): Promise<HubBacklink[]> => {
  const params = new URLSearchParams();
  params.set('target_entity_type', targetEntityType);
  params.set('target_entity_id', targetEntityId);
  const data = await hubRequest<{ backlinks: HubBacklink[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/backlinks?${params.toString()}`,
    {
      method: 'GET',
    },
  );
  return data.backlinks;
};

export const createView = async (
  accessToken: string,
  projectId: string,
  payload: { collection_id: string; type: string; name: string; config?: Record<string, unknown> },
): Promise<{ view_id: string }> => {
  return hubRequest<{ view_id: string }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/views`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const queryView = async (
  accessToken: string,
  payload: { view_id: string; mode?: string; pagination?: { cursor?: string | null; limit?: number } },
): Promise<{
  schema: { collection_id: string; name: string; fields: HubCollectionField[] } | null;
  records: HubRecordSummary[];
  next_cursor: string | null;
  view: HubView;
}> => {
  const data = await hubRequest<{
    schema: { collection_id: string; name: string; fields: HubCollectionField[] } | null;
    records: HubRecordSummary[];
    next_cursor: string | null;
    view: HubView;
  }>(accessToken, '/api/hub/views/query', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    ...data,
    records: data.records.map(normalizeRecordSummary),
  };
};

export const createEventFromNlp = async (
  accessToken: string,
  projectId: string,
  payload: {
    pane_id?: string;
    source_pane_id?: string;
    nlp_fields_json?: Record<string, unknown>;
    title?: string;
    start_dt?: string;
    end_dt?: string;
    timezone?: string;
    location?: string;
    participants_user_ids?: string[];
    reminders?: Array<{ remind_at: string; channels: string[] }>;
    recurrence_rule?: Record<string, unknown>;
  },
): Promise<{ record: HubRecordDetail }> => {
  const data = await hubRequest<{ record: HubRecordDetail }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/events/from-nlp`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return {
    record: normalizeRecordDetail(data.record),
  };
};

export const queryCalendar = async (
  accessToken: string,
  projectId: string,
  mode: 'relevant' | 'all',
): Promise<{
  mode: string;
  events: Array<{
    record_id: string;
    title: string;
    event_state: {
      start_dt: string;
      end_dt: string;
      timezone: string;
      location: string | null;
      updated_at: string;
    };
    participants: Array<{ user_id: string; role: string | null }>;
    source_pane: HubSourcePaneContext | null;
  }>;
}> => {
  const data = await hubRequest<{
    mode: string;
    events: Array<{
      record_id: string;
      title: string;
      event_state: {
        start_dt: string;
        end_dt: string;
        timezone: string;
        location: string | null;
        updated_at: string;
      };
      participants: Array<{ user_id: string; role: string | null }>;
      source_pane?: HubSourcePaneContext | null;
    }>;
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/calendar?mode=${encodeURIComponent(mode)}`, {
    method: 'GET',
  });
  return {
    ...data,
    events: data.events.map((event) => ({
      ...event,
      source_pane: normalizeSourcePane(event.source_pane),
    })),
  };
};

export const createComment = async (
  accessToken: string,
  payload: {
    project_id: string;
    target_entity_type: string;
    target_entity_id: string;
    body_json: Record<string, unknown>;
    mention_user_ids?: string[];
    mentions?: Array<{ target_entity_type: string; target_entity_id: string; context?: Record<string, unknown> }>;
  },
): Promise<{
  comment_id: string;
  mentions?: HubMaterializedMention[];
}> => {
  return hubRequest<{
    comment_id: string;
    mentions?: HubMaterializedMention[];
  }>(accessToken, '/api/hub/comments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const createDocAnchorComment = async (
  accessToken: string,
  payload: {
    project_id: string;
    doc_id: string;
    anchor_payload: {
      kind: 'node';
      nodeKey: string;
      context?: Record<string, unknown> | null;
    };
    body_json: Record<string, unknown>;
    mentions?: Array<{ target_entity_type: string; target_entity_id: string; context?: Record<string, unknown> }>;
  },
): Promise<{
  comment_id: string;
  mentions?: HubMaterializedMention[];
}> => {
  return hubRequest<{
    comment_id: string;
    mentions?: HubMaterializedMention[];
  }>(accessToken, '/api/hub/comments/doc-anchor', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const listComments = async (
  accessToken: string,
  query: { project_id: string; target_entity_type?: string; target_entity_id?: string; doc_id?: string },
): Promise<{
  comments: Array<{
    comment_id: string;
    project_id?: string;
    author_user_id: string;
    target_entity_type?: string;
    target_entity_id?: string;
    body_json: Record<string, unknown>;
    status: 'open' | 'resolved';
    created_at: string;
    updated_at?: string;
    doc_id?: string;
    anchor_payload?: {
      kind: 'node';
      nodeKey: string;
      context?: Record<string, unknown> | null;
    };
    orphaned?: boolean;
    is_orphaned?: boolean;
  }>;
  orphaned_comments: Array<{
    comment_id: string;
    project_id?: string;
    author_user_id: string;
    target_entity_type?: string;
    target_entity_id?: string;
    body_json: Record<string, unknown>;
    status: 'open' | 'resolved';
    created_at: string;
    updated_at?: string;
    doc_id?: string;
    anchor_payload?: {
      kind: 'node';
      nodeKey: string;
      context?: Record<string, unknown> | null;
    };
    orphaned?: boolean;
    is_orphaned?: boolean;
  }>;
}> => {
  const params = new URLSearchParams();
  params.set('project_id', query.project_id);
  if (query.target_entity_type) {
    params.set('target_entity_type', query.target_entity_type);
  }
  if (query.target_entity_id) {
    params.set('target_entity_id', query.target_entity_id);
  }
  if (query.doc_id) {
    params.set('doc_id', query.doc_id);
  }

  const data = await hubRequest<{
    comments: Array<{
      comment_id: string;
      project_id?: string;
      author_user_id: string;
      target_entity_type?: string;
      target_entity_id?: string;
      body_json: Record<string, unknown>;
      status: 'open' | 'resolved';
      created_at: string;
      updated_at?: string;
      doc_id?: string;
      anchor_payload?: {
        kind: 'node';
        nodeKey: string;
        context?: Record<string, unknown> | null;
      };
      orphaned?: boolean;
      is_orphaned?: boolean;
    }>;
    orphaned_comments?: Array<{
      comment_id: string;
      project_id?: string;
      author_user_id: string;
      target_entity_type?: string;
      target_entity_id?: string;
      body_json: Record<string, unknown>;
      status: 'open' | 'resolved';
      created_at: string;
      updated_at?: string;
      doc_id?: string;
      anchor_payload?: {
        kind: 'node';
        nodeKey: string;
        context?: Record<string, unknown> | null;
      };
      orphaned?: boolean;
      is_orphaned?: boolean;
    }>;
  }>(accessToken, `/api/hub/comments?${params.toString()}`, {
    method: 'GET',
  });

  return {
    comments: data.comments,
    orphaned_comments: data.orphaned_comments || [],
  };
};

export const setCommentStatus = async (
  accessToken: string,
  commentId: string,
  status: 'open' | 'resolved',
): Promise<void> => {
  await hubRequest<{ comment_id: string; status: 'open' | 'resolved' }>(
    accessToken,
    `/api/hub/comments/${encodeURIComponent(commentId)}/status`,
    {
      method: 'POST',
      body: JSON.stringify({ status }),
    },
  );
};

export const materializeMentions = async (
  accessToken: string,
  payload: {
    project_id: string;
    source_entity_type: string;
    source_entity_id: string;
    mentions: Array<{ target_entity_type: string; target_entity_id: string; context?: Record<string, unknown> }>;
    replace_source?: boolean;
  },
): Promise<HubMaterializedMention[]> => {
  const data = await hubRequest<{
    mentions: HubMaterializedMention[];
  }>(accessToken, '/api/hub/mentions/materialize', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.mentions;
};

export const listTimeline = async (
  accessToken: string,
  projectId: string,
): Promise<
  Array<{
    timeline_event_id: string;
    project_id: string;
    actor_user_id: string;
    event_type: string;
    primary_entity_type: string;
    primary_entity_id: string;
    secondary_entities_json: Array<{ entity_type: string; entity_id: string }>;
    summary_json: Record<string, unknown>;
    created_at: string;
  }>
> => {
  const data = await hubRequest<{
    timeline: Array<{
      timeline_event_id: string;
      project_id: string;
      actor_user_id: string;
      event_type: string;
      primary_entity_type: string;
      primary_entity_id: string;
      secondary_entities_json: Array<{ entity_type: string; entity_id: string }>;
      summary_json: Record<string, unknown>;
      created_at: string;
    }>;
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/timeline`, {
    method: 'GET',
  });
  return data.timeline;
};

export const listNotifications = async (
  accessToken: string,
  unreadOnly = false,
): Promise<HubNotification[]> => {
  const data = await hubRequest<{
    notifications: HubNotification[];
  }>(accessToken, `/api/hub/notifications?unread=${unreadOnly ? '1' : '0'}`, {
    method: 'GET',
  });
  return data.notifications;
};

export const listProjectTasks = async (
  accessToken: string,
  projectId: string,
  options?: { limit?: number; cursor?: string; source_pane_id?: string },
): Promise<HubTaskPage> => {
  const params = new URLSearchParams();
  if (typeof options?.limit === 'number') {
    params.set('limit', String(options.limit));
  }
  if (options?.cursor) {
    params.set('cursor', options.cursor);
  }
  if (options?.source_pane_id) {
    params.set('source_pane_id', options.source_pane_id);
  }
  const query = params.toString();
  return hubRequest<HubTaskPage>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/tasks${query ? `?${query}` : ''}`,
    { method: 'GET' },
  );
};

export const queryTasks = async (
  accessToken: string,
  options:
    | { lens: 'project'; project_id: string; limit?: number; cursor?: string; source_pane_id?: string }
    | { lens: 'assigned'; limit?: number; cursor?: string; project_id?: string }
    | { lens: 'pane'; project_id: string; pane_id: string; limit?: number; cursor?: string },
): Promise<HubTaskPage> => {
  const params = new URLSearchParams();
  params.set('lens', options.lens);
  if ('project_id' in options && options.project_id) {
    params.set('project_id', options.project_id);
  }
  if ('pane_id' in options && options.pane_id) {
    params.set('pane_id', options.pane_id);
  }
  if ('source_pane_id' in options && options.source_pane_id) {
    params.set('source_pane_id', options.source_pane_id);
  }
  if (typeof options.limit === 'number') {
    params.set('limit', String(options.limit));
  }
  if (options.cursor) {
    params.set('cursor', options.cursor);
  }
  return hubRequest<HubTaskPage>(accessToken, `/api/hub/tasks?${params.toString()}`, { method: 'GET' });
};

export const createPersonalTask = async (
  accessToken: string,
  payload: { title: string; status?: string; priority?: string | null },
): Promise<{ task: HubTaskSummary }> => {
  return hubRequest<{ task: HubTaskSummary }>(accessToken, '/api/hub/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const getHubHome = async (
  accessToken: string,
  options?: { tasks_limit?: number; events_limit?: number; notifications_limit?: number; unread?: boolean },
): Promise<{
  tasks: HubTaskSummary[];
  tasks_next_cursor: string | null;
  events: HubHomeEvent[];
  notifications: HubNotification[];
}> => {
  const params = new URLSearchParams();
  if (typeof options?.tasks_limit === 'number') {
    params.set('tasks_limit', String(options.tasks_limit));
  }
  if (typeof options?.events_limit === 'number') {
    params.set('events_limit', String(options.events_limit));
  }
  if (typeof options?.notifications_limit === 'number') {
    params.set('notifications_limit', String(options.notifications_limit));
  }
  if (options?.unread) {
    params.set('unread', '1');
  }
  const query = params.toString();
  const data = await hubRequest<{
    home: {
      tasks: HubTaskSummary[];
      tasks_next_cursor: string | null;
      events: HubHomeEvent[];
      notifications: HubNotification[];
    };
  }>(accessToken, `/api/hub/home${query ? `?${query}` : ''}`, {
    method: 'GET',
  });
  return {
    ...data.home,
    events: data.home.events.map((event) => ({
      ...event,
      source_pane: normalizeSourcePane(event.source_pane),
    })),
    notifications: data.home.notifications,
  };
};

export const markNotificationRead = async (accessToken: string, notificationId: string): Promise<void> => {
  await hubRequest<{ notification: { notification_id: string } }>(
    accessToken,
    `/api/hub/notifications/${encodeURIComponent(notificationId)}/read`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
};

export const uploadFile = async (
  accessToken: string,
  payload: {
    project_id: string;
    name: string;
    mime_type?: string;
    content_base64: string;
    asset_root_id?: string;
    path?: string;
    mutation_context_pane_id?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{
  file: {
    file_id: string;
    project_id: string;
    asset_root_id: string;
    provider: string;
    asset_path: string;
    name: string;
    mime_type: string;
    size_bytes: number;
    metadata?: Record<string, unknown>;
    proxy_url: string;
  };
}> => {
  return hubRequest<{
    file: {
      file_id: string;
      project_id: string;
      asset_root_id: string;
      provider: string;
      asset_path: string;
      name: string;
      mime_type: string;
      size_bytes: number;
      metadata?: Record<string, unknown>;
      proxy_url: string;
    };
  }>(accessToken, '/api/hub/files/upload', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const listTrackedFiles = async (
  accessToken: string,
  projectId: string,
  options?: { scope?: 'all' | 'project' } | { scope: 'pane'; pane_id: string },
): Promise<HubTrackedFile[]> => {
  const params = new URLSearchParams();
  if (options?.scope) {
    params.set('scope', options.scope);
  }
  if (options?.scope === 'pane') {
    params.set('pane_id', options.pane_id);
  }
  const query = params.toString();
  const data = await hubRequest<{ files: HubTrackedFile[] }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/files${query ? `?${query}` : ''}`,
    { method: 'GET' },
  );
  return data.files;
};

export const attachFile = async (
  accessToken: string,
  payload: {
    project_id: string;
    entity_type: string;
    entity_id: string;
    provider: string;
    asset_root_id: string;
    asset_path: string;
    name: string;
    mime_type: string;
    size_bytes: number;
    mutation_context_pane_id?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ attachment_id: string }> => {
  const data = await hubRequest<{
    attachment_id: string;
  }>(accessToken, '/api/hub/attachments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return { attachment_id: data.attachment_id };
};

export const detachFile = async (
  accessToken: string,
  attachmentId: string,
  options?: { mutation_context_pane_id?: string },
): Promise<void> => {
  const params = new URLSearchParams();
  if (options?.mutation_context_pane_id) {
    params.set('mutation_context_pane_id', options.mutation_context_pane_id);
  }
  const query = params.toString();
  await hubRequest<{ deleted: boolean }>(
    accessToken,
    `/api/hub/attachments/${encodeURIComponent(attachmentId)}${query ? `?${query}` : ''}`,
    {
      method: 'DELETE',
    },
  );
};

export const listAssetRoots = async (
  accessToken: string,
  projectId: string,
): Promise<
  Array<{
    asset_root_id: string;
    project_id: string;
    provider: string;
    root_path: string;
    connection_ref: Record<string, unknown> | null;
    created_at: string;
    updated_at: string;
  }>
> => {
  const data = await hubRequest<{
    asset_roots: Array<{
      asset_root_id: string;
      project_id: string;
      provider: string;
      root_path: string;
      connection_ref: Record<string, unknown> | null;
      created_at: string;
      updated_at: string;
    }>;
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/asset-roots`, {
    method: 'GET',
  });
  return data.asset_roots;
};

export const createAssetRoot = async (
  accessToken: string,
  projectId: string,
  payload: { provider?: string; root_path: string; connection_ref?: Record<string, unknown> },
): Promise<{ asset_root_id: string }> => {
  return hubRequest<{ asset_root_id: string }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/asset-roots`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const listAssets = async (
  accessToken: string,
  projectId: string,
  assetRootId: string,
  path: string,
): Promise<{ provider: string; path: string; entries: Array<{ name: string; path: string; proxy_url?: string }>; warning?: string }> => {
  const params = new URLSearchParams();
  params.set('asset_root_id', assetRootId);
  params.set('path', path);
  return hubRequest<{ provider: string; path: string; entries: Array<{ name: string; path: string; proxy_url?: string }>; warning?: string }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/assets/list?${params.toString()}`,
    {
      method: 'GET',
    },
  );
};

export const listAutomationRules = async (
  accessToken: string,
  projectId: string,
): Promise<
  Array<{
    automation_rule_id: string;
    name: string;
    enabled: boolean;
    trigger_json: Record<string, unknown>;
    actions_json: unknown[];
  }>
> => {
  const data = await hubRequest<{
    automation_rules: Array<{
      automation_rule_id: string;
      name: string;
      enabled: boolean;
      trigger_json: Record<string, unknown>;
      actions_json: unknown[];
    }>;
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/automation-rules`, {
    method: 'GET',
  });

  return data.automation_rules;
};

export const createAutomationRule = async (
  accessToken: string,
  projectId: string,
  payload: { name: string; enabled: boolean; trigger_json: Record<string, unknown>; actions_json: unknown[] },
): Promise<{ automation_rule_id: string }> => {
  return hubRequest<{ automation_rule_id: string }>(
    accessToken,
    `/api/hub/projects/${encodeURIComponent(projectId)}/automation-rules`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
};

export const updateAutomationRule = async (
  accessToken: string,
  ruleId: string,
  payload: { name?: string; enabled?: boolean; trigger_json?: Record<string, unknown>; actions_json?: unknown[] },
): Promise<{ updated: boolean }> => {
  return hubRequest<{ updated: boolean }>(accessToken, `/api/hub/automation-rules/${encodeURIComponent(ruleId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
};

export const deleteAutomationRule = async (accessToken: string, ruleId: string): Promise<{ deleted: boolean }> => {
  return hubRequest<{ deleted: boolean }>(accessToken, `/api/hub/automation-rules/${encodeURIComponent(ruleId)}`, {
    method: 'DELETE',
  });
};

export const listAutomationRuns = async (
  accessToken: string,
  projectId: string,
): Promise<
  Array<{
    automation_run_id: string;
    automation_rule_id: string;
    status: string;
    started_at: string;
    finished_at: string | null;
  }>
> => {
  const data = await hubRequest<{
    automation_runs: Array<{
      automation_run_id: string;
      automation_rule_id: string;
      status: string;
      started_at: string;
      finished_at: string | null;
    }>;
  }>(accessToken, `/api/hub/projects/${encodeURIComponent(projectId)}/automation-runs`, {
    method: 'GET',
  });

  return data.automation_runs;
};

export const readEnvelope = async <T>(response: Response): Promise<T> => {
  const envelope = (await response.json().catch(() => null)) as HubEnvelope<T> | null;
  if (!envelope || typeof envelope.ok !== 'boolean') {
    throw new Error(`Unexpected API response (${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(envelope.error?.message || `Request failed (${response.status}).`);
  }
  return ensureData(envelope, `Request failed (${response.status}).`);
};
