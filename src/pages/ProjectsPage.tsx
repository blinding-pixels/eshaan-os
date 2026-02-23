import { Link } from 'react-router-dom';
import { DataTable } from '../components/layout/DataTable';
import { Stack } from '../components/layout/Stack';
import { PageHeader } from '../components/layout/PageHeader';
import { useAuthz } from '../context/AuthzContext';
import { mockProjects } from '../data/mockData';
import type { Project } from '../types/domain';

export const ProjectsPage = () => {
  const { sessionSummary } = useAuthz();
  const visibleProjectIds = sessionSummary.projectMemberships.map((membership) => membership.projectId);
  const visibleProjects = mockProjects.filter((project) => visibleProjectIds.includes(project.id));

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Project list with deterministic metadata and policy-gated project visibility."
      />
      <Stack gap="lg">
        <DataTable
          caption="Projects list"
          columns={[
            {
              id: 'name',
              header: 'Project',
              render: (project: Project) => (
                <Link to={`/projects/${project.id}`} className="font-semibold text-primary underline">
                  {project.name}
                </Link>
              ),
            },
            { id: 'summary', header: 'Summary', render: (project: Project) => project.summary },
            { id: 'status', header: 'Status', render: (project: Project) => project.status },
            { id: 'owner', header: 'Owner', render: (project: Project) => project.metadata.owner },
          ]}
          rows={visibleProjects}
          rowKey={(project) => project.id}
        />
      </Stack>
    </div>
  );
};
