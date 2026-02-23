import { mockProjects } from '../data/mockData';
import { withPolicyGate } from './hubApi';

export const listProjectsRoute = withPolicyGate('projects.view', async (_request, summary) => {
  const projectIds = summary.projectMemberships.map((membership) => membership.projectId);
  const projects = mockProjects.filter((project) => projectIds.includes(project.id));
  return { status: 200, data: projects };
});

export const listTasksRoute = withPolicyGate('project.activity.view', async () => {
  return { status: 200, data: { items: [] } };
});

export const uploadFileRoute = withPolicyGate('project.files.view', async () => {
  return { status: 200, data: { uploaded: true } };
});
