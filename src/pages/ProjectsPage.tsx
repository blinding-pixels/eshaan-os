import { Link } from 'react-router-dom';
import { DataTable } from '../components/layout/DataTable';
import { Stack } from '../components/layout/Stack';
import { PageHeader } from '../components/layout/PageHeader';
import { useProjects } from '../context/ProjectsContext';
import type { ProjectRecord } from '../types/domain';

export const ProjectsPage = () => {
  const { projects, loading, error } = useProjects();

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Project list with deterministic metadata and policy-gated project visibility."
      />
      <Stack gap="lg">
        {loading ? <p className="text-sm text-muted">Loading projects...</p> : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <DataTable
          caption="Projects list"
          columns={[
            {
              id: 'name',
              header: 'Project',
              render: (project: ProjectRecord) => (
                <Link to={`/projects/${project.id}/overview`} className="font-semibold text-primary underline">
                  {project.name}
                </Link>
              ),
            },
            { id: 'summary', header: 'Summary', render: (project: ProjectRecord) => project.summary },
            { id: 'status', header: 'Status', render: (project: ProjectRecord) => project.status },
            { id: 'role', header: 'Role', render: (project: ProjectRecord) => project.membershipRole },
          ]}
          rows={projects}
          rowKey={(project) => project.id}
        />
      </Stack>
    </div>
  );
};
