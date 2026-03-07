import { FormEvent, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  addRelation,
  addPaneMember,
  addProjectMember,
  attachFile,
  authorizeCollabDoc,
  createAssetRoot,
  createAutomationRule,
  createComment,
  createDocAnchorComment,
  createPane,
  createRecord,
  deleteAutomationRule,
  deletePane,
  detachFile,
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
  listProjectTasks,
  listTrackedFiles,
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
  updateAutomationRule,
  updatePane,
  uploadFile,
  type HubBacklink,
  type HubCollectionField,
  type HubCollection,
  type HubMentionTarget,
  type HubNotification,
  type HubPaneSummary,
  type HubProject,
  type HubProjectMember,
  type HubRecordDetail,
  type HubRecordSummary,
  type HubTrackedFile,
  type HubView,
} from '../services/hubContractApi';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import { env } from '../lib/env';
import { buildNotificationDestinationHref, buildPaneContextHref } from '../lib/hubRoutes';
import { subscribeHubLive } from '../services/hubLive';
import { AccessDeniedView } from '../components/auth/AccessDeniedView';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../components/project-space/ProjectSpaceDialogPrimitives';
import { InlineNotice } from '../components/primitives';
import { BacklinksPanel } from '../components/project-space/BacklinksPanel';
import { CommentComposer } from '../components/project-space/CommentComposer';
import { CommentRail } from '../components/project-space/CommentRail';
import { MentionPicker } from '../components/project-space/MentionPicker';
import { ModuleLoadingState } from '../components/project-space/ModuleFeedback';
import { PaneSwitcher } from '../components/project-space/PaneSwitcher';
import { RelationsSection } from '../components/project-space/RelationsSection';
import { TimelineFeed, type TimelineCluster, type TimelineEventType } from '../components/project-space/TimelineFeed';
import { AutomationBuilder } from '../components/project-space/AutomationBuilder';
import { FileInspectorActionBar } from '../components/project-space/FileInspectorActionBar';
import { WorkView, type WorkViewModuleRuntime } from '../components/project-space/WorkView';
import type { RelationFieldOption } from '../components/project-space/RelationPicker';
import type { FilesModuleItem } from '../components/project-space/FilesModuleSkin';
import { appendMentionToken, extractMentionsFromText, mentionToken } from '../features/notes/mentionTokens';

// Layout contract references:
// components/project-space/TopNavTabs
// components/project-space/OverviewView
// components/project-space/ToolsView

const CalendarModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/CalendarModuleSkin');
  return { default: module.CalendarModuleSkin };
});

const KanbanModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/KanbanModuleSkin');
  return { default: module.KanbanModuleSkin };
});

const TableModuleSkin = lazy(async () => {
  const module = await import('../components/project-space/TableModuleSkin');
  return { default: module.TableModuleSkin };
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
type OverviewView = 'timeline' | 'calendar' | 'tasks' | 'kanban';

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
  source_pane: { pane_id: string | null; pane_name: string | null; doc_id: string | null } | null;
}

interface TableSchema {
  collection_id: string;
  name: string;
  fields: HubCollectionField[];
}

interface TableViewRuntimeState {
  schema: TableSchema | null;
  records: HubRecordSummary[];
  loading: boolean;
  error?: string;
}

interface KanbanRuntimeState {
  groups: Array<{ id: string; label: string; records: HubRecordSummary[] }>;
  groupOptions: Array<{ id: string; label: string }>;
  groupingConfigured: boolean;
  groupingMessage: string;
  groupFieldId: string | null;
  metadataFieldIds?: {
    priority?: string | null;
    assignee?: string | null;
    dueDate?: string | null;
  };
  loading?: boolean;
  error?: string;
}

const KANBAN_UNASSIGNED_ID = '__unassigned__';
const PROJECT_TASK_PAGE_SIZE = 50;

const EMPTY_KANBAN_RUNTIME: KanbanRuntimeState = {
  groups: [],
  groupOptions: [],
  groupingConfigured: false,
  groupingMessage: 'No kanban view found yet.',
  groupFieldId: null,
  metadataFieldIds: {},
};

const readConfigString = (config: Record<string, unknown>, key: string): string | null => {
  const value = config[key];
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return null;
};

const normalizeGroupValue = (raw: unknown): string => {
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const objectValue = raw as Record<string, unknown>;
    const candidates = [objectValue.id, objectValue.value, objectValue.key, objectValue.name, objectValue.label];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return '';
};

const readOptionValues = (fieldConfig: Record<string, unknown> | undefined): Array<{ id: string; label: string }> => {
  if (!fieldConfig) {
    return [];
  }
  const options = fieldConfig.options;
  if (!Array.isArray(options)) {
    return [];
  }
  const parsed = options
    .map((entry): { id: string; label: string } | null => {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (!trimmed) {
          return null;
        }
        return { id: trimmed, label: trimmed };
      }
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const record = entry as Record<string, unknown>;
        const id = normalizeGroupValue(record.id ?? record.value ?? record.key ?? record.name ?? record.label);
        if (!id) {
          return null;
        }
        const labelCandidate = record.label ?? record.name ?? id;
        const label = typeof labelCandidate === 'string' && labelCandidate.trim() ? labelCandidate.trim() : id;
        return { id, label };
      }
      return null;
    })
    .filter((option): option is { id: string; label: string } => Boolean(option));

  const seen = new Set<string>();
  return parsed.filter((option) => {
    if (seen.has(option.id)) {
      return false;
    }
    seen.add(option.id);
    return true;
  });
};

const buildKanbanRuntime = (query: Awaited<ReturnType<typeof queryView>>): KanbanRuntimeState => {
  const config = query.view.config;
  const groupFieldId = readConfigString(config, 'group_by_field_id');
  const metadataFieldIds = {
    priority: readConfigString(config, 'priority_field_id'),
    assignee: readConfigString(config, 'assignee_field_id'),
    dueDate: readConfigString(config, 'due_date_field_id'),
  };

  if (!groupFieldId) {
    return {
      groups: [
        {
          id: KANBAN_UNASSIGNED_ID,
          label: 'Ungrouped',
          records: query.records,
        },
      ],
      groupOptions: [],
      groupingConfigured: false,
      groupingMessage: 'No grouping field configured. Rendering all cards in a single ungrouped column.',
      groupFieldId: null,
      metadataFieldIds,
    };
  }

  const groupField = query.schema?.fields.find((field) => field.field_id === groupFieldId);
  const configuredOptions = readOptionValues(groupField?.config);
  const optionLabelById = new Map(configuredOptions.map((option) => [option.id, option.label]));

  const buckets = new Map<string, HubRecordSummary[]>();
  for (const option of configuredOptions) {
    buckets.set(option.id, []);
  }
  const unassigned: HubRecordSummary[] = [];

  for (const record of query.records) {
    const bucketKey = normalizeGroupValue(record.fields[groupFieldId]);
    if (!bucketKey) {
      unassigned.push(record);
      continue;
    }
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, []);
      optionLabelById.set(bucketKey, bucketKey);
    }
    buckets.get(bucketKey)?.push(record);
  }

  const groupOptions = [...buckets.keys()].map((bucketId) => ({
    id: bucketId,
    label: optionLabelById.get(bucketId) || bucketId,
  }));

  const groups = groupOptions.map((option) => ({
    id: option.id,
    label: option.label,
    records: buckets.get(option.id) ?? [],
  }));

  groups.push({
    id: KANBAN_UNASSIGNED_ID,
    label: 'Unassigned',
    records: unassigned,
  });

  return {
    groups,
    groupOptions,
    groupingConfigured: true,
    groupingMessage: '',
    groupFieldId,
    metadataFieldIds,
  };
};

const formatFileSize = (sizeBytes: number): string => {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  const kb = sizeBytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
};

const fileExt = (name: string): string => {
  const parts = name.split('.');
  if (parts.length < 2) {
    return '';
  }
  return parts[parts.length - 1]?.toLowerCase() || '';
};

const slugifyPathSegment = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'project';

const trackedFileToModuleItem = (file: HubTrackedFile): FilesModuleItem => {
  const uploadedAtTimestamp = Number(new Date(file.created_at));
  return {
    id: file.file_id,
    name: file.name,
    ext: fileExt(file.name),
    sizeLabel: formatFileSize(file.size_bytes),
    uploadedAt: new Date(file.created_at).toLocaleString(),
    uploadedAtTimestamp: Number.isFinite(uploadedAtTimestamp) ? uploadedAtTimestamp : undefined,
    openUrl: file.proxy_url,
    thumbnailUrl: file.proxy_url,
    sizeBytes: file.size_bytes,
  };
};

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

const readFocusNodeKeyFromSearchParams = (params: URLSearchParams): string | null => {
  const value = params.get('focus_node_key');
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const paneCanEditForUser = (pane: HubPaneSummary | null | undefined, userId: string): boolean =>
  Boolean(pane && (pane.can_edit ?? pane.members.some((member) => member.user_id === userId)));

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

const captureTitleFromIntent = (intent: string | null): string => {
  if (intent === 'project-task') {
    return 'New Task';
  }
  if (intent === 'event') {
    return 'New Event';
  }
  if (intent === 'reminder') {
    return 'New Reminder';
  }
  return 'New Capture';
};

const captureTitleFromSeed = (seedText: string | undefined, intent: string | null): string => {
  if (!seedText || !seedText.trim()) {
    return captureTitleFromIntent(intent);
  }
  const firstLine = seedText
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return captureTitleFromIntent(intent);
  }
  if (firstLine.length <= 90) {
    return firstLine;
  }
  return `${firstLine.slice(0, 87)}...`;
};

const PENDING_CAPTURE_DRAFT_KEY = 'hub:pending-project-capture';

const readLayoutBool = (config: Record<string, unknown> | null | undefined, key: string, fallback: boolean): boolean => {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return fallback;
  }
  const value = config[key];
  return typeof value === 'boolean' ? value : fallback;
};

const selectCaptureCollection = (allCollections: HubCollection[], intent: string | null): HubCollection | null => {
  if (allCollections.length === 0) {
    return null;
  }

  const rankedCollectionIds = new Set<string>();
  const rankByKeywords = (keywords: string[]) => {
    for (const collection of allCollections) {
      const haystack = `${collection.name} ${collection.collection_id}`.toLowerCase();
      if (keywords.some((keyword) => haystack.includes(keyword))) {
        rankedCollectionIds.add(collection.collection_id);
      }
    }
  };

  if (intent === 'project-task') {
    rankByKeywords(['task', 'todo']);
  } else if (intent === 'event') {
    rankByKeywords(['event', 'calendar']);
  } else if (intent === 'reminder') {
    rankByKeywords(['reminder']);
  } else {
    rankByKeywords(['inbox', 'capture', 'note', 'journal']);
  }

  if (rankedCollectionIds.size > 0) {
    const selected = allCollections.find((collection) => rankedCollectionIds.has(collection.collection_id));
    if (selected) {
      return selected;
    }
  }

  return allCollections[0] || null;
};

const timelineTypeFromEvent = (eventType: string): TimelineEventType => {
  const normalized = eventType.toLowerCase();
  if (normalized.includes('task')) {
    return 'task';
  }
  if (normalized.includes('event') || normalized.includes('calendar')) {
    return 'event';
  }
  if (normalized.includes('milestone')) {
    return 'milestone';
  }
  if (normalized.includes('file') || normalized.includes('asset') || normalized.includes('attach')) {
    return 'file';
  }
  return 'workspace';
};

const timelineDotColor: Record<TimelineEventType, string> = {
  task: 'rgb(220 80 100)',
  event: 'rgb(52 124 212)',
  milestone: 'rgb(245 168 80)',
  file: 'rgb(132 156 178)',
  workspace: 'rgb(46 185 166)',
};

const relativeTime = (iso: string): string => {
  const stamp = Number(new Date(iso));
  if (!Number.isFinite(stamp)) {
    return 'just now';
  }
  const deltaSec = Math.max(0, Math.floor((Date.now() - stamp) / 1000));
  if (deltaSec < 60) {
    return `${deltaSec}s ago`;
  }
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) {
    return `${deltaMin}m ago`;
  }
  const deltaHour = Math.floor(deltaMin / 60);
  if (deltaHour < 24) {
    return `${deltaHour}h ago`;
  }
  return `${Math.floor(deltaHour / 24)}d ago`;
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
    if (value === 'calendar' || value === 'tasks' || value === 'kanban') {
      return value;
    }
    return 'timeline';
  });
  const [selectedOverviewKanbanViewId, setSelectedOverviewKanbanViewId] = useState('');
  const [timelineFilters, setTimelineFilters] = useState<TimelineEventType[]>([
    'task',
    'event',
    'milestone',
    'file',
    'workspace',
  ]);

  const [creatingPaneName, setCreatingPaneName] = useState('');
  const [showPaneSwitcher, setShowPaneSwitcher] = useState(searchParams.get('pinned') !== '1');
  const [showOtherPanes, setShowOtherPanes] = useState(false);
  const [otherPaneQuery, setOtherPaneQuery] = useState('');
  const [paneMutationError, setPaneMutationError] = useState<string | null>(null);

  const [collections, setCollections] = useState<HubCollection[]>([]);
  const [views, setViews] = useState<HubView[]>([]);
  const [tableViewDataById, setTableViewDataById] = useState<Record<string, TableViewRuntimeState>>({});
  const [tableLoading, setTableLoading] = useState(false);
  const [kanbanRuntimeByViewId, setKanbanRuntimeByViewId] = useState<Record<string, KanbanRuntimeState>>({});
  const [kanbanLoading, setKanbanLoading] = useState(false);
  const [recordsError, setRecordsError] = useState<string | null>(null);

  const [calendarMode, setCalendarMode] = useState<'relevant' | 'all'>('relevant');
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventSummary[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [projectTasks, setProjectTasks] = useState<Awaited<ReturnType<typeof listProjectTasks>>>({
    tasks: [],
    next_cursor: null,
  });
  const [projectTasksLoading, setProjectTasksLoading] = useState(false);
  const [projectTasksLoadingMore, setProjectTasksLoadingMore] = useState(false);
  const [projectTasksError, setProjectTasksError] = useState<string | null>(null);
  const projectTasksSentinelRef = useRef<HTMLDivElement | null>(null);

  const [inspectorRecordId, setInspectorRecordId] = useState<string | null>(null);
  const [inspectorMutationPaneId, setInspectorMutationPaneId] = useState<string | null>(null);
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
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null);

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
  const [focusedWorkViewData, setFocusedWorkViewData] = useState<Awaited<ReturnType<typeof queryView>> | null>(null);
  const [focusedWorkViewLoading, setFocusedWorkViewLoading] = useState(false);
  const [focusedWorkViewError, setFocusedWorkViewError] = useState<string | null>(null);

  const [notifications, setNotifications] = useState<HubNotification[]>([]);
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
  const [pendingProjectFiles, setPendingProjectFiles] = useState<FilesModuleItem[]>([]);
  const [trackedProjectFiles, setTrackedProjectFiles] = useState<FilesModuleItem[]>([]);
  const [pendingPaneFilesByPaneId, setPendingPaneFilesByPaneId] = useState<Record<string, FilesModuleItem[]>>({});
  const [trackedPaneFilesByPaneId, setTrackedPaneFilesByPaneId] = useState<Record<string, FilesModuleItem[]>>({});
  const fileUploadTimersRef = useRef<Record<string, number>>({});
  const pendingAssetRootRef = useRef<Promise<string> | null>(null);

  const activePane = useMemo(
    () => panes.find((pane) => pane.pane_id === paneId) || panes[0] || null,
    [paneId, panes],
  );
  const focusedWorkViewId = activeTab === 'work' ? searchParams.get('view_id') || '' : '';
  const focusedWorkView = useMemo(
    () => (focusedWorkViewId ? views.find((view) => view.view_id === focusedWorkViewId) || null : null),
    [focusedWorkViewId, views],
  );
  const hasRequestedPane = useMemo(
    () => (paneId ? panes.some((pane) => pane.pane_id === paneId) : false),
    [paneId, panes],
  );
  const editablePanes = useMemo(
    () => panes.filter((pane) => paneCanEditForUser(pane, sessionUserId)),
    [panes, sessionUserId],
  );
  const readOnlyPanes = useMemo(
    () => panes.filter((pane) => !paneCanEditForUser(pane, sessionUserId)),
    [panes, sessionUserId],
  );
  const filteredReadOnlyPanes = useMemo(() => {
    const query = otherPaneQuery.trim().toLowerCase();
    if (!query) {
      return readOnlyPanes;
    }
    return readOnlyPanes.filter((pane) => pane.name.toLowerCase().includes(query));
  }, [otherPaneQuery, readOnlyPanes]);
  const activePaneCanEdit = useMemo(
    () => paneCanEditForUser(activePane, sessionUserId),
    [activePane, sessionUserId],
  );
  const inspectorMutationPane = useMemo(
    () => (inspectorMutationPaneId ? panes.find((pane) => pane.pane_id === inspectorMutationPaneId) || null : null),
    [inspectorMutationPaneId, panes],
  );
  const inspectorMutationPaneCanEdit = useMemo(
    () => paneCanEditForUser(inspectorMutationPane, sessionUserId),
    [inspectorMutationPane, sessionUserId],
  );

  const pinnedPanes = useMemo(() => panes.filter((pane) => pane.pinned), [panes]);
  const openedFromPinned = searchParams.get('pinned') === '1';
  const previousOpenedFromPinnedRef = useRef(openedFromPinned);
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

  useEffect(() => {
    if (previousOpenedFromPinnedRef.current && !openedFromPinned) {
      setShowPaneSwitcher(true);
    }
    previousOpenedFromPinnedRef.current = openedFromPinned;
  }, [openedFromPinned]);

  const activePaneDocId = activePane?.doc_id || null;
  const docSnapshotSaveTimerRef = useRef<number | null>(null);
  const docSnapshotVersionRef = useRef(0);
  const lastDocSnapshotHashRef = useRef('');
  const inspectorRequestVersionRef = useRef(0);
  const quickCaptureInFlightRef = useRef(false);
  const projectTasksInFlightCursorRef = useRef<string | null>(null);

  const loadProjectTaskPage = useCallback(
    async ({ cursor = '', append = false }: { cursor?: string; append?: boolean } = {}) => {
      const requestedCursor = cursor || '';
      if (append && requestedCursor && projectTasksInFlightCursorRef.current === requestedCursor) {
        return;
      }
      if (append && requestedCursor) {
        projectTasksInFlightCursorRef.current = requestedCursor;
      }
      if (append) {
        setProjectTasksLoadingMore(true);
      } else {
        setProjectTasksLoading(true);
      }

      try {
        const page = await listProjectTasks(accessToken, project.project_id, {
          limit: PROJECT_TASK_PAGE_SIZE,
          cursor: requestedCursor || undefined,
        });
        setProjectTasks((current) => ({
          tasks: append ? [...current.tasks, ...page.tasks] : page.tasks,
          next_cursor: page.next_cursor,
        }));
        setProjectTasksError(null);
      } catch (error) {
        if (!append) {
          setProjectTasks({ tasks: [], next_cursor: null });
        }
        setProjectTasksError(error instanceof Error ? error.message : 'Failed to load project tasks.');
        if (!append) {
          console.warn('[project-space] failed to load project tasks', error);
        }
      } finally {
        if (append && projectTasksInFlightCursorRef.current === requestedCursor) {
          projectTasksInFlightCursorRef.current = null;
        }
        if (append) {
          setProjectTasksLoadingMore(false);
        } else {
          setProjectTasksLoading(false);
        }
      }
    },
    [accessToken, project.project_id],
  );

  useEffect(() => {
    if (overviewView !== 'tasks' || !projectTasks.next_cursor || projectTasksLoading || projectTasksLoadingMore) {
      return;
    }
    const sentinel = projectTasksSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadProjectTaskPage({ cursor: projectTasks.next_cursor || '', append: true });
        }
      },
      { rootMargin: '240px 0px' },
    );

    observer.observe(sentinel);
    return () => {
      observer.disconnect();
    };
  }, [loadProjectTaskPage, overviewView, projectTasks.next_cursor, projectTasksLoading, projectTasksLoadingMore]);

  const refreshViewsAndRecords = useCallback(async () => {
    setRecordsError(null);
    setTableLoading(true);
    setKanbanLoading(true);
    let loadedViews = false;
    try {
      const nextCollections = await listCollections(accessToken, project.project_id);
      setCollections(nextCollections);

      await Promise.all(nextCollections.map((collection) => listCollectionFields(accessToken, collection.collection_id)));

      const nextViews = await listViews(accessToken, project.project_id);
      setViews(nextViews);
      setSelectedEmbedViewId((current) => {
        if (current && nextViews.some((view) => view.view_id === current)) {
          return current;
        }
        return nextViews[0]?.view_id || '';
      });

      const nextTableViews = nextViews.filter((view) => view.type === 'table');
      const nextKanbanViews = nextViews.filter((view) => view.type === 'kanban');

      const loadFullViewQuery = async (viewId: string) => {
        let cursor: string | null = null;
        let remainingPages = 20;
        let latestResult: Awaited<ReturnType<typeof queryView>> | null = null;
        const records: HubRecordSummary[] = [];

        do {
          const result = await queryView(accessToken, {
            view_id: viewId,
            pagination: {
              cursor,
              limit: 200,
            },
          });
          latestResult = result;
          records.push(...result.records);
          cursor = result.next_cursor;
          remainingPages -= 1;
        } while (cursor && remainingPages > 0);

        if (!latestResult) {
          return null;
        }

        return {
          ...latestResult,
          records,
          next_cursor: cursor,
        };
      };

      const [tableEntries, kanbanEntries] = await Promise.all([
        Promise.all(
          nextTableViews.map(async (view) => {
            try {
              const query = await loadFullViewQuery(view.view_id);
              return [
                view.view_id,
                {
                  schema: query?.schema || null,
                  records: query?.records || [],
                  loading: false,
                } satisfies TableViewRuntimeState,
              ] as const;
            } catch (error) {
              return [
                view.view_id,
                {
                  schema: null,
                  records: [],
                  loading: false,
                  error: error instanceof Error ? error.message : `Failed to load table view ${view.name}.`,
                } satisfies TableViewRuntimeState,
              ] as const;
            }
          }),
        ),
        Promise.all(
          nextKanbanViews.map(async (view) => {
            try {
              const query = await loadFullViewQuery(view.view_id);
              return [
                view.view_id,
                {
                  ...buildKanbanRuntime(query || { schema: null, records: [], next_cursor: null, view }),
                  loading: false,
                } satisfies KanbanRuntimeState,
              ] as const;
            } catch (error) {
              return [
                view.view_id,
                {
                  ...EMPTY_KANBAN_RUNTIME,
                  loading: false,
                  error: error instanceof Error ? error.message : `Failed to load kanban view ${view.name}.`,
                } satisfies KanbanRuntimeState,
              ] as const;
            }
          }),
        ),
      ]);

      setTableViewDataById(Object.fromEntries(tableEntries));
      setKanbanRuntimeByViewId(Object.fromEntries(kanbanEntries));
      loadedViews = true;
    } catch (error) {
      setTableViewDataById({});
      setKanbanRuntimeByViewId({});
      setRecordsError(error instanceof Error ? error.message : 'Failed to load collections, views, and records.');
    } finally {
      setTableLoading(false);
      setKanbanLoading(false);
    }

    if (!loadedViews) {
      return;
    }

    try {
      await loadProjectTaskPage();
    } catch (error) {
      setRecordsError(error instanceof Error ? error.message : 'Failed to load project tasks.');
    }
  }, [accessToken, loadProjectTaskPage, project.project_id]);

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
    if (activePane && ((!paneId) || (activePane.pane_id !== paneId && hasRequestedPane))) {
      const nextPath = `/projects/${project.project_id}/work/${activePane.pane_id}`;
      const query = searchParams.toString();
      navigate(query ? `${nextPath}?${query}` : nextPath, { replace: true });
    }
  }, [activePane, activeTab, hasRequestedPane, navigate, paneId, project.project_id, searchParams]);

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
    const focusNodeKey = readFocusNodeKeyFromLocationState(location.state) || readFocusNodeKeyFromSearchParams(searchParams);
    if (!focusNodeKey) {
      return;
    }
    setPendingDocFocusNodeKey(focusNodeKey);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('focus_node_key');
    const query = nextParams.toString();
    navigate(query ? `${location.pathname}?${query}` : location.pathname, { replace: true, state: null });
  }, [activePaneDocId, location.pathname, location.state, navigate, searchParams]);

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
    if (!accessToken) {
      return;
    }
    return subscribeHubLive(accessToken, (message) => {
      if (message.type !== 'task.changed' || message.task.project_id !== project.project_id) {
        return;
      }
      void refreshViewsAndRecords();
    });
  }, [accessToken, project.project_id, refreshViewsAndRecords]);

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

  const openInspector = useCallback(async (recordId: string, options?: { mutationPaneId?: string | null }) => {
    const reqVer = ++inspectorRequestVersionRef.current;
    const mutationPaneId = options?.mutationPaneId ?? (activeTab === 'work' ? activePane?.pane_id || null : null);
    setInspectorRecordId(recordId);
    setInspectorMutationPaneId(mutationPaneId);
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
  }, [accessToken, activePane?.pane_id, activeTab, project.project_id]);

  const closeInspector = () => {
    inspectorRequestVersionRef.current += 1;
    setInspectorRecordId(null);
    setInspectorMutationPaneId(null);
    setInspectorRecord(null);
    setInspectorCommentText('');
    setInspectorBacklinks([]);
    setInspectorBacklinksError(null);
    setRelationMutationError(null);
    setRemovingRelationId(null);
    setSelectedAttachmentId(null);
  };

  const createAndOpenCaptureRecord = useCallback(
    async (intent: string | null, seedText?: string) => {
      if (quickCaptureInFlightRef.current) {
        return false;
      }
      const shouldUsePaneContext = activeTab === 'work';
      if (shouldUsePaneContext && !activePane) {
        setPaneMutationError('Open a pane before creating pane-local structured work.');
        return false;
      }
      if (shouldUsePaneContext && !activePaneCanEdit) {
        setPaneMutationError('Read-only pane. Only pane editors can create pane-originated structured work.');
        return false;
      }
      if (collections.length === 0) {
        setPaneMutationError('No collection available for quick capture in this project.');
        return false;
      }

      quickCaptureInFlightRef.current = true;
      const targetCollection = selectCaptureCollection(collections, intent);
      if (!targetCollection) {
        setPaneMutationError('No collection available for quick capture in this project.');
        quickCaptureInFlightRef.current = false;
        return false;
      }

      let created: { record_id: string };
      try {
        created = await createRecord(accessToken, project.project_id, {
          collection_id: targetCollection.collection_id,
          title: captureTitleFromSeed(seedText, intent),
          source_pane_id: shouldUsePaneContext ? activePane?.pane_id : undefined,
          source_view_id: shouldUsePaneContext ? focusedWorkViewId || undefined : undefined,
          ...(intent === 'project-task'
            ? {
                capability_types: ['task'],
                task_state: {
                  status: 'todo',
                  priority: null,
                },
              }
            : {}),
        });
      } catch (error) {
        quickCaptureInFlightRef.current = false;
        setPaneMutationError(error instanceof Error ? error.message : 'Failed to create quick capture record.');
        return false;
      }

      try {
        await refreshViewsAndRecords();
        await openInspector(created.record_id);
      } catch (error) {
        setPaneMutationError(error instanceof Error ? error.message : 'Quick capture created, but follow-up UI refresh failed.');
      } finally {
        quickCaptureInFlightRef.current = false;
      }
      return true;
    },
    [accessToken, activePane, activePaneCanEdit, activeTab, collections, focusedWorkViewId, openInspector, project.project_id, refreshViewsAndRecords],
  );

  useEffect(() => {
    if (searchParams.get('capture') !== '1') {
      return;
    }
    if (quickCaptureInFlightRef.current) {
      return;
    }

    let cancelled = false;
    const intent = searchParams.get('intent');
    const pendingDraft =
      typeof window === 'undefined'
        ? null
        : (() => {
            try {
              const raw = window.sessionStorage.getItem(PENDING_CAPTURE_DRAFT_KEY);
              if (!raw) {
                return null;
              }
              const parsed = JSON.parse(raw) as { intent?: string | null; seedText?: string };
              if ((parsed.intent ?? null) !== intent) {
                return null;
              }
              return parsed;
            } catch {
              return null;
            }
          })();
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('capture');
    nextParams.delete('intent');

    const createAndOpenCapture = async () => {
      let didRun = false;
      try {
        didRun = await createAndOpenCaptureRecord(intent, pendingDraft?.seedText);
        if (cancelled || !didRun) {
          return;
        }
      } finally {
        if (!cancelled && didRun) {
          if (typeof window !== 'undefined') {
            window.sessionStorage.removeItem(PENDING_CAPTURE_DRAFT_KEY);
          }
          setSearchParams(nextParams, { replace: true });
        }
      }
    };

    void createAndOpenCapture();

    return () => {
      cancelled = true;
    };
  }, [createAndOpenCaptureRecord, searchParams, setSearchParams]);

  useEffect(() => {
    if (!inspectorRecord || inspectorRecord.attachments.length === 0) {
      setSelectedAttachmentId(null);
      return;
    }
    setSelectedAttachmentId((current) => {
      if (current && inspectorRecord.attachments.some((attachment) => attachment.attachment_id === current)) {
        return current;
      }
      return inspectorRecord.attachments[0].attachment_id;
    });
  }, [inspectorRecord]);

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

  const onUpdatePaneFromWorkView = async (
    paneIdToUpdate: string,
    payload: { name?: string; pinned?: boolean; sort_order?: number; layout_config?: Record<string, unknown> },
  ) => {
    setPaneMutationError(null);
    try {
      const updated = await updatePane(accessToken, paneIdToUpdate, payload);
      updatePaneInState(updated);
      try {
        const nextTimeline = await listTimeline(accessToken, project.project_id);
        setTimeline(nextTimeline);
      } catch (error) {
        setPaneMutationError(
          `Pane updated, but timeline refresh failed: ${error instanceof Error ? error.message : 'unknown error'}.`,
        );
      }
    } catch (error) {
      setPaneMutationError(error instanceof Error ? error.message : 'Failed to update pane.');
      throw error;
    }
  };

  const onSaveRecordField = async (fieldId: string, rawValue: string) => {
    if (!inspectorRecord) {
      return;
    }
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can change record fields.');
      return;
    }

    setSavingValues(true);
    try {
      await setRecordValues(accessToken, inspectorRecord.record_id, {
        [fieldId]: rawValue,
      }, { mutation_context_pane_id: inspectorMutationPaneId });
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
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setRelationMutationError('Read-only pane. Only pane editors can change relations.');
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
        mutation_context_pane_id: inspectorMutationPaneId,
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
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setRelationMutationError('Read-only pane. Only pane editors can change relations.');
      return;
    }
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;
    setRelationMutationError(null);
    setRemovingRelationId(relationId);
    try {
      await removeRelation(accessToken, relationId, { mutation_context_pane_id: inspectorMutationPaneId });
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
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can manage attachments.');
      return;
    }
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;

    const form = event.currentTarget;
    const input = form.elements.namedItem('attachment-file') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      return;
    }

    setUploadingAttachment(true);
    try {
      const [base64, assetRootId] = await Promise.all([toBase64(file), ensureProjectAssetRoot()]);
      const uploaded = await uploadFile(accessToken, {
        project_id: project.project_id,
        asset_root_id: assetRootId,
        name: file.name,
        mime_type: file.type || 'application/octet-stream',
        content_base64: base64,
        path: 'Uploads',
        mutation_context_pane_id: inspectorMutationPaneId,
        metadata: {
          scope: 'project',
          attached_entity_type: 'record',
          attached_entity_id: recordId,
        },
      });
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }

      await attachFile(accessToken, {
        project_id: project.project_id,
        entity_type: 'record',
        entity_id: recordId,
        provider: uploaded.file.provider,
        asset_root_id: uploaded.file.asset_root_id,
        asset_path: uploaded.file.asset_path,
        name: uploaded.file.name,
        mime_type: uploaded.file.mime_type,
        size_bytes: uploaded.file.size_bytes,
        mutation_context_pane_id: inspectorMutationPaneId,
        metadata: {},
      });
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }

      const refreshed = await getRecordDetail(accessToken, recordId);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorRecord(refreshed);
      await refreshTrackedProjectFiles();
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setTimeline(nextTimeline);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorError(error instanceof Error ? error.message : 'Failed to attach file.');
    } finally {
      setUploadingAttachment(false);
      form.reset();
    }
  };

  const onDetachInspectorAttachment = async (attachmentId: string) => {
    if (!inspectorRecord) {
      return;
    }
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can manage attachments.');
      return;
    }
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;
    setInspectorError(null);
    try {
      await detachFile(accessToken, attachmentId, { mutation_context_pane_id: inspectorMutationPaneId });
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      const refreshed = await getRecordDetail(accessToken, recordId);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorRecord(refreshed);
      setSelectedAttachmentId((current) =>
        current === attachmentId ? refreshed.attachments[0]?.attachment_id || null : current,
      );
      const nextTimeline = await listTimeline(accessToken, project.project_id);
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setTimeline(nextTimeline);
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorError(error instanceof Error ? error.message : 'Failed to remove attachment.');
    }
  };

  const relinkInspectorAttachment = async (
    attachmentId: string,
    options?: { name?: string; metadata?: Record<string, unknown> },
  ): Promise<void> => {
    if (!inspectorRecord) {
      return;
    }
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can manage attachments.');
      return;
    }

    const attachment = inspectorRecord.attachments.find((entry) => entry.attachment_id === attachmentId);
    if (!attachment) {
      setInspectorError('Attachment no longer exists on this record.');
      return;
    }

    setInspectorError(null);
    const requestVersion = inspectorRequestVersionRef.current;
    const recordId = inspectorRecord.record_id;
    const attached = await attachFile(accessToken, {
      project_id: project.project_id,
      entity_type: 'record',
      entity_id: recordId,
      provider: attachment.provider,
      asset_root_id: attachment.asset_root_id,
      asset_path: attachment.asset_path,
      name: options?.name || attachment.name,
      mime_type: attachment.mime_type,
      size_bytes: attachment.size_bytes,
      mutation_context_pane_id: inspectorMutationPaneId,
      metadata: options?.metadata || attachment.metadata || {},
    });
    if (inspectorRequestVersionRef.current !== requestVersion) {
      try {
        await detachFile(accessToken, attached.attachment_id, { mutation_context_pane_id: inspectorMutationPaneId });
      } catch {
        // Best-effort rollback for stale inspector state.
      }
      return;
    }
    try {
      await detachFile(accessToken, attachmentId, { mutation_context_pane_id: inspectorMutationPaneId });
    } catch (error) {
      try {
        await detachFile(accessToken, attached.attachment_id, { mutation_context_pane_id: inspectorMutationPaneId });
      } catch {
        throw new Error('Failed to update attachment and roll back the replacement copy.');
      }
      throw error;
    }
    if (inspectorRequestVersionRef.current !== requestVersion) {
      return;
    }
    const refreshed = await getRecordDetail(accessToken, recordId);
    if (inspectorRequestVersionRef.current !== requestVersion) {
      return;
    }
    setInspectorRecord(refreshed);
    setSelectedAttachmentId(attached.attachment_id);
    const nextTimeline = await listTimeline(accessToken, project.project_id);
    if (inspectorRequestVersionRef.current !== requestVersion) {
      return;
    }
    setTimeline(nextTimeline);
  };

  const onRenameInspectorAttachment = async (attachmentId: string, nextName: string) => {
    const requestVersion = inspectorRequestVersionRef.current;
    const trimmed = nextName.trim();
    if (!trimmed || !inspectorRecord) {
      return;
    }
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can manage attachments.');
      return;
    }
    const attachment = inspectorRecord.attachments.find((entry) => entry.attachment_id === attachmentId);
    if (!attachment || attachment.name === trimmed) {
      return;
    }
    try {
      await relinkInspectorAttachment(attachmentId, { name: trimmed });
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorError(error instanceof Error ? error.message : 'Failed to rename attachment.');
    }
  };

  const onMoveInspectorAttachment = async (attachmentId: string, paneIdToMove: string) => {
    const requestVersion = inspectorRequestVersionRef.current;
    if (!inspectorRecord) {
      return;
    }
    if (!inspectorMutationPaneCanEdit || !inspectorMutationPaneId) {
      setInspectorError('Read-only pane. Only pane editors can manage attachments.');
      return;
    }
    const attachment = inspectorRecord.attachments.find((entry) => entry.attachment_id === attachmentId);
    if (!attachment) {
      return;
    }
    const nextMetadata = {
      ...attachment.metadata,
      pane_id: paneIdToMove,
    };
    try {
      await relinkInspectorAttachment(attachmentId, {
        metadata: nextMetadata,
      });
    } catch (error) {
      if (inspectorRequestVersionRef.current !== requestVersion) {
        return;
      }
      setInspectorError(error instanceof Error ? error.message : 'Failed to move attachment.');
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

    setUploadingDocAsset(true);
    try {
      const [base64, assetRootId] = await Promise.all([toBase64(file), ensureProjectAssetRoot()]);
      const uploaded = await uploadFile(accessToken, {
        project_id: project.project_id,
        asset_root_id: assetRootId,
        name: file.name,
        mime_type: file.type || 'application/octet-stream',
        content_base64: base64,
        path: 'Uploads',
        metadata: {
          scope: 'project',
          attached_entity_type: 'doc',
          attached_entity_id: activePaneDocId,
        },
      });

      setPendingDocAssetEmbed({
        embed_id: `embed-${Date.now()}`,
        label: uploaded.file.name,
        reference: uploaded.file.proxy_url,
      });
      await refreshTrackedProjectFiles();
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

  const onOpenNotification = (notification: (typeof notifications)[number]) => {
    const destination = buildNotificationDestinationHref({
      projectId: notification.project_id || null,
      entityType: notification.entity_type,
      entityId: notification.entity_id,
      payload: notification.payload || {},
      fallbackHref: notification.project_id ? `/projects/${encodeURIComponent(notification.project_id)}/work` : '/projects',
    });
    const hasPaneDestination = destination.includes('/work/');
    const routesToHubTask = destination.startsWith('/projects?task_id=');
    const matchesCurrentProject = notification.project_id === project.project_id;
    if (notification.entity_type === 'record' && matchesCurrentProject && !hasPaneDestination && !routesToHubTask) {
      void openInspector(notification.entity_id);
      return;
    }
    navigate(destination);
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

  const onCreateAutomationRule = async (payload: {
    name: string;
    enabled: boolean;
    trigger_json: Record<string, unknown>;
    actions_json: unknown[];
  }) => {
    await createAutomationRule(accessToken, project.project_id, {
      name: payload.name,
      enabled: payload.enabled,
      trigger_json: payload.trigger_json,
      actions_json: payload.actions_json,
    });
    await refreshToolsData();
  };

  const onUpdateAutomationRule = async (
    ruleId: string,
    payload: {
      name?: string;
      enabled?: boolean;
      trigger_json?: Record<string, unknown>;
      actions_json?: unknown[];
    },
  ) => {
    await updateAutomationRule(accessToken, ruleId, payload);
    await refreshToolsData();
  };

  const onDeleteAutomationRule = async (ruleId: string) => {
    await deleteAutomationRule(accessToken, ruleId);
    await refreshToolsData();
  };

  const onToggleAutomationRule = async (ruleId: string, enabled: boolean) => {
    await updateAutomationRule(accessToken, ruleId, { enabled });
    await refreshToolsData();
  };

  const ensureProjectAssetRoot = useCallback(async () => {
    const existing = assetRoots[0];
    if (existing) {
      return existing.asset_root_id;
    }

    if (pendingAssetRootRef.current) {
      return pendingAssetRootRef.current;
    }

    pendingAssetRootRef.current = (async () => {
      const refreshedRoots = await listAssetRoots(accessToken, project.project_id);
      if (refreshedRoots[0]) {
        setAssetRoots(refreshedRoots);
        return refreshedRoots[0].asset_root_id;
      }

      const created = await createAssetRoot(accessToken, project.project_id, {
        provider: 'nextcloud',
        root_path: `/Projects/${slugifyPathSegment(project.name)}-${project.project_id.slice(-6)}`,
      });
      const nextRoots = await listAssetRoots(accessToken, project.project_id);
      setAssetRoots(nextRoots);
      return nextRoots[0]?.asset_root_id || created.asset_root_id;
    })();

    try {
      return await pendingAssetRootRef.current;
    } finally {
      pendingAssetRootRef.current = null;
    }
  }, [accessToken, assetRoots, project.name, project.project_id]);

  const refreshTrackedProjectFiles = useCallback(async () => {
    const files = await listTrackedFiles(accessToken, project.project_id, { scope: 'project' });
    setTrackedProjectFiles(files.map(trackedFileToModuleItem));
  }, [accessToken, project.project_id]);

  const refreshTrackedPaneFiles = useCallback(
    async (paneIdToLoad: string) => {
      const files = await listTrackedFiles(accessToken, project.project_id, {
        scope: 'pane',
        pane_id: paneIdToLoad,
      });
      setTrackedPaneFilesByPaneId((current) => ({
        ...current,
        [paneIdToLoad]: files.map(trackedFileToModuleItem),
      }));
    },
    [accessToken, project.project_id],
  );

  useEffect(() => {
    return () => {
      for (const timer of Object.values(fileUploadTimersRef.current)) {
        window.clearInterval(timer);
      }
      fileUploadTimersRef.current = {};
    };
  }, []);

  const updatePendingPaneFile = useCallback(
    (paneIdToUpdate: string, fileId: string, mapFn: (current: FilesModuleItem) => FilesModuleItem) => {
      setPendingPaneFilesByPaneId((current) => {
        const paneFiles = current[paneIdToUpdate] ?? [];
        const nextPaneFiles = paneFiles.map((item) => (item.id === fileId ? mapFn(item) : item));
        return {
          ...current,
          [paneIdToUpdate]: nextPaneFiles,
        };
      });
    },
    [],
  );

  const updatePendingProjectFile = useCallback((fileId: string, mapFn: (current: FilesModuleItem) => FilesModuleItem) => {
    setPendingProjectFiles((current) => current.map((item) => (item.id === fileId ? mapFn(item) : item)));
  }, []);

  const removePendingPaneFile = useCallback((paneIdToUpdate: string, fileId: string) => {
    setPendingPaneFilesByPaneId((current) => ({
      ...current,
      [paneIdToUpdate]: (current[paneIdToUpdate] ?? []).filter((item) => item.id !== fileId),
    }));
  }, []);

  const removePendingProjectFile = useCallback((fileId: string) => {
    setPendingProjectFiles((current) => current.filter((item) => item.id !== fileId));
  }, []);

  useEffect(() => {
    void refreshTrackedProjectFiles();
  }, [refreshTrackedProjectFiles]);

  useEffect(() => {
    if (!activePane) {
      return;
    }
    void refreshTrackedPaneFiles(activePane.pane_id);
  }, [activePane, refreshTrackedPaneFiles]);

  useEffect(() => {
    if (activeTab !== 'work' || !focusedWorkViewId || !focusedWorkView) {
      setFocusedWorkViewData(null);
      setFocusedWorkViewError(null);
      setFocusedWorkViewLoading(false);
      return;
    }
    if (focusedWorkView.type === 'kanban') {
      setFocusedWorkViewData(null);
      setFocusedWorkViewError(null);
      setFocusedWorkViewLoading(false);
      return;
    }

    const cachedTableView = tableViewDataById[focusedWorkViewId];
    if (focusedWorkView.type === 'table' && cachedTableView) {
      setFocusedWorkViewData({
        view: focusedWorkView,
        schema: cachedTableView.schema,
        records: cachedTableView.records,
        next_cursor: null,
      });
      setFocusedWorkViewError(cachedTableView.error ?? null);
      setFocusedWorkViewLoading(false);
      return;
    }

    let cancelled = false;
    setFocusedWorkViewLoading(true);
    setFocusedWorkViewError(null);
    const loadFocusedView = async () => {
      let cursor: string | null = null;
      let remainingPages = 20;
      let latestResult: Awaited<ReturnType<typeof queryView>> | null = null;
      const records: HubRecordSummary[] = [];

      do {
        const result = await queryView(accessToken, {
          view_id: focusedWorkViewId,
          pagination: {
            cursor,
            limit: 200,
          },
        });
        latestResult = result;
        records.push(...result.records);
        cursor = result.next_cursor;
        remainingPages -= 1;
      } while (cursor && remainingPages > 0);

      if (!latestResult) {
        return null;
      }

      return {
        ...latestResult,
        records,
        next_cursor: cursor,
      };
    };

    void loadFocusedView()
      .then((result) => {
        if (!cancelled) {
          setFocusedWorkViewData(result);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setFocusedWorkViewData(null);
          setFocusedWorkViewError(error instanceof Error ? error.message : 'Failed to load the selected view.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setFocusedWorkViewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, activeTab, focusedWorkView, focusedWorkViewId, tableViewDataById]);

  const onUploadProjectFiles = useCallback(
    (nextFiles: File[]) => {
      if (nextFiles.length === 0) {
        return;
      }

      const startedAt = new Date().toLocaleString();
      const startedAtTimestamp = Date.now();
      const queued = nextFiles.map((file) => ({
        localFile: file,
        item: {
          id: `project-file-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          name: file.name,
          ext: fileExt(file.name),
          sizeLabel: formatFileSize(file.size),
          uploadedAt: startedAt,
          uploadedAtTimestamp: startedAtTimestamp,
          uploadProgress: 1,
          sizeBytes: file.size,
        } satisfies FilesModuleItem,
      }));

      setPendingProjectFiles((current) => [...queued.map((entry) => entry.item), ...current]);

      for (const entry of queued) {
        const timer = window.setInterval(() => {
          updatePendingProjectFile(entry.item.id, (current) => {
            if (current.uploadProgress === undefined || current.uploadProgress >= 90) {
              return current;
            }
            return {
              ...current,
              uploadProgress: Math.min(90, current.uploadProgress + 4 + Math.floor(Math.random() * 8)),
            };
          });
        }, 180);
        fileUploadTimersRef.current[entry.item.id] = timer;

        void (async () => {
          try {
            const [base64, assetRootId] = await Promise.all([toBase64(entry.localFile), ensureProjectAssetRoot()]);
            const uploaded = await uploadFile(accessToken, {
              project_id: project.project_id,
              asset_root_id: assetRootId,
              name: entry.localFile.name,
              mime_type: entry.localFile.type || 'application/octet-stream',
              content_base64: base64,
              path: 'Project Files',
              metadata: {
                scope: 'project',
              },
            });

            updatePendingProjectFile(entry.item.id, (current) => ({
              ...current,
              uploadProgress: 100,
              uploadedAt: new Date().toLocaleString(),
              uploadedAtTimestamp: Date.now(),
              sizeLabel: formatFileSize(uploaded.file.size_bytes),
              sizeBytes: uploaded.file.size_bytes,
              openUrl: uploaded.file.proxy_url,
              thumbnailUrl: uploaded.file.proxy_url,
            }));

            await refreshTrackedProjectFiles();
            window.setTimeout(() => {
              removePendingProjectFile(entry.item.id);
            }, 450);
          } catch (error) {
            updatePendingProjectFile(entry.item.id, (current) => ({
              ...current,
              uploadProgress: undefined,
              uploadedAt: 'Upload failed',
              uploadedAtTimestamp: current.uploadedAtTimestamp ?? Date.now(),
            }));
            setRecordsError(error instanceof Error ? error.message : 'File upload failed.');
          } finally {
            const trackedTimer = fileUploadTimersRef.current[entry.item.id];
            if (trackedTimer) {
              window.clearInterval(trackedTimer);
              delete fileUploadTimersRef.current[entry.item.id];
            }
          }
        })();
      }
    },
    [accessToken, ensureProjectAssetRoot, refreshTrackedProjectFiles, removePendingProjectFile, project.project_id, updatePendingProjectFile],
  );

  const onUploadPaneFiles = useCallback(
    (nextFiles: File[]) => {
      if (!activePane || nextFiles.length === 0) {
        return;
      }

      const paneIdForUpload = activePane.pane_id;
      const panePath = `Pane Files/${paneIdForUpload}`;
      const startedAt = new Date().toLocaleString();
      const startedAtTimestamp = Date.now();
      const queued = nextFiles.map((file) => ({
        localFile: file,
        item: {
          id: `pane-file-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          name: file.name,
          ext: fileExt(file.name),
          sizeLabel: formatFileSize(file.size),
          uploadedAt: startedAt,
          uploadedAtTimestamp: startedAtTimestamp,
          uploadProgress: 1,
          sizeBytes: file.size,
        } satisfies FilesModuleItem,
      }));

      setPendingPaneFilesByPaneId((current) => ({
        ...current,
        [paneIdForUpload]: [...queued.map((entry) => entry.item), ...(current[paneIdForUpload] ?? [])],
      }));

      for (const entry of queued) {
        const timer = window.setInterval(() => {
          updatePendingPaneFile(paneIdForUpload, entry.item.id, (current) => {
            if (current.uploadProgress === undefined || current.uploadProgress >= 90) {
              return current;
            }
            return {
              ...current,
              uploadProgress: Math.min(90, current.uploadProgress + 4 + Math.floor(Math.random() * 8)),
            };
          });
        }, 180);
        fileUploadTimersRef.current[entry.item.id] = timer;

        void (async () => {
          try {
            const [base64, assetRootId] = await Promise.all([toBase64(entry.localFile), ensureProjectAssetRoot()]);
            const uploaded = await uploadFile(accessToken, {
              project_id: project.project_id,
              asset_root_id: assetRootId,
              name: entry.localFile.name,
              mime_type: entry.localFile.type || 'application/octet-stream',
              content_base64: base64,
              path: panePath,
              metadata: {
                scope: 'pane',
                pane_id: paneIdForUpload,
                pane_name: activePane.name,
              },
            });

            updatePendingPaneFile(paneIdForUpload, entry.item.id, (current) => ({
              ...current,
              uploadProgress: 100,
              uploadedAt: new Date().toLocaleString(),
              uploadedAtTimestamp: Date.now(),
              sizeLabel: formatFileSize(uploaded.file.size_bytes),
              sizeBytes: uploaded.file.size_bytes,
              openUrl: uploaded.file.proxy_url,
              thumbnailUrl: uploaded.file.proxy_url,
            }));

            await Promise.all([refreshTrackedProjectFiles(), refreshTrackedPaneFiles(paneIdForUpload)]);
            window.setTimeout(() => {
              removePendingPaneFile(paneIdForUpload, entry.item.id);
            }, 450);
          } catch (error) {
            updatePendingPaneFile(paneIdForUpload, entry.item.id, (current) => ({
              ...current,
              uploadProgress: undefined,
              uploadedAt: 'Upload failed',
              uploadedAtTimestamp: current.uploadedAtTimestamp ?? Date.now(),
            }));
            setRecordsError(error instanceof Error ? error.message : 'File upload failed.');
          } finally {
            const trackedTimer = fileUploadTimersRef.current[entry.item.id];
            if (trackedTimer) {
              window.clearInterval(trackedTimer);
              delete fileUploadTimersRef.current[entry.item.id];
            }
          }
        })();
      }
    },
    [
      accessToken,
      activePane,
      ensureProjectAssetRoot,
      project.project_id,
      refreshTrackedPaneFiles,
      refreshTrackedProjectFiles,
      removePendingPaneFile,
      updatePendingPaneFile,
    ],
  );

  const onOpenPaneFile = useCallback(
    (file: FilesModuleItem) => {
      if (file.openUrl) {
        window.open(file.openUrl, '_blank', 'noopener');
      }
    },
    [],
  );

  const onMoveKanbanRecord = useCallback(
    async (viewId: string, recordId: string, nextGroup: string, mutationPaneId: string | null) => {
      const mutationPane = mutationPaneId ? panes.find((pane) => pane.pane_id === mutationPaneId) || null : null;
      if (!mutationPane || !paneCanEditForUser(mutationPane, sessionUserId)) {
        setRecordsError('Open an editable pane before moving cards.');
        return;
      }
      const groupFieldId = kanbanRuntimeByViewId[viewId]?.groupFieldId;
      if (!groupFieldId) {
        return;
      }
      try {
        const nextGroupValue = nextGroup === KANBAN_UNASSIGNED_ID ? null : nextGroup || null;
        await setRecordValues(accessToken, recordId, {
          [groupFieldId]: nextGroupValue,
        }, { mutation_context_pane_id: mutationPane.pane_id });
        await refreshViewsAndRecords();
        const nextTimeline = await listTimeline(accessToken, project.project_id);
        setTimeline(nextTimeline);
      } catch (error) {
        setRecordsError(error instanceof Error ? error.message : 'Failed to move kanban card.');
      }
    },
    [accessToken, kanbanRuntimeByViewId, panes, project.project_id, refreshViewsAndRecords, sessionUserId, setTimeline],
  );

  const paneFiles = useMemo(() => {
    if (!activePane) {
      return [];
    }
    const combined = [...(pendingPaneFilesByPaneId[activePane.pane_id] ?? []), ...(trackedPaneFilesByPaneId[activePane.pane_id] ?? [])];
    return combined.sort((left, right) => {
      const leftTime = left.uploadedAtTimestamp ?? Number(new Date(left.uploadedAt));
      const rightTime = right.uploadedAtTimestamp ?? Number(new Date(right.uploadedAt));
      const safeLeft = Number.isFinite(leftTime) ? leftTime : Number.NEGATIVE_INFINITY;
      const safeRight = Number.isFinite(rightTime) ? rightTime : Number.NEGATIVE_INFINITY;
      return safeRight - safeLeft;
    });
  }, [activePane, pendingPaneFilesByPaneId, trackedPaneFilesByPaneId]);
  const modulesEnabled = useMemo(
    () => (activePane ? readLayoutBool(activePane.layout_config, 'modules_enabled', true) : true),
    [activePane],
  );
  const workspaceEnabled = useMemo(
    () => (activePane ? readLayoutBool(activePane.layout_config, 'workspace_enabled', true) : true),
    [activePane],
  );

  const projectFiles = useMemo(
    () =>
      [...pendingProjectFiles, ...trackedProjectFiles]
        .sort((left, right) => {
          const leftTime = left.uploadedAtTimestamp ?? Number(new Date(left.uploadedAt));
          const rightTime = right.uploadedAtTimestamp ?? Number(new Date(right.uploadedAt));
          const safeLeft = Number.isFinite(leftTime) ? leftTime : Number.NEGATIVE_INFINITY;
          const safeRight = Number.isFinite(rightTime) ? rightTime : Number.NEGATIVE_INFINITY;
          return safeRight - safeLeft;
        }),
    [pendingProjectFiles, trackedProjectFiles],
  );

  const timelineClusters = useMemo<TimelineCluster[]>(() => {
    const buckets = new Map<string, TimelineCluster['items']>();
    const orderedKeys: string[] = [];

    for (const item of timeline) {
      const date = new Date(item.created_at);
      const key = date.toDateString();
      if (!buckets.has(key)) {
        buckets.set(key, []);
        orderedKeys.push(key);
      }

      const type = timelineTypeFromEvent(item.event_type);
      const summary = item.summary_json && typeof item.summary_json === 'object' ? item.summary_json : {};
      const summaryMessage = typeof summary.message === 'string' ? summary.message.trim() : '';
      const message = summaryMessage || item.event_type.replace(/_/g, ' ');

      buckets.get(key)?.push({
        id: item.timeline_event_id,
        type,
        label: message,
        timestamp: date.toLocaleString(),
        timestampRelative: relativeTime(item.created_at),
        dotColor: timelineDotColor[type],
        linkedRecordId: item.primary_entity_type === 'record' ? item.primary_entity_id : undefined,
        linkedRecordType: item.primary_entity_type === 'record' ? item.primary_entity_type : undefined,
      });
    }

    return orderedKeys.map((key) => ({
      date: key,
      items: buckets.get(key) ?? [],
    }));
  }, [timeline]);

  const toggleTimelineFilter = useCallback((type: TimelineEventType) => {
    setTimelineFilters((current) => (current.includes(type) ? current.filter((item) => item !== type) : [...current, type]));
  }, []);

  const tableViews = useMemo(
    () => views.filter((view) => view.type === 'table').map((view) => ({ view_id: view.view_id, name: view.name })),
    [views],
  );
  const kanbanViews = useMemo(
    () => views.filter((view) => view.type === 'kanban').map((view) => ({ view_id: view.view_id, name: view.name })),
    [views],
  );
  useEffect(() => {
    const requestedKanbanViewId = searchParams.get('kanban_view_id') || '';
    if (requestedKanbanViewId && kanbanViews.some((view) => view.view_id === requestedKanbanViewId)) {
      setSelectedOverviewKanbanViewId(requestedKanbanViewId);
    }
  }, [kanbanViews, searchParams]);
  useEffect(() => {
    setSelectedOverviewKanbanViewId((current) => {
      if (current && kanbanViews.some((view) => view.view_id === current)) {
        return current;
      }
      return kanbanViews[0]?.view_id || '';
    });
  }, [kanbanViews]);
  const tableViewRuntimeDataById = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(tableViewDataById).map(([viewId, data]) => [
          viewId,
          {
            ...data,
            loading: tableLoading || data.loading,
          },
        ]),
      ),
    [tableLoading, tableViewDataById],
  );
  const kanbanRuntimeDataByViewId = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(kanbanRuntimeByViewId).map(([viewId, data]) => [
          viewId,
          {
            ...data,
            loading: kanbanLoading || data.loading,
          },
        ]),
      ),
    [kanbanLoading, kanbanRuntimeByViewId],
  );
  const overviewKanbanViewId = selectedOverviewKanbanViewId || kanbanViews[0]?.view_id || '';
  const overviewKanbanRuntime = overviewKanbanViewId ? kanbanRuntimeDataByViewId[overviewKanbanViewId] : undefined;
  useEffect(() => {
    if (activeTab === 'overview') {
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.set('view', overviewView);
        if (overviewView === 'kanban' && overviewKanbanViewId) {
          next.set('kanban_view_id', overviewKanbanViewId);
        } else {
          next.delete('kanban_view_id');
        }
        return next;
      }, { replace: true });
    }
  }, [activeTab, overviewKanbanViewId, overviewView, setSearchParams]);
  const allTableRecords = useMemo(() => {
    const byId = new Map<string, HubRecordSummary>();
    for (const data of Object.values(tableViewRuntimeDataById)) {
      for (const record of data.records) {
        byId.set(record.record_id, record);
      }
    }
    return [...byId.values()];
  }, [tableViewRuntimeDataById]);

  const workViewModuleRuntime = useMemo<WorkViewModuleRuntime>(
    () => ({
      table: {
        views: tableViews,
        defaultViewId: tableViews[0]?.view_id || null,
        dataByViewId: tableViewRuntimeDataById,
      },
      kanban: {
        views: kanbanViews,
        defaultViewId: kanbanViews[0]?.view_id || null,
        dataByViewId: kanbanRuntimeDataByViewId,
        onMoveRecord: (viewId, recordId, nextGroup) => {
          void onMoveKanbanRecord(viewId, recordId, nextGroup, activePane?.pane_id ?? null);
        },
      },
      calendar: {
        events: calendarEvents,
        loading: calendarLoading,
        scope: calendarMode,
        onScopeChange: setCalendarMode,
      },
      files: {
        paneFiles,
        projectFiles,
        onUploadPaneFiles,
        onUploadProjectFiles,
        onOpenFile: onOpenPaneFile,
      },
      quickThoughts: {
        storageKeyBase: `hub:quick-thoughts:${project.project_id}`,
        legacyStorageKeyBase: `hub:capture:${project.project_id}`,
      },
      timeline: {
        clusters: timelineClusters,
        activeFilters: timelineFilters,
        loading: false,
        hasMore: false,
        onFilterToggle: toggleTimelineFilter,
        onLoadMore: () => {
          void refreshProjectData();
        },
        onItemClick: (recordId) => {
          void openInspector(recordId);
        },
      },
    }),
    [
      calendarEvents,
      calendarLoading,
      calendarMode,
      kanbanRuntimeDataByViewId,
      kanbanViews,
      activePane?.pane_id,
      onMoveKanbanRecord,
      onOpenPaneFile,
      onUploadPaneFiles,
      onUploadProjectFiles,
      paneFiles,
      project.project_id,
      projectFiles,
      tableViewRuntimeDataById,
      tableViews,
      timelineClusters,
      timelineFilters,
      toggleTimelineFilter,
      refreshProjectData,
      openInspector,
    ],
  );

  const tasksOverviewRows = projectTasks.tasks;

  const availableRecordTypes = useMemo(() => {
    const names = collections.map((collection) => collection.name.trim()).filter((name) => name.length > 0);
    return names.length > 0 ? names : ['record'];
  }, [collections]);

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
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Project space tabs">
        <button
          type="button"
          onClick={() => navigate(`/projects/${project.project_id}/overview`)}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            activeTab === 'overview' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={activeTab === 'overview'}
          aria-current={activeTab === 'overview' ? 'page' : undefined}
        >
          Overview
        </button>
        <button
          type="button"
          onClick={() => navigate(`/projects/${project.project_id}/work/${activePane?.pane_id || ''}`)}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            activeTab === 'work' && !openedFromPinned ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={activeTab === 'work' && !openedFromPinned}
          aria-current={activeTab === 'work' && !openedFromPinned ? 'page' : undefined}
        >
          Work
        </button>

        {pinnedPanes.map((pane) => {
          const selected = paneId === pane.pane_id && openedFromPinned;
          return (
            <button
              key={pane.pane_id}
              type="button"
              onClick={() => navigate(`/projects/${project.project_id}/work/${pane.pane_id}?pinned=1`)}
              className={`rounded-panel px-3 py-1.5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                selected ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
              }`}
              role="tab"
              aria-selected={selected}
              aria-current={selected ? 'page' : undefined}
              aria-label={`Open pinned pane ${pane.name}`}
            >
              <span className="flex flex-col items-center leading-tight">
                <span>{pane.name}</span>
                <span className={selected ? 'mt-1 h-1 w-1 rounded-full bg-on-primary' : 'mt-1 h-1 w-1 rounded-full bg-muted'} aria-hidden="true" />
              </span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => navigate(`/projects/${project.project_id}/tools`)}
          className={`rounded-panel px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            activeTab === 'tools' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
          }`}
          role="tab"
          aria-selected={activeTab === 'tools'}
          aria-current={activeTab === 'tools' ? 'page' : undefined}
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
        <section className="space-y-4">
          <header className="rounded-panel border border-subtle bg-elevated p-4">
            <h2 className="heading-2 text-primary">{project.name}</h2>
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
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Overview views">
              <button
                type="button"
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold ${
                  overviewView === 'timeline' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('timeline')}
              >
                Timeline
              </button>
              <button
                type="button"
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold ${
                  overviewView === 'calendar' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('calendar')}
              >
                Calendar
              </button>
              <button
                type="button"
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold ${
                  overviewView === 'tasks' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('tasks')}
              >
                Tasks
              </button>
              <button
                type="button"
                className={`rounded-panel px-3 py-1.5 text-sm font-semibold ${
                  overviewView === 'kanban' ? 'bg-primary text-on-primary' : 'border border-border-muted text-primary'
                }`}
                onClick={() => setOverviewView('kanban')}
              >
                Kanban
              </button>
            </div>
          </div>

          {overviewView === 'timeline' ? (
            <section className="rounded-panel border border-subtle bg-elevated p-4">
              <h2 className="heading-3 text-primary">Project Timeline</h2>
              <div className="mt-3">
                <TimelineFeed
                  clusters={timelineClusters}
                  activeFilters={timelineFilters}
                  isLoading={false}
                  hasMore={false}
                  onFilterToggle={toggleTimelineFilter}
                  onLoadMore={() => {
                    void refreshProjectData();
                  }}
                  onItemClick={(recordId) => {
                    void openInspector(recordId);
                  }}
                />
              </div>
            </section>
          ) : null}

          {overviewView === 'calendar' ? (
            <section className="rounded-panel border border-subtle bg-elevated p-4">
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
            <section className="rounded-panel border border-subtle bg-elevated p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="heading-3 text-primary">Project Tasks</h2>
                <span className="text-xs text-muted">
                  {projectTasksLoading && tasksOverviewRows.length === 0
                    ? 'Loading...'
                    : `${tasksOverviewRows.length}${projectTasks.next_cursor ? '+' : ''} loaded`}
                </span>
              </div>
              {projectTasksError ? (
                <p className="mt-2 text-sm text-danger" role="alert">
                  {projectTasksError}
                </p>
              ) : null}
              {tasksOverviewRows.length === 0 && projectTasksLoading ? (
                <p className="mt-2 text-sm text-muted">Loading structured tasks...</p>
              ) : tasksOverviewRows.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No structured tasks yet. Create a task record from Work or quick capture.</p>
              ) : (
                <div className="mt-2 space-y-2">
                  <ul className="space-y-2">
                  {tasksOverviewRows.map((task) => (
                    <li key={task.record_id} className="rounded-panel border border-border-muted p-2">
                      <button
                        type="button"
                        className="w-full text-left"
                        onClick={() => void openInspector(task.record_id)}
                      >
                        <span className="block text-sm font-semibold text-text">{task.title}</span>
                        <span className="mt-1 block text-xs text-muted">
                          {task.task_state.status}
                          {task.task_state.priority ? ` · ${task.task_state.priority}` : ''}
                          {task.origin_kind !== 'project' ? ` · ${task.origin_kind}` : ''}
                          {task.assignments.length > 0 ? ` · ${task.assignments.length} assignee${task.assignments.length === 1 ? '' : 's'}` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                  </ul>
                  {projectTasksLoadingMore ? <p className="text-xs text-muted">Loading the next task batch...</p> : null}
                  {projectTasks.next_cursor ? <div ref={projectTasksSentinelRef} className="h-2 w-full" aria-hidden="true" /> : null}
                </div>
              )}
            </section>
          ) : null}

          {overviewView === 'kanban' ? (
            <section className="rounded-panel border border-subtle bg-elevated p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="heading-3 text-primary">Project Kanban</h2>
                {kanbanViews.length > 0 ? (
                  <label className="text-xs text-muted">
                    Source view
                    <select
                      value={overviewKanbanViewId}
                      onChange={(event) => setSelectedOverviewKanbanViewId(event.target.value)}
                      className="ml-2 rounded-panel border border-border-muted bg-surface px-2 py-1 text-xs text-text"
                    >
                      {kanbanViews.map((view) => (
                        <option key={view.view_id} value={view.view_id}>
                          {view.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
              {kanbanViews.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No kanban views are configured for this project yet.</p>
              ) : (
                <div className="mt-3">
                  <Suspense fallback={<ModuleLoadingState label="Loading kanban module" rows={5} />}>
                    <KanbanModuleSkin
                      groups={overviewKanbanRuntime?.groups || []}
                      groupOptions={overviewKanbanRuntime?.groupOptions || []}
                      loading={overviewKanbanRuntime?.loading ?? false}
                      groupingConfigured={overviewKanbanRuntime?.groupingConfigured ?? false}
                      readOnly
                      groupingMessage={overviewKanbanRuntime?.groupingMessage}
                      metadataFieldIds={overviewKanbanRuntime?.metadataFieldIds}
                      onOpenRecord={(recordId) => {
                        void openInspector(recordId);
                      }}
                      onMoveRecord={() => {}}
                    />
                  </Suspense>
                </div>
              )}
            </section>
          ) : null}
        </section>
      ) : null}

      {activeTab === 'work' ? (
        <section className="space-y-4">
          <div className="rounded-panel border border-subtle bg-elevated p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="heading-3 text-primary">Work Panes</h2>
                <p className="mt-1 text-sm text-muted">Editable panes stay in the main list. Read-only panes stay available behind Other panes.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {openedFromPinned ? (
                  <button
                    type="button"
                    className="rounded-control border border-border-muted px-2 py-1 text-xs font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    onClick={() => setShowPaneSwitcher((current) => !current)}
                    aria-label={showPaneSwitcher ? 'Hide pane switcher' : 'Show pane switcher'}
                  >
                    {showPaneSwitcher ? 'Hide pane switcher' : 'Show pane switcher'}
                  </button>
                ) : null}
                {readOnlyPanes.length > 0 ? (
                  <button
                    type="button"
                    className="rounded-control border border-border-muted px-2 py-1 text-xs font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    onClick={() => setShowOtherPanes((current) => !current)}
                  >
                    {showOtherPanes ? 'Hide other panes' : `Other panes (${readOnlyPanes.length})`}
                  </button>
                ) : null}
              </div>
            </div>

            {showPaneSwitcher ? (
              <div className="mt-3 space-y-3">
                <PaneSwitcher
                  panes={editablePanes.map((pane, index) => ({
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

                {showOtherPanes ? (
                  <div className="rounded-panel border border-border-muted bg-surface p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Other panes</h3>
                      <input
                        value={otherPaneQuery}
                        onChange={(event) => setOtherPaneQuery(event.target.value)}
                        className="rounded-panel border border-border-muted bg-surface-elevated px-2 py-1 text-xs text-text"
                        placeholder="Search panes"
                        aria-label="Search read-only panes"
                      />
                    </div>
                    <div className="mt-3 space-y-2">
                      {filteredReadOnlyPanes.length === 0 ? (
                        <p className="text-sm text-muted">No matching read-only panes.</p>
                      ) : (
                        filteredReadOnlyPanes.map((pane) => (
                          <button
                            key={pane.pane_id}
                            type="button"
                            onClick={() => navigate(`/projects/${project.project_id}/work/${pane.pane_id}`)}
                            className="flex w-full items-center justify-between rounded-panel border border-border-muted px-3 py-2 text-left"
                          >
                            <span className="text-sm font-medium text-text">{pane.name}</span>
                            <span className="text-xs text-muted">Read only</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ) : null}

                <details className="rounded-panel border border-border-muted bg-surface p-3">
                  <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">Editable pane management</summary>
                  <div className="mt-3 space-y-2">
                    {editablePanes.map((pane) => (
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
                            {editablePanes.length > 1 ? (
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
              <p className="mt-3 text-xs text-muted">Pane switcher hidden. Use the focusable toggle above to reveal it.</p>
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

          {paneId && !hasRequestedPane ? (
            <AccessDeniedView message="Pane not found in this project." />
          ) : (
            <>
              {focusedWorkView ? (
                <section className="rounded-panel border border-subtle bg-elevated p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="heading-3 text-primary">Focused View: {focusedWorkView.name}</h3>
                      <p className="text-sm text-muted">Opened from an embedded doc view.</p>
                    </div>
                    <button
                      type="button"
                      className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                      onClick={() => {
                        setSearchParams((current) => {
                          const next = new URLSearchParams(current);
                          next.delete('view_id');
                          return next;
                        }, { replace: true });
                      }}
                    >
                      Close focused view
                    </button>
                  </div>

                  {focusedWorkView.type === 'kanban' ? (
                    <div className="mt-3">
                      <Suspense fallback={<ModuleLoadingState label="Loading kanban module" rows={5} />}>
                        <KanbanModuleSkin
                          groups={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.groups || []}
                          groupOptions={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.groupOptions || []}
                          loading={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.loading ?? false}
                          groupingConfigured={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.groupingConfigured ?? false}
                          readOnly={!activePaneCanEdit}
                          groupingMessage={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.groupingMessage}
                          metadataFieldIds={kanbanRuntimeDataByViewId[focusedWorkView.view_id]?.metadataFieldIds}
                          onOpenRecord={(recordId) => {
                            void openInspector(recordId);
                          }}
                          onMoveRecord={(recordId, nextGroup) => {
                            if (activePaneCanEdit) {
                              void onMoveKanbanRecord(focusedWorkView.view_id, recordId, nextGroup, activePane?.pane_id ?? null);
                            }
                          }}
                        />
                      </Suspense>
                    </div>
                  ) : (
                    <div className="mt-3">
                      {focusedWorkViewError ? <InlineNotice variant="danger" title="Focused view unavailable">{focusedWorkViewError}</InlineNotice> : null}
                      <Suspense fallback={<ModuleLoadingState label="Loading table module" rows={6} />}>
                        <TableModuleSkin
                          schema={focusedWorkViewData?.schema || null}
                          records={focusedWorkViewData?.records || []}
                          loading={focusedWorkViewLoading}
                          onOpenRecord={(recordId) => {
                            void openInspector(recordId);
                          }}
                        />
                      </Suspense>
                    </div>
                  )}
                </section>
              ) : null}

              <WorkView
                pane={activePane ?? null}
                canEditPane={activePaneCanEdit}
                modulesEnabled={modulesEnabled}
                workspaceEnabled={workspaceEnabled}
                showWorkspaceDocPlaceholder={false}
                onSelectPane={(nextPaneId) => {
                  navigate(`/projects/${project.project_id}/work/${nextPaneId}`);
                }}
                onUpdatePane={onUpdatePaneFromWorkView}
                onOpenRecord={(recordId) => {
                  void openInspector(recordId);
                }}
                moduleRuntime={workViewModuleRuntime}
              />
              {activePane && workspaceEnabled ? (
                <>
                  {recordsError ? (
                    <InlineNotice variant="danger" title="Views and records unavailable">
                      {recordsError}
                    </InlineNotice>
                  ) : null}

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
                        editable={activePaneCanEdit}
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
                            const targetView = views.find((view) => view.view_id === viewId);
                            if (!targetView) {
                              navigate(`/projects/${project.project_id}/work/${activePane.pane_id}`);
                              return;
                            }
                            if (targetView.type === 'kanban') {
                              navigate(`/projects/${project.project_id}/overview?view=kanban&kanban_view_id=${encodeURIComponent(viewId)}`);
                              return;
                            }
                            if (targetView.type === 'calendar') {
                              navigate(`/projects/${project.project_id}/overview?view=calendar`);
                              return;
                            }
                            if (targetView.type === 'timeline') {
                              navigate(`/projects/${project.project_id}/overview?view=timeline`);
                              return;
                            }
                            navigate(`/projects/${project.project_id}/work/${activePane.pane_id}?view_id=${encodeURIComponent(viewId)}`);
                          },
                        }}
                      />
                    </Suspense>
                    {activePaneCanEdit ? (
                      <>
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
                    ) : (
                      <p className="mt-3 text-xs text-muted">Read-only doc mode. You can review the pane and leave comments below.</p>
                    )}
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
                </>
              ) : activePane ? (
                <section className="rounded-panel border border-subtle bg-elevated p-4">
                  <h3 className="heading-3 text-primary">Workspace Doc</h3>
                  <p className="mt-2 text-sm text-muted">This pane is set to modules-only mode. The workspace doc is hidden here.</p>
                </section>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {activeTab === 'tools' ? (
        <section className="space-y-4">
          <article className="rounded-panel border border-subtle bg-elevated p-4">
            <h2 className="heading-3 text-primary">Notifications Center</h2>
            <ul className="mt-3 space-y-2">
              {notifications.map((notification) => (
                <li key={notification.notification_id} className="rounded-panel border border-border-muted p-3">
                  <p className="text-sm text-text">
                    <span className="font-semibold text-primary">{notification.reason}</span>{' '}
                    {typeof notification.payload?.message === 'string'
                      ? notification.payload.message
                      : `Entity ${notification.entity_type}:${notification.entity_id}`}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                      onClick={() => onOpenNotification(notification)}
                    >
                      {typeof notification.payload?.source_pane_id === 'string' && notification.payload.source_pane_id.trim()
                        ? 'Open source pane'
                        : notification.entity_type === 'record'
                          ? 'Open record'
                          : 'Open notification'}
                    </button>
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

          <AutomationBuilder
            rules={automationRules}
            runs={automationRuns}
            availableRecordTypes={availableRecordTypes}
            onCreateRule={onCreateAutomationRule}
            onUpdateRule={onUpdateAutomationRule}
            onDeleteRule={onDeleteAutomationRule}
            onToggleRule={onToggleAutomationRule}
          />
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
                {inspectorRecord.source_pane?.pane_id ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span>Origin: {inspectorRecord.source_pane.pane_name || inspectorRecord.source_pane.pane_id}</span>
                    <button
                      type="button"
                      className="rounded-panel border border-border-muted px-2 py-1 text-xs font-semibold text-primary"
                      onClick={() => {
                        navigate(
                          buildPaneContextHref({
                            projectId: project.project_id,
                            sourcePane: inspectorRecord.source_pane,
                            fallbackHref: `/projects/${encodeURIComponent(project.project_id)}/work`,
                          }),
                        );
                      }}
                    >
                      Open source pane
                    </button>
                  </div>
                ) : null}
                {!inspectorMutationPaneCanEdit ? (
                  <p className="mt-2 text-xs text-muted">
                    {inspectorMutationPane?.pane_id
                      ? `Opened in read-only pane ${inspectorMutationPane.pane_name || inspectorMutationPane.pane_id}.`
                      : 'Opened outside a pane edit context.'}{' '}
                    You can review this record and add comments, but only pane editors can change fields, attachments, or relations.
                  </p>
                ) : null}
                <div className="mt-2 space-y-2">
                  {inspectorRecord.schema?.fields.map((field) => (
                    <label key={field.field_id} className="flex flex-col gap-1 text-xs text-muted">
                      {field.name}
                      <input
                        defaultValue={String(inspectorRecord.values[field.field_id] || '')}
                        disabled={!inspectorMutationPaneCanEdit}
                        className="rounded-panel border border-border-muted bg-surface px-2 py-1 text-sm text-text"
                        onBlur={(event) => {
                          if (inspectorMutationPaneCanEdit) {
                            void onSaveRecordField(field.field_id, event.target.value);
                          }
                        }}
                      />
                    </label>
                  ))}
                </div>
                {savingValues ? <p className="mt-2 text-xs text-muted">Saving...</p> : null}
              </section>

              <section className="rounded-panel border border-border-muted p-3">
                <h3 className="text-sm font-semibold text-primary">Attachments</h3>
                {inspectorRecord.attachments.length > 0 ? (
                  <div className="mt-2 space-y-2">
                    <div className="flex flex-wrap gap-1">
                      {inspectorRecord.attachments.map((attachment) => {
                        const selected = selectedAttachmentId === attachment.attachment_id;
                        return (
                          <button
                            key={attachment.attachment_id}
                            type="button"
                            onClick={() => setSelectedAttachmentId(attachment.attachment_id)}
                            aria-pressed={selected}
                            className="rounded-control border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            style={{
                              borderColor: selected ? 'var(--color-primary)' : 'var(--color-border-muted)',
                              color: selected ? 'var(--color-text)' : 'var(--color-muted)',
                              background: selected ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)' : 'transparent',
                            }}
                          >
                            {attachment.name}
                          </button>
                        );
                      })}
                    </div>

                    {selectedAttachmentId ? (
                      <FileInspectorActionBar
                        fileName={
                          inspectorRecord.attachments.find((attachment) => attachment.attachment_id === selectedAttachmentId)?.name ||
                          'Attachment'
                        }
                        downloadUrl={
                          inspectorRecord.attachments.find((attachment) => attachment.attachment_id === selectedAttachmentId)?.proxy_url || ''
                        }
                        shareableLink={
                          inspectorRecord.attachments.find((attachment) => attachment.attachment_id === selectedAttachmentId)?.proxy_url || ''
                        }
                        panes={panes.map((pane) => ({ id: pane.pane_id, name: pane.name }))}
                        readOnly={!inspectorMutationPaneCanEdit}
                        onRename={(nextName) => {
                          void onRenameInspectorAttachment(selectedAttachmentId, nextName);
                        }}
                        onMove={(paneIdToMove) => {
                          void onMoveInspectorAttachment(selectedAttachmentId, paneIdToMove);
                        }}
                        onRemove={() => {
                          void onDetachInspectorAttachment(selectedAttachmentId);
                        }}
                      />
                    ) : null}

                    <ul className="space-y-1">
                      {inspectorRecord.attachments.map((attachment) => (
                        <li key={attachment.attachment_id} className="text-sm text-muted">
                          {attachment.name} ({attachment.mime_type})
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-muted">No attachments yet.</p>
                )}
                {inspectorMutationPaneCanEdit ? (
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
                ) : (
                  <p className="mt-2 text-xs text-muted">Attachments are read-only in this pane.</p>
                )}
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
                readOnly={!inspectorMutationPaneCanEdit}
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

    const [nextProject, nextPanes, nextTimeline, nextMembersResult] = await Promise.all([
      getProject(accessToken, projectId),
      listPanes(accessToken, projectId),
      listTimeline(accessToken, projectId),
      listProjectMembers(accessToken, projectId)
        .then((members) => ({ members, error: null as string | null }))
        .catch((membersError) => ({
          members: [] as HubProjectMember[],
          error: membersError instanceof Error ? membersError.message : 'Failed to load project members.',
        })),
    ]);

    setProject(nextProject);
    setPanes(nextPanes.sort((a, b) => a.sort_order - b.sort_order));
    setProjectMembers(nextMembersResult.members);
    setTimeline(nextTimeline);

    if (nextMembersResult.error) {
      console.warn('Project members unavailable:', nextMembersResult.error);
    }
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
