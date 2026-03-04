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
  id: 'overview' | 'work' | 'tools';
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
  { id: 'overview', label: 'Overview', capability: 'project.view' },
  { id: 'work', label: 'Work', capability: 'project.view' },
  { id: 'tools', label: 'Tools', capability: 'project.view' },
];

export type LegacyProjectTabId = 'activity' | 'notes' | 'files' | 'automations';

export const legacyProjectTabMap: Record<LegacyProjectTabId, ProjectTab['id']> = {
  activity: 'overview',
  notes: 'work',
  files: 'work',
  automations: 'tools',
};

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
