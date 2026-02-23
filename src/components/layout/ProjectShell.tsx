import type { ReactNode } from 'react';
import type { Project } from '../../types/domain';
import { DataList } from './DataList';
import { Panel } from './Panel';
import { PageHeader } from './PageHeader';
import { Stack } from './Stack';

export const ProjectShell = ({
  project,
  children,
}: {
  project: Project;
  children: ReactNode;
}) => (
  <div>
    <PageHeader title={project.name} description={project.summary} />

    <div className="grid grid-cols-1 gap-8 lg:grid-cols-3 lg:items-start">
      <aside className="lg:col-span-1">
        <Stack gap="lg">
          <Panel title="Project Metadata" headingLevel={3}>
            <DataList
              items={[
                { label: 'Owner', value: project.metadata.owner },
                { label: 'Priority', value: project.metadata.priority },
                { label: 'Created', value: project.metadata.createdAt },
                { label: 'Status', value: project.status },
              ]}
            />
          </Panel>

          <Panel title="Linked External IDs" headingLevel={3}>
            <DataList
              items={[
                { label: 'Keycloak Client', value: project.linkedExternalIds.keycloakClientId },
                { label: 'OpenProject Project', value: project.linkedExternalIds.openProjectProjectId },
                { label: 'Nextcloud Folder', value: project.linkedExternalIds.nextcloudFolder },
                { label: 'HedgeDoc Team', value: project.linkedExternalIds.hedgeDocTeam },
                { label: 'Invoice Client', value: project.linkedExternalIds.invoiceClientId },
              ]}
            />
          </Panel>
        </Stack>
      </aside>

      <div className="lg:col-span-2">
        <Stack gap="lg">{children}</Stack>
      </div>
    </div>
  </div>
);
