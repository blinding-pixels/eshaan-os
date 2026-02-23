export type ServiceId =
  | 'keycloak'
  | 'n8n'
  | 'postmark'
  | 'ntfy'
  | 'nextcloud'
  | 'openproject'
  | 'hedgedoc'
  | 'invoiceNinja'
  | 'github';

export type ServiceState = 'sleeping' | 'starting' | 'ready' | 'stopping' | 'error';

export interface ServiceRegistryItem {
  id: ServiceId;
  label: string;
  description: string;
  appUrl: string;
  healthUrl: string;
  wakeWorkflowUrl?: string;
  sleepWorkflowUrl?: string;
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  projectId?: string;
  category: 'auth' | 'notification' | 'wake' | 'task' | 'file' | 'note' | 'lesson' | 'media' | 'dev';
  message: string;
}

export interface Project {
  id: string;
  name: string;
  status: 'active' | 'paused';
  summary: string;
  metadata: {
    owner: string;
    priority: 'high' | 'medium' | 'low';
    createdAt: string;
  };
  linkedExternalIds: {
    keycloakClientId: string;
    openProjectProjectId: string;
    nextcloudFolder: string;
    hedgeDocTeam: string;
    invoiceClientId: string;
  };
  notes: HubNote[];
  files: HubFile[];
  automations: string[];
}

export interface HubNote {
  id: string;
  title: string;
  updatedAt: string;
  url: string;
}

export interface HubFile {
  id: string;
  name: string;
  updatedAt: string;
  size: string;
  sharedUrl?: string;
}

export interface TaskItem {
  id: string;
  title: string;
  assignee: string;
  dueAt: string;
  state: 'todo' | 'in_progress' | 'done';
}

export interface StudentProfile {
  id: string;
  name: string;
  instrument: string;
  parentEmail: string;
  lessonStatus: 'scheduled' | 'completed' | 'follow_up';
}

export interface PullRequestItem {
  id: string;
  title: string;
  repository: string;
  author: string;
  url: string;
  status: 'open' | 'draft';
}

export interface IntegrationOutcome<T> {
  data?: T;
  blockedReason?: string;
  error?: string;
}

export type GlobalCapability =
  | 'hub.view'
  | 'projects.view'
  | 'lessons.view'
  | 'media.view'
  | 'dev.view'
  | 'blockedInputs.view';

export type ProjectCapability =
  | 'project.view'
  | 'project.activity.view'
  | 'project.notes.view'
  | 'project.files.view'
  | 'project.automations.view';

export type Capability = GlobalCapability | ProjectCapability;

export interface UserIdentity {
  id: string;
  displayName: string;
  email: string;
  role: 'owner' | 'admin' | 'operator' | 'viewer';
}

export interface ProjectMembership {
  id: string;
  userId: string;
  projectId: string;
  role: 'owner' | 'editor' | 'viewer';
  capabilities: ProjectCapability[];
}

export type SessionRole = 'Owner' | 'Collaborator' | 'Viewer';

export interface SessionSummary {
  userId: string;
  name: string;
  email: string;
  role: SessionRole;
  projectMemberships: Array<{
    projectId: string;
    membershipRole: ProjectMembership['role'];
  }>;
  globalCapabilities: GlobalCapability[];
  projectCapabilities: Record<string, ProjectCapability[]>;
}
