import { FormEvent, KeyboardEvent, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  addRelation,
  addPaneMember,
  addProjectMember,
  attachFile,
  authorizeCollabDoc,
  createAssetRoot,
  createAutomationRule,
  createCollection,
  createCollectionField,
  createComment,
  createDocAnchorComment,
  createEventFromNlp,
  createPane,
  createRecord,
  createView,
  deletePane,
  getDocSnapshot,
  getProject,
  getRecordDetail,
  listBacklinks,
  listAssetRoots,
  listAssets,
  listAutomationRules,
  listAutomationRuns,
  listCollectionFields,
  listCollections,
  listComments,
  listNotifications,
  listPanes,
  listProjectMembers,
  listTimeline,
  listViews,
  markNotificationRead,
  materializeMentions,
  postDocPresence,
  queryCalendar,
  queryView,
  removeRelation,
  removePaneMember,
  saveDocSnapshot,
  setCommentStatus,
  setRecordValues,
  updatePane,
  uploadFile,
  type HubBacklink,
  type HubCollection,
  type HubMentionTarget,
  type HubPaneSummary,
  type HubProject,
  type HubProjectMember,
  type HubRecordDetail,
  type HubRecordSummary,
  type HubView,
} from '../services/hubContractApi';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { env } from '../lib/env';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { InlineNotice } from '../components/primitives/InlineNotice';
import { BacklinksPanel } from '../components/project-space/BacklinksPanel';
import { CommentComposer } from '../components/project-space/CommentComposer';
import { CommentRail } from '../components/project-space/CommentRail';
import { MentionPicker } from '../components/project-space/MentionPicker';
import { PaneSwitcher } from '../components/project-space/PaneSwitcher';
import { RelationsSection } from '../components/project-space/RelationsSection';
import { ModuleLoadingState } from '../components/project-space/ModuleFeedback';
import type { RelationFieldOption } from '../components/project-space/RelationPicker';
import { handleRovingTabKeyDown } from '../components/project-space/tabKeyboard';
import { appendMentionToken, extractMentionsFromText, mentionToken } from '../features/notes/mentionTokens';

const TableModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/TableModuleSkin');
  return { default: module.TableModuleSkin };
});

const KanbanModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/KanbanModuleSkin');
  return { default: module.KanbanModuleSkin };
});

const CalendarModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/CalendarModuleSkin');
  return { default: module.CalendarModuleSkin };
});

const CollaborativeLexicalEditor = lazy(async () => {
  const module = await import('../features/notes/CollaborativeLexicalEditor');
  return { default: module.CollaborativeLexicalEditor };
});

const LAST_PROJECT_KEY = 'hub:last-opened-project-id';
const defaultLexicalState = {
  root: {
    children: [
      {
        children: [],
        direction: null,
        format: '',
        indent: 0,
        type: 'paragraph',
        version: 1,
      },
    ],
    direction: null,
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
};

type TopLevelProjectTab = 'overview' | 'work' | 'tools';
type OverviewView = 'timeline' | 'calendar' | 'tasks';
const overviewViewOrder: OverviewView[] = ['timeline', 'calendar', 'tasks'];

interface ProjectSpacePageProps {
  activeTab: TopLevelProjectTab;
}

interface CalendarEventSummary {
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
}

const normalizeKanbanGroupId = (value: string): string => (value.trim() ? value : '__unassigned__');

const readPlainComment = (bodyJson: Record<string, unknown>): string => {
  const text = bodyJson.text;
  if (typeof text === 'string') {
    return text;
  }
  const content = bodyJson.content;
  if (typeof content === 'string') {
    return content;
  }
  return JSON.stringify(bodyJson);
};

const readFocusNodeKeyFromLocationState = (state: unknown): string | null => {
  if (!state || typeof state !== 'object') {
    return null;
  }
  const focusNodeKey = (state as { focusNodeKey?: unknown }).focusNodeKey;
  if (typeof focusNodeKey !== 'string') {
    return null;
  }
  const trimmed = focusNodeKey.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const relationFieldTargetCollectionId = (config: Record<string, unknown>): string | null => {
  const directTarget = config.target_collection_id;
  if (typeof directTarget === 'string' && directTarget.trim()) {
    return directTarget.trim();
  }
  const camelTarget = config.targetCollectionId;
  if (typeof camelTarget === 'string' && camelTarget.trim()) {
    return camelTarget.trim();
  }
  const target = config.target;
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    const targetRecord = target as Record<string, unknown>;
    const nestedSnake = targetRecord.collection_id;
    if (typeof nestedSnake === 'string' && nestedSnake.trim()) {
      return nestedSnake.trim();
    }
    const nestedCamel = targetRecord.collectionId;
    if (typeof nestedCamel === 'string' && nestedCamel.trim()) {
      return nestedCamel.trim();
    }
  }
  return null;
};

const collectLexicalNodeKeys = (candidate: unknown, output: Set<string>) => {
  if (!candidate || typeof candidate !== 'object') {
    return;
  }

  if (Array.isArray(candidate)) {
    for (const item of candidate) {
      collectLexicalNodeKeys(item, output);
    }
    return;
  }

  const record = candidate as Record<string, unknown>;
  if (typeof record.key === 'string' && record.key.trim()) {
    output.add(record.key.trim());
  }

  for (const value of Object.values(record)) {
    if (value && typeof value === 'object') {
      collectLexicalNodeKeys(value, output);
    }
  }
};

const extractNodeKeysFromLexicalState = (lexicalState: Record<string, unknown>): string[] => {
  const keys = new Set<string>();
  collectLexicalNodeKeys(lexicalState, keys);
  return [...keys];
};

const collectDocMentions = (
  candidate: unknown,
  output: Map<string, { target_entity_type: 'user' | 'record'; target_entity_id: string; context: Record<string, unknown> }>,
  inheritedNodeKey: string | null = null,
) => {
  if (!candidate || typeof candidate !== 'object') {
    return;
  }

  if (Array.isArray(candidate)) {
    for (const item of candidate) {
      collectDocMentions(item, output, inheritedNodeKey);
    }
    return;
  }

  const record = candidate as Record<string, unknown>;
  const nodeKey = typeof record.key === 'string' && record.key.trim() ? record.key.trim() : inheritedNodeKey;
  const text = typeof record.text === 'string' ? record.text : '';
  if (text) {
    const mentions = extractMentionsFromText(text);
    for (const mention of mentions) {
      const key = `${mention.target_entity_type}:${mention.target_entity_id}`;
      output.set(key, {
        target_entity_type: mention.target_entity_type,
        target_entity_id: mention.target_entity_id,
        context: {
          source: 'doc',
          nodeKey,
          snippet: text.slice(0, 160),
        },
      });
    }
  }

  for (const value of Object.values(record)) {
    if (value && typeof value === 'object') {
      collectDocMentions(value, output, nodeKey);
    }
  }
};

const extractDocMentionsFromLexicalState = (
  lexicalState: Record<string, unknown>,
): Array<{ target_entity_type: 'user' | 'record'; target_entity_id: string; context: Record<string, unknown> }> => {
  const output = new Map<
    string,
    { target_entity_type: 'user' | 'record'; target_entity_id: string; context: Record<string, unknown> }
  >();
  collectDocMentions(lexicalState, output);
  return [...output.values()];
};

const toBase64 = async (file: File): Promise<string> => {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return window.btoa(binary);
};

const nowLocalInput = (): string => {
  const date = new Date();
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60_000);
  return local.toISOString().slice(0, 16);
};

const ensureStarterSchema = async (
  accessToken: string,
  projectId: string,
  collections: HubCollection[],
  views: HubView[],
): Promise<void> => {
  let tasksCollection = collections.find((collection) => collection.name.toLowerCase() === 'tasks');
  if (!tasksCollection) {
    const createdCollection = await createCollection(accessToken, projectId, {
      name: 'Tasks',
      icon: 'check-square',
      color: 'amber',
    });
    tasksCollection = {
      collection_id: createdCollection.collection_id,
      project_id: projectId,
      name: 'Tasks',
      icon: 'check-square',
      color: 'amber',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    await createCollectionField(accessToken, tasksCollection.collection_id, {
      name: 'Status',
      type: 'select',
      config: {
        options: ['todo', 'in_progress', 'done'],
      },
      sort_order: 1,
    });
    await createCollectionField(accessToken, tasksCollection.collection_id, {
      name: 'Lane',
      type: 'select',
      config: {
        options: ['Backlog', 'Doing', 'Done'],
      },
      sort_order: 2,
    });
    await createCollectionField(accessToken, tasksCollection.collection_id, {
      name: 'Due',
      type: 'date',
      config: {},
      sort_order: 3,
    });
    await createCollectionField(accessToken, tasksCollection.collection_id, {
      name: 'Assignee',
      type: 'person',
      config: {},
      sort_order: 4,
    });
  }

  const currentViews = views.filter((view) => view.collection_id === tasksCollection.collection_id);
  if (!currentViews.some((view) => view.type === 'table')) {
    await createView(accessToken, projectId, {
      collection_id: tasksCollection.collection_id,
      type: 'table',
      name: 'Tasks Table',
      config: {
        visible_field_ids: [],
      },
    });
  }

  if (!currentViews.some((view) => view.type === 'kanban')) {
    const fields = await listCollectionFields(accessToken, tasksCollection.collection_id);
    const laneField = fields.find((field) => field.name.toLowerCase() === 'lane');
    await createView(accessToken, projectId, {
      collection_id: tasksCollection.collection_id,
      type: 'kanban',
      name: 'Tasks Board',
      config: {
        group_by_field_id: laneField?.field_id || '',
      },
    });
  }
};

const ProjectSpaceWorkspace = ({
  activeTab,
  project,
  panes,
  setPanes,
  projectMembers,
  accessToken,
  sessionUserId,
  refreshProjectData,
  timeline,
  setTimeline,
}: {
  activeTab: TopLevelProjectTab;
  project: HubProject;
  panes: HubPaneSummary[];
  setPanes: React.Dispatch<React.SetStateAction<HubPaneSummary[]>>;
  projectMembers: HubProjectMember[];
  accessToken: string;
  sessionUserId: string;
  refreshProjectData: () => Promise<void>;
  timeline: Array<{
    timeline_event_id: string;
    event_type: string;
    primary_entity_type: string;
    primary_entity_id: string;
    summary_json: Record<string, unknown>;
    created_at: string;
  }>;
  setTimeline: React.Dispatch<
    React.SetStateAction<
      Array<{
        timeline_event_id: string;
        event_type: string;
        primary_entity_type: string;
        primary_entity_id: string;
        summary_json: Record<string, unknown>;
        created_at: string;
      }>
    >
  >;
}) => {
  const { paneId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [overviewView, setOverviewView] = useState<OverviewView>(() => {
    const value = searchParams.get('view');
    if (value === 'calendar' || value === 'tasks') {
      return value;
    }
    return 'timeline';
  });

  const [creatingPaneName, setCreatingPaneName] = useState('');
  const [showPaneSwitcher, setShowPaneSwitcher] = useState(searchParams.get('pinned') !== '1');
  const [paneMutationError, setPaneMutationError] = useState<string | null>(null);

  const [collections, setCollections] = useState<HubCollection[]>([]);
  const [views, setViews] = useState<HubView[]>([]);
  const [tableViewId, setTableViewId] = useState('');
  const [kanbanViewId, setKanbanViewId] = useState('');
  const [tableRecords, setTableRecords] = useState<HubRecordSummary[]>([]);
  const [tableSchema, setTableSchema] = useState<{ collection_id: string; name: string; fields: Array<{ field_id: string; name: string; type: string; config: Record<string, unknown>; sort_order: number }> } | null>(null);
  const [kanbanRecords, setKanbanRecords] = useState<HubRecordSummary[]>([]);
  const [kanbanSchema, setKanbanSchema] = useState<{ collection_id: string; name: string; fields: Array<{ field_id: string; name: string; type: string; config: Record<string, unknown>; sort_order: number }> } | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [newCollectionName, setNewCollectionName] = useState('Tasks');
  const [newRecordTitle, setNewRecordTitle] = useState('');

  const [calendarMode, setCalendarMode] = useState<'relevant' | 'all'>('relevant');
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventSummary[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventStart, setNewEventStart] = useState(nowLocalInput());
  const [newEventEnd, setNewEventEnd] = useState(nowLocalInput());
  const [newEventParticipants, setNewEventParticipants] = useState<string[]>([]);

  const [inspectorRecordId, setInspectorRecordId] = useState<string | null>(null);
  const [inspectorRecord, setInspectorRecord] = useState<HubRecordDetail | null>(null);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorCommentText, setInspectorCommentText] = useState('');
  const [inspectorBacklinks, setInspectorBacklinks] = useState<HubBacklink[]>([]);
  const [inspectorBacklinksLoading, setInspectorBacklinksLoading] = useState(false);
  const [inspectorBacklinksError, setInspectorBacklinksError] = useState<string | null>(null);
  const [relationMutationError, setRelationMutationError] = useState<string | null>(null);
  const [removingRelationId, setRemovingRelationId] = useState<string | null>(null);
  const [savingValues, setSavingValues] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  const [docComments, setDocComments] = useState<
    Array<{
      comment_id: string;
      doc_id?: string;
      body_json: Record<string, unknown>;
      status: 'open' | 'resolved';
      author_user_id: string;
      created_at: string;
      anchor_payload?: {
        kind: 'node';
        nodeKey: string;
        context?: Record<string, unknown> | null;
      };
      orphaned?: boolean;
      is_orphaned?: boolean;
    }>
  >([]);
  const [orphanedDocComments, setOrphanedDocComments] = useState<
    Array<{
      comment_id: string;
      doc_id?: string;
      body_json: Record<string, unknown>;
      status: 'open' | 'resolved';
      author_user_id: string;
      created_at: string;
      anchor_payload?: {
        kind: 'node';
        nodeKey: string;
        context?: Record<string, unknown> | null;
      };
      orphaned?: boolean;
      is_orphaned?: boolean;
    }>
  >([]);
  const [showResolvedDocComments, setShowResolvedDocComments] = useState(false);
  const [docCommentComposerOpen, setDocCommentComposerOpen] = useState(false);
  const [docCommentText, setDocCommentText] = useState('');
  const [selectedDocNodeKey, setSelectedDocNodeKey] = useState<string | null>(null);
  const commentTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [uploadingDocAsset, setUploadingDocAsset] = useState(false);
  const [pendingDocAssetEmbed, setPendingDocAssetEmbed] = useState<{ embed_id: string; label: string; reference: string } | null>(null);
  const [pendingDocMentionInsert, setPendingDocMentionInsert] = useState<{ insert_id: string; token: string } | null>(null);
  const [pendingViewEmbedInsert, setPendingViewEmbedInsert] = useState<{ insert_id: string; view_id: string } | null>(null);
  const [pendingDocFocusNodeKey, setPendingDocFocusNodeKey] = useState<string | null>(null);
  const [selectedEmbedViewId, setSelectedEmbedViewId] = useState('');

  const [notifications, setNotifications] = useState<
    Array<{
      notification_id: string;
      project_id: string;
      user_id: string;
      reason: string;
      entity_type: string;
      entity_id: string;
      payload_json: Record<string, unknown>;
      read_at: string | null;
      created_at: string;
    }>
  >([]);
  const [assetRoots, setAssetRoots] = useState<
    Array<{
      asset_root_id: string;
      project_id: string;
      provider: string;
      root_path: string;
      connection_ref: Record<string, unknown> | null;
      created_at: string;
      updated_at: string;
    }>
  >([]);
  const [assetEntries, setAssetEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [assetWarning, setAssetWarning] = useState<string | undefined>(undefined);
  const [newAssetRootPath, setNewAssetRootPath] = useState('/');

  const [automationRules, setAutomationRules] = useState<
    Array<{ automation_rule_id: string; name: string; enabled: boolean; trigger_json: Record<string, unknown>; actions_json: unknown[] }>
  >([]);
  const [automationRuns, setAutomationRuns] = useState<
    Array<{ automation_run_id: string; automation_rule_id: string; status: string; started_at: string; finished_at: string | null }>
  >([]);
  const [collabSession, setCollabSession] = useState<{
    roomId: string;
    websocketUrl: string;
    token: string;
    expiresAt: string;
  } | null>(null);
  const [collabSessionError, setCollabSessionError] = useState<string | null>(null);

  const activePane = useMemo(
    () => panes.find((pane) => pane.pane_id === paneId) || panes[0] || null,
    [paneId, panes],
  );

  const pinnedPanes = useMemo(() => panes.filter((pane) => pane.pinned), [panes]);
  const openedFromPinned = searchParams.get('pinned') === '1';
  const inspectorRelationFields = useMemo<RelationFieldOption[]>(() => {
    if (!inspectorRecord?.schema?.fields) {
      return [];
    }
    return inspectorRecord.schema.fields
      .filter((field) => field.type === 'relation')
      .map((field) => ({
        field_id: field.field_id,
        name: field.name,
        target_collection_id: relationFieldTargetCollectionId(field.config),
      }));
  }, [inspectorRecord?.schema?.fields]);

  const activePaneDocId = activePane?.doc_id || null;
  const docSnapshotSaveTimerRef = useRef<number | null>(null);
  const docSnapshotVersionRef = useRef(0);
  const lastDocSnapshotHashRef = useRef('');
  const inspectorRequestVersionRef = useRef(0);
  const projectTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const overviewTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const inspectorReturnFocusRef = useRef<HTMLElement | null>(null);

  const refreshViewsAndRecords = useCallback(async () => {
    setRecordsLoading(true);
    setRecordsError(null);
    try {
      const nextCollections = await listCollections(accessToken, project.project_id);
      setCollections(nextCollections);

      for (const collection of nextCollections) {
        await listCollectionFields(accessToken, collection.collection_id);
      }

      const nextViews = await listViews(accessToken, project.project_id);
      setViews(nextViews);
      setSelectedEmbedViewId((current) => {
        if (current && nextViews.some((view) => view.view_id === current)) {
          return current;
        }
        return nextViews[0]?.view_id || '';
      });

      const nextTableView = nextViews.find((view) => view.type === 'table');
      const nextKanbanView = nextViews.find((view) => view.type === 'kanban');
      if (nextTableView) {
        setTableViewId(nextTableView.view_id);
        const tableQuery = await queryView(accessToken, {
          view_id: nextTableView.view_id,
          pagination: {
            limit: 200,
          },
        });
        setTableSchema(tableQuery.schema);
        setTableRecords(tableQuery.records);
      } else {
        setTableSchema(null);
        setTableRecords([]);
      }

      if (nextKanbanView) {
        setKanbanViewId(nextKanbanView.view_id);
        const kanbanQuery = await queryView(accessToken, {
          view_id: nextKanbanView.view_id,
          pagination: {
            limit: 200,
          },
        });
        setKanbanSchema(kanbanQuery.schema);
        setKanbanRecords(kanbanQuery.records);
      } else {
        setKanbanSchema(null);
        setKanbanRecords([]);
      }
    } catch (error) {
      setRecordsError(error instanceof Error ? error.message : 'Failed to load collections, views, and records.');
    } finally {
      setRecordsLoading(false);
    }
  }, [accessToken, project.project_id]);

  const refreshCalendar = useCallback(async () => {
    setCalendarLoading(true);
    try {
      const result = await queryCalendar(accessToken, project.project_id, calendarMode);
      setCalendarEvents(result.events);
    } finally {
      setCalendarLoading(false);
    }
  }, [accessToken, project.project_id, calendarMode]);

  const refreshDocComments = useCallback(async () => {
    if (!activePaneDocId) {
      setDocComments([]);
      setOrphanedDocComments([]);
      return;
    }

    const response = await listComments(accessToken, {
      project_id: project.project_id,
      doc_id: activePaneDocId,
    });

    setDocComments(
      response.comments.map((comment) => ({
        comment_id: comment.comment_id,
        doc_id: comment.doc_id,
        body_json: comment.body_json,
        status: comment.status,
        author_user_id: comment.author_user_id,
        created_at: comment.created_at,
        anchor_payload: comment.anchor_payload,
        orphaned: comment.orphaned,
        is_orphaned: comment.is_orphaned,
      })),
    );
    setOrphanedDocComments(
      response.orphaned_comments.map((comment) => ({
        comment_id: comment.comment_id,
        doc_id: comment.doc_id,
        body_json: comment.body_json,
        status: comment.status,
        author_user_id: comment.author_user_id,
        created_at: comment.created_at,
        anchor_payload: comment.anchor_payload,
        orphaned: comment.orphaned,
        is_orphaned: comment.is_orphaned,
      })),
    );
  }, [accessToken, activePaneDocId, project.project_id]);

  const refreshToolsData = useCallback(async () => {
    const [nextNotifications, nextAssetRoots, nextAutomationRules, nextAutomationRuns] = await Promise.all([
      listNotifications(accessToken),
      listAssetRoots(accessToken, project.project_id),
      listAutomationRules(accessToken, project.project_id),
      listAutomationRuns(accessToken, project.project_id),
    ]);
    setNotifications(nextNotifications);
    setAssetRoots(nextAssetRoots);
    setAutomationRules(nextAutomationRules);
    setAutomationRuns(nextAutomationRuns);
  }, [accessToken, project.project_id]);

  useEffect(() => {
    if (activeTab !== 'work') {
      return;
    }
    if (activePane && activePane.pane_id !== paneId) {
      const nextPath = `/projects/${project.project_id}/work/${activePane.pane_id}`;
      const query = searchParams.toString();
      navigate(query ? `${nextPath}?${query}` : nextPath, { replace: true });
    }
  }, [activePane, activeTab, navigate, paneId, project.project_id, searchParams]);

  useEffect(() => {
    if (activeTab === 'overview') {
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.set('view', overviewView);
        return next;
      }, { replace: true });
    }
  }, [activeTab, overviewView, setSearchParams]);

  useEffect(() => {
    if (activePane?.members.length) {
      setNewEventParticipants(activePane.members.map((member) => member.user_id));
    }
  }, [activePane?.members]);

  useEffect(() => {
    lastDocSnapshotHashRef.current = '';
    setSelectedDocNodeKey(null);
    setPendingDocFocusNodeKey(null);
    setDocCommentComposerOpen(false);
    setCollabSession(null);
    setCollabSessionError(null);
    if (docSnapshotSaveTimerRef.current !== null) {
      window.clearTimeout(docSnapshotSaveTimerRef.current);
      docSnapshotSaveTimerRef.current = null;
    }
  }, [activePaneDocId]);

  useEffect(() => {
    if (!activePaneDocId) {
      return;
    }
    const focusNodeKey = readFocusNodeKeyFromLocationState(location.state);
    if (!focusNodeKey) {
      return;
    }
    setPendingDocFocusNodeKey(focusNodeKey);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [activePaneDocId, location.pathname, location.search, location.state, navigate]);

  useEffect(() => {
    let cancelled = false;
    if (!activePaneDocId) {
      return () => {
        cancelled = true;
      };
    }

    const issueSession = async () => {
      try {
        const authorization = await authorizeCollabDoc(accessToken, activePaneDocId);
        if (cancelled) {
          return;
        }
        setCollabSession({
          roomId: authorization.doc_id,
          websocketUrl: env.hubCollabWsUrl,
          token: authorization.ws_ticket,
          expiresAt: authorization.ticket_expires_at,
        });
      } catch (error) {
        if (cancelled) {
          return;
        }
        setCollabSession(null);
        setCollabSessionError(error instanceof Error ? error.message : 'Failed to authorize collaboration.');
      }
    };

    void issueSession();
    return () => {
      cancelled = true;
    };
  }, [accessToken, activePaneDocId]);

  useEffect(() => {
    void refreshViewsAndRecords();
  }, [refreshViewsAndRecords]);

  useEffect(() => {
    void refreshCalendar();
  }, [refreshCalendar]);

  useEffect(() => {
    void refreshDocComments();
  }, [refreshDocComments]);

  useEffect(() => {
    void refreshToolsData();
  }, [refreshToolsData]);

  useEffect(() => {
    if (!activePaneDocId) {
      return;
    }

    const syncPresence = async () => {
      try {
        const doc = await getDocSnapshot(accessToken, activePaneDocId);
        docSnapshotVersionRef.current = doc.snapshot_version;
        await postDocPresence(accessToken, activePaneDocId, {
          surface: activeTab,
          pane_id: activePane?.pane_id,
        });
      } catch {
        // best-effort presence
      }
    };

    void syncPresence();
    const timer = window.setInterval(() => {
      void syncPresence();
    }, 15_000);

    return () => {
      window.clearInterval(timer);
      if (docSnapshotSaveTimerRef.current !== null) {
        window.clearTimeout(docSnapshotSaveTimerRef.current);
        docSnapshotSaveTimerRef.current = null;
      }
    };
  }, [accessToken, activePane?.pane_id, activePaneDocId, activeTab]);

  const openInspector = async (recordId: string) => {
    if (!inspectorRecordId && document.activeElement instanceof HTMLElement) {
      inspectorReturnFocusRef.current = document.activeElement;
    }

    const reqVer = ++inspectorRequestVersionRef.current;
    setInspectorRecordId(recordId);
    setInspectorLoading(true);
    setInspectorError(null);
    setInspectorBacklinksLoading(true);
    setInspectorBacklinksError(null);
    setRelationMutationError(null);
    setRemovingRelationId(null);

    try {
      const record = await getRecordDetail(accessToken, recordId);
      if (inspectorRequestVersionRef.current !== reqVer) {
        return;
      }
      setInspectorRecord(record);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== reqVer) {
        return;
      }
      setInspectorRecord(null);
      setInspectorError(error instanceof Error ? error.message : 'Failed to load record detail.');
      setInspectorBacklinks([]);
      setInspectorBacklinksError(null);
      setInspectorLoading(false);
      setInspectorBacklinksLoading(false);
      return;
    } finally {
      if (inspectorRequestVersionRef.current === reqVer) {
        setInspectorLoading(false);
      }
    }

    try {
      const backlinks = await listBacklinks(accessToken, project.project_id, 'record', recordId);
      if (inspectorRequestVersionRef.current !== reqVer) {
        return;
      }
      setInspectorBacklinks(backlinks);
      setInspectorBacklinksError(null);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== reqVer) {
        return;
      }
      setInspectorBacklinks([]);
      setInspectorBacklinksError(error instanceof Error ? error.message : 'Failed to load backlinks.');
    } finally {
      if (inspectorRequestVersionRef.current === reqVer) {
        setInspectorBacklinksLoading(false);
      }
    }
  };

  const closeInspector = () => {
    const focusTarget = inspectorReturnFocusRef.current;
    inspectorRequestVersionRef.current += 1;
    setInspectorRecordId(null);
    setInspectorRecord(null);
    setInspectorCommentText('');
    setInspectorBacklinks([]);
    setInspectorBacklinksError(null);
    setRelationMutationError(null);
    setRemovingRelationId(null);
    inspectorReturnFocusRef.current = null;

    window.setTimeout(() => {
      if (focusTarget?.isConnected) {
        focusTarget.focus();
      }
    }, 0);
  };

  const onDocEditorChange = useCallback(
    (payload: { lexicalState: Record<string, unknown>; plainText: string }) => {
      if (!activePaneDocId) {
        return;
      }

      const nodeKeys = extractNodeKeysFromLexicalState(payload.lexicalState);
      const snapshotPayload = {
        lexical_state: payload.lexicalState,
        plain_text: payload.plainText,
        node_keys: nodeKeys,
      };
      const nextHash = JSON.stringify(snapshotPayload);
      if (nextHash === lastDocSnapshotHashRef.current) {
        return;
      }
      lastDocSnapshotHashRef.current = nextHash;

      if (docSnapshotSaveTimerRef.current !== null) {
        window.clearTimeout(docSnapshotSaveTimerRef.current);
      }

      docSnapshotSaveTimerRef.current = window.setTimeout(() => {
        const docMentions = extractDocMentionsFromLexicalState(payload.lexicalState);
        void saveDocSnapshot(accessToken, activePaneDocId, {
          snapshot_payload: snapshotPayload,
        })
          .then((result) => {
            docSnapshotVersionRef.current = result.snapshot_version;
            return materializeMentions(accessToken, {
              project_id: project.project_id,
              source_entity_type: 'doc',
              source_entity_id: activePaneDocId,
              mentions: docMentions,
              replace_source: true,
            });
          })
          .catch(() => {
            // best-effort doc metadata persistence and mention materialization
          });
      }, 600);
    },
    [accessToken, activePaneDocId, project.project_id],
  );

  const onInsertDocMention = (target: HubMentionTarget) => {
    const token = mentionToken({
      entity_type: target.entity_type,
      entity_id: target.entity_ref.entity_id,
      label: target.label,
    });
    setPendingDocMentionInsert({
      insert_id: `mnt-${Date.now()}`,
      token,
    });
  };

  const onInsertViewEmbed = () => {
    if (!selectedEmbedViewId) {
      return;
    }
    setPendingViewEmbedInsert({
      insert_id: `view-${Date.now()}`,
      view_id: selectedEmbedViewId,
    });
  };

  const onJumpToDocComment = (comment: {
    anchor_payload?: { kind: 'node'; nodeKey: string; context?: Record<string, unknown> | null };
    orphaned?: boolean;
    is_orphaned?: boolean;
  }) => {
    if (comment.orphaned || comment.is_orphaned) {
      return;
    }
    const nodeKey = comment.anchor_payload?.nodeKey || null;
    if (!nodeKey) {
      return;
    }
    setPendingDocFocusNodeKey(nodeKey);
  };

  const onOpenBacklink = (backlink: HubBacklink) => {
    if (!backlink.source.pane_id) {
      return;
    }
    navigate(`/projects/${project.project_id}/work/${backlink.source.pane_id}`, {
      state: backlink.source.node_key ? { focusNodeKey: backlink.source.node_key } : null,
    });
  };

  const updatePaneInState = (nextPane: HubPaneSummary) => {
    setPanes((current) => current.map((pane) => (pane.pane_id === nextPane.pane_id ? nextPane : pane)));
  };

  const onCreatePane = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = creatingPaneName.trim();
    if (!trimmed) {
      setPaneMutationError('Pane name is required.');
      return;
    }

    setPaneMutationError(null);
    try {
      const nextPane = await createPane(accessToken, project.project_id, {
        name: trimmed,
        sort_order: panes.length + 1,
        pinned: false,
        layout_config: {
          modules_enabled: true,
          workspace_enabled: true,
          doc_binding_mode: 'owned',
          modules: [
            {
              module_type: 'table',
              size_tier: 'L',
              lens: 'project',
            },
            {
              module_type: 'kanban',
              size_tier: 'L',
              lens: 'project',
            },
            {
              module_type: 'calendar',
              size_tier: 'M',
              lens: 'project',
            },
          ],
        },
        member_user_ids: [sessionUserId],
      });

      setPanes((current) => [...current, nextPane].sort((a, b) => a.sort_order - b.sort_order));
      setCreatingPaneName('');
      navigate(`/projects/${project.project_id}/work/${nextPane.pane_id}`);
      await refreshProjectData();
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      setTimeline(nextTimeline);
    } catch (error) {
      setPaneMutationError(error instanceof Error ? error.message : 'Failed to create pane.');
    }
  };

  const onRenamePane = async (pane: HubPaneSummary, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === pane.name) {
      return;
    }

    try {
      const updated = await updatePane(accessToken, pane.pane_id, {
        name: trimmed,
      });
      updatePaneInState(updated);
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      setTimeline(nextTimeline);
    } catch (error) {
      setPaneMutationError(error instanceof Error ? error.message : 'Failed to rename pane.');
    }
  };

  const onMovePane = async (pane: HubPaneSummary, direction: 'up' | 'down') => {
    const ordered = [...panes].sort((a, b) => a.sort_order - b.sort_order);
    const index = ordered.findIndex((entry) => entry.pane_id === pane.pane_id);
    if (index < 0) {
      return;
    }

    const nextIndex = direction === 'up' ? index - 1 : index + 1;
    if (nextIndex < 0 || nextIndex >= ordered.length) {
      return;
    }

    const target = ordered[nextIndex];
    await updatePane(accessToken, pane.pane_id, { sort_order: target.sort_order });
    await updatePane(accessToken, target.pane_id, { sort_order: pane.sort_order });

    await refreshProjectData();
  };

  const onTogglePinned = async (pane: HubPaneSummary) => {
    const updated = await updatePane(accessToken, pane.pane_id, { pinned: !pane.pinned });
    updatePaneInState(updated);
  };

  const onDeletePane = async (pane: HubPaneSummary) => {
    await deletePane(accessToken, pane.pane_id);
    setPanes((current) => current.filter((entry) => entry.pane_id !== pane.pane_id));
    if (activePane?.pane_id === pane.pane_id) {
      const fallback = panes.find((entry) => entry.pane_id !== pane.pane_id);
      navigate(fallback ? `/projects/${project.project_id}/work/${fallback.pane_id}` : `/projects/${project.project_id}/overview`);
    }
  };

  const onTogglePaneMember = async (pane: HubPaneSummary, userId: string) => {
    const isMember = pane.members.some((member) => member.user_id === userId);
    if (isMember) {
      await removePaneMember(accessToken, pane.pane_id, userId);
    } else {
      await addPaneMember(accessToken, pane.pane_id, userId);
    }

    const refreshed = await listPanes(accessToken, project.project_id);
    setPanes(refreshed);
  };

  const onCreateCollection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = newCollectionName.trim();
    if (!name) {
      return;
    }

    await createCollection(accessToken, project.project_id, {
      name,
      icon: 'table',
      color: 'slate',
    });
    setNewCollectionName('');
    await refreshViewsAndRecords();
  };

  const onCreateTaskStarter = async () => {
    await ensureStarterSchema(accessToken, project.project_id, collections, views);
    await refreshViewsAndRecords();
  };

  const onCreateRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tableSchema) {
      return;
    }

    const title = newRecordTitle.trim();
    if (!title) {
      return;
    }

    const laneField = tableSchema.fields.find((field) => field.name.toLowerCase() === 'lane');
    const statusField = tableSchema.fields.find((field) => field.name.toLowerCase() === 'status');
    const values: Record<string, unknown> = {};
    if (laneField) {
      values[laneField.field_id] = 'Backlog';
    }
    if (statusField) {
      values[statusField.field_id] = 'todo';
    }

    await createRecord(accessToken, project.project_id, {
      collection_id: tableSchema.collection_id,
      title,
      values,
      capability_types: ['task'],
      task_state: {
        status: 'todo',
      },
    });
    setNewRecordTitle('');
    await refreshViewsAndRecords();
    const nextTimeline = await listTimeline(accessToken, project.project_id);
    setTimeline(nextTimeline);
  };

  const onMoveKanbanCard = async (recordId: string, fieldId: string, value: string) => {
    await setRecordValues(accessToken, recordId, {
      [fieldId]: value,
    });
    await refreshViewsAndRecords();
  };

  const onCreateCalendarEvent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newEventTitle.trim();
    if (!title || !newEventStart || !newEventEnd) {
      return;
    }

    const created = await createEventFromNlp(accessToken, project.project_id, {
      pane_id: activePane?.pane_id,
      title,
      start_dt: new Date(newEventStart).toISOString(),
      end_dt: new Date(newEventEnd).toISOString(),
      participants_user_ids: newEventParticipants,
      nlp_fields_json: {
        source: 'manual-form',
      },
    });

    setNewEventTitle('');
    await refreshCalendar();
    const nextTimeline = await listTimeline(accessToken, project.project_id);
    setTimeline(nextTimeline);
    await openInspector(created.record.record_id);
  };

  const onSaveRecordField = async (fieldId: string, rawValue: string) => {
    if (!inspectorRecord) {
      return;
    }

    setSavingValues(true);
    try {
      await setRecordValues(accessToken, inspectorRecord.record_id, {
        [fieldId]: rawValue,
      });
      const refreshed = await getRecordDetail(accessToken, inspectorRecord.record_id);
      setInspectorRecord(refreshed);
      await refreshViewsAndRecords();
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      setTimeline(nextTimeline);
    } finally {
      setSavingValues(false);
    }
  };

  const onAddRecordComment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!inspectorRecord) {
      return;
    }

    const text = inspectorCommentText.trim();
    if (!text) {
      return;
    }

    const mentions = extractMentionsFromText(text).map((mention) => ({
      target_entity_type: mention.target_entity_type,
      target_entity_id: mention.target_entity_id,
      context: {
        surface: 'record_inspector',
      },
    }));

    await createComment(accessToken, {
      project_id: project.project_id,
      target_entity_type: 'record',
      target_entity_id: inspectorRecord.record_id,
      body_json: {
        text,
      },
      mentions,
    });

    setInspectorCommentText('');
    const refreshed = await getRecordDetail(accessToken, inspectorRecord.record_id);
    setInspectorRecord(refreshed);
    const backlinks = await listBacklinks(accessToken, project.project_id, 'record', inspectorRecord.record_id);
    setInspectorBacklinks(backlinks);
    const nextTools = await listNotifications(accessToken);
    setNotifications(nextTools);
  };

  const onAddRelation = async (payload: { to_record_id: string; via_field_id: string }) => {
    if (!inspectorRecord) {
      return;
    }
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;
    setRelationMutationError(null);
    try {
      await addRelation(accessToken, recordId, {
        project_id: project.project_id,
        from_record_id: recordId,
        to_record_id: payload.to_record_id,
        via_field_id: payload.via_field_id,
      });
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const refreshed = await getRecordDetail(accessToken, recordId);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorRecord(refreshed);
      await refreshViewsAndRecords();
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setTimeline(nextTimeline);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to add relation.';
      setRelationMutationError(message);
      throw error;
    }
  };

  const onRemoveRelation = async (relationId: string) => {
    if (!inspectorRecord) {
      return;
    }
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;
    setRelationMutationError(null);
    setRemovingRelationId(relationId);
    try {
      await removeRelation(accessToken, relationId);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const refreshed = await getRecordDetail(accessToken, recordId);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorRecord(refreshed);
      await refreshViewsAndRecords();
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setTimeline(nextTimeline);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setRelationMutationError(error instanceof Error ? error.message : 'Failed to remove relation.');
      throw error;
    } finally {
      if (inspectorRequestVersionRef.current === requestVersion) {
        setRemovingRelationId(null);
      }
    }
  };

  const onAttachFile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!inspectorRecord) {
      return;
    }

    const form = event.currentTarget;
    const input = form.elements.namedItem('attachment-file') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      return;
    }

    const base64 = await toBase64(file);

    setUploadingAttachment(true);
    try {
      const uploaded = await uploadFile(accessToken, {
        project_id: project.project_id,
        name: file.name,
        mime_type: file.type || 'application/octet-stream',
        content_base64: base64,
        path: 'Uploads',
      });

      await attachFile(accessToken, {
        project_id: project.project_id,
        entity_type: 'record',
        entity_id: inspectorRecord.record_id,
        provider: uploaded.file.provider,
        asset_root_id: uploaded.file.asset_root_id,
        asset_path: uploaded.file.asset_path,
        name: uploaded.file.name,
        mime_type: uploaded.file.mime_type,
        size_bytes: uploaded.file.size_bytes,
        metadata: {},
      });

      const refreshed = await getRecordDetail(accessToken, inspectorRecord.record_id);
      setInspectorRecord(refreshed);
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      setTimeline(nextTimeline);
    } finally {
      setUploadingAttachment(false);
      form.reset();
    }
  };

  const onUploadDocAsset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activePaneDocId) {
      return;
    }

    const form = event.currentTarget;
    const input = form.elements.namedItem('doc-asset-file') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      return;
    }

    const base64 = await toBase64(file);
    setUploadingDocAsset(true);
    try {
      const uploaded = await uploadFile(accessToken, {
        project_id: project.project_id,
        name: file.name,
        mime_type: file.type || 'application/octet-stream',
        content_base64: base64,
        path: 'Uploads',
      });

      setPendingDocAssetEmbed({
        embed_id: `embed-${Date.now()}`,
        label: uploaded.file.name,
        reference: uploaded.file.proxy_url,
      });
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      setTimeline(nextTimeline);
    } finally {
      setUploadingDocAsset(false);
      form.reset();
    }
  };

  const onAddDocComment = async () => {
    if (!activePaneDocId || !selectedDocNodeKey) {
      return;
    }

    const text = docCommentText.trim();
    if (!text) {
      return;
    }

    const mentions = extractMentionsFromText(text).map((mention) => ({
      target_entity_type: mention.target_entity_type,
      target_entity_id: mention.target_entity_id,
      context: {
        surface: 'doc_comment',
        nodeKey: selectedDocNodeKey,
      },
    }));

    await createDocAnchorComment(accessToken, {
      project_id: project.project_id,
      doc_id: activePaneDocId,
      anchor_payload: {
        kind: 'node',
        nodeKey: selectedDocNodeKey,
        context: {
          surface: 'lexical-node',
        },
      },
      body_json: {
        text,
      },
      mentions,
    });

    setDocCommentText('');
    setDocCommentComposerOpen(false);
    commentTriggerRef.current?.focus();
    await refreshDocComments();
    const nextTimeline = await listTimeline(accessToken, project.project_id);
    setTimeline(nextTimeline);
  };

  const onDocCommentDialogOpenChange = (open: boolean) => {
    setDocCommentComposerOpen(open);
    if (!open) {
      commentTriggerRef.current?.focus();
    }
  };

  const onResolveDocComment = async (commentId: string, nextStatus: 'open' | 'resolved') => {
    await setCommentStatus(accessToken, commentId, nextStatus);
    await refreshDocComments();
  };

  const onMarkNotificationRead = async (notificationId: string) => {
    await markNotificationRead(accessToken, notificationId);
    const nextNotifications = await listNotifications(accessToken);
    setNotifications(nextNotifications);
  };

  const onAddAssetRoot = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const rootPath = newAssetRootPath.trim();
    if (!rootPath) {
      return;
    }

    await createAssetRoot(accessToken, project.project_id, {
      provider: 'nextcloud',
      root_path: rootPath,
    });
    setNewAssetRootPath('/');
    const roots = await listAssetRoots(accessToken, project.project_id);
    setAssetRoots(roots);
  };

  const onLoadAssets = async (assetRootId: string) => {
    const result = await listAssets(accessToken, project.project_id, assetRootId, '/');
    setAssetEntries(result.entries);
    setAssetWarning(result.warning);
  };

  const onCreateProjectMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem('member-email') as HTMLInputElement | null;
    if (!input) {
      return;
    }
    const email = input?.value.trim() || '';
    if (!email) {
      return;
    }

    await addProjectMember(accessToken, project.project_id, {
      email,
      display_name: email.split('@')[0] || 'Member',
      role: 'member',
    });

    input.value = '';
    await refreshProjectData();
  };

  const onCreateAutomationRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await createAutomationRule(accessToken, project.project_id, {
      name: 'When record updated, append timeline note',
      enabled: true,
      trigger_json: {
        event_type: 'record.updated',
      },
      actions_json: [
        {
          action_type: 'timeline.append',
          payload: {
            message: 'Automation placeholder action',
          },
        },
      ],
    });
    const rules = await listAutomationRules(accessToken, project.project_id);
    setAutomationRules(rules);
  };

  const kanbanView = useMemo(() => {
    if (!kanbanViewId) {
      return null;
    }
    return views.find((view) => view.view_id === kanbanViewId) ?? null;
  }, [kanbanViewId, views]);

  const kanbanGroupField = useMemo(() => {
    if (!kanbanSchema || !kanbanView) {
      return null;
    }

    const groupFieldId = typeof kanbanView.config?.group_by_field_id === 'string' ? kanbanView.config.group_by_field_id : '';
    const field = kanbanSchema.fields.find((entry) => entry.field_id === groupFieldId);
    if (!field) {
      return null;
    }

    return field;
  }, [kanbanSchema, kanbanView]);

  const kanbanMetadataFieldIds = useMemo(() => {
    const config = kanbanView?.config;
    if (!config || typeof config !== 'object') {
      return {
        priority: null,
        assignee: null,
        dueDate: null,
      };
    }

    const readConfigId = (...keys: string[]): string | null => {
      for (const key of keys) {
        const value = config[key];
        if (typeof value === 'string' && value.trim()) {
          return value.trim();
        }
      }
      return null;
    };

    return {
      priority: readConfigId('priority_field_id', 'priorityFieldId'),
      assignee: readConfigId('assignee_field_id', 'assigneeFieldId'),
      dueDate: readConfigId('due_date_field_id', 'dueDateFieldId'),
    };
  }, [kanbanView?.config]);

  const kanbanGroupOptions = useMemo(() => {
    if (!kanbanGroupField) {
      return [];
    }

    return Array.isArray(kanbanGroupField.config.options)
      ? kanbanGroupField.config.options
          .map((option) => (typeof option === 'string' ? option : null))
          .filter((option): option is string => Boolean(option))
      : [];
  }, [kanbanGroupField]);

  const kanbanMoveOptions = useMemo(
    () =>
      kanbanGroupOptions.map((option) => ({
        id: normalizeKanbanGroupId(option),
        label: option,
      })),
    [kanbanGroupOptions],
  );

  const kanbanGroups = useMemo(() => {
    if (!kanbanGroupField) {
      return [
        {
          id: normalizeKanbanGroupId(''),
          label: 'Ungrouped',
          records: kanbanRecords,
        },
      ];
    }

    const groups = kanbanGroupOptions.map((option) => ({
      id: normalizeKanbanGroupId(option),
      label: option,
      records: kanbanRecords.filter((record) => String(record.fields[kanbanGroupField.field_id] || '') === option),
    }));

    groups.push({
      id: normalizeKanbanGroupId(''),
      label: 'Unassigned',
      records: kanbanRecords.filter((record) => !String(record.fields[kanbanGroupField.field_id] || '')),
    });

    return groups;
  }, [kanbanGroupField, kanbanGroupOptions, kanbanRecords]);

  const tasksOverviewRows = useMemo(() => {
    const taskCollectionIds = collections
      .filter((collection) => collection.name.toLowerCase().includes('task'))
      .map((collection) => collection.collection_id);

    return tableRecords.filter((record) => taskCollectionIds.includes(record.collection_id));
  }, [collections, tableRecords]);

  const selectedPinnedPane = useMemo(
    () => (openedFromPinned ? pinnedPanes.find((pane) => pane.pane_id === paneId) || null : null),
    [openedFromPinned, paneId, pinnedPanes],
  );
  const selectedProjectTabId = selectedPinnedPane ? `pinned:${selectedPinnedPane.pane_id}` : activeTab;
  const projectTabOrder = useMemo(
    () => ['overview', 'work', ...pinnedPanes.map((pane) => `pinned:${pane.pane_id}`), 'tools'],
    [pinnedPanes],
  );

  const navigateProjectTab = useCallback(
    (tabId: string) => {
      if (tabId === 'overview') {
        navigate(`/projects/${project.project_id}/overview`);
        return;
      }
      if (tabId === 'work') {
        if (!activePane?.pane_id) {
          navigate(`/projects/${project.project_id}/overview`);
          return;
        }
        navigate(`/projects/${project.project_id}/work/${activePane.pane_id}`);
        return;
      }
      if (tabId === 'tools') {
        navigate(`/projects/${project.project_id}/tools`);
        return;
      }
      if (tabId.startsWith('pinned:')) {
        const pinnedPaneId = tabId.slice('pinned:'.length);
        if (pinnedPaneId) {
          navigate(`/projects/${project.project_id}/work/${pinnedPaneId}?pinned=1`);
        }
      }
    },
    [activePane?.pane_id, navigate, project.project_id],
  );

  const onProjectTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      handleRovingTabKeyDown({
        event,
        items: projectTabOrder,
        activeId: selectedProjectTabId,
        onNavigate: navigateProjectTab,
        focusByIndex: (index) => {
          if (projectTabOrder.length === 0) {
            return;
          }
          const clamped = (index + projectTabOrder.length) % projectTabOrder.length;
          projectTabRefs.current[clamped]?.focus();
        },
      });
    },
    [navigateProjectTab, projectTabOrder, selectedProjectTabId],
  );

  const onOverviewTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      handleRovingTabKeyDown({
        event,
        items: overviewViewOrder,
        activeId: overviewView,
        onNavigate: setOverviewView,
        focusByIndex: (index) => {
          const clamped = (index + overviewViewOrder.length) % overviewViewOrder.length;
          overviewTabRefs.current[clamped]?.focus();
        },
      });
    },
    [overviewView],
  );

  const paneNavigator = (
    <div className="rounded-panel border border-subtle bg-elevated p-3">
      <div className="mb-3">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">Project Space</p>
        <h1
          className="mt-1 text-base font-bold text-text"
          title={project.name}
          style={{
            display: '-webkit-box',
            overflow: 'hidden',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: 2,
          }}
        >
          {project.name}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Project space tabs" aria-orientation="horizontal">
        <button
          id="project-tab-overview"
          ref={(node) => {
            projectTabRefs.current[0] = node;
          }}
          type="button"
          onClick={() => navigateProjectTab('overview')}
          onKeyDown={onProjectTabKeyDown}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            selectedProjectTabId === 'overview' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={selectedProjectTabId === 'overview'}
          aria-current={selectedProjectTabId === 'overview' ? 'page' : undefined}
          aria-controls="project-panel-overview"
          tabIndex={selectedProjectTabId === 'overview' ? 0 : -1}
        >
          Overview
        </button>
        <button
          id="project-tab-work"
          ref={(node) => {
            projectTabRefs.current[1] = node;
          }}
          type="button"
          onClick={() => navigateProjectTab('work')}
          onKeyDown={onProjectTabKeyDown}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            selectedProjectTabId === 'work' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={selectedProjectTabId === 'work'}
          aria-current={selectedProjectTabId === 'work' ? 'page' : undefined}
          aria-controls="project-panel-work"
          tabIndex={selectedProjectTabId === 'work' ? 0 : -1}
        >
          Work
        </button>

        {pinnedPanes.map((pane, index) => {
          const tabId = `pinned:${pane.pane_id}`;
          const selected = selectedProjectTabId === tabId;
          return (
            <button
              key={pane.pane_id}
              id={`project-tab-pinned-${pane.pane_id}`}
              ref={(node) => {
                projectTabRefs.current[index + 2] = node;
              }}
              type="button"
              onClick={() => navigateProjectTab(tabId)}
              onKeyDown={onProjectTabKeyDown}
              className={`rounded-panel px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                selected ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
              }`}
              role="tab"
              aria-selected={selected}
              aria-current={selected ? 'page' : undefined}
              aria-controls="project-panel-work"
              aria-label={`Open pinned pane ${pane.name}`}
              tabIndex={selected ? 0 : -1}
            >
              <span className="flex flex-col items-center leading-tight">
                <span>{pane.name}</span>
                <span className={selected ? 'mt-1 h-1 w-1 rounded-full bg-on-primary' : 'mt-1 h-1 w-1 rounded-full bg-muted'} aria-hidden="true" />
              </span>
            </button>
          );
        })}

        <button
          id="project-tab-tools"
          ref={(node) => {
            projectTabRefs.current[pinnedPanes.length + 2] = node;
          }}
          type="button"
          onClick={() => navigateProjectTab('tools')}
          onKeyDown={onProjectTabKeyDown}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            selectedProjectTabId === 'tools' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={selectedProjectTabId === 'tools'}
          aria-current={selectedProjectTabId === 'tools' ? 'page' : undefined}
          aria-controls="project-panel-tools"
          tabIndex={selectedProjectTabId === 'tools' ? 0 : -1}
        >
          Tools
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {paneNavigator}

      {activeTab === 'overview' ? (
        <section id="project-panel-overview" role="tabpanel" aria-labelledby="project-tab-overview" className="space-y-4">
          <header className="rounded-panel border border-subtle bg-elevated p-4">
            <h1 className="heading-2 text-primary">{project.name}</h1>
            <p className="mt-1 text-sm text-muted">Overview shows project-wide timeline, calendar, and tasks.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {projectMembers.map((member) => (
                <span key={member.user_id} className="rounded-panel border border-border-muted px-2 py-1 text-xs text-muted">
                  {member.display_name}
                </span>
              ))}
            </div>
            <form className="mt-3 flex flex-wrap gap-2" onSubmit={onCreateProjectMember}>
              <input
                name="member-email"
                type="email"
                className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                placeholder="Add collaborator by email"
                aria-label="Collaborator email"
              />
              <button
                type="submit"
                className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
              >
                Add collaborator
              </button>
            </form>
          </header>

          <div className="rounded-panel border border-subtle bg-elevated p-3">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Overview views" aria-orientation="horizontal">
              <button
                id="overview-tab-timeline"
                ref={(node) => {
                  overviewTabRefs.current[0] = node;
                }}
                type="button"
                role="tab"
                aria-selected={overviewView === 'timeline'}
                aria-controls="overview-panel-timeline"
                tabIndex={overviewView === 'timeline' ? 0 : -1}
                onKeyDown={onOverviewTabKeyDown}
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  overviewView === 'timeline' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('timeline')}
              >
                Timeline
              </button>
              <button
                id="overview-tab-calendar"
                ref={(node) => {
                  overviewTabRefs.current[1] = node;
                }}
                type="button"
                role="tab"
                aria-selected={overviewView === 'calendar'}
                aria-controls="overview-panel-calendar"
                tabIndex={overviewView === 'calendar' ? 0 : -1}
                onKeyDown={onOverviewTabKeyDown}
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  overviewView === 'calendar' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('calendar')}
              >
                Calendar
              </button>
              <button
                id="overview-tab-tasks"
                ref={(node) => {
                  overviewTabRefs.current[2] = node;
                }}
                type="button"
                role="tab"
                aria-selected={overviewView === 'tasks'}
                aria-controls="overview-panel-tasks"
                tabIndex={overviewView === 'tasks' ? 0 : -1}
                onKeyDown={onOverviewTabKeyDown}
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  overviewView === 'tasks' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('tasks')}
              >
                Tasks
              </button>
            </div>
          </div>

          {overviewView === 'timeline' ? (
            <section id="overview-panel-timeline" role="tabpanel" aria-labelledby="overview-tab-timeline" className="rounded-panel border border-subtle bg-elevated p-4">
              <h2 className="heading-3 text-primary">Project Timeline</h2>
              <ul className="mt-3 space-y-2">
                {timeline.map((item) => (
                  <li key={item.timeline_event_id} className="rounded-panel border border-border-muted p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm text-text">
                        <span className="font-semibold text-primary">{item.event_type}</span>{' '}
                        {typeof item.summary_json.message === 'string' ? item.summary_json.message : 'Activity event'}
                      </p>
                      <p className="text-xs text-muted">{new Date(item.created_at).toLocaleString()}</p>
                    </div>
                    {item.primary_entity_type === 'record' ? (
                      <button
                        type="button"
                        className="mt-2 rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                        onClick={() => void openInspector(item.primary_entity_id)}
                      >
                        Open record
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {overviewView === 'calendar' ? (
            <section id="overview-panel-calendar" role="tabpanel" aria-labelledby="overview-tab-calendar" className="rounded-panel border border-subtle bg-elevated p-4">
              <h2 className="heading-3 text-primary">Project Calendar</h2>
              <div className="mt-3">
                <Suspense fallback={<ModuleLoadingState label="Loading calendar module" rows={5} />}>
                  <CalendarModuleSkin
                    events={calendarEvents}
                    loading={calendarLoading}
                    scope={calendarMode}
                    onScopeChange={setCalendarMode}
                    onOpenRecord={(recordId) => {
                      void openInspector(recordId);
                    }}
                  />
                </Suspense>
              </div>
            </section>
          ) : null}

          {overviewView === 'tasks' ? (
            <section id="overview-panel-tasks" role="tabpanel" aria-labelledby="overview-tab-tasks" className="rounded-panel border border-subtle bg-elevated p-4">
              <h2 className="heading-3 text-primary">Project Tasks</h2>
              {tasksOverviewRows.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No task rows yet. Use Work to create tasks collection and records.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {tasksOverviewRows.map((record) => (
                    <li key={record.record_id} className="rounded-panel border border-border-muted p-2">
                      <button
                        type="button"
                        className="w-full text-left text-sm text-text"
                        onClick={() => void openInspector(record.record_id)}
                      >
                        {record.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </section>
      ) : null}

      {activeTab === 'work' ? (
        <section
          id="project-panel-work"
          role="tabpanel"
          aria-labelledby={selectedPinnedPane ? `project-tab-pinned-${selectedPinnedPane.pane_id}` : 'project-tab-work'}
          className="space-y-4"
        >
          <div className="rounded-panel border border-subtle bg-elevated p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="heading-3 text-primary">Work Panes</h2>
              {openedFromPinned ? (
                <button
                  type="button"
                  className="rounded-control border border-border-muted px-2 py-1 text-xs font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  onClick={() => setShowPaneSwitcher((current) => !current)}
                  aria-label={showPaneSwitcher ? 'Hide pane switcher' : 'Show pane switcher'}
                  aria-expanded={showPaneSwitcher}
                  aria-controls="project-pane-switcher-region"
                >
                  {showPaneSwitcher ? 'Hide pane switcher' : 'Show pane switcher'}
                </button>
              ) : null}
            </div>

            {showPaneSwitcher ? (
              <div id="project-pane-switcher-region" className="mt-3 space-y-3">
                <PaneSwitcher
                  panes={panes.map((pane, index) => ({
                    id: pane.pane_id,
                    label: pane.name,
                    shortcutNumber: index + 1,
                  }))}
                  activePaneId={activePane?.pane_id ?? null}
                  onPaneChange={(nextPaneId) => {
                    navigate(`/projects/${project.project_id}/work/${nextPaneId}`);
                  }}
                  onMovePane={(paneIdToMove, direction) => {
                    const pane = panes.find((entry) => entry.pane_id === paneIdToMove);
                    if (pane) {
                      void onMovePane(pane, direction);
                    }
                  }}
                />

                <details className="rounded-panel border border-border-muted bg-surface p-3">
                  <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">Pane management</summary>
                  <div className="mt-3 space-y-2">
                    {panes.map((pane) => (
                      <article key={pane.pane_id} className="rounded-panel border border-border-muted p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => navigate(`/projects/${project.project_id}/work/${pane.pane_id}`)}
                            className="font-semibold text-primary underline"
                          >
                            {pane.name}
                          </button>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                              onClick={() => void onMovePane(pane, 'up')}
                            >
                              Up
                            </button>
                            <button
                              type="button"
                              className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                              onClick={() => void onMovePane(pane, 'down')}
                            >
                              Down
                            </button>
                            <button
                              type="button"
                              className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                              onClick={() => void onTogglePinned(pane)}
                            >
                              {pane.pinned ? 'Unpin' : 'Pin'}
                            </button>
                            <button
                              type="button"
                              className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                              onClick={() => {
                                const nextName = window.prompt('Rename pane', pane.name);
                                if (nextName) {
                                  void onRenamePane(pane, nextName);
                                }
                              }}
                            >
                              Rename
                            </button>
                            {panes.length > 1 ? (
                              <button
                                type="button"
                                className="rounded-panel border border-danger px-2 py-1 text-xs font-semibold text-danger"
                                onClick={() => void onDeletePane(pane)}
                              >
                                Delete
                              </button>
                            ) : null}
                          </div>
                        </div>

                        <div className="mt-2 flex flex-wrap gap-2">
                          {projectMembers.map((member) => {
                            const selected = pane.members.some((entry) => entry.user_id === member.user_id);
                            return (
                              <label
                                key={member.user_id}
                                className={`rounded-panel border px-2 py-1 text-xs ${
                                  selected ? 'border-primary text-primary' : 'border-border-muted text-muted'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  className="mr-1"
                                  checked={selected}
                                  onChange={() => {
                                    void onTogglePaneMember(pane, member.user_id);
                                  }}
                                  disabled={member.user_id === sessionUserId}
                                />
                                {member.display_name}
                              </label>
                            );
                          })}
                        </div>
                      </article>
                    ))}
                  </div>
                </details>
              </div>
            ) : openedFromPinned ? (
              <p id="project-pane-switcher-region" className="mt-3 text-xs text-muted">
                Pane switcher hidden. Use the focusable toggle above to reveal it.
              </p>
            ) : null}

            <form className="mt-3 flex flex-wrap gap-2" onSubmit={onCreatePane}>
              <input
                value={creatingPaneName}
                onChange={(event) => setCreatingPaneName(event.target.value)}
                className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                placeholder="New pane name"
                aria-label="New pane name"
              />
              <button type="submit" className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary">
                Create pane
              </button>
            </form>
            {paneMutationError ? (
              <InlineNotice variant="danger" className="mt-2" title="Pane update failed">
                {paneMutationError}
              </InlineNotice>
            ) : null}
          </div>

          {activePane ? (
            <>
              <section className="rounded-panel border border-subtle bg-elevated p-4">
                <h3 className="heading-3 text-primary">Pane: {activePane.name}</h3>
                <p className="mt-1 text-sm text-muted">Audience is enforced by pane membership; records remain project scoped.</p>
              </section>

              <section className="rounded-panel border border-subtle bg-elevated p-4">
                <h3 className="heading-3 text-primary">Workspace Doc</h3>
                {collabSession ? (
                  <>
                    <Suspense fallback={<ModuleLoadingState label="Loading collaborative editor" rows={8} />}>
                      <CollaborativeLexicalEditor
                        noteId={collabSession.roomId}
                        initialLexicalState={defaultLexicalState}
                        collaborationSession={collabSession}
                        userName={projectMembers.find((member) => member.user_id === sessionUserId)?.display_name || 'Current user'}
                        editable
                        onDocumentChange={onDocEditorChange}
                        onSelectedNodeChange={setSelectedDocNodeKey}
                        focusNodeKey={pendingDocFocusNodeKey}
                        onNodeFocused={() => setPendingDocFocusNodeKey(null)}
                        pendingMentionInsert={pendingDocMentionInsert}
                        onMentionInserted={(insertId) => {
                          if (pendingDocMentionInsert?.insert_id === insertId) {
                            setPendingDocMentionInsert(null);
                          }
                        }}
                        pendingViewEmbedInsert={pendingViewEmbedInsert}
                        onViewEmbedInserted={(insertId) => {
                          if (pendingViewEmbedInsert?.insert_id === insertId) {
                            setPendingViewEmbedInsert(null);
                          }
                        }}
                        pendingAssetEmbed={pendingDocAssetEmbed}
                        onAssetEmbedApplied={(embedId) => {
                          if (pendingDocAssetEmbed?.embed_id === embedId) {
                            setPendingDocAssetEmbed(null);
                          }
                        }}
                        viewEmbedRuntime={{
                          accessToken,
                          onOpenRecord: (recordId) => {
                            void openInspector(recordId);
                          },
                          onOpenView: (viewId) => {
                            const view = views.find((entry) => entry.view_id === viewId);
                            if (!view) {
                              return;
                            }
                            if (view.type === 'table') {
                              setTableViewId(viewId);
                            }
                            if (view.type === 'kanban') {
                              setKanbanViewId(viewId);
                            }
                          },
                        }}
                      />
                    </Suspense>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <MentionPicker
                        accessToken={accessToken}
                        projectId={project.project_id}
                        onSelect={onInsertDocMention}
                        buttonLabel="Insert mention"
                        ariaLabel="Insert mention into doc"
                      />
                      <label className="text-xs text-muted" htmlFor="embed-view-picker">
                        View
                      </label>
                      <select
                        id="embed-view-picker"
                        value={selectedEmbedViewId}
                        onChange={(event) => setSelectedEmbedViewId(event.target.value)}
                        className="rounded-panel border border-border-muted bg-surface px-2 py-1 text-xs text-text"
                        aria-label="View embed picker"
                      >
                        <option value="">Select a view</option>
                        {views.map((view) => (
                          <option key={view.view_id} value={view.view_id}>
                            {view.name} ({view.type})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={onInsertViewEmbed}
                        disabled={!selectedEmbedViewId}
                        className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary disabled:opacity-60"
                        aria-label="Insert selected view embed"
                      >
                        Insert view block
                      </button>
                    </div>
                    <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={onUploadDocAsset}>
                      <input name="doc-asset-file" type="file" className="text-xs text-muted" aria-label="Upload doc asset" />
                      <button
                        type="submit"
                        disabled={uploadingDocAsset}
                        className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {uploadingDocAsset ? 'Uploading...' : 'Upload + embed'}
                      </button>
                    </form>
                  </>
                ) : collabSessionError ? (
                  <InlineNotice variant="danger" className="mt-2" title="Collaboration unavailable">
                    {collabSessionError}
                  </InlineNotice>
                ) : (
                  <p className="mt-2 text-sm text-muted">Pane doc unavailable.</p>
                )}
              </section>

              <div className="rounded-panel border border-subtle bg-elevated p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">
                    Selected block: <span className="font-semibold text-primary">{selectedDocNodeKey || 'none'}</span>
                  </p>
                  <button
                    ref={commentTriggerRef}
                    type="button"
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-xs font-semibold text-primary disabled:opacity-60"
                    onClick={() => setDocCommentComposerOpen(true)}
                    disabled={!selectedDocNodeKey}
                    aria-label="Comment on block"
                  >
                    Comment on block
                  </button>
                </div>
              </div>

              <CommentRail
                comments={docComments}
                orphanedComments={orphanedDocComments}
                onToggleStatus={(commentId, status) => {
                  void onResolveDocComment(commentId, status);
                }}
                onJumpToComment={onJumpToDocComment}
                showResolved={showResolvedDocComments}
                onToggleShowResolved={() => setShowResolvedDocComments((current) => !current)}
              />

              <Dialog open={docCommentComposerOpen} onOpenChange={onDocCommentDialogOpenChange}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Comment on block</DialogTitle>
                    <DialogDescription>
                      Add a node-anchored comment for block {selectedDocNodeKey || 'unknown'}.
                    </DialogDescription>
                  </DialogHeader>
                  <CommentComposer
                    accessToken={accessToken}
                    projectId={project.project_id}
                    value={docCommentText}
                    onChange={setDocCommentText}
                    onSubmit={() => {
                      void onAddDocComment();
                    }}
                    onCancel={() => onDocCommentDialogOpenChange(false)}
                    disabled={!selectedDocNodeKey || !docCommentText.trim()}
                    submitLabel="Add node comment"
                    placeholder="Comment on selected block"
                    nodeKeyLabel={selectedDocNodeKey}
                  />
                </DialogContent>
              </Dialog>

              <section className="rounded-panel border border-subtle bg-elevated p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="heading-3 text-primary">Collections + Views</h3>
                  <button
                    type="button"
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                    onClick={() => void onCreateTaskStarter()}
                  >
                    Create Tasks Starter
                  </button>
                </div>

                <form className="mt-3 flex flex-wrap gap-2" onSubmit={onCreateCollection}>
                  <input
                    value={newCollectionName}
                    onChange={(event) => setNewCollectionName(event.target.value)}
                    className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                    placeholder="Collection name"
                    aria-label="Collection name"
                  />
                  <button
                    type="submit"
                    className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                  >
                    Create collection
                  </button>
                </form>

                {recordsError ? (
                  <InlineNotice variant="danger" className="mt-3" title="Unable to load views and records">
                    {recordsError}
                  </InlineNotice>
                ) : null}

                <div className="mt-3 grid gap-4 xl:grid-cols-12">
                  <article className="rounded-panel border border-border-muted p-3 xl:col-span-6">
                    <h4 className="heading-4 text-primary">Table Module</h4>
                    <p className="mt-1 text-xs text-muted">View: {views.find((view) => view.view_id === tableViewId)?.name || 'table'}</p>
                    <form className="mt-2 flex gap-2" onSubmit={onCreateRecord}>
                      <input
                        value={newRecordTitle}
                        onChange={(event) => setNewRecordTitle(event.target.value)}
                        className="flex-1 rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                        placeholder="New task title"
                        aria-label="New task title"
                      />
                      <button
                        type="submit"
                        className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                      >
                        Add
                      </button>
                    </form>
                    <div className="mt-3">
                      <Suspense fallback={<ModuleLoadingState label="Loading table module" rows={6} />}>
                        <TableModuleSkin
                          schema={tableSchema}
                          records={tableRecords}
                          loading={recordsLoading}
                          onOpenRecord={(recordId) => {
                            void openInspector(recordId);
                          }}
                        />
                      </Suspense>
                    </div>
                  </article>

                  <article className="rounded-panel border border-border-muted p-3 xl:col-span-6">
                    <h4 className="heading-4 text-primary">Kanban Module</h4>
                    <div className="mt-2">
                      <Suspense fallback={<ModuleLoadingState label="Loading kanban module" rows={5} />}>
                        <KanbanModuleSkin
                          groups={kanbanSchema ? kanbanGroups : []}
                          groupOptions={kanbanMoveOptions}
                          loading={recordsLoading}
                          groupingConfigured={Boolean(kanbanGroupField)}
                          groupingMessage="No grouping field configured for this Kanban view. Cards are shown in an ungrouped column."
                          metadataFieldIds={kanbanMetadataFieldIds}
                          onOpenRecord={(recordId) => {
                            void openInspector(recordId);
                          }}
                          onMoveRecord={(recordId, nextGroup) => {
                            if (!kanbanGroupField) {
                              return;
                            }
                            const resolvedGroupValue =
                              nextGroup === normalizeKanbanGroupId('')
                                ? ''
                                : kanbanMoveOptions.find((option) => option.id === nextGroup)?.label ?? nextGroup;
                            void onMoveKanbanCard(recordId, kanbanGroupField.field_id, resolvedGroupValue);
                          }}
                        />
                      </Suspense>
                    </div>
                  </article>
                </div>
              </section>

              <section className="rounded-panel border border-subtle bg-elevated p-4">
                <h3 className="heading-3 text-primary">Calendar Module</h3>
                <form className="mt-3 grid gap-2 md:grid-cols-5" onSubmit={onCreateCalendarEvent}>
                  <input
                    value={newEventTitle}
                    onChange={(event) => setNewEventTitle(event.target.value)}
                    className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                    placeholder="Event title"
                    aria-label="Event title"
                  />
                  <input
                    type="datetime-local"
                    value={newEventStart}
                    onChange={(event) => setNewEventStart(event.target.value)}
                    className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                    aria-label="Event start"
                  />
                  <input
                    type="datetime-local"
                    value={newEventEnd}
                    onChange={(event) => setNewEventEnd(event.target.value)}
                    className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                    aria-label="Event end"
                  />
                  <select
                    multiple
                    value={newEventParticipants}
                    onChange={(event) => {
                      const selected = Array.from(event.currentTarget.selectedOptions).map((option) => option.value);
                      setNewEventParticipants(selected);
                    }}
                    className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                    aria-label="Event participants"
                  >
                    {projectMembers.map((member) => (
                      <option key={member.user_id} value={member.user_id}>
                        {member.display_name}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary">
                    Create event
                  </button>
                </form>

                <div className="mt-3">
                  <Suspense fallback={<ModuleLoadingState label="Loading calendar module" rows={5} />}>
                    <CalendarModuleSkin
                      events={calendarEvents}
                      loading={calendarLoading}
                      scope={calendarMode}
                      onScopeChange={setCalendarMode}
                      onOpenRecord={(recordId) => {
                        void openInspector(recordId);
                      }}
                    />
                  </Suspense>
                </div>
              </section>
            </>
          ) : null}
        </section>
      ) : null}

      {activeTab === 'tools' ? (
        <section id="project-panel-tools" role="tabpanel" aria-labelledby="project-tab-tools" className="space-y-4">
          <article className="rounded-panel border border-subtle bg-elevated p-4">
            <h2 className="heading-3 text-primary">Notifications Center</h2>
            <ul className="mt-3 space-y-2">
              {notifications.map((notification) => (
                <li key={notification.notification_id} className="rounded-panel border border-border-muted p-3">
                  <p className="text-sm text-text">
                    <span className="font-semibold text-primary">{notification.reason}</span>{' '}
                    {typeof notification.payload_json.message === 'string'
                      ? notification.payload_json.message
                      : `Entity ${notification.entity_type}:${notification.entity_id}`}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {notification.entity_type === 'record' ? (
                      <button
                        type="button"
                        className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                        onClick={() => void openInspector(notification.entity_id)}
                      >
                        Open record
                      </button>
                    ) : null}
                    {!notification.read_at ? (
                      <button
                        type="button"
                        className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                        onClick={() => void onMarkNotificationRead(notification.notification_id)}
                      >
                        Mark read
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </article>

          <article className="rounded-panel border border-subtle bg-elevated p-4">
            <h2 className="heading-3 text-primary">Asset Library Roots</h2>
            <form className="mt-2 flex flex-wrap gap-2" onSubmit={onAddAssetRoot}>
              <input
                value={newAssetRootPath}
                onChange={(event) => setNewAssetRootPath(event.target.value)}
                className="rounded-panel border border-border-muted bg-surface px-3 py-1.5 text-sm text-text"
                placeholder="/Projects/Hub"
                aria-label="Asset root path"
              />
              <button type="submit" className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary">
                Add root
              </button>
            </form>
            <ul className="mt-3 space-y-2">
              {assetRoots.map((root) => (
                <li key={root.asset_root_id} className="rounded-panel border border-border-muted p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-text">{root.root_path}</p>
                    <button
                      type="button"
                      className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                      onClick={() => void onLoadAssets(root.asset_root_id)}
                    >
                      List assets
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {assetWarning ? (
              <InlineNotice variant="warning" className="mt-2" title="Asset warning">
                {assetWarning}
              </InlineNotice>
            ) : null}
            {assetEntries.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {assetEntries.map((entry) => (
                  <li key={entry.path} className="text-sm text-muted">
                    {entry.name}
                  </li>
                ))}
              </ul>
            ) : null}
          </article>

          <article className="rounded-panel border border-subtle bg-elevated p-4">
            <h2 className="heading-3 text-primary">Automation Builder (Scaffold)</h2>
            <form onSubmit={onCreateAutomationRule}>
              <button
                type="submit"
                className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
              >
                Create sample rule
              </button>
            </form>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <section>
                <h3 className="text-sm font-semibold text-primary">Rules</h3>
                <ul className="mt-2 space-y-2">
                  {automationRules.map((rule) => (
                    <li key={rule.automation_rule_id} className="rounded-panel border border-border-muted p-2 text-sm text-muted">
                      {rule.name} · {rule.enabled ? 'enabled' : 'disabled'}
                    </li>
                  ))}
                </ul>
              </section>
              <section>
                <h3 className="text-sm font-semibold text-primary">Runs</h3>
                <ul className="mt-2 space-y-2">
                  {automationRuns.map((run) => (
                    <li key={run.automation_run_id} className="rounded-panel border border-border-muted p-2 text-sm text-muted">
                      {run.status} · {new Date(run.started_at).toLocaleString()}
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          </article>
        </section>
      ) : null}

      <Dialog open={Boolean(inspectorRecordId)} onOpenChange={(open) => (!open ? closeInspector() : undefined)}>
        <DialogContent className="left-0 top-0 h-screen max-w-[min(42rem,92vw)] translate-x-0 translate-y-0 overflow-y-auto rounded-none border-r border-border-muted">
          <DialogHeader>
            <DialogTitle>Record Inspector</DialogTitle>
            <DialogDescription>
              Quick dismissible inspector. Press Escape or close to return focus to the invoking control.
            </DialogDescription>
          </DialogHeader>

          {inspectorLoading ? <p className="mt-3 text-sm text-muted">Loading record...</p> : null}
          {inspectorError ? (
            <InlineNotice variant="danger" className="mt-3" title="Record inspector error">
              {inspectorError}
            </InlineNotice>
          ) : null}

          {inspectorRecord ? (
            <div className="mt-4 space-y-4">
              <section className="rounded-panel border border-border-muted p-3">
                <h3 className="text-sm font-semibold text-primary">{inspectorRecord.title}</h3>
                <p className="mt-1 text-xs text-muted">Collection: {inspectorRecord.schema?.name || inspectorRecord.collection_id}</p>
                <div className="mt-2 space-y-2">
                  {inspectorRecord.schema?.fields.map((field) => (
                    <label key={field.field_id} className="flex flex-col gap-1 text-xs text-muted">
                      {field.name}
                      <input
                        defaultValue={String(inspectorRecord.values[field.field_id] || '')}
                        className="rounded-panel border border-border-muted bg-surface px-2 py-1 text-sm text-text"
                        onBlur={(event) => {
                          void onSaveRecordField(field.field_id, event.target.value);
                        }}
                      />
                    </label>
                  ))}
                </div>
                {savingValues ? <p className="mt-2 text-xs text-muted">Saving...</p> : null}
              </section>

              <section className="rounded-panel border border-border-muted p-3">
                <h3 className="text-sm font-semibold text-primary">Attachments</h3>
                <ul className="mt-2 space-y-1">
                  {inspectorRecord.attachments.map((attachment) => (
                    <li key={attachment.attachment_id} className="text-sm text-muted">
                      {attachment.name} ({attachment.mime_type})
                    </li>
                  ))}
                </ul>
                <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={onAttachFile}>
                  <input name="attachment-file" type="file" className="text-xs text-muted" aria-label="Attach file" />
                  <button
                    type="submit"
                    disabled={uploadingAttachment}
                    className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {uploadingAttachment ? 'Uploading...' : 'Attach'}
                  </button>
                </form>
              </section>

              <RelationsSection
                accessToken={accessToken}
                projectId={project.project_id}
                recordId={inspectorRecord.record_id}
                relationFields={inspectorRelationFields}
                outgoing={inspectorRecord.relations.outgoing}
                incoming={inspectorRecord.relations.incoming}
                removingRelationId={removingRelationId}
                mutationError={relationMutationError}
                onAddRelation={onAddRelation}
                onRemoveRelation={onRemoveRelation}
              />

              <section className="rounded-panel border border-border-muted p-3">
                <h3 className="text-sm font-semibold text-primary">Comments + Mentions</h3>
                <ul className="mt-2 space-y-2">
                  {inspectorRecord.comments.map((comment) => (
                    <li key={comment.comment_id} className="rounded-panel border border-border-muted p-2">
                      <p className="text-sm text-text">{readPlainComment(comment.body_json)}</p>
                      <p className="text-xs text-muted">{comment.status}</p>
                    </li>
                  ))}
                </ul>

                <form className="mt-2 space-y-2" onSubmit={onAddRecordComment}>
                  <textarea
                    value={inspectorCommentText}
                    onChange={(event) => setInspectorCommentText(event.target.value)}
                    className="w-full rounded-panel border border-border-muted bg-surface px-3 py-2 text-sm text-text"
                    rows={3}
                    placeholder="Type comment. Use mention picker for users/records."
                    aria-label="Record comment"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <MentionPicker
                      accessToken={accessToken}
                      projectId={project.project_id}
                      onSelect={(target) => {
                        const token = mentionToken({
                          entity_type: target.entity_type,
                          entity_id: target.entity_ref.entity_id,
                          label: target.label,
                        });
                        setInspectorCommentText((current) => appendMentionToken(current, token));
                      }}
                      buttonLabel="@ Mention"
                      ariaLabel="Add mention to record comment"
                    />
                    <button
                      type="submit"
                      className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary"
                    >
                      Add comment
                    </button>
                  </div>
                </form>
              </section>

              <BacklinksPanel
                backlinks={inspectorBacklinks}
                loading={inspectorBacklinksLoading}
                error={inspectorBacklinksError}
                onOpenBacklink={onOpenBacklink}
              />

              <section className="rounded-panel border border-border-muted p-3">
                <h3 className="text-sm font-semibold text-primary">Activity</h3>
                <ul className="mt-2 space-y-1">
                  {inspectorRecord.activity.map((entry) => (
                    <li key={entry.timeline_event_id} className="text-xs text-muted">
                      {entry.event_type} · {new Date(entry.created_at).toLocaleString()}
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          ) : null}

          <div className="mt-4">
            <DialogClose className="rounded-panel border border-border-muted px-3 py-1.5 text-sm font-semibold text-primary">
              Close inspector
            </DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export const ProjectSpacePage = ({ activeTab }: ProjectSpacePageProps) => {
  const { projectId = '' } = useParams();
  const { accessToken, sessionSummary } = useAuthz();
  const { refreshProjects } = useProjects();

  const [project, setProject] = useState<HubProject | null>(null);
  const [panes, setPanes] = useState<HubPaneSummary[]>([]);
  const [projectMembers, setProjectMembers] = useState<HubProjectMember[]>([]);
  const [timeline, setTimeline] = useState<
    Array<{
      timeline_event_id: string;
      event_type: string;
      primary_entity_type: string;
      primary_entity_id: string;
      summary_json: Record<string, unknown>;
      created_at: string;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshProjectData = useCallback(async () => {
    if (!accessToken || !projectId) {
      return;
    }

    const [nextProject, nextPanes, nextMembers, nextTimeline] = await Promise.all([
      getProject(accessToken, projectId),
      listPanes(accessToken, projectId),
      listProjectMembers(accessToken, projectId),
      listTimeline(accessToken, projectId),
    ]);

    setProject(nextProject);
    setPanes(nextPanes.sort((a, b) => a.sort_order - b.sort_order));
    setProjectMembers(nextMembers);
    setTimeline(nextTimeline);
  }, [accessToken, projectId]);

  useEffect(() => {
    if (!accessToken || !projectId) {
      return;
    }

    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        await refreshProjectData();
        if (!cancelled) {
          window.localStorage.setItem(LAST_PROJECT_KEY, projectId);
          await refreshProjects();
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : 'Failed to load project space.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId, refreshProjectData, refreshProjects]);

  if (!projectId) {
    return <Navigate to="/projects" replace />;
  }

  if (!accessToken) {
    return (
      <InlineNotice variant="danger" title="Authentication required">
        Authentication token is missing. Re-authenticate and retry.
      </InlineNotice>
    );
  }

  if (loading) {
    return (
      <div className="rounded-panel border border-subtle bg-elevated p-4" role="status" aria-live="polite">
        <p className="text-sm text-muted">Loading project space...</p>
        <div className="mt-3 h-2 w-3/4 animate-pulse rounded-control bg-muted/30 motion-reduce:animate-none" aria-hidden="true" />
      </div>
    );
  }

  if (error || !project) {
    return (
      <InlineNotice variant="danger" title="Project load failed">
        {error || 'Project not found.'}
        <p className="mt-2 text-sm text-muted">
          <Link to="/projects" className="font-semibold text-primary underline">
            Return to projects
          </Link>
        </p>
      </InlineNotice>
    );
  }

  if (panes.length === 0 && activeTab === 'work') {
    return (
      <InlineNotice variant="warning" title="No panes available">
        No panes found for your membership in this project.
      </InlineNotice>
    );
  }

  return (
    <ProjectSpaceWorkspace
      activeTab={activeTab}
      project={project}
      panes={panes}
      setPanes={setPanes}
      projectMembers={projectMembers}
      accessToken={accessToken}
      sessionUserId={sessionSummary.userId}
      refreshProjectData={refreshProjectData}
      timeline={timeline}
      setTimeline={setTimeline}
    />
  );
};
