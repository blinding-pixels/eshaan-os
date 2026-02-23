import type {
  GlobalCapability,
  ProjectCapability,
  ProjectMembership,
  UserIdentity,
} from '../types/domain';

export interface AppTab {
  to: string;
  label: string;
  capability: GlobalCapability;
}

export interface ProjectTab {
  id: 'activity' | 'notes' | 'files' | 'automations';
  label: string;
  capability: ProjectCapability;
}

export const appTabs: AppTab[] = [
  { to: '/', label: 'Hub', capability: 'hub.view' },
  { to: '/projects', label: 'Projects', capability: 'projects.view' },
  { to: '/lessons', label: 'Lessons Studio', capability: 'lessons.view' },
  { to: '/media', label: 'Media Flows', capability: 'media.view' },
  { to: '/dev', label: 'Dev Work', capability: 'dev.view' },
  { to: '/blocked-inputs', label: 'Blocking Inputs', capability: 'blockedInputs.view' },
];

export const projectTabs: ProjectTab[] = [
  { id: 'activity', label: 'Activity', capability: 'project.activity.view' },
  { id: 'notes', label: 'Notes', capability: 'project.notes.view' },
  { id: 'files', label: 'Files', capability: 'project.files.view' },
  { id: 'automations', label: 'Automations', capability: 'project.automations.view' },
];

export const hasGlobalCapability = (
  globalCapabilities: GlobalCapability[],
  capability: GlobalCapability,
): boolean => globalCapabilities.includes(capability);

export const getMembershipForProject = (
  memberships: ProjectMembership[],
  userId: UserIdentity['id'],
  projectId: string,
): ProjectMembership | undefined =>
  memberships.find((membership) => membership.userId === userId && membership.projectId === projectId);

export const hasProjectCapability = (
  membership: ProjectMembership | undefined,
  capability: ProjectCapability,
): boolean => Boolean(membership?.capabilities.includes(capability));

export const canAccessProject = (
  memberships: ProjectMembership[],
  user: UserIdentity,
  projectId: string,
): boolean => hasProjectCapability(getMembershipForProject(memberships, user.id, projectId), 'project.view');
