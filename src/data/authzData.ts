import { mockProjects } from './mockData';
import type { GlobalCapability, ProjectCapability, ProjectMembership, UserIdentity } from '../types/domain';

export const anonymousUser: UserIdentity = {
  id: 'anonymous',
  displayName: 'Signed-out user',
  email: '',
  role: 'viewer',
};

export const globalCapabilitiesByRole: Record<UserIdentity['role'], GlobalCapability[]> = {
  owner: ['hub.view', 'projects.view', 'lessons.view', 'media.view', 'dev.view', 'blockedInputs.view', 'services.external.view'],
  admin: ['hub.view', 'projects.view', 'lessons.view', 'media.view', 'dev.view', 'blockedInputs.view', 'services.external.view'],
  operator: ['hub.view', 'projects.view', 'lessons.view', 'media.view'],
  viewer: ['hub.view', 'projects.view'],
};

const allProjectCapabilities: ProjectCapability[] = [
  'project.view',
  'project.activity.view',
  'project.notes.view',
  'project.files.view',
  'project.automations.view',
];

const collaboratorProjectCapabilities: ProjectCapability[] = [
  'project.view',
  'project.activity.view',
  'project.notes.view',
  'project.files.view',
];

const viewerProjectCapabilities: ProjectCapability[] = ['project.view', 'project.activity.view'];

const projectMembershipShapeByRole: Record<
  UserIdentity['role'],
  Pick<ProjectMembership, 'role' | 'capabilities'>
> = {
  owner: { role: 'owner', capabilities: allProjectCapabilities },
  admin: { role: 'owner', capabilities: allProjectCapabilities },
  operator: { role: 'editor', capabilities: collaboratorProjectCapabilities },
  viewer: { role: 'viewer', capabilities: viewerProjectCapabilities },
};

export const buildProjectMembershipsForRole = (
  userId: string,
  role: UserIdentity['role'],
): ProjectMembership[] => {
  const shape = projectMembershipShapeByRole[role];
  return mockProjects.map((project) => ({
    id: `membership-${userId}-${project.id}`,
    userId,
    projectId: project.id,
    role: shape.role,
    capabilities: shape.capabilities,
  }));
};
